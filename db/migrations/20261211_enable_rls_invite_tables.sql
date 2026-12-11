-- Audit round 1d (2026-12-11): turn row-level security ON for the four
-- makobot tables that still had it off, so all 13 match.
--
--   makobot.invites, makobot.invite_installs, makobot.invite_builds,
--   makobot.release_waitlist
--
-- Production (read-only check 2026-12-11): all four are owned by makobot_app,
-- have no policies, and grant nothing to anon, authenticated or PUBLIC, so
-- nothing is exposed today. This is defence in depth, matching the other nine
-- tables: RLS on, no policy, no FORCE.
--
-- WHO IS AFFECTED: nobody who uses them today.
--   * makobot_app (the site, every scripts/*.mts tool) OWNS them, and RLS
--     without FORCE does not apply to the owner.
--   * makobot_backup (the nightly pg_dump) and service_role have BYPASSRLS.
--   * anon / authenticated: no grants; with RLS on, even a future accidental
--     grant would return no rows.
--
-- WHEN TO APPLY: any time, before or after the release; it changes nothing
-- the site does. Runs as makobot_app (works when run as postgres too), like
-- the other 2026-12-11 migrations.
--   psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f db/migrations/20261211_enable_rls_invite_tables.sql

BEGIN;

SET LOCAL ROLE makobot_app;

ALTER TABLE makobot.invites          ENABLE ROW LEVEL SECURITY;
ALTER TABLE makobot.invite_installs  ENABLE ROW LEVEL SECURITY;
ALTER TABLE makobot.invite_builds    ENABLE ROW LEVEL SECURITY;
ALTER TABLE makobot.release_waitlist ENABLE ROW LEVEL SECURITY;

RESET ROLE;

-- Expect 13 rows, every one rls = true, force = false.
SELECT c.relname, c.relrowsecurity AS rls, c.relforcerowsecurity AS force
  FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
 WHERE n.nspname = 'makobot' AND c.relkind = 'r'
 ORDER BY 1;

COMMIT;
