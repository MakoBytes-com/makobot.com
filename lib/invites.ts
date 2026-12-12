import "server-only";
import { createHash, randomBytes } from "node:crypto";
import { getDb, getSettings, ensureSettingsTable, ensureNotificationOutboxTable, insertNoticeTx, type NoticeInput } from "./db";
import { ensureSchema } from "./schema-ensure";

type Tx = ReturnType<typeof getDb>;
/** Run `write` and, when given, queue the admin's notice in the SAME transaction (audit round 3j): both saved, or neither. */
async function withNotice<T>(notice: NoticeInput | undefined, write: (tx: Tx) => Promise<T>, noticeIf: (r: T) => boolean = () => true): Promise<T> {
  if (notice) await ensureNotificationOutboxTable();
  return getDb().begin(async (raw) => {
    const tx = raw as unknown as Tx;
    const r = await write(tx);
    if (notice && noticeIf(r)) await insertNoticeTx(tx, notice);
    return r;
  }) as Promise<T>;
}

/* MakoBot by invitation (2026-12-09).
 *
 * Each invited person gets two secrets, shown ONCE when the invitation is made:
 *   - an invitation key (MKI-XXXXX-XXXXX-XXXXX-XXXXX, 100 random bits) they paste
 *     into MakoBot the first time it opens, and
 *   - a private download link (/invite/<token>, 256 random bits).
 * Only SHA-256 fingerprints of both are stored, so a copy of this database
 * cannot be turned into a working key or link.
 *
 * Tables live in this site's own schema ("makobot" in the Mako Logics project,
 * via the login's search_path), created on first use like every other table here.
 */

export const MAX_INSTALLS = 3; // computers one invitation may run on
export const GRACE_DAYS = 14; // how long a copy keeps working without reaching makobot.com

const B32 = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"; // no I, O, 0, 1: easy to read out

export function newInviteKey(): string {
  const bytes = randomBytes(20);
  let s = "";
  for (const b of bytes) s += B32[b & 31];
  return `MKI-${s.slice(0, 5)}-${s.slice(5, 10)}-${s.slice(10, 15)}-${s.slice(15, 20)}`;
}

export function newLinkToken(): string {
  return randomBytes(32).toString("base64url");
}

export function normaliseKey(raw: string): string {
  return String(raw || "").toUpperCase().replace(/[^A-Z0-9]/g, "").replace(/^MKI/, "");
}

export function keyHash(raw: string): string {
  return createHash("sha256").update(`mki:${normaliseKey(raw)}`).digest("hex");
}

export function linkHash(token: string): string {
  return createHash("sha256").update(`mkl:${token}`).digest("hex");
}

export function looksLikeKey(raw: string): boolean {
  const n = normaliseKey(raw);
  return n.length === 20 && [...n].every((c) => B32.includes(c));
}

let ready = false;
export async function ensureInviteTables() {
  if (ready) return;
  // Audit round 3n: the catalog first, and only what is missing is created or
  // taken away, on a connection of its own with capped lock waits
  // (lib/schema-ensure.ts). With the tables in place this runs no DDL.
  const TABLES = ["invites", "invite_installs", "invite_builds"];
  await ensureSchema(getDb(), "invites", { relations: TABLES, serverOnly: TABLES }, (gaps) => {
    const steps: { what: string; run: (tx: ReturnType<typeof getDb>) => Promise<unknown> }[] = [];
    if (gaps.has("relation:invites")) steps.push({ what: "relation:invites", run: (tx) => tx`
    CREATE TABLE IF NOT EXISTS invites (
      id SERIAL PRIMARY KEY,
      name TEXT NOT NULL,
      email TEXT,
      note TEXT,
      key_hash TEXT UNIQUE NOT NULL,
      key_hint TEXT NOT NULL,
      link_hash TEXT UNIQUE NOT NULL,
      status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'off')),
      off_reason TEXT,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      created_by TEXT,
      link_opened_at TIMESTAMPTZ,
      downloads INTEGER NOT NULL DEFAULT 0,
      activated_at TIMESTAMPTZ,
      last_seen_at TIMESTAMPTZ,
      last_build INTEGER
    )
  ` });
    if (gaps.has("relation:invite_installs")) steps.push({ what: "relation:invite_installs", run: (tx) => tx`
    CREATE TABLE IF NOT EXISTS invite_installs (
      id SERIAL PRIMARY KEY,
      invite_id INTEGER NOT NULL REFERENCES invites(id) ON DELETE CASCADE,
      install_id TEXT NOT NULL,
      first_seen_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      last_seen_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      build INTEGER,
      checkins INTEGER NOT NULL DEFAULT 0,
      UNIQUE (invite_id, install_id)
    )
  ` });
    if (gaps.has("relation:invite_builds")) steps.push({ what: "relation:invite_builds", run: (tx) => tx`
    CREATE TABLE IF NOT EXISTS invite_builds (
      build INTEGER PRIMARY KEY,
      object_key TEXT NOT NULL,
      sha256 TEXT NOT NULL,
      size_bytes BIGINT NOT NULL DEFAULT 0,
      status TEXT NOT NULL DEFAULT 'approved' CHECK (status IN ('approved', 'withdrawn')),
      note TEXT,
      approved_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      approved_by TEXT
    )
  ` });
    // Nothing outside this server reads these tables. Supabase grants new tables
    // to its API roles by default; take that away. Checked in the catalog first:
    // only a table of ours that the roles still have rights on (a new table here
    // has them, so it is revoked in the same transaction it is created in).
    const created = TABLES.filter((t) => gaps.has(`relation:${t}`));
    const revoke = TABLES.filter((t) => gaps.has(`serverOnly:${t}`) || created.includes(t));
    if (revoke.length) {
      steps.push({
        what: `server-only: ${revoke.join(", ")}`,
        run: async (tx) => {
          // Only when the roles exist (a database outside Supabase has none).
          const [r] = await tx`SELECT COUNT(*)::int AS n FROM pg_roles WHERE rolname IN ('anon', 'authenticated')`;
          if (Number(r?.n) !== 2) return;
          if (revoke.includes("invites")) await tx`REVOKE ALL ON TABLE invites FROM anon, authenticated`;
          if (revoke.includes("invite_installs")) await tx`REVOKE ALL ON TABLE invite_installs FROM anon, authenticated`;
          if (revoke.includes("invite_builds")) await tx`REVOKE ALL ON TABLE invite_builds FROM anon, authenticated`;
        },
      });
    }
    return steps;
  });
  await ensureSettingsTable();
  ready = true;
}

