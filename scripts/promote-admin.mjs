// Promote a user to admin in the makobot.com Supabase database.
//
// Usage:
//   node scripts/promote-admin.mjs <email>          # promote
//   node scripts/promote-admin.mjs <email> --revoke # demote
//
// Reads DATABASE_URL from .env.production by default, or from the env if set.
// Safe to re-run; idempotent.

import postgres from "postgres";
import fs from "node:fs";

const args = process.argv.slice(2);
const email = args.find(a => a.includes("@"));
const revoke = args.includes("--revoke");

if (!email) {
  console.error("Usage: node scripts/promote-admin.mjs <email> [--revoke]");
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

const sql = postgres(dbUrl, { ssl: "require", max: 1, prepare: false });

try {
  const target = !revoke;
  // One statement: the admin flag and session_version change together, so
  // every existing session of the account ends at its next request (audit
  // round 1h; lib/session-check.ts). Needs db/migrations/20261211_user_identities.sql.
  const after = await sql`
    UPDATE makobot.users
       SET is_admin = ${target}, session_version = session_version + 1
     WHERE LOWER(email) = LOWER(${email})
    RETURNING id, email, is_admin, session_version`;
  if (after.length === 0) {
    console.error(`No user found with email: ${email}`);
    console.error("Sign in with that email at least once before running this script.");
    process.exit(1);
  }

  console.log(`✓ ${revoke ? "Revoked" : "Promoted"}:`, after[0]);
  console.log("\nThat account's existing sessions have ended; it signs in again at makobot.com/get-key.");
} finally {
  await sql.end();
}
