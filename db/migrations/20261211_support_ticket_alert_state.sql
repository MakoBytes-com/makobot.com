-- Audit round 1b (2026-12-11): track the owner's "new ticket" alert email
-- per ticket, so a failed alert is retried until it goes and can never be
-- lost by two requests overwriting one shared list.
--
-- Columns (all on makobot.support_tickets):
--   alert_state          'pending' until the alert email has gone, then 'sent'
--   alert_attempts       how many sends were tried
--   alert_next_at        do not retry before this (backoff after a failure)
--   alert_claimed_until  a worker owns the send until then (atomic claim;
--                        a crashed worker's claim simply runs out)
--   alert_last_error     why the last try failed (for Admin > Support)
--   alerted_at           when the alert went
-- Existing tickets are marked 'sent': the code that made them sent (or gave
-- up on) their alert inline, at the time.
--
-- ADDITIVE ONLY: new nullable/defaulted columns and one partial index.
--
-- WHEN TO APPLY: BEFORE or AFTER the new code; either order is safe.
--   * Applied first: the old code ignores the new columns; new rows get the
--     default 'sent', which is what the old code's inline alert means.
--   * Code first: lib/support.ts sees SQLSTATE 42703 (no such column), saves
--     the ticket the old way and sends its alert once, right after the
--     response, without retry tracking, and logs that this migration is due.
-- Recommended: apply it first.
--
--   psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f db/migrations/20261211_support_ticket_alert_state.sql

BEGIN;

-- Act as the owner of every makobot table (works when run as makobot_app or
-- as postgres, a member of it), so nothing new ends up owned by anyone else
-- (audit round 1c).
SET LOCAL ROLE makobot_app;

ALTER TABLE makobot.support_tickets
  ADD COLUMN IF NOT EXISTS alert_state         TEXT        NOT NULL DEFAULT 'sent',
  ADD COLUMN IF NOT EXISTS alert_attempts      INTEGER     NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS alert_next_at       TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS alert_claimed_until TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS alert_last_error    TEXT,
  ADD COLUMN IF NOT EXISTS alerted_at          TIMESTAMPTZ;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conname = 'support_tickets_alert_state_check'
       AND conrelid = 'makobot.support_tickets'::regclass
  ) THEN
    ALTER TABLE makobot.support_tickets
      ADD CONSTRAINT support_tickets_alert_state_check CHECK (alert_state IN ('pending', 'sent'));
  END IF;
END $$;

-- The retry worker only ever looks at pending alerts.
CREATE INDEX IF NOT EXISTS support_tickets_alert_pending_idx
  ON makobot.support_tickets (created_at)
  WHERE alert_state = 'pending';

-- Round 1 (never deployed) kept unsent alerts in site_settings under
-- 'support_alert_pending'. If it ever ran, move those tickets to 'pending'
-- and drop the old list. A no-op when the key does not exist.
WITH old AS MATERIALIZED (
  SELECT value FROM makobot.site_settings WHERE key = 'support_alert_pending'
), ids AS (
  SELECT jsonb_array_elements_text(CASE WHEN value ~ '^\s*\[' THEN value::jsonb ELSE '[]'::jsonb END) AS id FROM old
)
UPDATE makobot.support_tickets t
   SET alert_state = 'pending'
 WHERE t.id::text IN (SELECT id FROM ids);
DELETE FROM makobot.site_settings WHERE key = 'support_alert_pending';

SELECT alert_state, count(*) FROM makobot.support_tickets GROUP BY alert_state;

COMMIT;
