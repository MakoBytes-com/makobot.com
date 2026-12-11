import postgres from "postgres";
import { createHash, randomBytes } from "node:crypto";
import { isStrictEmail } from "./email-address";
import { describeAccountChange, type AccountChange } from "./account-notice";
import { ensureSchema, type SchemaStep } from "./schema-ensure";

function daysAgo(days: number): string {
  const d = new Date();
  d.setDate(d.getDate() - days);
  return d.toISOString();
}

let _sql: ReturnType<typeof postgres> | null = null;
/**
 * Thrown by getDb() on a Vercel preview deployment (audit round 2e). Standing
 * rule: previews never touch the database, not even when a DATABASE_URL
 * happens to be set for them. Callers that degrade on a database error (the
 * home page's version, the knowledge text, the page counter) degrade on this
 * too; nothing re-adds credentials.
 */
export class PreviewNoDatabaseError extends Error {
  constructor() {
    super("No database on Vercel preview deployments (VERCEL_ENV=preview): previews never touch the database.");
    this.name = "PreviewNoDatabaseError";
  }
}

export function getDb() {
  if (process.env.VERCEL_ENV === "preview") throw new PreviewNoDatabaseError();
  if (_sql) return _sql;
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error("DATABASE_URL not set");
  // PERF: max=5 parallelizes the 13 queries that /api/admin/stats fires in
  // Promise.all. Pre-fix max=1 forced them to serialize through a single
  // connection — even fast queries summed to multi-second total latency,
  // and a single slow query stalled the whole dashboard. Supabase pooler
  // handles 5 simultaneous connections per Vercel function fine.
  //
  // max_pipeline: 1 — REQUIRED on postgres v4 behind Supabase's transaction
  // pooler (port 6543). v4 pipelines several queries onto one connection when
  // all are busy, and through the pooler those pipelined queries never answer:
  // the admin dashboard's parallel queries hung forever (tested 2026-11-23,
  // postgres 4.1.1; v3.4.9 did not). One query in flight per connection keeps
  // the 5-way parallelism above and removes the hang.
  _sql = postgres(url, { ssl: "require", prepare: false, max: 5, max_pipeline: 1, onnotice: () => {} });
  return _sql;
}

/**
 * A client with ONE connection of its own, outside the shared pool (audit
 * round 3i), for work that must end by an absolute deadline
 * (lib/db-deadline.ts): if the deadline passes in the middle of a
 * transaction, the whole client is destroyed with end({ timeout: 0 }), so a
 * connection in an unknown state is never handed back to the pool. The
 * server rolls back whatever it had not committed. Same settings as getDb().
 */
export function dedicatedDb() {
  if (process.env.VERCEL_ENV === "preview") throw new PreviewNoDatabaseError();
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error("DATABASE_URL not set");
  return postgres(url, { ssl: "require", prepare: false, max: 1, max_pipeline: 1, onnotice: () => {} });
}

type Sql = ReturnType<typeof getDb>;

/**
 * The steps for what schemaGaps() found missing, in the order given (tables
 * before their columns and indexes). Audit round 3n: run-time DDL only runs
 * for a real gap, on a connection of its own with capped lock waits
 * (lib/schema-ensure.ts), never on the shared pool.
 */
function stepsFor(gaps: Set<string>, all: [string, (tx: Sql) => Promise<unknown>][]): SchemaStep[] {
  return all.filter(([key]) => gaps.has(key)).map(([key, run]) => ({ what: key, run }));
}

// ─── SCHEMA SETUP ───
export async function setupDatabase() {
  const sql = getDb();
  await ensureSchema(
    sql,
    "base tables",
    {
      relations: ["users", "license_keys", "downloads", "page_views", "events"],
      columns: [["users", "avatar_type"], ["users", "avatar_data"], ["users", "is_verified"]],
    },
    (gaps) =>
      stepsFor(gaps, [
        ["relation:users", (tx) => tx`
    CREATE TABLE IF NOT EXISTS users (
      id SERIAL PRIMARY KEY,
      google_id VARCHAR(255) UNIQUE NOT NULL,
      email VARCHAR(255) UNIQUE NOT NULL,
      name VARCHAR(255),
      avatar_url TEXT,
      is_admin BOOLEAN DEFAULT FALSE,
      username VARCHAR(50) UNIQUE,
      display_name VARCHAR(100),
      bio TEXT,
      github_username VARCHAR(100),
      created_at TIMESTAMP DEFAULT NOW()
    )
  `],
        ["relation:license_keys", (tx) => tx`
    CREATE TABLE IF NOT EXISTS license_keys (
      id SERIAL PRIMARY KEY,
      user_id INTEGER REFERENCES users(id),
      key VARCHAR(255) UNIQUE NOT NULL,
      tier VARCHAR(50) DEFAULT 'free',
      status VARCHAR(50) DEFAULT 'active',
      activated_at TIMESTAMP,
      created_at TIMESTAMP DEFAULT NOW()
    )
  `],
        ["relation:downloads", (tx) => tx`
    CREATE TABLE IF NOT EXISTS downloads (
      id SERIAL PRIMARY KEY,
      user_id INTEGER REFERENCES users(id),
      version VARCHAR(50),
      ip VARCHAR(45),
      user_agent TEXT,
      country VARCHAR(100),
      created_at TIMESTAMP DEFAULT NOW()
    )
  `],
        ["relation:page_views", (tx) => tx`
    CREATE TABLE IF NOT EXISTS page_views (
      id SERIAL PRIMARY KEY,
      path VARCHAR(500),
      referrer TEXT,
      user_agent TEXT,
      ip VARCHAR(45),
      created_at TIMESTAMP DEFAULT NOW()
    )
  `],
        ["relation:events", (tx) => tx`
    CREATE TABLE IF NOT EXISTS events (
      id SERIAL PRIMARY KEY,
      type VARCHAR(100) NOT NULL,
      data JSONB,
      user_id INTEGER,
      ip VARCHAR(45),
      created_at TIMESTAMP DEFAULT NOW()
    )
  `],
        // Columns added to existing tables over time (not in the original schema).
        ["column:users.avatar_type", (tx) => tx`ALTER TABLE users ADD COLUMN IF NOT EXISTS avatar_type VARCHAR(50)`],
        ["column:users.avatar_data", (tx) => tx`ALTER TABLE users ADD COLUMN IF NOT EXISTS avatar_data BYTEA`],
        ["column:users.is_verified", (tx) => tx`ALTER TABLE users ADD COLUMN IF NOT EXISTS is_verified BOOLEAN DEFAULT FALSE`],
      ]),
  );
  await ensureSupportTicketsTable();
}

// ─── USERS ───
//
// Sign-in identities (audit round 1b, 2026-12-11). users.google_id records
// only the provider id of an account's FIRST sign-in. Every provider an
// account has used is kept in makobot.user_identities (migration
// db/migrations/20261211_user_identities.sql), and sign-in looks there first,
// so a second provider keeps finding the same account even after its email
// changes. The session is bound to the users.id this returns (lib/auth.ts),
// never re-resolved by email.
//
// If that table is missing or unusable for any reason (not migrated yet,
// wrong owner, no permission), the lookups below log it loudly and fall back
// to the users.google_id match, so every account's first sign-in method (the
// two admins' Google subs included) keeps working without it.

// "microsoft" (audit round 2c): Microsoft Entra ID, single-tenant on the
// Mako Logics tenant, so only Mako Logics staff accounts can use it. Its
// stable id is the token's "sub" (per app, never reused).
export type SignInProvider = "google" | "github" | "microsoft";

/**
 * FAIL SAFE (audit round 1c): user_identities is an addition, never a gate.
 * ANY error reading or writing it (missing table 42P01, no permission 42501,
 * RLS, a wrong column, a timeout) is logged loudly and sign-in carries on
 * with the users.google_id match, so a mis-applied migration can never lock
 * an admin out of their original sign-in method.
 */
function identityTableFailed(action: string, err: unknown, then = "Falling back to the users.google_id match."): void {
  const e = err as { code?: string; message?: string };
  const hint =
    e?.code === "42P01"
      ? "the table does not exist yet: apply db/migrations/20261211_user_identities.sql"
      : e?.code === "42501"
        ? "permission denied: the table must be owned by makobot_app (re-run db/migrations/20261211_user_identities.sql, which fixes ownership)"
        : "unexpected error";
  console.error(`[auth] IDENTITY TABLE FAILED while ${action} (${e?.code ?? "no code"}: ${e?.message ?? String(err)}); ${hint}. ${then}`);
}

/**
 * The recorded identity, null when there is none, or "error" when the
 * lookup failed and the answer is NOT known (audit round 2, L1). A missing
 * table (42P01) is a real "none": nothing can be linked without it. Any
 * other failure (a timeout, 42501) must never be read as "never seen", or a
 * method linked as a second one would get a brand-new account of its own.
 */
type IdentityLookup = { userId: number; emailAtLink: string | null } | null | "error";
async function identityRecord(sql: ReturnType<typeof getDb>, provider: SignInProvider, accountId: string): Promise<IdentityLookup> {
  try {
    const [row] = await sql`
      UPDATE user_identities SET last_seen_at = NOW()
       WHERE provider = ${provider} AND provider_account_id = ${accountId}
      RETURNING user_id, email_at_link`;
    return row ? { userId: Number(row.user_id), emailAtLink: row.email_at_link ? String(row.email_at_link) : null } : null;
  } catch (err) {
    const missing = (err as { code?: string })?.code === "42P01";
    identityTableFailed("looking up a sign-in", err, missing ? undefined : "Only the users.google_id match is used; a new account is NOT made until the lookup works again.");
    return missing ? null : "error";
  }
}

async function userIdForIdentity(sql: ReturnType<typeof getDb>, provider: SignInProvider, accountId: string): Promise<number | null> {
  const r = await identityRecord(sql, provider, accountId);
  return r && r !== "error" ? r.userId : null;
}

/**
 * The sign-in could not be resolved right now (the identity lookup failed)
 * and it matched no account's first sign-in method: refused rather than
 * given a new account (audit round 2, L1). lib/auth.ts sends the person back
 * with "try again in a minute".
 */
export class SignInUnavailableError extends Error {
  constructor() {
    super("The sign-in could not be checked right now.");
    this.name = "SignInUnavailableError";
  }
}

/** Thrown inside the new-account transaction when the identity was linked elsewhere meanwhile; rolls the new account back. */
class IdentityTakenMeanwhile extends Error {}

async function linkIdentity(sql: ReturnType<typeof getDb>, provider: SignInProvider, accountId: string, userId: number, email: string | null, emailTrusted: boolean) {
  try {
    // DO NOTHING on a clash: an identity, once linked, is never moved to a
    // different account by a later sign-in.
    await sql`
      INSERT INTO user_identities (provider, provider_account_id, user_id, email_at_link, email_trusted)
      VALUES (${provider}, ${accountId}, ${userId}, ${email}, ${emailTrusted})
      ON CONFLICT (provider, provider_account_id) DO NOTHING`;
  } catch (err) {
    identityTableFailed("recording a sign-in", err);
  }
}

/** The users.google_id form of a provider identity (kept for the first-sign-in column). */
export function legacyOauthId(provider: SignInProvider, accountId: string): string {
  return provider === "google" ? accountId : `${provider}-${accountId}`;
}

/**
 * users.email is NOT NULL UNIQUE, but an email the provider cannot prove
 * (lib/auth.ts emailIsTrusted) must never sit there: it would block, or be
 * mistaken for, the mailbox's real owner (audit round 1f). Such an account
 * gets this placeholder instead; the provider's email is kept on its
 * identity (user_identities.email_at_link, email_trusted = false). The
 * session shows no email for it (lib/auth.ts).
 */
const UNVERIFIED_EMAIL_DOMAIN = "unverified.makobot.invalid";
export function isUnverifiedPlaceholderEmail(email: unknown): boolean {
  return typeof email === "string" && email.toLowerCase().endsWith("@" + UNVERIFIED_EMAIL_DOMAIN);
}
function unverifiedPlaceholderEmail(): string {
  return `unverified-${randomBytes(9).toString("hex")}@${UNVERIFIED_EMAIL_DOMAIN}`;
}

/**
 * Thrown when a sign-in's provider identity is not linked to any account but
 * its email already belongs to one (audit round 1f: accounts are never joined
 * by email, whatever the provider says). lib/auth.ts turns it into a plain
 * message pointing to Sign-in methods, where a signed-in person links it.
 */
