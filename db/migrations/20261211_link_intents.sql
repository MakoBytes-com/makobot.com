-- Audit round 1e (2026-12-11): one-time "link another sign-in method" requests.
--
-- A signed-in person can link Google or GitHub to their account from
-- /get-key ("Sign-in methods"). Pressing "Link Google" stores one row here:
-- a random token (only its SHA-256 is kept), the account it was made for,
-- and the provider, valid for 10 minutes and usable once. The token itself
-- sits in an HttpOnly cookie that is only sent to /api/auth/callback. When
-- the provider sends the person back, lib/auth.ts burns the row and, if it
-- was made for the account the browser is still signed in to, attaches the
-- provider identity to that account (lib/db.ts linkIdentityToUser).
--
-- ADDITIVE ONLY: one new table. Nothing existing is altered.
--
-- WHEN TO APPLY: BEFORE the new code ships (recommended). In the other order,
-- normal sign-in is unaffected (it only reads this table when a link cookie
-- is present), but "Link Google / Link GitHub" answers "not available right
-- now" until it is applied. Needs 20261211_user_identities.sql first.
--
-- Runs as makobot_app (works when run as postgres too), like the other
-- 2026-12-11 migrations, and refuses to commit unless makobot_app owns it.
--   psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f db/migrations/20261211_link_intents.sql

BEGIN;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_tables WHERE schemaname = 'makobot' AND tablename = 'link_intents' AND tableowner <> 'makobot_app') THEN
    ALTER TABLE makobot.link_intents OWNER TO makobot_app;
  END IF;
END $$;

SET LOCAL ROLE makobot_app;

CREATE TABLE IF NOT EXISTS makobot.link_intents (
  token_hash  CHAR(64)    PRIMARY KEY,
  user_id     INTEGER     NOT NULL REFERENCES makobot.users(id) ON DELETE CASCADE,
  provider    VARCHAR(20) NOT NULL CHECK (provider IN ('google', 'github')),
  created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  expires_at  TIMESTAMPTZ NOT NULL,
  used_at     TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS link_intents_user_id_idx ON makobot.link_intents (user_id);

-- Same lockdown as user_identities: RLS on with no policy (the owner,
-- makobot_app, is not subject to it); the public API roles get nothing.
-- No backup grant: these rows are worthless after 10 minutes.
ALTER TABLE makobot.link_intents ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON makobot.link_intents FROM PUBLIC;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    EXECUTE 'REVOKE ALL ON makobot.link_intents FROM anon';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
    EXECUTE 'REVOKE ALL ON makobot.link_intents FROM authenticated';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN
    EXECUTE 'GRANT ALL ON makobot.link_intents TO service_role';
  END IF;
END $$;

RESET ROLE;

DO $$
BEGIN
  IF (SELECT tableowner FROM pg_tables WHERE schemaname = 'makobot' AND tablename = 'link_intents') <> 'makobot_app' THEN
    RAISE EXCEPTION 'makobot.link_intents is not owned by makobot_app; rolled back';
  END IF;
  IF NOT has_table_privilege('makobot_app', 'makobot.link_intents', 'SELECT, INSERT, UPDATE, DELETE') THEN
    RAISE EXCEPTION 'makobot_app cannot use makobot.link_intents; rolled back';
  END IF;
END $$;

COMMIT;
