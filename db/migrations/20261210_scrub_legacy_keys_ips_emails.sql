-- Audit 2026-12-10: bring rows written before this fix in line with what the
-- new code writes and what the privacy page now says. DATA ONLY: no table,
-- column, index, grant or policy changes.
--
-- 1. makobot.events: drop the 'email' key from event data. Download events
--    used to copy the signed-in email into data; nothing reads it back (the
--    only reader, deleteUser in lib/db.ts, uses it to find rows to scrub).
--    Production 2026-12-10: 22 rows, 1 of them belonging to an already
--    deleted user.
-- 2. makobot.update_events.license_key: replace each full MAKO- key (a live
--    credential for older builds) with the same one-way fingerprint the new
--    /api/update-installed stores: 'h:' + first 40 hex of
--    SHA-256('mako-key:' || key). lib/db.ts licenseKeyFingerprint() and the
--    Admin > Keys "running version" join use exactly this form.
--    Production 2026-12-10: 120 rows.
-- 3. makobot.update_events.ip: shorten full addresses to the prefix
--    lib/ratelimit.ts ipPrefix() stores: IPv4 a.b.c.x, IPv6 first three
--    groups + '::x'. Rows already shortened (ending 'x') are left alone.
--
-- WHEN TO APPLY: after the new site code is live. Applying it earlier is
-- harmless to data, but until the new code ships the Admin > Keys page's
-- "running version" column would not match the fingerprinted rows (the old
-- join compares full keys), and the old /api/update-installed would keep
-- adding full keys that this would not catch. Re-running is safe: every
-- statement only touches rows still in the old form.
--
-- Run as the table owner (makobot_app or postgres), e.g.
--   psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f db/migrations/20261210_scrub_legacy_keys_ips_emails.sql

BEGIN;

-- Act as the owner of every makobot table (works when run as makobot_app or
-- as postgres, a member of it), so nothing new ends up owned by anyone else
-- (audit round 1c).
SET LOCAL ROLE makobot_app;

UPDATE makobot.events
   SET data = data - 'email'
 WHERE jsonb_typeof(data) = 'object'
   AND data ? 'email';

UPDATE makobot.update_events
   SET license_key = 'h:' || left(encode(sha256(convert_to('mako-key:' || upper(trim(license_key)), 'UTF8')), 'hex'), 40)
 WHERE license_key ~* '^\s*MAKO-';

UPDATE makobot.update_events
   SET ip = CASE
              WHEN ip ~ '^\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3}$'
                THEN regexp_replace(ip, '\.\d{1,3}$', '.x')
              WHEN position(':' IN ip) > 0
                THEN array_to_string((string_to_array(ip, ':'))[1:3], ':') || '::x'
              ELSE NULL
            END
 WHERE ip IS NOT NULL
   AND ip !~ 'x$';

-- 4. Two test rows written by mistake on 2026-12-11 ~05:56 UTC, when the
--    fixer ran the new build locally (`next start`) and the local .env.local
--    pointed at production: one page view (the home page, from ::1) and one
--    update record (curl, invalid toVersion). Each delete is pinned to the id
--    AND the tell-tale values, so it can only ever remove those two rows.
DELETE FROM makobot.page_views
 WHERE id = 15491 AND ip = '::1' AND path = '/'
   AND created_at BETWEEN '2026-12-11 05:55' AND '2026-12-11 05:58';

DELETE FROM makobot.update_events
 WHERE id = 1121 AND ip = '::1::x' AND user_agent LIKE 'curl/%'
   AND created_at BETWEEN '2026-12-11 05:55' AND '2026-12-11 05:58';

-- Expect 0 for all three after the updates.
SELECT
  (SELECT count(*) FROM makobot.events WHERE jsonb_typeof(data) = 'object' AND data ? 'email') AS events_with_email,
  (SELECT count(*) FROM makobot.update_events WHERE license_key ~* '^\s*MAKO-')                 AS full_keys_left,
  (SELECT count(*) FROM makobot.update_events WHERE ip IS NOT NULL AND ip !~ 'x$')              AS full_ips_left;

COMMIT;