export class LinkRefusedError extends Error {
  readonly userId: number;
  constructor(userId: number) {
    super("This sign-in's email belongs to an existing account that this sign-in method is not linked to.");
    this.name = "LinkRefusedError";
    this.userId = userId;
  }
}

/** How a sign-in found its account; "new" when it made one. */
export type LinkedBy = "identity" | "legacy" | "new";

/**
 * The account for this sign-in, created if new. An identity is the
 * provider's stable account id ONLY (Google "sub", GitHub numeric id); the
 * email never picks an account (audit round 1f).
 *
 *   1. a recorded identity (user_identities), whatever the email is now;
 *   2. the account created with this identity (users.google_id, which holds
 *      "github-<id>" for GitHub); it is recorded so step 1 finds it next time;
 *   3. otherwise, if an account already has this email: refused
 *      (LinkRefusedError). A second provider is joined only by its owner,
 *      signed in, through Sign-in methods (lib/account-link.ts);
 *   4. otherwise a NEW account. Its email is the provider's only if
 *      `emailTrusted`; an unproven one is kept on the identity and the
 *      account gets a placeholder (isUnverifiedPlaceholderEmail).
 *
 * Production had no account that only an email could find (read-only check
 * 2026-12-11: 3 users, two with a Google sub, one "community-system"
 * placeholder that is not a person), so no email-only path is kept.
 *
 * `emailTrusted` (lib/auth.ts emailIsTrusted): a Gmail address, a Google
 * Workspace account whose "hd" is the email's domain, or a GitHub address
 * with GitHub's own verified flag.
 */
export async function findOrCreateUser(profile: {
  provider: SignInProvider;
  accountId: string;
  email: string;
  name: string;
  avatar_url: string;
  github_username?: string;
  emailTrusted: boolean;
}): Promise<UserRowLike & { email?: string; is_admin?: boolean; linked_by: LinkedBy }> {
  const sql = getDb();
  // The email may be empty (a GitHub account with no public address): the
  // stable id is what signs in (round 1g). An empty email is never trusted.
  const email = (profile.email || "").trim();
  if (!profile.accountId) throw new Error("A provider account id is required.");
  const emailTrusted = profile.emailTrusted && email !== "";
  const legacyId = legacyOauthId(profile.provider, profile.accountId);

  // Explicit column list throughout — never SELECT * on users. avatar_data
  // is BYTEA and can be tens of KB per row; pulling it into every session
  // check / sign-in / username lookup multiplies roundtrip cost across
  // the whole site.
  const userCols = sql`id, google_id, email, name, avatar_url, is_admin,
    created_at, username, display_name, bio, github_username, is_verified`;

  type FoundUser = UserRowLike & { email?: string; github_username?: string | null };
  const first = async (q: Promise<unknown>) => ((await q) as FoundUser[])[0] ?? null;
  let row: FoundUser | null = null;
  let linkedBy: LinkedBy | null = null;

  const lookup = await identityRecord(sql, profile.provider, profile.accountId);
  const identity = lookup === "error" ? null : lookup;
  if (identity) {
    row = await first(sql`SELECT ${userCols} FROM users WHERE id = ${identity.userId}`);
    if (row) linkedBy = "identity";
  }
  if (!row) {
    row = await first(sql`SELECT ${userCols} FROM users WHERE google_id = ${legacyId}`);
    if (row) linkedBy = "legacy";
  }

  if (row) {
    if (linkedBy === "legacy") await linkIdentity(sql, profile.provider, profile.accountId, row.id, email || null, emailTrusted);
    if (profile.github_username && !row.github_username) {
      await sql`UPDATE users SET github_username = ${profile.github_username} WHERE id = ${row.id}`;
    }
    // The provider now reports a different email. The account takes it only
    // if it is proven (emailTrusted), no other account holds it, and this
    // identity is the one that carries the account's email: the identity the
    // account was made with, one recorded with that same email, or any of the
    // account's identities while the account only has a placeholder. A
    // provider linked on purpose with a different email never swaps the
    // account's email back and forth (round 1e). If another account holds it,
    // both are left as they are and this sign-in stays on its own account (the
    // session is bound to the id, not the email).
    const accountEmail = String(row.email || "").toLowerCase();
    const placeholder = isUnverifiedPlaceholderEmail(accountEmail);
    const carriesEmail = placeholder || linkedBy === "legacy" || (identity?.emailAtLink || "").toLowerCase() === accountEmail;
    if (email && email.toLowerCase() !== accountEmail && carriesEmail) {
      if (!emailTrusted) {
        console.error(`[auth] ${profile.provider} sign-in for user ${row.id} reports an email that is not proven current; the account keeps its ${placeholder ? "placeholder" : "old email"}.`);
      } else {
        const [taken] = await sql`SELECT id FROM users WHERE LOWER(email) = LOWER(${email}) AND id <> ${row.id}`;
        if (!taken) {
          // The account's email and this identity's marker (email_at_link,
          // which says it is the identity that carries the account's email)
          // change together or not at all (audit round 3): a crash between two
          // separate writes left them disagreeing, and every later email
          // change failed the carriesEmail test above for ever. An identity
          // found by its row must still be there and still this account's;
          // otherwise nothing changes. (A legacy match may have no identity
          // row yet, if recording it failed above; it carries the email by
          // being the account's first method.) If user_identities cannot be
          // written at all, the email waits; sign-in itself is never stopped
          // by it (the round 1c fail-safe).
          try {
            await sql.begin(async (tx) => {
              await tx`UPDATE users SET email = ${email} WHERE id = ${row!.id}`;
              const marked = await tx`UPDATE user_identities SET email_at_link = ${email}, email_trusted = TRUE
                        WHERE provider = ${profile.provider} AND provider_account_id = ${profile.accountId} AND user_id = ${row!.id}
                        RETURNING user_id`;
              if (!marked.length && linkedBy === "identity") throw new Error("this sign-in method is no longer linked to the account");
            });
            row.email = email;
          } catch (err) {
            // Nothing changed; the sign-in goes on with the old email, and the next sign-in tries again.
            console.error(`[auth] could not record the new email for user ${row.id}; the account keeps its old one for now:`, err);
          }
        } else {
          console.error(`[auth] ${profile.provider} sign-in for user ${row.id} reports an email that user ${taken.id} already holds; both accounts left unchanged, signed in as user ${row.id}`);
        }
      }
    }
    return { ...(await refreshProfilePicture(sql, row, profile)), linked_by: linkedBy as LinkedBy };
  }

  // The identity table could not be read: this may be a linked method whose
  // account we cannot see right now. Refuse; never make a duplicate (L1).
  if (lookup === "error") {
    console.error(`[auth] REFUSED for now: a ${profile.provider} sign-in could not be checked against linked methods and is no account's first method; asked to try again.`);
    throw new SignInUnavailableError();
  }

  // Not linked to any account. An account that already has this email is
  // never joined by email: its owner links this method from Sign-in methods.
  const [holder] = email ? await sql`SELECT id FROM users WHERE LOWER(email) = LOWER(${email}) ORDER BY id LIMIT 1` : [];
  if (holder) {
    console.error(`[auth] REFUSED: a ${profile.provider} identity not linked to any account has the email of user ${holder.id}; accounts are not joined by email (sign in the usual way, then link it).`);
    throw new LinkRefusedError(Number(holder.id));
  }

  // A new account. Only a proven email becomes the account's email.
  const accountEmail = emailTrusted ? email : unverifiedPlaceholderEmail();
  if (!emailTrusted) console.error(`[auth] new ${profile.provider} account with an email the provider cannot prove; stored on the identity only, the account gets a placeholder.`);

  // Default username from the GitHub login or the email's local part. It is
  // UNIQUE, and two people can share a local part (john@a.com, john@b.com) or
  // a GitHub login can match someone's email prefix: on a clash, add a short
  // random suffix rather than failing the whole sign-in.
  const base = (profile.github_username || email.split("@")[0])
    .toLowerCase().replace(/[^a-z0-9_-]/g, "").slice(0, 30) || "user";
  for (let attempt = 0; attempt < 5; attempt++) {
    const username = attempt === 0 ? base : `${base.slice(0, 23)}-${randomBytes(3).toString("hex")}`;
    const [taken] = await sql`SELECT 1 FROM users WHERE username = ${username}`;
    if (taken) continue;
    try {
      // The account and its identity are made in ONE transaction, the
      // identity with ON CONFLICT DO NOTHING (audit round 2, race): if the
      // same identity was linked to another account a moment ago (or its own
      // first sign-in in another tab won), the new account is rolled back
      // and the sign-in goes to the account that holds the identity. The
      // unique key on (provider, provider_account_id) decides; a link racing
      // this waits on it and then sees "taken".
      const result = (await sql.begin(async (tx) => {
        const rows = await tx`
          INSERT INTO users (google_id, email, name, avatar_url, username, display_name, github_username)
          VALUES (${legacyId}, ${accountEmail}, ${profile.name}, ${profile.avatar_url}, ${username}, ${profile.name}, ${profile.github_username || null})
          RETURNING id, google_id, email, name, avatar_url, is_admin, created_at,
                    username, display_name, bio, github_username, is_verified
        `;
        const [{ present }] = await tx`SELECT to_regclass('user_identities') IS NOT NULL AS present`;
        if (present) {
          const mine = await tx`
            INSERT INTO user_identities (provider, provider_account_id, user_id, email_at_link, email_trusted)
            VALUES (${profile.provider}, ${profile.accountId}, ${Number(rows[0].id)}, ${email || null}, ${emailTrusted})
            ON CONFLICT (provider, provider_account_id) DO NOTHING
            RETURNING user_id`;
          if (!mine.length) throw new IdentityTakenMeanwhile();
        } else {
          identityTableFailed("recording a new account's sign-in", { code: "42P01", message: "user_identities does not exist" }, "The account is made without it.");
        }
        return rows;
      })) as unknown as UserRowLike[];
      return { ...(result[0] as unknown as UserRowLike), linked_by: "new" as LinkedBy };
    } catch (err) {
      if (err instanceof IdentityTakenMeanwhile) {
        const owner = await identityRecord(sql, profile.provider, profile.accountId);
        const [again] = owner && owner !== "error" ? await sql`SELECT ${userCols} FROM users WHERE id = ${owner.userId}` : [];
        if (again) return { ...(again as unknown as UserRowLike), linked_by: "identity" as LinkedBy };
        throw new SignInUnavailableError();
      }
      const e = err as { code?: string; constraint_name?: string };
      // Someone took the same username between the check and the insert: try another.
      if (e.code === "23505" && e.constraint_name === "users_username_key") continue;
      // The same identity's first sign-in raced itself (two tabs): use the row
      // the other request made. Anyone else's account with this email: refused.
      if (e.code === "23505" && (e.constraint_name === "users_email_key" || e.constraint_name === "users_google_id_key")) {
        const [again] = await sql`SELECT ${userCols} FROM users WHERE google_id = ${legacyId}`;
        if (again) {
          await linkIdentity(sql, profile.provider, profile.accountId, Number(again.id), email || null, emailTrusted);
          return { ...(again as unknown as UserRowLike), linked_by: "legacy" as LinkedBy };
        }
        const [other] = email ? await sql`SELECT id FROM users WHERE LOWER(email) = LOWER(${email}) ORDER BY id LIMIT 1` : [];
        if (other) throw new LinkRefusedError(Number(other.id));
      }
      throw err;
    }
  }
  throw new Error("Could not pick a free username for this account.");
}

/**
 * OWNER_EMAILS promotion, bound to stable provider ids (audit rounds 1d-1f).
 *
 * The allowlist names emails, but an email alone is not proof (see
 * findOrCreateUser). So the first time an allowlisted email arrives with an
 * email the provider proves is current (emailTrusted: a Gmail address, a
 * Google Workspace account whose "hd" is the email's domain, or a
 * GitHub-verified address), the provider identity behind it ("google:<sub>",
 * "github:<id>") is recorded in site_settings "owner_bindings". From then on
 * a sign-in is recognised as the owner's by that stable id (round 1f), not by
 * whatever email the provider reports that day, and only for the account the
 * identity is linked to. No identity is ever added later, not even one the
 * owner links in Sign-in methods (audit round 2, M3: a stolen session must
 * not be able to make itself a permanent owner); a different identity with
 * the owner's email is refused. An unproven email
 * NEVER creates the first binding,
 * even on an account that is already an admin (round 1e): such an account
 * keeps its admin flag (nothing here ever removes it), it just is not
 * re-asserted. Refusals are logged. Returns what happened, for the log and
 * the tests.
 */
