-- Audit round 1b (2026-12-11): remember EVERY sign-in provider an account
-- has used, not just the first one.
--
-- users.google_id holds only the provider id of the FIRST sign-in (a Google
-- "sub", or "github-<id>"). A second provider was linked by matching the
-- email and never recorded, so if that provider's email later changed, the
-- next sign-in made a brand-new account with no admin rights. This table
-- keeps one row per (provider, provider account id) → user, and sign-in looks
-- here first (lib/db.ts findOrCreateUser).
--
-- ADDITIVE ONLY: one new table and its index, plus a backfill from
-- users.google_id. Nothing existing is altered or dropped.
--
-- WHEN TO APPLY: BEFORE the new code (required since round 1g: admin changes
-- and unlinking update users.session_version, which this adds). The notes
-- below on the other order describe sign-in only.
--   * Applied first: the old code never reads it; nothing changes.
--   * Code first: lib/db.ts notices the table is missing (SQLSTATE 42P01),
--     falls back to the users.google_id match, and logs it.
-- Recommended: apply it first, so the very first sign-in after the deploy
-- records the identity.
--
-- OWNERSHIP (audit round 1c). Every makobot table is owned by makobot_app
-- (checked read-only on production 2026-12-11), and the site connects as
-- makobot_app: RLS is ON with no policies, which the OWNER bypasses (no FORCE)
-- while anon/authenticated get nothing. A table created by "postgres" would be
-- owned by postgres and makobot_app would get 42501 on it. So this migration:
--   1. hands any user_identities left by an earlier run to makobot_app;
--   2. creates everything AS makobot_app (SET LOCAL ROLE), whoever runs it;
--   3. matches the users table's grants exactly (makobot_app all, service_role
--      arwdDxtm, makobot_backup SELECT), and
--   4. refuses to COMMIT unless the owner really is makobot_app.
-- Run it as makobot_app, or as postgres (a member of makobot_app):
--   psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f db/migrations/20261211_user_identities.sql
-- Even if it went wrong, the site would not lock anyone out: lib/db.ts falls
-- back to the users.google_id match on any error from this table.
--
-- ROUND 1f (2026-12-11, before this was ever applied to production): adds
-- email_trusted. Sign-in no longer joins accounts by email at all; each
-- identity keeps the email its provider reported (email_at_link) and whether
-- the provider proved it (email_trusted: TRUE / FALSE; NULL = recorded by the
-- backfill below, i.e. the account's own long-standing email).

BEGIN;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_tables WHERE schemaname = 'makobot' AND tablename = 'user_identities' AND tableowner <> 'makobot_app') THEN
    ALTER TABLE makobot.user_identities OWNER TO makobot_app;
  END IF;
END $$;

SET LOCAL ROLE makobot_app;

CREATE TABLE IF NOT EXISTS makobot.user_identities (
  provider            VARCHAR(20)  NOT NULL CHECK (provider IN ('google', 'github')),
  provider_account_id VARCHAR(255) NOT NULL,
  user_id             INTEGER      NOT NULL REFERENCES makobot.users(id) ON DELETE CASCADE,
  email_at_link       VARCHAR(255),
  email_trusted       BOOLEAN,
  created_at          TIMESTAMP    NOT NULL DEFAULT NOW(),
  last_seen_at        TIMESTAMP    NOT NULL DEFAULT NOW(),
  PRIMARY KEY (provider, provider_account_id)
);

-- In case an earlier draft of this migration was applied somewhere.
ALTER TABLE makobot.user_identities ADD COLUMN IF NOT EXISTS email_trusted BOOLEAN;

-- ROUND 1g: every session carries the account's session_version from the
-- moment it was issued, and is refused once the number has moved on
-- (lib/session-check.ts). Unlinking a sign-in method, and any change to an
-- account's admin rights, adds 1, which signs out every existing session of
-- that account. A constant default makes this a metadata-only change (no
-- table rewrite). makobot_app owns users, so it runs under the role set above.
ALTER TABLE makobot.users ADD COLUMN IF NOT EXISTS session_version INTEGER NOT NULL DEFAULT 0;

CREATE INDEX IF NOT EXISTS user_identities_user_id_idx ON makobot.user_identities (user_id);

-- Same lockdown and grants as makobot.users: RLS on with no policy (the
-- owner, makobot_app, is not subject to it), the public API roles get
-- nothing, service_role and the backup reader as on users.
ALTER TABLE makobot.user_identities ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON makobot.user_identities FROM PUBLIC;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    EXECUTE 'REVOKE ALL ON makobot.user_identities FROM anon';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
    EXECUTE 'REVOKE ALL ON makobot.user_identities FROM authenticated';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN
    EXECUTE 'GRANT ALL ON makobot.user_identities TO service_role';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'makobot_backup') THEN
    EXECUTE 'GRANT SELECT ON makobot.user_identities TO makobot_backup';
  END IF;
END $$;

-- Backfill: the identity each account was created with.
--   google_id 'github-12345' → ('github', '12345')
--   any other google_id      → ('google', google_id)   (a Google "sub")
-- Rows whose google_id is neither a GitHub id nor a numeric Google sub (a
-- placeholder account, say) are skipped: they have never signed in through a
-- provider, and the first real sign-in will link them by email.
INSERT INTO makobot.user_identities (provider, provider_account_id, user_id, email_at_link)
SELECT CASE WHEN u.google_id LIKE 'github-%' THEN 'github' ELSE 'google' END,
       CASE WHEN u.google_id LIKE 'github-%' THEN substr(u.google_id, 8) ELSE u.google_id END,
       u.id,
       u.email
  FROM makobot.users u
 WHERE (u.google_id ~ '^github-[0-9]+$' OR u.google_id ~ '^[0-9]+$')
ON CONFLICT (provider, provider_account_id) DO NOTHING;

RESET ROLE;

-- Refuse to commit anything the site could not use.
DO $$
BEGIN
  IF (SELECT tableowner FROM pg_tables WHERE schemaname = 'makobot' AND tablename = 'user_identities') <> 'makobot_app' THEN
    RAISE EXCEPTION 'makobot.user_identities is not owned by makobot_app; rolled back';
  END IF;
  IF NOT has_table_privilege('makobot_app', 'makobot.user_identities', 'SELECT, INSERT, UPDATE, DELETE') THEN
    RAISE EXCEPTION 'makobot_app cannot use makobot.user_identities; rolled back';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'makobot' AND table_name = 'users' AND column_name = 'session_version') THEN
    RAISE EXCEPTION 'makobot.users.session_version is missing; rolled back';
  END IF;
END $$;

-- Expect one row per user whose google_id is a real provider id (2 on
-- 2026-12-11: both admin accounts, both Google).
SELECT provider, count(*) FROM makobot.user_identities GROUP BY provider;

COMMIT;
