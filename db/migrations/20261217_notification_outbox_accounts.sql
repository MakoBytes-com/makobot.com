-- Audit round 3l (2026-12-17): account-change notices go through the outbox.
--
-- "Something changed on your account" emails (a sign-in method linked or
-- unlinked, signed out everywhere, admin access given or removed) were sent
-- once, after the response, with no record: a mail failure, or the function
-- being stopped, lost them silently. They are now outbox rows written in the
-- SAME transaction as the change, and sent, retried and checked for delivery
-- like every other notification (lib/outbox.ts, lib/send-queue.ts).
--
--   kind       gains 'account_change'.
--   recipient  NEW, nullable: where the row is sent. NULL (every existing
--              row) means the owner, ALERT_EMAIL, as before; an account's
--              own copy holds that account's address. A deleted account's
--              own copies are deleted with it (lib/db.ts deleteUser).
--
-- ADDITIVE ONLY: one nullable column, and a CHECK that allows one more value;
-- no existing row changes. The code makes the same two changes itself if they
-- are missing (lib/db.ts ensureNotificationOutboxTable).
--
-- WHEN TO APPLY: AFTER 20261216_notification_outbox.sql and BEFORE the new
-- code. Safe with the round 3k code, which never writes 'account_change' and
-- never reads the new column.
--
-- Runs as makobot_app (works when run as postgres too); can be run again.
--   psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f db/migrations/20261217_notification_outbox_accounts.sql

BEGIN;

SET LOCAL ROLE makobot_app;

ALTER TABLE makobot.notification_outbox ADD COLUMN IF NOT EXISTS recipient TEXT;

-- The kind CHECK, replaced by one that also allows 'account_change' (only if it does not already).
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conrelid = 'makobot.notification_outbox'::regclass
       AND conname = 'notification_outbox_kind_check'
       AND pg_get_constraintdef(oid) LIKE '%account_change%'
  ) THEN
    ALTER TABLE makobot.notification_outbox DROP CONSTRAINT IF EXISTS notification_outbox_kind_check;
    ALTER TABLE makobot.notification_outbox ADD CONSTRAINT notification_outbox_kind_check
      CHECK (kind IN ('chat_outage', 'admin_action', 'account_change'));
  END IF;
END $$;

RESET ROLE;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'makobot' AND table_name = 'notification_outbox' AND column_name = 'recipient') THEN
    RAISE EXCEPTION 'makobot.notification_outbox has no recipient column; rolled back';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'makobot.notification_outbox'::regclass AND conname = 'notification_outbox_kind_check' AND pg_get_constraintdef(oid) LIKE '%account_change%') THEN
    RAISE EXCEPTION 'makobot.notification_outbox does not allow account_change; rolled back';
  END IF;
END $$;

COMMIT;