export type OwnerPromotion = "not-owner-email" | "bound" | "promoted" | "already-admin" | "refused-other-identity" | "refused-untrusted" | "email-mismatch";

type AnySql = ReturnType<typeof getDb>;
type Tx = postgres.TransactionSql<AnySql extends postgres.Sql<infer T> ? T : never>;
type OwnerBindings = Record<string, string[]>;

/**
 * owner_bindings (site_settings) holds, per OWNER_EMAILS address, the
 * identities that count as that owner. Audit round 2b (ChatGPT HIGH): ONLY
 * the identity that first bound the email (promoteOwnerIfBound's proven
 * first sign-in, always the first key) counts, plus any identity an admin
 * bound on purpose with `scripts/promote-admin.mjs <email> --bind
 * <provider>:<id>`, which also records it in "owner_bindings_explicit".
 * Before round 2 a method linked in Sign-in methods was appended here too;
 * any such extra key is ignored on read, logged once, and removed from the
 * stored row (an idempotent reconcile: the trimmed value written again is
 * the same value). (Production check 2026-12-11: no owner_bindings row
 * existed at all, so nothing was inherited.)
 *
 * "owner_bound_once" (audit round 2d, ChatGPT HIGH) is the permanent record
 * of every owner email that has EVER had a binding, kept apart from the
 * active list above. Unlinking an email's last bound identity empties its
 * active list but never this record, so the email does not go back to "never
 * bound": no identity can bind it automatically again, and a new owner
 * identity for it can only come from `promote-admin.mjs --bind`. Every read
 * of owner_bindings also adds any email it finds to this record (bindings
 * made before round 2d), an idempotent write.
 */
const loggedTrimmedOwnerEmails = new Set<string>();

async function readBoundOnce(tx: Tx): Promise<string[]> {
  const [row] = await tx`SELECT value FROM site_settings WHERE key = 'owner_bound_once'`;
  try {
    const v = row ? JSON.parse(String(row.value)) : [];
    if (Array.isArray(v)) return v.filter((e): e is string => typeof e === "string");
  } catch {
    /* unreadable: rebuilt from the active bindings on the next read */
  }
  return [];
}

/** Add emails to owner_bound_once (never removes any). */
async function markBoundOnce(tx: Tx, emails: string[]): Promise<void> {
  if (emails.length === 0) return;
  const once = await readBoundOnce(tx);
  const missing = [...new Set(emails.map((e) => e.trim().toLowerCase()))].filter((e) => e && !once.includes(e));
  if (missing.length === 0) return;
  await tx`INSERT INTO site_settings (key, value, updated_at) VALUES ('owner_bound_once', ${JSON.stringify([...once, ...missing])}, NOW())
           ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = NOW()`;
}

async function readExplicitOwnerKeys(tx: Tx): Promise<OwnerBindings> {
  const [row] = await tx`SELECT value FROM site_settings WHERE key = 'owner_bindings_explicit'`;
  try {
    const v = row ? JSON.parse(String(row.value)) : {};
    if (v && typeof v === "object" && !Array.isArray(v)) return v as OwnerBindings;
  } catch {
    /* unreadable: no explicit extras */
  }
  return {};
}

/** Read owner_bindings inside a transaction that holds the owner-bindings lock (trimmed, see above). */
async function readOwnerBindings(tx: Tx): Promise<OwnerBindings> {
  const [setting] = await tx`SELECT value FROM site_settings WHERE key = 'owner_bindings'`;
  let raw: OwnerBindings = {};
  try {
    const v = setting ? JSON.parse(String(setting.value)) : {};
    if (v && typeof v === "object" && !Array.isArray(v)) raw = v as OwnerBindings;
  } catch {
    /* unreadable: treated as no bindings, rewritten only by a proven sign-in */
  }
  const explicit = await readExplicitOwnerKeys(tx);
  const out: OwnerBindings = {};
  let trimmed = false;
  for (const [email, keys] of Object.entries(raw)) {
    if (!Array.isArray(keys) || keys.length === 0) {
      trimmed = true;
      continue;
    }
    const allowed = Array.isArray(explicit[email]) ? explicit[email] : [];
    const kept = keys.filter((k, i) => typeof k === "string" && (i === 0 || allowed.includes(k)) && keys.indexOf(k) === i);
    if (kept.length !== keys.length) {
      trimmed = true;
      if (!loggedTrimmedOwnerEmails.has(email)) {
        loggedTrimmedOwnerEmails.add(email);
        console.error(`[auth] owner_bindings: ignored ${keys.length - kept.length} identity key(s) for an owner email that were neither its first binding nor bound by promote-admin.mjs --bind; removed from the stored list.`);
      }
    }
    if (kept.length) out[email] = kept;
  }
  if (trimmed && setting) {
    await tx`UPDATE site_settings SET value = ${JSON.stringify(out)}, updated_at = NOW() WHERE key = 'owner_bindings'`;
  }
  await markBoundOnce(tx, Object.keys(out));
  return out;
}

async function saveOwnerBindings(tx: Tx, bindings: OwnerBindings, userId: number) {
  await tx`INSERT INTO site_settings (key, value, updated_at, updated_by) VALUES ('owner_bindings', ${JSON.stringify(bindings)}, NOW(), ${userId})
           ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = NOW(), updated_by = EXCLUDED.updated_by`;
}

export async function promoteOwnerIfBound(a: {
  ownerEmails: string[];
  email: string;
  provider: SignInProvider;
  accountId: string;
  userId: number;
  emailTrusted: boolean;
}): Promise<OwnerPromotion> {
  const providerEmail = (a.email || "").trim().toLowerCase();
  const key = `${a.provider}:${a.accountId}`;
  const sql = getDb();
  await ensureSettingsTable();
  return sql.begin(async (tx) => {
    await tx`SELECT pg_advisory_xact_lock(hashtext('makobot.owner-bindings'))`;
    const [user] = await tx`SELECT id, email, google_id, is_admin FROM users WHERE id = ${a.userId}`;
    if (!user) return "email-mismatch" as const;
    const bindings = await readOwnerBindings(tx);

    // 1. Already bound (round 1f): found by the stable id, whatever email the
    //    provider reports today. The identity must really be this account's.
    const boundTo = Object.keys(bindings).find((e) => Array.isArray(bindings[e]) && bindings[e].includes(key));
    if (boundTo) {
      if (!a.ownerEmails.includes(boundTo)) return "not-owner-email" as const; // taken off the allowlist
      const mine = (await methodsOf(tx, a.userId, String(user.google_id))).some((m) => `${m.provider}:${m.accountId}` === key);
      if (!mine) {
        console.error(`[auth] REFUSED owner promotion: ${key} is bound to an owner but is not linked to user ${a.userId}.`);
        return "refused-other-identity" as const;
      }
      if (user.is_admin) return "already-admin" as const;
      await tx`UPDATE users SET is_admin = TRUE, session_version = session_version + 1 WHERE id = ${a.userId}`;
      console.error(`[auth] owner re-promoted: user ${a.userId} via bound ${key}.`);
      return "promoted" as const;
    }

    // 2. Not bound. Only an allowlisted email can start a binding, and only
    //    once: an owner email that already has bindings takes no new
    //    identities, not even ones linked in Sign-in methods (audit round 2,
    //    M3). A linked method still signs in to the account, with whatever
    //    rights the account has; it just never promotes it.
    if (!a.ownerEmails.includes(providerEmail)) return "not-owner-email" as const;
    if (Array.isArray(bindings[providerEmail]) && bindings[providerEmail].length) {
      console.error(`[auth] no owner promotion: ${key} is not an identity recorded for this owner email (user ${a.userId}); the admin flag is left as it is.`);
      return "refused-other-identity" as const;
    }
    // Bound before, its bound identities since unlinked (round 2d): never
    // re-opened for an automatic binding. promote-admin.mjs --bind only.
    if ((await readBoundOnce(tx)).includes(providerEmail)) {
      console.error(`[auth] no owner promotion: this owner email was bound before and its bound identity was unlinked; ${key} (user ${a.userId}) can only become an owner identity through scripts/promote-admin.mjs --bind. The admin flag is left as it is.`);
      return "refused-other-identity" as const;
    }
    // 3. The FIRST binding needs the provider's proof of the email, and the
    //    account must be the one holding that (proven) email.
    if (!a.emailTrusted) {
      console.error(`[auth] REFUSED owner binding for user ${a.userId}: the first sign-in for this owner email must prove the email (${key}); admin flag left as it is.`);
      return "refused-untrusted" as const;
    }
    if (String(user.email).toLowerCase() !== providerEmail) return "email-mismatch" as const;
    bindings[providerEmail] = [key];
    await saveOwnerBindings(tx, bindings, a.userId);
    await markBoundOnce(tx, [providerEmail]);
    if (user.is_admin) return "bound" as const;
    await tx`UPDATE users SET is_admin = TRUE, session_version = session_version + 1 WHERE id = ${a.userId}`;
    return "promoted" as const;
  }) as Promise<OwnerPromotion>;
}

/** The users.id a provider identity belongs to, or null (also null before the migration, after the legacy check). */
export async function findUserIdForIdentity(provider: SignInProvider, accountId: string): Promise<number | null> {
  const sql = getDb();
  const viaIdentity = await userIdForIdentity(sql, provider, accountId);
  if (viaIdentity != null) return viaIdentity;
  const [row] = await sql`SELECT id FROM users WHERE google_id = ${legacyOauthId(provider, accountId)}`;
  return row ? Number(row.id) : null;
}

/**
 * What a session needs re-checked on every request (round 1g,
 * lib/session-check.ts): the account, its session_version, and whether the
 * identity the session signed in with is still linked to it.
 * Before 20261211_user_identities.sql is applied there is no
 * session_version column; nobody can have bumped it then, so 0 is exact.
 */
/** The session check could not get an answer (as opposed to a "no"). */
export class SessionLookupError extends Error {
  constructor(cause: unknown) {
    super("The sign-in method lookup failed; the session could not be checked.", { cause });
    this.name = "SessionLookupError";
  }
}

export interface SessionAccount {
  id: number;
  email: string;
  isAdmin: boolean;
  sessionVersion: number;
  linked: boolean;
}
export async function getSessionAccount(userId: number, provider: SignInProvider, accountId: string): Promise<SessionAccount | null> {
  const sql = getDb();
  let row: Record<string, unknown> | undefined;
  try {
    [row] = await sql`SELECT id, email, is_admin, google_id, session_version FROM users WHERE id = ${userId}`;
  } catch (err) {
    if ((err as { code?: string }).code !== "42703") throw err;
    console.error("[auth] users.session_version is missing: apply db/migrations/20261211_user_identities.sql. Every session version counts as 0 until then.");
    [row] = await sql`SELECT id, email, is_admin, google_id, 0 AS session_version FROM users WHERE id = ${userId}`;
  }
  if (!row) return null;
  let linked = String(row.google_id) === legacyOauthId(provider, accountId);
  if (!linked) {
    // "Not linked" must come only from a real answer. If the lookup itself
    // fails, throw: lib/auth.ts then grants nothing for this request but keeps
    // the cookie (checkFailed), instead of signing the person out (round 1h).
    let hit: unknown;
    try {
      [hit] = await sql`SELECT 1 AS one FROM user_identities WHERE provider = ${provider} AND provider_account_id = ${accountId} AND user_id = ${userId}`;
    } catch (err) {
      identityTableFailed("checking a session", err, "This request gets no rights; the session is kept until the check can run.");
      throw new SessionLookupError(err);
    }
    linked = Boolean(hit);
  }
  return { id: Number(row.id), email: String(row.email ?? ""), isAdmin: row.is_admin === true, sessionVersion: Number(row.session_version ?? 0), linked };
}

// ─── SIGN-IN METHODS: LINK AND UNLINK (audit round 1e) ───
//
// A signed-in person links another provider on purpose from /get-key
// ("Sign-in methods"), instead of the site guessing from matching emails.
// Pressing "Link Google" makes a one-time intent (createLinkIntent): a random
// token whose SHA-256 is stored in makobot.link_intents with the account id,
// the provider and a 10-minute expiry, and whose raw value goes into an
// HttpOnly cookie sent only to /api/auth/callback. On the way back the token
// is burned (consumeLinkIntent) and, only if it was made for the account the
// browser is still signed in to, the provider identity is attached to that
// account by its stable id, whatever its email (linkIdentityToUser).
// Migration: db/migrations/20261211_link_intents.sql.

