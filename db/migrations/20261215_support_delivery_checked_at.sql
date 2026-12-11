-- Audit round 3b (2026-12-15): the delivery check takes turns.
-- The support-alerts cron (lib/support.ts reconcileDeliveries) checks, in
-- Cloudflare's delivery log, the emails Cloudflare only accepted (queued). It
-- used to take the OLDEST 50 tickets every run, so with more than that waiting
-- a newer bounce was never looked at. Each ticket now records when its
-- deliveries were last looked up, and the cron takes the ones looked at
-- longest ago (never-checked first), so every waiting email is checked in
-- turn.
--
-- Adds one nullable column to support_tickets; no data changes:
--   delivery_checked_at  when the cron last looked up this ticket's accepted
--                        reply and owner-alert emails
--
-- WHEN TO APPLY: AFTER 20261214_support_alert_delivery.sql and BEFORE the new
-- code (safe with the live code, which never reads or writes this column).
-- The new code also works without it: the cron then falls back to the
-- oldest-first batch and logs once that this migration is missing.
--
-- Runs as makobot_app (works when run as postgres too); can be run again.
--   psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f db/migrations/20261215_support_delivery_checked_at.sql

BEGIN;

SET LOCAL ROLE makobot_app;

ALTER TABLE makobot.support_tickets ADD COLUMN IF NOT EXISTS delivery_checked_at TIMESTAMPTZ;

RESET ROLE;

SELECT column_name, data_type
  FROM information_schema.columns
 WHERE table_schema = 'makobot' AND table_name = 'support_tickets'
   AND column_name = 'delivery_checked_at';

COMMIT;
