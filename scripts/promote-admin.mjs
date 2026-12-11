// Promote a user to admin in the makobot.com Supabase database.
//
// Usage:
//   node scripts/promote-admin.mjs <email>          # promote
//   node scripts/promote-admin.mjs <email> --revoke # demote
//   node scripts/promote-admin.mjs <email> --bind google:<sub>|github:<id>|microsoft:<sub>
//        # promote AND make that sign-in method an owner identity for the
//        # email (audit round 2b). The method must already be linked to the
//        # account. Only the first proven owner sign-in and methods bound
//        # here count as the owner (lib/db.ts readOwnerBindings); a method
//        # linked in Sign-in methods never does. This is also the ONLY way
//        # to give an owner email a new owner identity after its bound one
//        # was unlinked (audit round 2d, "owner_bound_once").
//
// Reads DATABASE_URL from .env.production by default, or from the env if set.
// Safe to re-run; idempotent.

import postgres from "postgres";
import fs from "node:fs";

const args = process.argv.slice(2);
const email = args.find(a => a.includes("@"));
const revoke = args.includes("--revoke");
const bindAt = args.indexOf("--bind");
const bind = bindAt >= 0 ? args[bindAt + 1] : null;
const bindMatch = bind ? /^(google|github|microsoft):([0-9A-Za-z_-]{1,255})$/.exec(bind) : null;

if (!email || (bindAt >= 0 && !bindMatch) || (bind && revoke)) {
  console.error("Usage: node scripts/promote-admin.mjs <email> [--revoke | --bind google:<sub>|github:<id>|microsoft:<sub>]");
  process.exit(1);
}

let dbUrl = process.env.DATABASE_URL;
if (!dbUrl) {
  try {
    const env = Object.fromEntries(
      fs.readFileSync(".env.production", "utf8")
        .split("\n").filter(Boolean).map(l => l.match(/^([^=]+)="?(.*?)"?$/)?.slice(1) ?? [])
        .filter(p => p.length === 2)
    );
    dbUrl = env.DATABASE_URL;
  } catch {
    /* fall through */
  }
}
if (!dbUrl) {
  console.error("DATABASE_URL not set in env or .env.production");
  process.exit(1);
}

// users.google_id's form for each provider (same as lib/db.ts legacyOauthId).
function legacyOauthId(provider, accountId) {
  return provider === "google" ? accountId : `${provider}-${accountId}`;
}

const sql = postgres(dbUrl, { ssl: "require", max: 1, prepare: false });

// Refusals inside the transaction: thrown so it rolls back, reported after.
class Refused extends Error {}

try {
  // ONE transaction (audit round 2e): the identity check, the promotion and
  // every binding record commit together or not at all, so a failed --bind
  // never leaves admin rights granted. The account row, the identity row and
  // the owner-binding settings rows are locked for the whole of it.
  const after = await sql.begin(async (tx) => {
    // Same lock as the site's owner-binding code (lib/db.ts), taken first.
    if (bindMatch) await tx`SELECT pg_advisory_xact_lock(hashtext('makobot.owner-bindings'))`;
    const users = await tx`SELECT id, google_id FROM makobot.users WHERE LOWER(email) = LOWER(${email}) ORDER BY id FOR UPDATE`;
    if (users.length === 0) throw new Refused(`No user found with email: ${email}\nSign in with that email at least once before running this script.`);

    let ownerEmail = null;
    let key = null;
    if (bindMatch) {
      const [, provider, accountId] = bindMatch;
      if (users.length !== 1) throw new Refused(`More than one account matches ${email}; bind by hand. Nothing was changed.`);
      const userId = Number(users[0].id);
      const [identity] = await tx`
        SELECT 1 FROM makobot.user_identities
         WHERE provider = ${provider} AND provider_account_id = ${accountId} AND user_id = ${userId}
         FOR UPDATE`;
      if (!identity && String(users[0].google_id) !== legacyOauthId(provider, accountId)) {
        throw new Refused(`${bind} is not linked to the account with that email. Link it under Sign-in methods first (signed in as that account), then run this again. Nothing was changed.`);
      }
      key = `${provider}:${accountId}`;
      ownerEmail = String(email).trim().toLowerCase();
    }

    // The admin flag and session_version change together, so every existing
    // session of the account ends at its next request (audit round 1h;
    // lib/session-check.ts). Needs db/migrations/20261211_user_identities.sql.
    const updated = await tx`
      UPDATE makobot.users
         SET is_admin = ${!revoke}, session_version = session_version + 1
       WHERE id = ANY(${tx.array(users.map((u) => Number(u.id)))}::int[])
      RETURNING id, email, is_admin, session_version`;

    if (key) {
      // The three owner-binding records, locked, read, and written in this same transaction.
      const rows = await tx`
        SELECT key, value FROM makobot.site_settings
         WHERE key IN ('owner_bindings', 'owner_bindings_explicit', 'owner_bound_once')
         FOR UPDATE`;
      const parse = (k, fallback) => {
        const r = rows.find((x) => x.key === k);
        try {
          const v = r ? JSON.parse(String(r.value)) : fallback;
          return Array.isArray(fallback) ? (Array.isArray(v) ? v.filter((e) => typeof e === "string") : fallback) : v && typeof v === "object" && !Array.isArray(v) ? v : fallback;
        } catch {
          return fallback;
        }
      };
      const bindings = parse("owner_bindings", {});
      const explicit = parse("owner_bindings_explicit", {});
      const once = parse("owner_bound_once", []); // the permanent "bound before" record (lib/db.ts)
      const list = Array.isArray(bindings[ownerEmail]) ? bindings[ownerEmail] : [];
      if (!list.includes(key)) bindings[ownerEmail] = [...list, key];
      const ex = Array.isArray(explicit[ownerEmail]) ? explicit[ownerEmail] : [];
      if (!ex.includes(key)) explicit[ownerEmail] = [...ex, key];
      if (!once.includes(ownerEmail)) once.push(ownerEmail);
      for (const [k, v] of [["owner_bindings", bindings], ["owner_bindings_explicit", explicit], ["owner_bound_once", once]]) {
        await tx`INSERT INTO makobot.site_settings (key, value, updated_at) VALUES (${k}, ${JSON.stringify(v)}, NOW())
                 ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = NOW()`;
      }
    }
    return { updated, key, ownerEmail };
  }).catch((err) => {
    if (err instanceof Refused) {
      console.error(err.message);
      return null;
    }
    throw err;
  });
  if (!after) process.exit(1);

  console.log(`✓ ${revoke ? "Revoked" : "Promoted"}:`, after.updated[0]);
  if (after.key) console.log(`✓ ${after.key} is now an owner identity for ${after.ownerEmail} (only counts while ${after.ownerEmail} is in OWNER_EMAILS).`);
  console.log("\nThat account's existing sessions have ended; it signs in again at makobot.com/get-key.");
} finally {
  await sql.end();
}