export const LINK_INTENT_TOKEN_RX = /^[A-Za-z0-9_-]{43}$/;

function linkTokenHash(token: string): string {
  return createHash("sha256").update(token, "utf8").digest("hex");
}

/** A fresh one-time link token for this account and provider; replaces any earlier one. */
export async function createLinkIntent(userId: number, provider: SignInProvider): Promise<string> {
  const token = randomBytes(32).toString("base64url");
  const sql = getDb();
  await sql.begin(async (tx) => {
    // One live request per account, and no pile-up of old ones.
    await tx`DELETE FROM link_intents WHERE user_id = ${userId} OR expires_at < NOW() - INTERVAL '1 day'`;
    await tx`INSERT INTO link_intents (token_hash, user_id, provider, expires_at)
             VALUES (${linkTokenHash(token)}, ${userId}, ${provider}, NOW() + INTERVAL '10 minutes')`;
  });
  return token;
}

/**
 * Burn a link token. True only if it was unused, unexpired, made for this
 * provider AND for `sessionUserId`. Any presented token is spent, match or
 * not, so it can never be tried twice.
 */
export async function consumeLinkIntent(token: string, provider: SignInProvider, sessionUserId: number): Promise<boolean> {
  if (!LINK_INTENT_TOKEN_RX.test(token)) return false;
  const sql = getDb();
  const [row] = await sql`
    UPDATE link_intents SET used_at = NOW()
     WHERE token_hash = ${linkTokenHash(token)} AND used_at IS NULL
    RETURNING user_id, provider, (expires_at > NOW()) AS live`;
  return Boolean(row && row.live === true && row.provider === provider && Number(row.user_id) === sessionUserId);
}

export interface SignInMethod {
  provider: SignInProvider;
  accountId: string;
  email: string | null;
  linkedAt: string | null;
}

async function methodsOf(q: AnySql | Tx, userId: number, legacyGoogleId: string | null): Promise<SignInMethod[]> {
  const rows = await q`SELECT provider, provider_account_id, email_at_link, created_at FROM user_identities WHERE user_id = ${userId} ORDER BY created_at, provider`;
  const out: SignInMethod[] = rows.map((r) => ({
    provider: r.provider as SignInProvider,
    accountId: String(r.provider_account_id),
    email: r.email_at_link ? String(r.email_at_link) : null,
    linkedAt: r.created_at ? new Date(r.created_at as string).toISOString() : null,
  }));
  // The identity an account was created with, if the backfill never recorded it.
  const legacy = legacyGoogleId ?? "";
  const m = /^github-([0-9]+)$/.exec(legacy) ?? /^microsoft-([0-9A-Za-z_-]{1,255})$/.exec(legacy) ?? (/^[0-9]+$/.test(legacy) ? [legacy, legacy] : null);
  if (m) {
    const provider: SignInProvider = legacy.startsWith("github-") ? "github" : legacy.startsWith("microsoft-") ? "microsoft" : "google";
    if (!out.some((x) => x.provider === provider && x.accountId === m[1])) out.unshift({ provider, accountId: m[1], email: null, linkedAt: null });
  }
  return out;
}

/** The sign-in methods linked to this account (throws if user_identities is unusable). */
export async function listSignInMethods(userId: number): Promise<SignInMethod[]> {
  const sql = getDb();
  const [user] = await sql`SELECT google_id FROM users WHERE id = ${userId}`;
  if (!user) return [];
  return methodsOf(sql, userId, String(user.google_id));
}

export type LinkOutcome = "linked" | "already" | "taken" | "no-account";

/**
 * Attach a provider identity to `userId` (who proved it by being signed in
 * and completing that provider's sign-in with a valid link intent), whatever
 * the provider's email says. An identity that already belongs to ANOTHER
 * account is never moved: "taken".
 *
 * A linked identity NEVER joins owner_bindings (audit round 2, M3): a copied
 * session cookie could otherwise link the attacker's own Google or GitHub to
 * an owner account and be re-promoted to admin on every later sign-in, even
 * after a demotion. The owner identities stay exactly what the first proven
 * owner sign-in (promoteOwnerIfBound) and scripts/promote-admin.mjs set.
 * Linking also needs a sign-in from the last 10 minutes and emails the
 * account (app/api/account/sign-in-methods, lib/account-notice.ts).
 */
export async function linkIdentityToUser(a: {
  userId: number;
  provider: SignInProvider;
  accountId: string;
  email: string | null;
  emailTrusted: boolean;
}): Promise<LinkOutcome> {
  const sql = getDb();
  // The account's notice is saved in the same transaction as the link (round 3l).
  await ensureNotificationOutboxTable();
  return sql.begin(async (tx) => {
    // Same lock as unlink and owner promotion: a link and an unlink of the
    // same account are applied one after the other.
    await tx`SELECT pg_advisory_xact_lock(hashtext('makobot.owner-bindings'))`;
    const [user] = await tx`SELECT id FROM users WHERE id = ${a.userId} FOR UPDATE`;
    if (!user) return "no-account" as const;
    const [legacyOwner] = await tx`SELECT id FROM users WHERE google_id = ${legacyOauthId(a.provider, a.accountId)}`;
    if (legacyOwner && Number(legacyOwner.id) !== a.userId) return "taken" as const;
    const inserted = await tx`
      INSERT INTO user_identities (provider, provider_account_id, user_id, email_at_link, email_trusted)
      VALUES (${a.provider}, ${a.accountId}, ${a.userId}, ${a.email ? a.email.slice(0, 255) : null}, ${a.email ? a.emailTrusted : null})
      ON CONFLICT (provider, provider_account_id) DO NOTHING
      RETURNING user_id`;
    if (!inserted.length) {
      const [owner] = await tx`SELECT user_id FROM user_identities WHERE provider = ${a.provider} AND provider_account_id = ${a.accountId}`;
      return owner && Number(owner.user_id) === a.userId ? ("already" as const) : ("taken" as const);
    }
    if (legacyOwner) return "already" as const; // was the account's first identity, now recorded
    await queueAccountNoticesTx(tx as unknown as ReturnType<typeof getDb>, a.userId, { kind: "linked", provider: a.provider });
    return "linked" as const;
  }) as Promise<LinkOutcome>;
}

export type UnlinkOutcome = "unlinked" | "last" | "not-found";

/**
 * Remove one sign-in method from `userId`, only while at least one other
 * remains. Also drops it from owner_bindings (the email stays in
 * owner_bound_once, so it is never open to an automatic binding again). If it was the identity the
 * account was created with, users.google_id is given a placeholder so the
 * old fallback lookup cannot find it either.
 */
export async function unlinkIdentity(userId: number, provider: SignInProvider, accountId: string): Promise<UnlinkOutcome> {
  const sql = getDb();
  await ensureSettingsTable();
  // The account's notice is saved in the same transaction as the unlink (round 3l).
  await ensureNotificationOutboxTable();
  const key = `${provider}:${accountId}`;
  return sql.begin(async (tx) => {
    await tx`SELECT pg_advisory_xact_lock(hashtext('makobot.owner-bindings'))`;
    const [user] = await tx`SELECT id, email, google_id FROM users WHERE id = ${userId} FOR UPDATE`;
    if (!user) return "not-found" as const;
    const methods = await methodsOf(tx, userId, String(user.google_id));
    if (!methods.some((m) => m.provider === provider && m.accountId === accountId)) return "not-found" as const;
    if (methods.length < 2) return "last" as const;
    await tx`DELETE FROM user_identities WHERE provider = ${provider} AND provider_account_id = ${accountId} AND user_id = ${userId}`;
    // Every existing session of the account ends, including any opened with
    // the removed method (round 1g); the person signs in again.
    await tx`UPDATE users SET session_version = session_version + 1 WHERE id = ${userId}`;
    if (String(user.google_id) === legacyOauthId(provider, accountId)) {
      await tx`UPDATE users SET google_id = ${`unlinked-${userId}-${randomBytes(6).toString("hex")}`} WHERE id = ${userId}`;
    }
    // Out of every owner binding it appears in (normally just this account's email).
    const bindings = await readOwnerBindings(tx);
    let changed = false;
    for (const [ownerEmail, keys] of Object.entries(bindings)) {
      if (!Array.isArray(keys) || !keys.includes(key)) continue;
      const rest = keys.filter((k) => k !== key);
      if (rest.length) bindings[ownerEmail] = rest;
      else delete bindings[ownerEmail];
      changed = true;
    }
    if (changed) await saveOwnerBindings(tx, bindings, userId);
    await queueAccountNoticesTx(tx as unknown as ReturnType<typeof getDb>, userId, { kind: "unlinked", provider });
    console.log(`[auth] UNLINKED ${key} from user ${userId}.`);
    return "unlinked" as const;
  }) as Promise<UnlinkOutcome>;
}

// The picture link was stored once, at the very first sign-in, and never
// touched again. Google rotates profile-photo URLs, so the stored one went
// dead and the admin list showed a broken image for the owner (2026-09-06).
// Every sign-in now carries the provider's current link; take it whenever it
// differs. An empty link is ignored so a provider hiccup never wipes a photo.
type UserRowLike = { id: number; avatar_url?: string | null; name?: string | null; [column: string]: unknown };

async function refreshProfilePicture<T extends UserRowLike>(
  sql: ReturnType<typeof getDb>,
  row: T,
  profile: { avatar_url?: string | null; name?: string | null },
): Promise<T> {
  const fresh = (profile.avatar_url || "").trim();
  const name = (profile.name || "").trim();
  const wantAvatar = fresh && fresh !== (row.avatar_url || "");
  const wantName = name && !row.name;
  if (!wantAvatar && !wantName) return row;
  await sql`UPDATE users SET
    avatar_url = ${wantAvatar ? fresh : (row.avatar_url ?? null)},
    name = ${wantName ? name : (row.name ?? null)}
    WHERE id = ${row.id}`;
  return { ...row, avatar_url: wantAvatar ? fresh : row.avatar_url, name: wantName ? name : row.name };
}

export async function getUserByEmail(email: string) {
  // PERF: explicit columns only — this query runs on EVERY page load via
  // NextAuth's session callback. SELECT * was pulling avatar_data (~50KB
  // BYTEA) over the wire on every request to every page on the site.
  //
  // Build 102: LOWER() comparison on both sides. Google sometimes sends
  // mixed-case emails (e.g. "First.Last@example.com") in profile.email
  // even though the same account's stored row is lowercase. Without this
  // case-insensitive match, the session callback silently misses the user
  // and returns is_admin = undefined, locking the owner out of /admin.
  const sql = getDb();
  const rows = await sql`
    SELECT id, google_id, email, name, avatar_url, is_admin, created_at,
           username, display_name, bio, github_username, is_verified
    FROM users WHERE LOWER(email) = LOWER(${email})
  `;
  return rows[0] || null;
}

export async function getUserById(id: number) {
  const sql = getDb();
  const rows = await sql`
    SELECT id, google_id, email, name, avatar_url, is_admin, created_at,
           username, display_name, bio, github_username, is_verified
    FROM users WHERE id = ${id}
  `;
  return rows[0] || null;
}

export async function getAllUsers(limit = 100, offset = 0) {
  // Explicit column list — avoids dragging avatar_data (BYTEA, can be tens
  // of KB per row for users with uploaded avatars) into every admin-list
  // response. NextResponse JSON-serializes a Buffer as {type, data:[...]}
  // which is ~3× the byte size of the original buffer; on /admin/users
  // with multiple avatared users this dominated response time.
  // avatar_url renders the picture. avatar_data held uploads for the Skills
  // Exchange, removed 2026-08-24, and nothing reads it any more.
  const sql = getDb();
  return sql`
    SELECT
      u.id, u.google_id, u.email, u.name, u.avatar_url, u.is_admin,
      u.created_at, u.username, u.display_name, u.github_username,
      u.is_verified,
      (SELECT COUNT(*) FROM license_keys WHERE user_id = u.id) as key_count,
      (SELECT COUNT(*) FROM downloads WHERE user_id = u.id) as download_count
    FROM users u
    ORDER BY u.created_at DESC
    LIMIT ${limit} OFFSET ${offset}
  `;
}

