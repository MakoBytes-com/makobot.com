-- Audit round 3 (2026-12-14): Cloudflare "queued" is accepted, not delivered.
-- A ticket's owner alert keeps Cloudflare's message id and what is known of
-- its delivery, so the support-alerts cron can check the final outcome in
-- Cloudflare's delivery log (lib/mail-delivery.ts) and mark an alert that
-- bounced as 'failed' (shown in Admin > Support and by the health check).
--
-- Adds two nullable columns to support_tickets; no data changes:
--   alert_message_id  Cloudflare's Message-ID of the alert email
--   alert_delivery    'delivered' | 'accepted' | 'bounced' | 'unconfirmed'
-- Visitor replies keep the same facts inside their JSON (no column needed).
--
-- WHEN TO APPLY: BEFORE the new code (safe with the live code, which never
-- reads or writes these columns). The new code also works without it: alert
-- outcomes are then not recorded or checked, and it logs once that this
-- migration is missing.
--
-- Runs as makobot_app (works when run as postgres too); can be run again.
--   psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f db/migrations/20261214_support_alert_delivery.sql

BEGIN;

SET LOCAL ROLE makobot_app;

ALTER TABLE makobot.support_tickets ADD COLUMN IF NOT EXISTS alert_message_id TEXT;
ALTER TABLE makobot.support_tickets ADD COLUMN IF NOT EXISTS alert_delivery TEXT;

ALTER TABLE makobot.support_tickets DROP CONSTRAINT IF EXISTS support_tickets_alert_delivery_check;
ALTER TABLE makobot.support_tickets
  ADD CONSTRAINT support_tickets_alert_delivery_check
  CHECK (alert_delivery IS NULL OR alert_delivery IN ('delivered', 'accepted', 'bounced', 'unconfirmed'));

-- The cron looks only at alerts still waiting for a final outcome.
CREATE INDEX IF NOT EXISTS support_tickets_alert_accepted_idx
  ON makobot.support_tickets (alerted_at)
  WHERE alert_delivery = 'accepted';

RESET ROLE;

SELECT column_name, data_type
  FROM information_schema.columns
 WHERE table_schema = 'makobot' AND table_name = 'support_tickets'
   AND column_name IN ('alert_message_id', 'alert_delivery')
 ORDER BY column_name;

COMMIT;