export type InviteRow = {
  id: number;
  name: string;
  email: string | null;
  note: string | null;
  key_hint: string;
  status: "active" | "off";
  off_reason: string | null;
  created_at: string;
  link_opened_at: string | null;
  downloads: number;
  activated_at: string | null;
  last_seen_at: string | null;
  last_build: number | null;
};

export async function createInvite(opts: { name: string; email: string | null; note: string | null; by: string | null }) {
  await ensureInviteTables();
  const key = newInviteKey();
  const token = newLinkToken();
  const sql = getDb();
  const [row] = await sql`
    INSERT INTO invites (name, email, note, key_hash, key_hint, link_hash, created_by)
    VALUES (${opts.name}, ${opts.email}, ${opts.note}, ${keyHash(key)}, ${key.slice(-5)}, ${linkHash(token)}, ${opts.by})
    RETURNING id
  `;
  return { id: Number(row.id), key, token };
}

/** A fresh key and link for an existing invitation; the old ones stop working at once. */
export async function reissueInvite(id: number, notice?: NoticeInput) {
  await ensureInviteTables();
  const key = newInviteKey();
  const token = newLinkToken();
  // One transaction: the new key and the forgotten computers land together, or
  // not at all. Otherwise a failure halfway leaves the old key dead and the new
  // one never shown. The admin's notice joins it (round 3j).
  const done = await withNotice(notice, async (tx) => {
    // The same lock a check-in takes, so a check-in already under way with the
    // old key cannot re-register its computer after this clears them.
    await tx`SELECT pg_advisory_xact_lock(7151, ${id})`;
    const rows = await tx`
      UPDATE invites SET key_hash = ${keyHash(key)}, key_hint = ${key.slice(-5)}, link_hash = ${linkHash(token)}
      WHERE id = ${id} RETURNING id
    `;
    if (!rows.length) return false;
    await tx`DELETE FROM invite_installs WHERE invite_id = ${id}`;
    return true;
  }, (r) => r);
  return done ? { id, key, token } : null;
}

export async function setInviteStatus(id: number, status: "active" | "off", reason: string | null, notice?: NoticeInput): Promise<boolean> {
  await ensureInviteTables();
  return withNotice(
    notice,
    async (tx) => (await tx`UPDATE invites SET status = ${status}, off_reason = ${status === "off" ? reason : null} WHERE id = ${id} RETURNING id`).length > 0,
    (r) => r,
  );
}

/**
 * Erase an invitation and (ON DELETE CASCADE) every computer record under it,
 * for a person who asks us to delete what we hold. Only a switched-off one.
 *
 * Round 3o: switching an invitation back on (setInviteStatus) does not take
 * the advisory lock, so the status is read with the ROW locked (FOR UPDATE:
 * a switch-on that committed first is seen, one that comes later waits for
 * this transaction), and the DELETE itself applies only while the row is
 * still 'off', its row count checked. An invitation switched back on is
 * never erased: "active", nothing deleted.
 */