/**
 * One account for Admin > Users, same columns as getAllUsers, however old
 * (audit round 3n: a link from Admin > Support to "user N" must find it even
 * when it is not among the newest the list loads). Null when there is none.
 */
export async function getUserForAdmin(id: number) {
  const sql = getDb();
  const rows = await sql`
    SELECT
      u.id, u.google_id, u.email, u.name, u.avatar_url, u.is_admin,
      u.created_at, u.username, u.display_name, u.github_username,
      u.is_verified,
      (SELECT COUNT(*) FROM license_keys WHERE user_id = u.id) as key_count,
      (SELECT COUNT(*) FROM downloads WHERE user_id = u.id) as download_count
    FROM users u
    WHERE u.id = ${id}
  `;
  return rows[0] ?? null;
}

export async function getUserCount() {
  const sql = getDb();
  const rows = await sql`SELECT COUNT(*) as count FROM users`;
  return parseInt(rows[0].count as string);
}

export type PromoteResult = "ok" | "missing" | "not-admin";

/**
 * Promote a user. Runs behind the same advisory lock as demoteAdmin and
 * deleteUser, and re-checks that the person doing it is still an admin
 * (audit round 2: a promotion racing a delete or a demotion is applied
 * strictly before or after it, never in between).
 */
export async function setUserAdmin(userId: number, isAdmin: true, actorId: number, notice?: NoticeInput): Promise<PromoteResult> {
  const sql = getDb();
  // The owner's notice (round 3j) and the account's own (round 3l) are saved in the same transaction as the change.
  await ensureNotificationOutboxTable();
  return sql.begin(async (tx) => {
    await tx`SELECT pg_advisory_xact_lock(hashtext('makobot.admin-membership'))`;
    const [actor] = await tx`SELECT is_admin FROM users WHERE id = ${actorId}`;
    if (!actor?.is_admin) return "not-admin" as const;
    // Any change to admin rights signs out the account's existing sessions (round 1g).
    const rows = await tx`UPDATE users SET is_admin = ${isAdmin}, session_version = session_version + 1 WHERE id = ${userId} RETURNING id`;
    if (rows.length && notice) await insertNoticeTx(tx as unknown as ReturnType<typeof getDb>, notice);
    // The owner hears of it from the admin-action notice when there is one (it names who did it).
    if (rows.length) await queueAccountNoticesTx(tx as unknown as ReturnType<typeof getDb>, userId, { kind: "admin-granted" }, { ownerCopy: !notice });
    return rows.length > 0 ? ("ok" as const) : ("missing" as const);
  }) as Promise<PromoteResult>;
}

/**
 * "Sign out everywhere" (audit round 2, M3): every session of the account,
 * on every device, fails its next re-check (lib/session-check.ts), because
 * the version it carries is no longer the account's. Returns false when no
 * such account exists.
 */
export async function bumpSessionVersion(userId: number): Promise<boolean> {
  // The account's notice is saved in the same transaction as the sign-out (round 3l).
  await ensureNotificationOutboxTable();
  return getDb().begin(async (tx) => {
    const rows = await tx`UPDATE users SET session_version = session_version + 1 WHERE id = ${userId} RETURNING id`;
    if (!rows.length) return false;
    await queueAccountNoticesTx(tx as unknown as ReturnType<typeof getDb>, userId, { kind: "signed-out-everywhere" });
    return true;
  }) as Promise<boolean>;
}

export type DemoteResult = "ok" | "self" | "missing" | "last-admin" | "not-admin";

/**
 * Remove admin rights, never from the caller and never from the last admin.
 * The count and the update run in one transaction behind a transaction-level
 * advisory lock, so two admins demoting each other at the same moment are
 * handled one after the other: the second sees one admin left and is refused
 * (audit round 1b). The lock is released at COMMIT, so it is safe behind
 * Supabase's transaction pooler.
 */
export async function demoteAdmin(targetId: number, actorId: number, notice?: NoticeInput): Promise<DemoteResult> {
  if (targetId === actorId) return "self";
  const sql = getDb();
  // The owner's notice (round 3j) and the account's own (round 3l) are saved in the same transaction as the change, and only when rights were removed.
  await ensureNotificationOutboxTable();
  return sql.begin(async (tx) => {
    await tx`SELECT pg_advisory_xact_lock(hashtext('makobot.admin-membership'))`;
    // Re-checked under the lock: an admin demoted a moment ago by someone
    // else cannot go on to demote anyone.
    const [actor] = await tx`SELECT is_admin FROM users WHERE id = ${actorId}`;
    if (!actor?.is_admin) return "not-admin" as const;
    const [target] = await tx`SELECT id, is_admin FROM users WHERE id = ${targetId}`;
    if (!target) return "missing" as const;
    if (!target.is_admin) return "ok" as const;
    const [{ n }] = await tx`SELECT COUNT(*)::int AS n FROM users WHERE is_admin = TRUE`;
    if (Number(n) <= 1) return "last-admin" as const;
    // The demoted admin's existing sessions end now, not at their next sign-in (round 1g).
    await tx`UPDATE users SET is_admin = FALSE, session_version = session_version + 1 WHERE id = ${targetId}`;
    if (notice) await insertNoticeTx(tx as unknown as ReturnType<typeof getDb>, notice);
    await queueAccountNoticesTx(tx as unknown as ReturnType<typeof getDb>, targetId, { kind: "admin-removed" }, { ownerCopy: !notice });
    return "ok" as const;
  }) as Promise<DemoteResult>;
}

/**
 * Delete a user and everything that hangs off them.
 *
 * NOTHING in this schema cascades from users(id) — every reference is a plain
 * `REFERENCES users(id)`, so a bare `DELETE FROM users` throws a foreign-key
 * violation the moment the person has a single license key, download, comment
 * or listing. Child rows have to go first, in dependency order, inside one
 * transaction so a failure half-way cannot leave a half-deleted account.
 *
 * Two deliberate choices:
 *  - license_keys are DELETED, not orphaned. /api/validate-key looks the key up
 *    in license_keys alone; leaving the row behind with a NULL user_id would
 *    leave a deleted person with a working licence.
 *  - downloads and events are DETACHED (user_id -> NULL), not deleted. Both are
 *    analytics history; nulling keeps the totals honest while removing the link
 *    to the person. Their IP address and browser are cleared too, which
 *    identify a person as surely as the link does. All nullable, so safe.
 *  - support tickets are DELETED (by user and by email), and app update checks
 *    lose the licence key, IP and browser — the privacy page promises both.
 */
export type DeleteUserResult =
  | { ok: true; email: string; keysRevoked: number; downloadsDetached: number }
  | { ok: false; reason: "missing" | "admin" | "not-admin" | "self" };

export async function deleteUser(userId: number, actorId: number, notice?: (keysRevoked: number) => NoticeInput): Promise<DeleteUserResult> {
  if (userId === actorId) return { ok: false, reason: "self" };
  const sql = getDb();
  // The admin's notice is saved in the same transaction as the delete (audit round 3j).
  if (notice) await ensureNotificationOutboxTable();

  return sql.begin(async (tx) => {
    // Admins are never deleted (demote first). Checked HERE, under the lock
    // setUserAdmin and demoteAdmin take and with the row locked, not before
    // the transaction (ChatGPT round 2, M3): a promotion that lands a moment
    // earlier is seen, one that comes later waits and then finds no user.
    await tx`SELECT pg_advisory_xact_lock(hashtext('makobot.admin-membership'))`;
    const [actor] = await tx`SELECT is_admin FROM users WHERE id = ${actorId}`;
    if (!actor?.is_admin) return { ok: false as const, reason: "not-admin" as const };
    const [target] = await tx`SELECT id, email, is_admin FROM users WHERE id = ${userId} FOR UPDATE`;
    if (!target) return { ok: false as const, reason: "missing" as const };
    if (target.is_admin) return { ok: false as const, reason: "admin" as const };

    const before = await tx`
      SELECT
        (SELECT COUNT(*)::int FROM license_keys WHERE user_id = ${userId}) AS keys,
        (SELECT COUNT(*)::int FROM downloads    WHERE user_id = ${userId}) AS downloads
    `;

    // The Skills Exchange was removed on 2026-08-24 and its tables are no
    // longer created by setupDatabase(). They may still EXIST on an older
    // database (production keeps them until they are explicitly dropped), and
    // while they do, their NOT NULL user_id foreign keys still block a delete.
    // So: clean them only if they are actually there. to_regclass returns NULL
    // for a missing relation instead of raising, which a bare DELETE would.
    // Unqualified on purpose: the site's database login points search_path at
    // its own folder (schema "makobot" in the shared Mako Logics project).
    const [{ present }] = await tx`
      SELECT to_regclass('exchange_listings') IS NOT NULL AS present
    `;

    if (present) {
      // Rows this user owns on OTHER people's listings. These carry NOT NULL
      // user_id, so they must go explicitly — the listing-level cascade below
      // only reaches rows attached to listings that HE owns.
      await tx`DELETE FROM exchange_comments        WHERE user_id = ${userId}`;
      await tx`DELETE FROM exchange_reviews         WHERE user_id = ${userId}`;
      await tx`DELETE FROM exchange_request_upvotes WHERE user_id = ${userId}`;
      await tx`DELETE FROM exchange_requests        WHERE user_id = ${userId}`;
      await tx`DELETE FROM exchange_follows         WHERE follower_id = ${userId} OR followed_id = ${userId}`;
      await tx`DELETE FROM exchange_collections     WHERE user_id = ${userId}`;
      await tx`DELETE FROM exchange_stacks          WHERE user_id = ${userId}`;
      // Listings last: ON DELETE CASCADE on listing_id sweeps up versions,
      // collection/stack items, downloads, and any reviews or comments other
      // people left on them.
      await tx`DELETE FROM exchange_listings        WHERE user_id = ${userId}`;
    }

    // The privacy page promises a deleted account takes its support tickets
    // with it. Tickets carry the email (user_id only SETs NULL on delete), so
    // they are removed by both. Guarded like the tables above, in case an
    // older database has never created them.
    const [{ tickets }] = await tx`SELECT to_regclass('support_tickets') IS NOT NULL AS tickets`;
    if (tickets) {
      await tx`
        DELETE FROM support_tickets
        WHERE user_id = ${userId}
           OR lower(email) = (SELECT lower(email) FROM users WHERE id = ${userId})
      `;
    }
    // App update checks carry the licence key, IP and browser; the key goes
    // below, and nothing should still tie those rows to this person.
    // Rows written since 2026-12-10 hold a fingerprint of the key, older ones
    // the key itself (until migration 20261210_scrub_keys_and_emails runs).
    const [{ updates }] = await tx`SELECT to_regclass('update_events') IS NOT NULL AS updates`;
    if (updates) {
      const keys = (await tx`SELECT key FROM license_keys WHERE user_id = ${userId}`).map((r) => String(r.key));
      const prints = keys.map(licenseKeyFingerprint);
      if (keys.length) {
        await tx`
          UPDATE update_events SET license_key = NULL, ip = NULL, user_agent = NULL
          WHERE license_key = ANY(${keys}::text[]) OR license_key = ANY(${prints}::text[])
        `;
      }
    }

    // Keep the analytics, drop the identity — the IP address and browser too,
    // which identify a person as surely as the account link does, and any
    // email address an event carried (download events did until 2026-12-10).
    await tx`UPDATE downloads SET user_id = NULL, ip = NULL, user_agent = NULL WHERE user_id = ${userId}`;
    await tx`
      UPDATE events SET user_id = NULL, ip = NULL,
        data = CASE WHEN jsonb_typeof(data) = 'object' THEN data - 'email' ELSE data END
      WHERE user_id = ${userId}
         OR (jsonb_typeof(data) = 'object' AND lower(data->>'email') = (SELECT lower(email) FROM users WHERE id = ${userId}))
    `;

    // The account's own copies of account-change emails hold its address
    // (round 3l): they go with it. The owner's copies name only "user N".
    const [{ outbox }] = await tx`SELECT to_regclass('notification_outbox') IS NOT NULL AS outbox`;
    if (outbox) {
      await tx`DELETE FROM notification_outbox WHERE kind = 'account_change' AND recipient IS NOT NULL AND details->>'userId' = ${String(userId)}`;
    }

    // Revoke the licence, then remove the person.
    await tx`DELETE FROM license_keys WHERE user_id = ${userId}`;
    await tx`DELETE FROM users        WHERE id = ${userId}`;
    if (notice) await insertNoticeTx(tx as unknown as ReturnType<typeof getDb>, notice(before[0].keys as number));

    return {
      ok: true as const,
      email: String(target.email),
      keysRevoked: before[0].keys as number,
      downloadsDetached: before[0].downloads as number,
    };
  }) as Promise<DeleteUserResult>;
}

