-- 2026-12-13 (audit round 2c): Sign in with Microsoft.
--
-- user_identities.provider and link_intents.provider were created with an
-- inline CHECK (provider IN ('google', 'github')). This widens both to also
-- allow 'microsoft' (lib/microsoft-signin.ts). It only ADDS an allowed value:
-- every existing row still passes, and code that never writes 'microsoft'
-- is unaffected.
--
-- ORDER: apply this BEFORE the round 2c code ships. It is safe with the
-- current production code. The other way round, the first Microsoft sign-in
-- would fail its insert on the old CHECK.
-- It must run AFTER 20261211_user_identities.sql and 20261211_link_intents.sql
-- (it stops with an error if either table is missing, so a later run of those
-- files cannot quietly bring back the old two-provider CHECK).
--
-- Run it as makobot_app, or as postgres (a member of makobot_app):
--   psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f db/migrations/20261213_microsoft_sign_in_provider.sql
-- Idempotent: running it twice leaves the same single named CHECK on each table.

BEGIN;

SET LOCAL ROLE makobot_app;

DO $$
DECLARE
  t   text;
  c   record;
BEGIN
  FOREACH t IN ARRAY ARRAY['user_identities', 'link_intents'] LOOP
    IF to_regclass('makobot.' || t) IS NULL THEN
      RAISE EXCEPTION 'makobot.% does not exist: apply db/migrations/20261211_%.sql first', t, t;
    END IF;
    -- Drop every CHECK on the table that mentions provider (the inline one is
    -- auto-named <table>_provider_check; a re-run finds our named one).
    FOR c IN
      SELECT conname FROM pg_constraint
       WHERE conrelid = ('makobot.' || t)::regclass
         AND contype = 'c'
         AND pg_get_constraintdef(oid) ILIKE '%provider%'
    LOOP
      EXECUTE format('ALTER TABLE makobot.%I DROP CONSTRAINT %I', t, c.conname);
    END LOOP;
    EXECUTE format(
      'ALTER TABLE makobot.%I ADD CONSTRAINT %I CHECK (provider IN (''google'', ''github'', ''microsoft''))',
      t, t || '_provider_check');
  END LOOP;
END $$;

COMMIT;