export async function deleteInvite(id: number, notice?: NoticeInput): Promise<"ok" | "missing" | "active"> {
  await ensureInviteTables();
  return withNotice(notice, (tx) => deleteInviteTx(tx, id), (r) => r === "ok");
}

/** deleteInvite's transaction body, inside the caller's transaction `tx` (exported for the tests). */
export async function deleteInviteTx(tx: Tx, id: number): Promise<"ok" | "missing" | "active"> {
  await tx`SELECT pg_advisory_xact_lock(7151, ${id})`;
  const [row] = await tx`SELECT status FROM invites WHERE id = ${id} FOR UPDATE`;
  if (!row) return "missing";
  if (row.status !== "off") return "active";
  const gone = await tx`DELETE FROM invites WHERE id = ${id} AND status = 'off' RETURNING id`;
  if (gone.length === 1) return "ok";
  // Not deleted (it changed after all): say what it is now; nothing was removed.
  const [now] = await tx`SELECT status FROM invites WHERE id = ${id}`;
  return now ? "active" : "missing";
}

export async function removeInstall(inviteId: number, installRowId: number, notice?: NoticeInput): Promise<boolean> {
  await ensureInviteTables();
  return withNotice(
    notice,
    async (tx) => (await tx`DELETE FROM invite_installs WHERE invite_id = ${inviteId} AND id = ${installRowId} RETURNING id`).length > 0,
    (r) => r,
  );
}

export async function listInvites() {
  await ensureInviteTables();
  const sql = getDb();
  const invites = (await sql`
    SELECT id, name, email, note, key_hint, status, off_reason, created_at, link_opened_at, downloads,
           activated_at, last_seen_at, last_build
    FROM invites ORDER BY created_at DESC
  `) as unknown as InviteRow[];
  const installs = await sql`
    SELECT id, invite_id, install_id, first_seen_at, last_seen_at, build, checkins
    FROM invite_installs ORDER BY last_seen_at DESC
  `;
  return invites.map((i) => ({
    ...i,
    installs: installs
      .filter((x) => Number(x.invite_id) === i.id)
      .map((x) => ({
        id: Number(x.id),
        installId: String(x.install_id).slice(0, 8),
        firstSeenAt: x.first_seen_at,
        lastSeenAt: x.last_seen_at,
        build: x.build,
        checkins: x.checkins,
      })),
  }));
}

export async function inviteByKey(rawKey: string) {
  await ensureInviteTables();
  const [row] = await getDb()`SELECT * FROM invites WHERE key_hash = ${keyHash(rawKey)}`;
  return row || null;
}

export async function inviteByLink(token: string) {
  await ensureInviteTables();
  if (!/^[A-Za-z0-9_-]{40,60}$/.test(token)) return null;
  const [row] = await getDb()`SELECT * FROM invites WHERE link_hash = ${linkHash(token)}`;
  return row || null;
}

export async function noteLinkUse(id: number, downloaded: boolean) {
  const sql = getDb();
  if (downloaded) await sql`UPDATE invites SET downloads = downloads + 1, link_opened_at = COALESCE(link_opened_at, NOW()) WHERE id = ${id}`;
  else await sql`UPDATE invites SET link_opened_at = COALESCE(link_opened_at, NOW()) WHERE id = ${id}`;
}

/**
 * Record one copy checking in. "too_many" when this would be a NEW computer past
 * MAX_INSTALLS (the key has been shared); "stale" when the key was replaced or
 * switched off while this check-in was on its way; "ok" otherwise.
 */
export async function recordInstall(inviteId: number, key: string, installId: string, build: number | null): Promise<"ok" | "too_many" | "stale"> {
  const sql = getDb();
  // Serialised per invitation (a transaction-scoped lock), so two computers
  // checking in at the same moment cannot both take the last place, and one
  // computer racing itself is never told it is one too many.
  return sql.begin(async (tx) => {
    await tx`SELECT pg_advisory_xact_lock(7151, ${inviteId})`;
    const [still] = await tx`SELECT 1 FROM invites WHERE id = ${inviteId} AND key_hash = ${keyHash(key)} AND status = 'active'`;
    if (!still) return "stale";
    const [existing] = await tx`SELECT id FROM invite_installs WHERE invite_id = ${inviteId} AND install_id = ${installId}`;
    if (!existing) {
      const [{ n }] = await tx`SELECT COUNT(*)::int AS n FROM invite_installs WHERE invite_id = ${inviteId}`;
      if (Number(n) >= MAX_INSTALLS) return "too_many";
      await tx`
        INSERT INTO invite_installs (invite_id, install_id, build, checkins) VALUES (${inviteId}, ${installId}, ${build}, 1)
        ON CONFLICT (invite_id, install_id) DO UPDATE SET last_seen_at = NOW(), build = EXCLUDED.build, checkins = invite_installs.checkins + 1
      `;
    } else {
      await tx`UPDATE invite_installs SET last_seen_at = NOW(), build = ${build}, checkins = checkins + 1 WHERE id = ${existing.id}`;
    }
    await tx`
      UPDATE invites SET last_seen_at = NOW(), last_build = ${build}, activated_at = COALESCE(activated_at, NOW())
      WHERE id = ${inviteId}
    `;
    return "ok";
  });
}