/**
 * Run a table's CREATE ... IF NOT EXISTS once per server instance, not on
 * every request (audit round 2, L10): the DDL is cheap but still takes a
 * catalog lock and a round trip each time, and some of these sat on paths
 * every installed copy hits every 15 minutes. A failure is not remembered,
 * so the next call tries again.
 */
function oncePerInstance(make: () => Promise<void>): () => Promise<void> {
  let done: Promise<void> | null = null;
  return () => {
    if (!done) {
      done = make().catch((err) => {
        done = null;
        throw err;
      });
    }
    return done;
  };
}

// ─── SITE SETTINGS ───
// Small key/value store for runtime switches that must change WITHOUT a
// redeploy. An env var cannot do this job: Vercel only picks up a changed env
// var on the next deployment, so flipping downloads off would take minutes and
// a build. This is read per-request straight from Postgres.

export const ensureSettingsTable = oncePerInstance(async () => {
  await ensureSchema(getDb(), "site_settings", { relations: ["site_settings"] }, (gaps) =>
    stepsFor(gaps, [
      ["relation:site_settings", (tx) => tx`
    CREATE TABLE IF NOT EXISTS site_settings (
      key VARCHAR(100) PRIMARY KEY,
      value TEXT NOT NULL,
      updated_at TIMESTAMP DEFAULT NOW(),
      updated_by INTEGER
    )
  `],
    ]),
  );
});

export async function getSetting(key: string): Promise<string | null> {
  const sql = getDb();
  await ensureSettingsTable();
  const rows = await sql`SELECT value FROM site_settings WHERE key = ${key} LIMIT 1`;
  return (rows[0]?.value as string) ?? null;
}

/** Several settings in one query; a key that is not set is absent from the result. */
export async function getSettings(keys: string[]): Promise<Record<string, string>> {
  const sql = getDb();
  await ensureSettingsTable();
  const rows = await sql`SELECT key, value FROM site_settings WHERE key = ANY(${keys}::text[])`;
  return Object.fromEntries(rows.map((r) => [String(r.key), String(r.value)]));
}

export async function setSetting(key: string, value: string, userId?: number | null) {
  const sql = getDb();
  await ensureSettingsTable();
  await sql`
    INSERT INTO site_settings (key, value, updated_at, updated_by)
    VALUES (${key}, ${value}, NOW(), ${userId ?? null})
    ON CONFLICT (key) DO UPDATE
      SET value = EXCLUDED.value, updated_at = NOW(), updated_by = EXCLUDED.updated_by
  `;
}

// ─── RELEASE WAITLIST ───
// MakoBot was taken offline on 2026-11-01 (Store listing pulled, downloads
// stopped; see lib/offline.ts). Visitors leave an email here to hear about the
// next release. Unqualified like every table here: the site's login keeps
// search_path on schema "makobot" in the Mako Logics project.

export const ensureWaitlistTable = oncePerInstance(async () => {
  await ensureSchema(getDb(), "release_waitlist", { relations: ["release_waitlist"] }, (gaps) =>
    stepsFor(gaps, [
      ["relation:release_waitlist", (tx) => tx`
    CREATE TABLE IF NOT EXISTS release_waitlist (
      id SERIAL PRIMARY KEY,
      email VARCHAR(255) UNIQUE NOT NULL,
      source VARCHAR(40),
      ip_prefix VARCHAR(64),
      created_at TIMESTAMP DEFAULT NOW()
    )
  `],
    ]),
  );
});

/** Adds an email to the waitlist. Returns false when it was already on it. */
export async function joinWaitlist(email: string, source: string | null, ipPrefixValue: string | null): Promise<boolean> {
  const sql = getDb();
  await ensureWaitlistTable();
  const rows = await sql`
    INSERT INTO release_waitlist (email, source, ip_prefix)
    VALUES (${email}, ${source}, ${ipPrefixValue})
    ON CONFLICT (email) DO NOTHING
    RETURNING id
  `;
  return rows.length > 0;
}

export async function listWaitlist() {
  const sql = getDb();
  await ensureWaitlistTable();
  return sql`SELECT id, email, source, created_at FROM release_waitlist ORDER BY created_at DESC LIMIT 2000`;
}

/** Downloads are ON unless the switch has been explicitly set to "off". */
export async function downloadsEnabled(): Promise<boolean> {
  try {
    return (await getSetting("downloads_enabled")) !== "off";
  } catch {
    // Never let a settings-table problem be the thing that blocks downloads.
    return true;
  }
}

export async function updateUserProfile(userId: number, data: {
  username?: string;
  display_name?: string;
  bio?: string;
  avatar_url?: string;
}) {
  const sql = getDb();
  if (data.username !== undefined) {
    // Check uniqueness
    const existing = await sql`SELECT id FROM users WHERE username = ${data.username} AND id != ${userId}`;
    if (existing.length > 0) return { error: "Username is already taken" };
    await sql`UPDATE users SET username = ${data.username} WHERE id = ${userId}`;
  }
  if (data.display_name !== undefined) await sql`UPDATE users SET display_name = ${data.display_name} WHERE id = ${userId}`;
  if (data.bio !== undefined) await sql`UPDATE users SET bio = ${data.bio} WHERE id = ${userId}`;
  if (data.avatar_url !== undefined) await sql`UPDATE users SET avatar_url = ${data.avatar_url} WHERE id = ${userId}`;
  const updated = await sql`
    SELECT id, google_id, email, name, avatar_url, is_admin, created_at,
           username, display_name, bio, github_username, is_verified
    FROM users WHERE id = ${userId}
  `;
  return { user: updated[0] };
}

export async function getUserByUsername(username: string) {
  const sql = getDb();
  const rows = await sql`
    SELECT id, google_id, email, name, avatar_url, is_admin, created_at,
           username, display_name, bio, github_username, is_verified
    FROM users WHERE username = ${username}
  `;
  return rows[0] || null;
}

// ─── LICENSE KEYS ───
export async function createLicenseKey(userId: number, key: string, tier = "free") {
  const sql = getDb();
  const result = await sql`
    INSERT INTO license_keys (user_id, key, tier)
    VALUES (${userId}, ${key}, ${tier})
    RETURNING *
  `;
  return result[0];
}

/**
 * The account's key, made once (audit round 3, Claude L5). Check and insert
 * run in one transaction under a per-account advisory lock, so two requests
 * at once (a double click) give the same key instead of two. `created` says
 * whether this call made it.
 */
export async function getOrCreateLicenseKey(userId: number, makeKey: () => string, tier = "free") {
  const sql = getDb();
  return sql.begin(async (tx) => {
    await tx`SELECT pg_advisory_xact_lock(hashtext('makobot.license-key'), ${userId})`;
    const [existing] = await tx`SELECT * FROM license_keys WHERE user_id = ${userId} ORDER BY created_at DESC LIMIT 1`;
    if (existing) return { record: existing, created: false };
    const [record] = await tx`INSERT INTO license_keys (user_id, key, tier) VALUES (${userId}, ${makeKey()}, ${tier}) RETURNING *`;
    return { record, created: true };
  });
}

export async function getKeyByUserId(userId: number) {
  const sql = getDb();
  const rows = await sql`
    SELECT * FROM license_keys WHERE user_id = ${userId} ORDER BY created_at DESC LIMIT 1
  `;
  return rows[0] || null;
}

export async function getKeyByString(key: string) {
  const sql = getDb();
  const rows = await sql`
    SELECT id, user_id, key, tier, status FROM license_keys WHERE key = ${key} LIMIT 1
  `;
  return rows[0] || null;
}

export async function getAllKeys(limit = 100, offset = 0) {
  const sql = getDb();
  // ue = the newest auto-update ping for this key (POST /api/update-installed,
  // sent by MakoBot Build 103+). Its to_version is what the user is actually
  // running now — downloads only record website installer pulls, which go
  // stale the moment the app self-updates from GitHub.
  return sql`
    SELECT
      lk.*,
      u.email,
      u.name,
      ld.version AS last_download_version,
      ld.created_at AS last_download_at,
      ue.to_version AS running_version,
      ue.created_at AS running_version_at,
      (SELECT COUNT(*) FROM downloads WHERE user_id = lk.user_id) AS download_count
    FROM license_keys lk
    JOIN users u ON lk.user_id = u.id
    LEFT JOIN LATERAL (
      SELECT version, created_at
      FROM downloads
      WHERE user_id = lk.user_id
      ORDER BY created_at DESC
      LIMIT 1
    ) ld ON TRUE
    LEFT JOIN LATERAL (
      SELECT to_version, created_at
      FROM update_events
      WHERE (license_key = lk.key
             OR license_key = 'h:' || left(encode(sha256(convert_to('mako-key:' || lk.key, 'UTF8')), 'hex'), 40))
        AND to_version IS NOT NULL
      ORDER BY created_at DESC
      LIMIT 1
    ) ue ON TRUE
    ORDER BY lk.created_at DESC
    LIMIT ${limit} OFFSET ${offset}
  `;
}

export async function getDownloadsByKey(keyId: number) {
  const sql = getDb();
  return sql`
    SELECT d.id, d.version, d.ip, d.user_agent, d.created_at
    FROM downloads d
    JOIN license_keys lk ON lk.user_id = d.user_id
    WHERE lk.id = ${keyId}
    ORDER BY d.created_at DESC
  `;
}

export async function getKeyCount() {
  const sql = getDb();
  const rows = await sql`SELECT COUNT(*) as count FROM license_keys`;
  return parseInt(rows[0].count as string);
}

export async function getActiveKeyCount() {
  const sql = getDb();
  const rows = await sql`SELECT COUNT(*) as count FROM license_keys WHERE status = 'active'`;
  return parseInt(rows[0].count as string);
}

/** Returns false when no such key exists. */
export async function updateKeyStatus(keyId: number, status: string, notice?: NoticeInput): Promise<boolean> {
  if (notice) {
    // With the admin's notice in the same transaction (audit round 3j): both saved, or neither.
    await ensureNotificationOutboxTable();
    return getDb().begin(async (tx) => {
      const t = tx as unknown as ReturnType<typeof getDb>;
      const done = (await t`UPDATE license_keys SET status = ${status} WHERE id = ${keyId} RETURNING id`).length > 0;
      if (done) await insertNoticeTx(t, notice);
      return done;
    }) as Promise<boolean>;
  }
  const sql = getDb();
  return (await sql`UPDATE license_keys SET status = ${status} WHERE id = ${keyId} RETURNING id`).length > 0;
}

/** Returns false when no such key exists. */
export async function updateKeyTier(keyId: number, tier: string): Promise<boolean> {
  const sql = getDb();
  return (await sql`UPDATE license_keys SET tier = ${tier} WHERE id = ${keyId} RETURNING id`).length > 0;
}

// ─── DOWNLOADS ───
export async function trackDownload(userId: number, ip: string, userAgent: string, version = "2.0.0") {
  const sql = getDb();
  await sql`
    INSERT INTO downloads (user_id, version, ip, user_agent)
    VALUES (${userId}, ${version}, ${ip}, ${userAgent})
  `;
}

export async function getDownloadCount() {
  const sql = getDb();
  const rows = await sql`SELECT COUNT(*) as count FROM downloads`;
  return parseInt(rows[0].count as string);
}

// Distinct people who have downloaded at least once — the correct numerator
// for a signup→download conversion rate. getDownloadCount() counts EVENTS
// (re-downloads included), which once produced a 766.7% "conversion rate".
export async function getUniqueDownloaders() {
  const sql = getDb();
  const rows = await sql`SELECT COUNT(DISTINCT user_id) as count FROM downloads`;
  return parseInt(rows[0].count as string);
}

export async function getRecentDownloads(limit = 50) {
  const sql = getDb();
  return sql`
    SELECT d.*, u.email, u.name
    FROM downloads d
    JOIN users u ON d.user_id = u.id
    ORDER BY d.created_at DESC
    LIMIT ${limit}
  `;
}

