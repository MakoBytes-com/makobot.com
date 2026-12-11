-- Audit round 3j (2026-12-16): one outbox for the owner's notification emails.
--
-- Help chat outage alerts used to live inside ONE mutable JSON record
-- (site_settings "support_chat_health"): a second outage could overwrite the
-- first one's waiting alert, and a send finishing for one outage could clear
-- the next outage's "owed" flag. Admin-action notices ("an admin deleted a
-- user") were sent once with no record at all. Both now go through this
-- table: one row per notification, with its own frozen details.
--
--   status      pending -> claimed -> accepted / sent / delivered, or back to
--               pending to retry, or failed; failed, sent and long-"accepted"
--               rows need an admin to acknowledge them (acknowledged).
--                 pending       waiting to be sent (next_attempt_at)
--                 claimed       a worker is sending it (claim_token, lease)
--                 accepted      Cloudflare queued it; the delivery check
--                               looks up its final outcome by message_id
--                 sent          the gate took it but gave no message id, so
--                               it can never be confirmed (needs acknowledging)
--                 delivered     confirmed delivered
--                 failed        bounced, given up after its tries, or no
--                               outcome within the delivery log's 31 days
--                 acknowledged  an admin noted it (or a later alert about the
--                               same outage was delivered)
--   claims      per row: a worker sets claim_token + claimed_until; only the
--               worker holding that token can complete the row. An expired
--               lease is claimed again (at-least-once: a rare duplicate email
--               is accepted, a silent loss never).
--
-- ADDITIVE ONLY: one new table, no existing data changed. The existing JSON
-- chat-alert state is moved into rows by the code (lib/support-health.ts,
-- migrateLegacyChatAlerts) the first time it touches the record, in the same
-- transaction that removes it from the JSON, keyed so it can never be copied
-- twice. The code also creates this table itself if it is missing
-- (lib/db.ts ensureNotificationOutboxTable, the same definition).
--
-- WHEN TO APPLY: AFTER 20261215_support_delivery_checked_at.sql and BEFORE
-- the new code. Safe with the live code, which never reads this table.
--
-- Runs as makobot_app (works when run as postgres too); can be run again.
--   psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f db/migrations/20261216_notification_outbox.sql

BEGIN;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_tables WHERE schemaname = 'makobot' AND tablename = 'notification_outbox' AND tableowner <> 'makobot_app') THEN
    ALTER TABLE makobot.notification_outbox OWNER TO makobot_app;
  END IF;
END $$;

SET LOCAL ROLE makobot_app;

CREATE TABLE IF NOT EXISTS makobot.notification_outbox (
  id                  BIGSERIAL   PRIMARY KEY,
  kind                TEXT        NOT NULL CHECK (kind IN ('chat_outage', 'admin_action')),
  outage_id           TEXT,
  dedupe_key          TEXT        UNIQUE,
  subject             TEXT        NOT NULL,
  details             JSONB       NOT NULL DEFAULT '{}'::jsonb,
  status              TEXT        NOT NULL DEFAULT 'pending'
                                  CHECK (status IN ('pending', 'claimed', 'sent', 'accepted', 'delivered', 'failed', 'acknowledged')),
  failure             TEXT        CHECK (failure IS NULL OR failure IN ('bounced', 'gave_up', 'unconfirmed')),
  attempts            INTEGER     NOT NULL DEFAULT 0,
  next_attempt_at     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  claim_token         UUID,
  claimed_until       TIMESTAMPTZ,
  message_id          TEXT,
  last_error          TEXT,
  created_at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  sent_at             TIMESTAMPTZ,
  outcome_at          TIMESTAMPTZ,
  delivery_checked_at TIMESTAMPTZ,
  acknowledged_by     TEXT,
  acknowledged_at     TIMESTAMPTZ,
  updated_at          TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- The sender takes due rows; the delivery check takes "accepted" rows in turn.
CREATE INDEX IF NOT EXISTS notification_outbox_due_idx ON makobot.notification_outbox (next_attempt_at, id) WHERE status IN ('pending', 'claimed');
CREATE INDEX IF NOT EXISTS notification_outbox_accepted_idx ON makobot.notification_outbox (delivery_checked_at NULLS FIRST, id) WHERE status = 'accepted';
CREATE INDEX IF NOT EXISTS notification_outbox_outage_idx ON makobot.notification_outbox (outage_id, id) WHERE kind = 'chat_outage';

-- Same lockdown as the other tables: RLS on with no policy (the owner,
-- makobot_app, is not subject to it); the public API roles get nothing; the
-- nightly backup can read it.
ALTER TABLE makobot.notification_outbox ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON makobot.notification_outbox FROM PUBLIC;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    EXECUTE 'REVOKE ALL ON makobot.notification_outbox FROM anon';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
    EXECUTE 'REVOKE ALL ON makobot.notification_outbox FROM authenticated';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN
    EXECUTE 'GRANT ALL ON makobot.notification_outbox TO service_role';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'makobot_backup') THEN
    EXECUTE 'GRANT SELECT ON makobot.notification_outbox TO makobot_backup';
  END IF;
END $$;

RESET ROLE;

DO $$
BEGIN
  IF (SELECT tableowner FROM pg_tables WHERE schemaname = 'makobot' AND tablename = 'notification_outbox') <> 'makobot_app' THEN
    RAISE EXCEPTION 'makobot.notification_outbox is not owned by makobot_app; rolled back';
  END IF;
  IF NOT has_table_privilege('makobot_app', 'makobot.notification_outbox', 'SELECT, INSERT, UPDATE, DELETE') THEN
    RAISE EXCEPTION 'makobot_app cannot use makobot.notification_outbox; rolled back';
  END IF;
END $$;

COMMIT;