// ─── builds ───

export type ApprovedBuild = { build: number; object_key: string; sha256: string; size_bytes: number; status: string; approved_at: string; note: string | null };

export async function listApprovedBuilds(): Promise<ApprovedBuild[]> {
  await ensureInviteTables();
  return (await getDb()`SELECT * FROM invite_builds ORDER BY build DESC`) as unknown as ApprovedBuild[];
}

export async function latestApprovedBuild(): Promise<ApprovedBuild | null> {
  await ensureInviteTables();
  const [row] = await getDb()`SELECT * FROM invite_builds WHERE status = 'approved' ORDER BY build DESC LIMIT 1`;
  return (row as unknown as ApprovedBuild) || null;
}

export async function approveBuild(b: { build: number; objectKey: string; sha256: string; size: number; by: string | null }) {
  await ensureInviteTables();
  await getDb()`
    INSERT INTO invite_builds (build, object_key, sha256, size_bytes, status, approved_by)
    VALUES (${b.build}, ${b.objectKey}, ${b.sha256}, ${b.size}, 'approved', ${b.by})
    ON CONFLICT (build) DO UPDATE SET status = 'approved', object_key = EXCLUDED.object_key, sha256 = EXCLUDED.sha256,
      size_bytes = EXCLUDED.size_bytes, approved_at = NOW(), approved_by = EXCLUDED.approved_by
  `;
}

/**
 * Taken by anything that changes which builds are released or withdrawn, so
 * the automatic expiry (lib/version-expiry.ts) and a hand withdrawal take
 * turns: otherwise expiry could decide from a picture where the newest
 * approved build is still approved while a hand withdrawal of it commits,
 * and between them leave no approved build to download (ChatGPT, 2026-12-11).
 */
export const BUILD_LIST_LOCK = "makobot.version-expiry";

export async function withdrawBuild(build: number, notice?: NoticeInput): Promise<boolean> {
  await ensureInviteTables();
  return withNotice(notice, async (tx) => {
    await tx`SELECT pg_advisory_xact_lock(hashtext(${BUILD_LIST_LOCK}))`;
    return (await tx`UPDATE invite_builds SET status = 'withdrawn' WHERE build = ${build} RETURNING build`).length > 0;
  }, (r) => r);
}

export async function buildStatusOf(build: number): Promise<string | null> {
  const [row] = await getDb()`SELECT status FROM invite_builds WHERE build = ${build}`;
  return row ? String(row.status) : null;
}

// ─── switches ───

export type InviteSwitches = { allOff: boolean; allOffMessage: string; minBuild: number };

export async function getSwitches(): Promise<InviteSwitches> {
  await ensureInviteTables();
  // One query for all three (audit round 2, L10): every copy's check-in reads them.
  const s = await getSettings(["invite_all_off", "invite_all_off_message", "invite_min_build"]);
  return {
    allOff: s.invite_all_off === "1",
    allOffMessage: s.invite_all_off_message || "",
    minBuild: Number(s.invite_min_build) || 0,
  };
}

/** One site setting, inside the caller's transaction (same statement as lib/db.ts setSetting). */
async function setSettingTx(tx: Tx, key: string, value: string, userId: number | null) {
  await tx`
    INSERT INTO site_settings (key, value, updated_at, updated_by)
    VALUES (${key}, ${value}, NOW(), ${userId ?? null})
    ON CONFLICT (key) DO UPDATE
      SET value = EXCLUDED.value, updated_at = NOW(), updated_by = EXCLUDED.updated_by
  `;
}

export async function setAllOff(on: boolean, message: string, userId: number | null, notice?: NoticeInput) {
  await ensureInviteTables();
  await ensureSettingsTable();
  // Both settings and the admin's notice in one transaction (audit round 3j).
  await withNotice(notice, async (tx) => {
    await setSettingTx(tx, "invite_all_off", on ? "1" : "0", userId);
    await setSettingTx(tx, "invite_all_off_message", message.slice(0, 500), userId);
  });
}

export async function setMinBuild(build: number, userId: number | null, notice?: NoticeInput) {
  await ensureInviteTables();
  await ensureSettingsTable();
  await withNotice(notice, (tx) => setSettingTx(tx, "invite_min_build", String(Math.max(0, Math.floor(build))), userId));
}