export async function getDownloadsPerDay(days = 30) {
  const sql = getDb();
  return sql`
    SELECT DATE(created_at) as date, COUNT(*) as count
    FROM downloads
    WHERE created_at > ${daysAgo(days)}
    GROUP BY DATE(created_at)
    ORDER BY date ASC
  `;
}

// ─── PAGE VIEWS ───

// Human-traffic filter. The page-view beacon (/api/analytics) is an
// unauthenticated public POST, so page_views collects non-human rows. Two
// proven polluters (July 2026 forensics): MakoPulse's BrowserCheck uptime
// monitor loading "/" every ~3 minutes (90% of all rows that month), and a
// referrer-spam spray — 1,229 IPs each hitting "/" once with the identical
// frozen Linux-Chrome UA and a fake google.com referrer. Tool/monitor UAs are
// also skipped at write time in app/api/analytics; the spray looks human
// per-row, so its rows stay in the table and are excluded at read time by
// signature (frozen Linux-Chrome UA AND google referrer). Known collateral:
// a real Linux desktop Chrome visitor arriving from Google search is not
// counted; direct/bookmark Linux visits still are.
export const BOT_UA_RX =
  "(bot|crawl|spider|slurp|makopulse|monitor|uptime|probe|scan|headless|python|curl|wget|httpx|go-http|node-fetch|axios|scrapy|phantomjs|selenium|playwright|puppeteer|dataprovider|facebookexternalhit|zgrab|censys|nuclei|okhttp|libwww|mozilla/5\\.0\\()";
const SPRAY_UA_RX =
  "^Mozilla/5\\.0 \\(X11; Linux x86_64\\) AppleWebKit/537\\.36 \\(KHTML, like Gecko\\) Chrome/[0-9.]+ Safari/537\\.36$";
const SPRAY_REF_RX = "^https?://(www\\.)?google\\.";

export async function trackPageView(path: string, referrer: string | null, userAgent: string, ip: string) {
  const sql = getDb();
  await sql`
    INSERT INTO page_views (path, referrer, user_agent, ip)
    VALUES (${path}, ${referrer}, ${userAgent}, ${ip})
  `;
}

export async function getPageViewCount(days = 30) {
  const sql = getDb();
  const rows = await sql`
    SELECT COUNT(*) as count FROM page_views
    WHERE created_at > ${daysAgo(days)}
    AND user_agent !~* ${BOT_UA_RX}
    AND NOT (user_agent ~ ${SPRAY_UA_RX} AND COALESCE(referrer, '') ~* ${SPRAY_REF_RX})
  `;
  return parseInt(rows[0].count as string);
}

export async function getPageViewsPerDay(days = 30) {
  const sql = getDb();
  return sql`
    SELECT DATE(created_at) as date, COUNT(*) as count
    FROM page_views
    WHERE created_at > ${daysAgo(days)}
    AND user_agent !~* ${BOT_UA_RX}
    AND NOT (user_agent ~ ${SPRAY_UA_RX} AND COALESCE(referrer, '') ~* ${SPRAY_REF_RX})
    GROUP BY DATE(created_at)
    ORDER BY date ASC
  `;
}

export async function getTopPages(days = 30, limit = 20) {
  const sql = getDb();
  return sql`
    SELECT path, COUNT(*) as count
    FROM page_views
    WHERE created_at > ${daysAgo(days)}
    AND user_agent !~* ${BOT_UA_RX}
    AND NOT (user_agent ~ ${SPRAY_UA_RX} AND COALESCE(referrer, '') ~* ${SPRAY_REF_RX})
    GROUP BY path
    ORDER BY count DESC
    LIMIT ${limit}
  `;
}

export async function getTopReferrers(days = 30, limit = 20) {
  const sql = getDb();
  return sql`
    SELECT referrer, COUNT(*) as count
    FROM page_views
    WHERE created_at > ${daysAgo(days)}
    AND referrer IS NOT NULL AND referrer != ''
    AND user_agent !~* ${BOT_UA_RX}
    AND NOT (user_agent ~ ${SPRAY_UA_RX} AND COALESCE(referrer, '') ~* ${SPRAY_REF_RX})
    GROUP BY referrer
    ORDER BY count DESC
    LIMIT ${limit}
  `;
}

// Outside referrals — same data as getTopReferrers but with the URL parsed
// down to a hostname, internal makobot.com / localhost referrals stripped,
// and a "Direct (no referrer)" bucket for visits with no Referer header
// (typed URL, bookmark, or AI/messaging app that doesn't pass referrer).
export async function getOutsideReferrals(days = 30, limit = 25) {
  const sql = getDb();

  // External hostnames only — Postgres extracts the host from the URL via
  // substring()-with-regex, then we group by hostname.
  const hosts = await sql`
    SELECT
      LOWER(substring(referrer from '^[a-zA-Z]+://([^/?#]+)')) AS hostname,
      COUNT(*) AS count
    FROM page_views
    WHERE created_at > ${daysAgo(days)}
      AND referrer IS NOT NULL
      AND referrer != ''
      AND referrer NOT ILIKE '%makobot.com%'
      AND referrer NOT ILIKE '%localhost%'
      AND referrer NOT ILIKE '%127.0.0.1%'
      AND user_agent !~* ${BOT_UA_RX}
      AND NOT (user_agent ~ ${SPRAY_UA_RX} AND COALESCE(referrer, '') ~* ${SPRAY_REF_RX})
    GROUP BY hostname
    HAVING LOWER(substring(referrer from '^[a-zA-Z]+://([^/?#]+)')) IS NOT NULL
    ORDER BY count DESC
    LIMIT ${limit}
  `;

  // Direct visits (no referrer) — bookmark, typed URL, or privacy-stripped.
  const direct = await sql`
    SELECT COUNT(*) AS count
    FROM page_views
    WHERE created_at > ${daysAgo(days)}
      AND (referrer IS NULL OR referrer = '')
      AND user_agent !~* ${BOT_UA_RX}
  `;

  return {
    external: hosts as unknown as Array<{ hostname: string; count: number | string }>,
    directCount: parseInt(direct[0].count as string) || 0,
  };
}

export async function getUniqueVisitors(days = 30) {
  const sql = getDb();
  const rows = await sql`
    SELECT COUNT(DISTINCT ip) as count FROM page_views
    WHERE created_at > ${daysAgo(days)}
    AND user_agent !~* ${BOT_UA_RX}
    AND NOT (user_agent ~ ${SPRAY_UA_RX} AND COALESCE(referrer, '') ~* ${SPRAY_REF_RX})
  `;
  return parseInt(rows[0].count as string);
}

// ─── APP VERSIONS / KILL-SWITCH ───
//
// Per-build status flag controlling what the desktop app does on startup.
// MakoBot Build 103+ polls /api/app-status?version=X every hour. The server
// looks up that version's status here and tells the client to keep going,
// show a soft "please update" banner, or hard-block until the user updates.
// Used to disable a bad build remotely without revoking signatures.

export const ensureAppVersionsTable = oncePerInstance(async () => {
  await ensureSchema(
    getDb(),
    "app_versions",
    { relations: ["app_versions"], constraints: [["app_versions", "app_versions_status_chk", "blocked"]] },
    (gaps) =>
      stepsFor(gaps, [
        ["relation:app_versions", (tx) => tx`
    CREATE TABLE IF NOT EXISTS app_versions (
      version VARCHAR(50) PRIMARY KEY,
      build_number INTEGER NOT NULL,
      status VARCHAR(20) NOT NULL DEFAULT 'ok',
      message TEXT,
      released_at TIMESTAMP DEFAULT NOW(),
      updated_at TIMESTAMP DEFAULT NOW()
    )
  `],
        // Constraint on status: Postgres won't enforce enum-like values otherwise.
        ["constraint:app_versions.app_versions_status_chk", async (tx) => {
          await tx`ALTER TABLE app_versions DROP CONSTRAINT IF EXISTS app_versions_status_chk`;
          await tx`ALTER TABLE app_versions ADD CONSTRAINT app_versions_status_chk CHECK (status IN ('ok', 'deprecated', 'blocked'))`;
        }],
      ]),
  );
});

export async function getAppVersionStatus(version: string) {
  const sql = getDb();
  const rows = await sql`
    SELECT version, build_number, status, message, released_at, updated_at
    FROM app_versions WHERE version = ${version}
  `;
  return rows[0] || null;
}

export async function getLatestApprovedAppVersion() {
  const sql = getDb();
  const rows = await sql`
    SELECT version, build_number, status, released_at
    FROM app_versions
    WHERE status = 'ok'
    ORDER BY build_number DESC
    LIMIT 1
  `;
  return rows[0] || null;
}

export async function listAppVersions() {
  const sql = getDb();
  return sql`
    SELECT version, build_number, status, message, released_at, updated_at
    FROM app_versions
    ORDER BY build_number DESC
  `;
}

/**
 * Admin > Versions "Register Version": adds a version that is not there yet.
 * One that already exists is left exactly as it is and false is returned
 * (audit round 3): registering again used to overwrite its status with
 * "ok", silently lifting a block. Status changes go through
 * setAppVersionStatus (the Mark OK / Deprecate / Block buttons).
 */
export async function insertAppVersion(opts: {
  version: string;
  buildNumber: number;
  status?: "ok" | "deprecated" | "blocked";
  message?: string | null;
  /** The admin's notice, saved in the same transaction (audit round 3j). */
  notice?: NoticeInput;
}): Promise<boolean> {
  const sql = getDb();
  const status = opts.status || "ok";
  if (opts.notice) await ensureNotificationOutboxTable();
  return sql.begin(async (tx) => {
    const t = tx as unknown as ReturnType<typeof getDb>;
    const rows = await t`
      INSERT INTO app_versions (version, build_number, status, message, updated_at)
      VALUES (${opts.version}, ${opts.buildNumber}, ${status}, ${opts.message ?? null}, NOW())
      ON CONFLICT (version) DO NOTHING
      RETURNING version
    `;
    if (rows.length && opts.notice) await insertNoticeTx(t, opts.notice);
    return rows.length > 0;
  }) as Promise<boolean>;
}

/**
 * The publish pipeline's registration (POST /api/versions/register) and the
 * admin backfill. Adds a build it has not seen as "ok"; for one it already
 * has, only the build number is refreshed. Status and message are NEVER
 * touched here, so re-running a publish (a retry, or re-registering the same
 * version) can never silently lift a block or deprecation set in Admin.
 * Returns the status the version now has.
 */
export async function registerAppVersion(version: string, buildNumber: number, initial: { status?: "ok" | "deprecated" | "blocked"; message?: string | null } = {}) {
  const sql = getDb();
  const [row] = await sql`
    INSERT INTO app_versions (version, build_number, status, message, updated_at)
    VALUES (${version}, ${buildNumber}, ${initial.status ?? "ok"}, ${initial.message ?? null}, NOW())
    ON CONFLICT (version) DO UPDATE SET
      build_number = EXCLUDED.build_number,
      updated_at = NOW()
    RETURNING status
  `;
  return String(row?.status ?? "ok");
}

export async function setAppVersionStatus(
  version: string,
  status: "ok" | "deprecated" | "blocked",
  message?: string | null,
  notice?: NoticeInput,
): Promise<boolean> {
  const sql = getDb();
  if (notice) await ensureNotificationOutboxTable();
  return sql.begin(async (tx) => {
    const t = tx as unknown as ReturnType<typeof getDb>;
    const rows = await t`
      UPDATE app_versions
      SET status = ${status},
          message = ${message ?? null},
          updated_at = NOW()
      WHERE version = ${version}
      RETURNING version
    `;
    // The admin's notice in the same transaction (audit round 3j).
    if (rows.length && notice) await insertNoticeTx(t, notice);
    // False when no such version exists, so the admin is told rather than shown success (audit round 3).
    return rows.length > 0;
  }) as Promise<boolean>;
}

// ─── UPDATE EVENTS / TELEMETRY ───
//
// MakoBot Build 103+ pings POST /api/update-installed right before launching
// the auto-update installer. Lets the admin see who upgraded from what to what.

let supportTableReady: Promise<void> | null = null;

/**
 * Support tickets (2026-09-06): what the help chat on the site could not
 * answer, with the chat that came before it, for a person to answer from
 * /admin/support. Created on first use so a fresh database needs no step.
 */
