-- Audit round 2 (2026-12-12), M2: an owner alert that keeps failing is given
-- up on after 8 tries and marked 'failed' (lib/support.ts), instead of being
-- retried forever and keeping the cron red. Admin > Support shows it.
--
-- Only widens the CHECK on support_tickets.alert_state from
-- ('pending', 'sent') to ('pending', 'sent', 'failed'). No data changes.
--
-- WHEN TO APPLY: BEFORE the new code. The code that is live today never
-- writes 'failed', so applying first changes nothing for it; the new code
-- needs it the first time an alert gives up.
--
-- Runs as makobot_app (works when run as postgres too), like the 2026-12-11
-- migrations; support_tickets is owned by makobot_app.
--   psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f db/migrations/20261212_support_alert_failed_state.sql

BEGIN;

SET LOCAL ROLE makobot_app;

ALTER TABLE makobot.support_tickets DROP CONSTRAINT IF EXISTS support_tickets_alert_state_check;
ALTER TABLE makobot.support_tickets
  ADD CONSTRAINT support_tickets_alert_state_check CHECK (alert_state IN ('pending', 'sent', 'failed'));

-- Failed alerts are listed in Admin > Support and counted by the health check.
CREATE INDEX IF NOT EXISTS support_tickets_alert_failed_idx
  ON makobot.support_tickets (created_at)
  WHERE alert_state = 'failed';

RESET ROLE;

SELECT pg_get_constraintdef(oid) AS alert_state_check
  FROM pg_constraint
 WHERE conname = 'support_tickets_alert_state_check'
   AND conrelid = 'makobot.support_tickets'::regclass;

COMMIT;
