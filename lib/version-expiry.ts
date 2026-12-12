import "server-only";
import { getDb, ensureAppVersionsTable, ensureNotificationOutboxTable, insertNoticeTx, type NoticeInput } from "./db";
import { ensureInviteTables, BUILD_LIST_LOCK } from "./invites";

// Automatic expiry of old MakoBot builds (owner decision, 2026-12-11: "I want
// all these to expire on their own after 2 new releases"). He had just blocked
// the old builds on /admin/versions and withdrawn the old public builds on
// /admin/invites by hand; this does both by itself from now on.
//
// A RELEASE is any build number on the Versions page, or any public build that
// was ever approved on the Invitations page (a row in invite_builds exists only
// once approved; one withdrawn since still came out, so it still counts).
// Once a build has at least KEEP_RELEASES newer releases:
//   - on the Versions page it is set to BLOCKED with the message "Expired";
//   - on the Invitations page, if still approved, it is WITHDRAWN. The newest
//     approved public build is never withdrawn, so there is always one to
//     install (withdrawing newer builds by hand must not leave nothing).
//
// Runs whenever a release happens: a build registered by the publish pipeline
// or by hand on the Versions page, the admin backfill, and a public build
// approved on the Invitations page or from scripts/approve-build.mts.
//
// It only ever moves rows one way (to blocked / withdrawn). A row already
// blocked by hand keeps its own message. "Mark OK" on an expired build holds
// until the next release, when the rule runs again. The private edition never
// registers on the Versions page (publish.ps1 SECOND LOCK), so it is never in
// reach of this rule.
//
// One email to ALERT_EMAIL per run that changed anything, the same alert a
// hand block or withdrawal sends, saved in the same transaction as the change.

export const KEEP_RELEASES = 2;
export const EXPIRED_MESSAGE = "Expired";

export type ExpiryResult = { blocked: number[]; withdrawn: number[] };

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;

export async function expireSupersededVersions(trigger: string): Promise<ExpiryResult> {
  await ensureAppVersionsTable();
  await ensureInviteTables();
  await ensureNotificationOutboxTable();
  const sql = getDb();
  return (await sql.begin(async (tx) => {
    const t = tx as unknown as ReturnType<typeof getDb>;
    // Never hang a release that has already succeeded: a stuck lock or a slow
    // database ends this run with an error (caught by the Safely wrapper), and
    // the next release tries again (ChatGPT, 2026-12-11).
    await t`SET LOCAL lock_timeout = '5s'`;
    await t`SET LOCAL statement_timeout = '10s'`;
    // Two releases at once, or a release and a hand withdrawal, take turns
    // (lib/invites.ts BUILD_LIST_LOCK), so neither decides from a half-updated picture.
    await t`SELECT pg_advisory_xact_lock(hashtext(${BUILD_LIST_LOCK}))`;
    // UNION (not UNION ALL) counts a build number once, even when it is on both pages.
    const blockedRows = await t`
      WITH releases AS (
        SELECT build_number AS b FROM app_versions
        UNION
        SELECT build AS b FROM invite_builds
      )
      UPDATE app_versions v
      SET status = 'blocked', message = ${EXPIRED_MESSAGE}, updated_at = NOW()
      WHERE v.status <> 'blocked'
        AND (SELECT COUNT(*) FROM releases r WHERE r.b > v.build_number) >= ${KEEP_RELEASES}
      RETURNING v.build_number
    `;
    const withdrawnRows = await t`
      WITH releases AS (
        SELECT build_number AS b FROM app_versions
        UNION
        SELECT build AS b FROM invite_builds
      )
      UPDATE invite_builds ib
      SET status = 'withdrawn'
      WHERE ib.status = 'approved'
        AND ib.build < (SELECT MAX(build) FROM invite_builds WHERE status = 'approved')
        AND (SELECT COUNT(*) FROM releases r WHERE r.b > ib.build) >= ${KEEP_RELEASES}
      RETURNING ib.build
    `;
    const blocked = blockedRows.map((r) => Number(r.build_number)).sort((a, b) => b - a);
    const withdrawn = withdrawnRows.map((r) => Number(r.build)).sort((a, b) => b - a);
    if (blocked.length || withdrawn.length) {
      // The shorter Invitations list goes first, so a long Versions list cut
      // at 300 characters never hides a withdrawal.
      const parts = [
        withdrawn.length ? `Invitations page: withdrew ${withdrawn.join(", ")}` : "",
        blocked.length ? `Versions page: blocked ${blocked.length > 40 ? `${blocked.slice(0, 40).join(", ")} and ${blocked.length - 40} older` : blocked.join(", ")} as Expired` : "",
      ].filter(Boolean);
      const notice: NoticeInput = {
        kind: "admin_action",
        // A build on both pages is one build, not two.
        subject: `[makobot.com] Expired ${plural(new Set([...blocked, ...withdrawn]).size, "old MakoBot build")}`,
        details: {
          actor: "Automatic expiry (2 newer releases)",
          action: "Expired old MakoBot builds",
          target: `${parts.join("; ")} (after ${trigger})`.slice(0, 300),
          at: new Date().toISOString(),
        },
      };
      await insertNoticeTx(t, notice);
    }
    return { blocked, withdrawn };
  })) as ExpiryResult;
}

/** True when the run changed anything (so there is an alert to send). */
export const changedAnything = (r: ExpiryResult) => r.blocked.length + r.withdrawn.length > 0;

/**
 * The same, for callers whose own job (a release) has already succeeded: a
 * failure here is logged loudly and never turns that release into an error.
 * The next release runs the rule again.
 */
export const EXPIRY_DEADLINE_MS = 15_000;

export async function expireSupersededVersionsSafely(trigger: string): Promise<ExpiryResult> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    // The database time limits inside the run do not cover waiting for a
    // connection, so the caller also stops waiting after 15 seconds; a run
    // still going then finishes (or fails) on its own (ChatGPT, 2026-12-11).
    const deadline = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error(`no answer within ${EXPIRY_DEADLINE_MS / 1000} seconds`)), EXPIRY_DEADLINE_MS);
    });
    const run = expireSupersededVersions(trigger);
    // Reported by the race below; one that fails after the deadline has
    // already been logged as "no answer", and the next release retries.
    run.catch(() => {});
    return await Promise.race([run, deadline]);
  } catch (err) {
    console.error("[version-expiry] could not expire old builds; the next release retries:", err);
    return { blocked: [], withdrawn: [] };
  } finally {
    clearTimeout(timer);
  }
}