export function ensureSupportTicketsTable(): Promise<void> {
  if (!supportTableReady) {
    supportTableReady = (async () => {
      await ensureSchema(getDb(), "support_tickets", { relations: ["support_tickets", "support_tickets_status_idx"] }, (gaps) =>
        stepsFor(gaps, [
          ["relation:support_tickets", (tx) => tx`
        CREATE TABLE IF NOT EXISTS support_tickets (
          id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
          user_id     INTEGER REFERENCES users(id) ON DELETE SET NULL,
          email       TEXT NOT NULL,
          name        TEXT,
          subject     TEXT NOT NULL,
          message     TEXT NOT NULL,
          transcript  JSONB NOT NULL DEFAULT '[]'::jsonb,
          replies     JSONB NOT NULL DEFAULT '[]'::jsonb,
          status      TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','answered','closed')),
          page        TEXT,
          ip_prefix   TEXT,
          created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          updated_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          -- Owner-alert delivery, per ticket. An existing table gets these
          -- from db/migrations/20261211_support_ticket_alert_state.sql,
          -- 20261212_support_alert_failed_state.sql and
          -- 20261214_support_alert_delivery.sql; delivery_checked_at from
          -- 20261215_support_delivery_checked_at.sql.
          alert_state         TEXT NOT NULL DEFAULT 'sent' CHECK (alert_state IN ('pending','sent','failed')),
          alert_attempts      INTEGER NOT NULL DEFAULT 0,
          alert_next_at       TIMESTAMPTZ,
          alert_claimed_until TIMESTAMPTZ,
          alert_last_error    TEXT,
          alerted_at          TIMESTAMPTZ,
          alert_message_id    TEXT,
          alert_delivery      TEXT CHECK (alert_delivery IS NULL OR alert_delivery IN ('delivered','accepted','bounced','unconfirmed')),
          delivery_checked_at TIMESTAMPTZ
        )
      `],
          ["relation:support_tickets_status_idx", (tx) => tx`CREATE INDEX IF NOT EXISTS support_tickets_status_idx ON support_tickets (status, created_at DESC)`],
        ]),
      );
    })().catch((err) => {
      supportTableReady = null; // try again on the next call rather than caching a failure
      throw err;
    });
  }
  return supportTableReady;
}

export const ensureUpdateEventsTable = oncePerInstance(async () => {
  await ensureSchema(
    getDb(),
    "update_events",
    { relations: ["update_events", "idx_update_events_created_at", "idx_update_events_license_key"] },
    (gaps) =>
      stepsFor(gaps, [
        ["relation:update_events", (tx) => tx`
    CREATE TABLE IF NOT EXISTS update_events (
      id SERIAL PRIMARY KEY,
      from_version VARCHAR(50),
      to_version VARCHAR(50),
      license_key VARCHAR(50),
      ip VARCHAR(45),
      user_agent TEXT,
      created_at TIMESTAMP DEFAULT NOW()
    )
  `],
        ["relation:idx_update_events_created_at", (tx) => tx`CREATE INDEX IF NOT EXISTS idx_update_events_created_at ON update_events (created_at DESC)`],
        ["relation:idx_update_events_license_key", (tx) => tx`CREATE INDEX IF NOT EXISTS idx_update_events_license_key ON update_events (license_key)`],
      ]),
  );
});

/**
 * A one-way fingerprint of a MAKO- licence key, stored instead of the key
 * wherever only "which key was this" is needed. Same value as the SQL
 * 'h:' || left(encode(sha256(convert_to('mako-key:' || key, 'UTF8')), 'hex'), 40)
 * (getAllKeys joins on it; the 2026-12-10 migration converts old rows with it).
 */
export function licenseKeyFingerprint(key: string): string {
  return `h:${createHash("sha256").update(`mako-key:${key}`, "utf8").digest("hex").slice(0, 40)}`;
}

export async function recordUpdateEvent(opts: {
  fromVersion?: string | null;
  toVersion?: string | null;
  licenseKey?: string | null;
  ip?: string | null;
  userAgent?: string | null;
}) {
  const sql = getDb();
  await sql`
    INSERT INTO update_events (from_version, to_version, license_key, ip, user_agent)
    VALUES (${opts.fromVersion ?? null}, ${opts.toVersion ?? null}, ${opts.licenseKey ?? null}, ${opts.ip ?? null}, ${opts.userAgent ?? null})
  `;
}

export async function getRecentUpdateEvents(limit = 50) {
  const sql = getDb();
  return sql`
    SELECT id, from_version, to_version, license_key, ip, user_agent, created_at
    FROM update_events
    ORDER BY created_at DESC
    LIMIT ${limit}
  `;
}

// ─── EVENTS ───
export async function trackEvent(type: string, data: Record<string, unknown> | null, userId: number | null, ip: string) {
  const sql = getDb();
  await sql`
    INSERT INTO events (type, data, user_id, ip)
    VALUES (${type}, ${JSON.stringify(data)}, ${userId}, ${ip})
  `;
}

export async function getRecentEvents(limit = 50) {
  const sql = getDb();
  return sql`
    SELECT e.*, u.email, u.name
    FROM events e
    LEFT JOIN users u ON e.user_id = u.id
    ORDER BY e.created_at DESC
    LIMIT ${limit}
  `;
}

// ─── AGGREGATE STATS ───
export async function getSignupsPerDay(days = 30) {
  const sql = getDb();
  return sql`
    SELECT DATE(created_at) as date, COUNT(*) as count
    FROM users
    WHERE created_at > ${daysAgo(days)}
    GROUP BY DATE(created_at)
    ORDER BY date ASC
  `;
}

// ─── NOTIFICATION OUTBOX (audit round 3j) ───
//
// The owner's notification emails (Help chat outage alerts, admin-action
// notices), one row each with its own frozen details. Written in the SAME
// transaction as whatever caused it (an admin action, a recorded outage), then
// sent, retried and checked for delivery by lib/outbox.ts. Same definition as
// db/migrations/20261216_notification_outbox.sql, created here on first use
// so a database without the migration still works.

export type NoticeKind = "chat_outage" | "admin_action" | "account_change";

/** One notification to queue: what kind, its subject, and the details it is rendered from (frozen). */
export interface NoticeInput {
  kind: NoticeKind;
  subject: string;
  details: Record<string, unknown>;
  /** Chat-outage alerts: the outage episode it reports. */
  outageId?: string | null;
  /** Optional: a second insert with the same key is ignored (never two rows for one event). */
  dedupeKey?: string | null;
  /** Round 3l: where it goes when not to the owner (an account's own copy of an account-change notice). */
  recipient?: string | null;
}

export const ensureNotificationOutboxTable = oncePerInstance(async () => {
  // Audit round 3n: the catalog first. A database with 20261216 + 20261217
  // applied runs NO DDL here (before, every cold instance ran ENABLE ROW LEVEL
  // SECURITY, an ACCESS EXCLUSIVE lock, on the shared pool).
  await ensureSchema(
    getDb(),
    "notification_outbox",
    {
      relations: ["notification_outbox", "notification_outbox_due_idx", "notification_outbox_accepted_idx", "notification_outbox_outage_idx"],
      // Round 3l, as db/migrations/20261217_notification_outbox_accounts.sql: a recipient of its own, and the 'account_change' kind.
      columns: [["notification_outbox", "recipient"]],
      constraints: [["notification_outbox", "notification_outbox_kind_check", "account_change"]],
      rls: ["notification_outbox"],
    },
    (gaps) =>
      stepsFor(gaps, [
        ["relation:notification_outbox", (tx) => tx`
    CREATE TABLE IF NOT EXISTS notification_outbox (
      id                  BIGSERIAL   PRIMARY KEY,
      kind                TEXT        NOT NULL CHECK (kind IN ('chat_outage', 'admin_action')),
      outage_id           TEXT,
      dedupe_key          TEXT        UNIQUE,
      subject             TEXT        NOT NULL,
      details             JSONB       NOT NULL DEFAULT '{}'::jsonb,
      status              TEXT        NOT NULL DEFAULT 'pending'
                                      CHECK (status IN ('pending', 'claimed', 'sent', 'accepted', 'delivered', 'failed', 'acknowledged')),
      failure             TEXT        CHECK (failure IS NULL OR failure IN ('bounced', 'gave_up', 'unconfirmed')),
      attempts            INTEGER     NOT NULL DEFAULT 0,
      next_attempt_at     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      claim_token         UUID,
      claimed_until       TIMESTAMPTZ,
      message_id          TEXT,
      last_error          TEXT,
      created_at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      sent_at             TIMESTAMPTZ,
      outcome_at          TIMESTAMPTZ,
      delivery_checked_at TIMESTAMPTZ,
      acknowledged_by     TEXT,
      acknowledged_at     TIMESTAMPTZ,
      updated_at          TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `],
        ["relation:notification_outbox_due_idx", (tx) => tx`CREATE INDEX IF NOT EXISTS notification_outbox_due_idx ON notification_outbox (next_attempt_at, id) WHERE status IN ('pending', 'claimed')`],
        ["relation:notification_outbox_accepted_idx", (tx) => tx`CREATE INDEX IF NOT EXISTS notification_outbox_accepted_idx ON notification_outbox (delivery_checked_at NULLS FIRST, id) WHERE status = 'accepted'`],
        ["relation:notification_outbox_outage_idx", (tx) => tx`CREATE INDEX IF NOT EXISTS notification_outbox_outage_idx ON notification_outbox (outage_id, id) WHERE kind = 'chat_outage'`],
        ["rls:notification_outbox", (tx) => tx`ALTER TABLE notification_outbox ENABLE ROW LEVEL SECURITY`],
        ["column:notification_outbox.recipient", (tx) => tx`ALTER TABLE notification_outbox ADD COLUMN IF NOT EXISTS recipient TEXT`],
        ["constraint:notification_outbox.notification_outbox_kind_check", async (tx) => {
          await tx`ALTER TABLE notification_outbox DROP CONSTRAINT IF EXISTS notification_outbox_kind_check`;
          await tx`ALTER TABLE notification_outbox ADD CONSTRAINT notification_outbox_kind_check CHECK (kind IN ('chat_outage', 'admin_action', 'account_change'))`;
        }],
      ]),
  );
});

/**
 * Queue a notification inside the caller's transaction `tx`, so it is saved
 * exactly when the action it reports is (both or neither). True when a row
 * was added (false: one with the same dedupe key is already there).
 */
export async function insertNoticeTx(tx: ReturnType<typeof getDb>, n: NoticeInput): Promise<boolean> {
  const rows = await tx`
    INSERT INTO notification_outbox (kind, outage_id, dedupe_key, subject, details, recipient)
    VALUES (${n.kind}, ${n.outageId ?? null}, ${n.dedupeKey ?? null}, ${n.subject.slice(0, 300)}, ${tx.json(n.details as never)}, ${n.recipient ?? null})
    ON CONFLICT (dedupe_key) DO NOTHING
    RETURNING id`;
  return rows.length > 0;
}

/**
 * Queue the "something changed on your account" emails (round 3l) inside the
 * change's own transaction `tx`, so they exist exactly when the change does:
 *   - the account's own copy, to its own address (never a placeholder or a
 *     malformed one);
 *   - the owner's copy (ALERT_EMAIL, read when it is sent) when the account
 *     is an admin's, unless `ownerCopy` is false (admin rights given or
 *     removed: the admin-action notice already tells the owner, and who did it).
 * Sent, retried and checked for delivery from the outbox (lib/outbox.ts).
 * Returns how many rows were queued.
 */
export async function queueAccountNoticesTx(
  tx: ReturnType<typeof getDb>,
  userId: number,
  change: AccountChange,
  opts: { ownerCopy?: boolean } = {},
): Promise<number> {
  const [user] = await tx`SELECT id, email, is_admin FROM users WHERE id = ${userId}`;
  if (!user) return 0;
  const { title } = describeAccountChange(change);
  const subject = `[makobot.com] ${title}`;
  const details = { change, at: new Date().toISOString(), userId };
  let n = 0;
  const own = String(user.email ?? "").trim();
  if (own && !isUnverifiedPlaceholderEmail(own) && isStrictEmail(own)) {
    if (await insertNoticeTx(tx, { kind: "account_change", subject, details, recipient: own.toLowerCase() })) n++;
  }
  const adminChange = change.kind === "admin-granted" || change.kind === "admin-removed";
  if (opts.ownerCopy !== false && (user.is_admin === true || adminChange)) {
    if (await insertNoticeTx(tx, { kind: "account_change", subject, details })) n++;
  }
  return n;
}
