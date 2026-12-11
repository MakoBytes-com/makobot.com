/**
 * The notification outbox (audit round 3j): Help chat outage alerts,
 * admin-action notices and (round 3l) account-change notices, one row each in
 * makobot.notification_outbox (db/migrations/20261216_notification_outbox.sql,
 * 20261217_notification_outbox_accounts.sql). A row goes to its own
 * `recipient` when it has one (an account's own copy of an account-change
 * notice), otherwise to the owner (ALERT_EMAIL, read when it is sent).
 * Sending goes through lib/send-queue.ts, like every outgoing email.
 *
 * The model, the same for every kind:
 *   - A row is written in the SAME transaction as what it reports (an admin
 *     action, a recorded chat outage), with its own frozen details, so it is
 *     saved exactly when that is.
 *   - Sending CLAIMS one row at a time: a random claim token and a lease
 *     (CLAIM_LEASE_SECONDS). The send's result is written only to the row
 *     whose claim token still matches; nothing else is touched. A worker that
 *     dies leaves its claim to expire, and the row is claimed again: at least
 *     once (a rare duplicate email is accepted, a silent loss never).
 *   - A failed send goes back to pending, due again after a growing wait
 *     (noticeRetryMinutes, round 3o), up to NOTICE_MAX_TRIES, then "failed"
 *     (gave up). Cloudflare "queued" is
 *     "accepted": the delivery check (lib/support.ts reconcileDeliveries)
 *     looks up its final outcome and records delivered or failed (bounced),
 *     or failed (unconfirmed) after the delivery log's 31 days. A send with
 *     no message id is "sent": it can never be confirmed.
 *   - Failed, sent, and "accepted" for more than UNCONFIRMED_HOURS rows are
 *     reported by the health check and listed in Admin > Support until an
 *     admin acknowledges them (in batches of ACK_BATCH). A chat-outage alert
 *     confirmed delivered also resolves the earlier unresolved alerts about
 *     the SAME outage (the owner was told about it after them).
 *
 * SERVER ONLY.
 */

import { randomUUID } from "node:crypto";
import { getDb, ensureNotificationOutboxTable, type NoticeKind } from "./db";
import { sendMail, mailConfigured } from "./mail";
import { renderNotice, type ChatNow } from "./notice-email";
import { accountChangeFrom, accountChangeLabel } from "./account-notice";
import { bounded, withinDeadline, type DeadlineSession } from "./db-deadline";
import { runSendQueues, type SendQueue, type Writer } from "./send-queue";
import { UNCONFIRMED_HOURS } from "./delivery-rules";

export const NOTICE_MAX_TRIES = 8;
/**
 * Round 3o: the wait before a failed send is tried again, by how many tries
 * it has had (the same steps as ticket alerts, lib/support.ts): 5 min, then
 * 15, 30, 60, 120, 240, 360. Kept in next_attempt_at, which every sender
 * checks, so a burst of admin actions during a short mail outage (each starts
 * a sender, lib/admin-notice.ts) cannot use up all NOTICE_MAX_TRIES in
 * minutes: the eight tries span about 14 hours.
 */
const NOTICE_RETRY_MINUTES = [5, 15, 30, 60, 120, 240, 360];
export function noticeRetryMinutes(attempts: number): number {
  return NOTICE_RETRY_MINUTES[Math.min(Math.max(Math.floor(attempts) || 1, 1), NOTICE_RETRY_MINUTES.length) - 1];
}
/** A claim is good this long; one send takes at most 20 s (lib/mail.ts), so a live claim is never taken over. */
export const CLAIM_LEASE_SECONDS = 120;
/** How long Cloudflare may hold an email as only "accepted" before it counts as not confirmed. */
export { UNCONFIRMED_HOURS };
/** At most this many notices are shown, and acknowledged, at once: the oldest first. */
export const ACK_BATCH = 100;
/** The longest one send can take (lib/mail.ts aborts it at 20 s): no send may START later than this before a hard stop. */
export const SEND_WORST_CASE_MS = 20_000;
/** Delivered and acknowledged rows are kept this long, then removed. Unresolved rows are never removed. */
export const NOTICE_RETENTION_DAYS = 365;

type Db = ReturnType<typeof getDb>;

export interface NoticeRow {
  id: number;
  kind: NoticeKind;
  outage_id: string | null;
  subject: string;
  details: Record<string, unknown>;
  status: string;
  failure: string | null;
  attempts: number;
  message_id: string | null;
  last_error: string | null;
  created_at: string;
  sent_at: string | null;
  acknowledged_at: string | null;
}

const iso = (v: unknown): string | null => (v ? new Date(v as string | Date).toISOString() : null);
const KIND_LABEL: Record<string, string> = { chat_outage: "Help chat outage alert", admin_action: "admin-action notice", account_change: "account-change notice" };
export const noticeLabel = (kind: string) => KIND_LABEL[kind] ?? "notification";

/** The chat's state now, from its record: only to word an alert (is ITS outage still going on?). */
export function chatNowFrom(row: Record<string, unknown> | undefined): ChatNow | null {
  try {
    if (!row?.value) return null;
    const v: unknown = JSON.parse(String(row.value));
    // Round 3o: only a record that says whether the chat is failing counts; anything else is "status unknown", never "recovered".
    if (!v || typeof v !== "object" || Array.isArray(v)) return null;
    const r = v as Record<string, unknown>;
    if (typeof r.failing !== "boolean") return null;
    return {
      outageId: typeof r.outageId === "string" && r.outageId ? r.outageId : null,
      failing: r.failing,
      lastOkAt: typeof r.lastOkAt === "string" && r.lastOkAt ? r.lastOkAt : null,
      failures: Number(r.failures) || 0,
    };
  } catch {
    return null;
  }
}

export type NoticeRun = {
  /** false: the outbox could not be worked at all (error says why). */
  processed: boolean;
  sent: number;
  failed: number;
  gaveUp: number;
  /** A row's claim was taken over before its send finished (it ran past its lease): its result was not written. */
  lostClaims: number;
  /** Claimed, but the send cut-off had passed by the time it could be sent: handed back unsent, no try counted (round 3k). */
  released?: number;
  /** Something is waiting but ALERT_EMAIL or mail is not set up. */
  notConfigured?: boolean;
  error?: string;
};

/** Where a row goes: its own recipient (an account's own copy of an account-change notice), else ALERT_EMAIL. */
type Claimed = { id: number | string; kind: NoticeKind; outage_id: string | null; subject: string; details: Record<string, unknown>; attempts: number; recipient: string | null };

/**
 * The outbox as a send queue (round 3l: lib/send-queue.ts, the one sending
 * model every outgoing email uses). Checks once that mail is set up: with no
 * mail nothing can go (null queue; `notConfigured` when something waits);
 * with no ALERT_EMAIL only rows with their own recipient can, and the owner's
 * waiting rows are reported as `notConfigured`.
 *
 * Each claim takes ONE due row (FOR UPDATE SKIP LOCKED, a random claim token
 * and a lease of CLAIM_LEASE_SECONDS; each row at most once per run) and, for
 * a chat-outage alert, reads the chat's state in the same transaction, all
 * bounded by the run's send cut-off. The send's result is written only while
 * the row still holds that claim token.
 */
export async function prepareNoticeQueue(
  opts: { max: number; kinds?: NoticeKind[] },
  /** Round 3m: bounds the preparation (the table check and the count) by its deadline. */
  session?: DeadlineSession,
): Promise<{ queue: SendQueue | null; run: NoticeRun }> {
  const run: NoticeRun = { processed: true, sent: 0, failed: 0, gaveUp: 0, lostClaims: 0 };
  const kinds = opts.kinds ?? ["chat_outage", "admin_action", "account_change"];
  try {
    await withinDeadline(ensureNotificationOutboxTable(), session?.deadline);
    const alert = (process.env.ALERT_EMAIL || "").trim();
    const mailOk = mailConfigured();
    if (!mailOk || !alert) {
      // What cannot go: everything without mail; without ALERT_EMAIL, the owner's rows (no recipient of their own).
      const [w] = await bounded(session, (tx) => tx`
        SELECT COUNT(*)::int AS n FROM notification_outbox
         WHERE status IN ('pending', 'claimed') AND kind = ANY(${kinds}::text[]) AND (${!mailOk}::boolean OR recipient IS NULL)`);
      if (Number(w?.n) > 0) {
        console.error(`[outbox] ${w.n} notification(s) are waiting, but ${mailOk ? "ALERT_EMAIL" : "mail"} is not set up.`);
        run.notConfigured = true;
      }
      if (!mailOk) return { queue: null, run };
    }
    const tried: number[] = [];
    const queue: SendQueue = {
      name: "notifications",
      max: opts.max,
      failed: (err) => {
        console.error("[outbox] could not work the notification outbox:", err);
        run.processed = false;
        run.error = err instanceof Error ? err.message : String(err);
      },
      claim: async (tx) => {
        const token = randomUUID();
        const [row] = (await tx`
          UPDATE notification_outbox
             SET status = 'claimed', claim_token = ${token}::uuid, claimed_until = NOW() + make_interval(secs => ${CLAIM_LEASE_SECONDS}),
                 attempts = attempts + 1, updated_at = NOW()
           WHERE id = (SELECT id FROM notification_outbox
                        WHERE ((status = 'pending' AND next_attempt_at <= NOW()) OR (status = 'claimed' AND claimed_until < NOW()))
                          AND kind = ANY(${kinds}::text[])
                          AND (recipient IS NOT NULL OR ${Boolean(alert)}::boolean)
                          AND NOT (id = ANY(${tried}::bigint[]))
                        ORDER BY next_attempt_at, id
                        LIMIT 1
                        FOR UPDATE SKIP LOCKED)
           RETURNING id, kind, outage_id, subject, details, attempts, recipient`) as unknown as Claimed[];
        if (!row) return null;
        const [chat] = row.kind === "chat_outage" ? await tx`SELECT value FROM site_settings WHERE key = 'support_chat_health'` : [];
        const chatNow = row.kind === "chat_outage" ? chatNowFrom(chat) : null;
        const id = Number(row.id);
        tried.push(id);
        return {
          release: async (write) => {
            await write((tx) => tx`
              UPDATE notification_outbox
                 SET status = 'pending', attempts = GREATEST(attempts - 1, 0), claim_token = NULL, claimed_until = NULL, updated_at = NOW()
               WHERE id = ${id} AND claim_token = ${token}::uuid AND status = 'claimed'`);
            run.released = (run.released ?? 0) + 1;
          },
          send: (write) => sendClaimedNotice(row, id, token, chatNow, alert, run, write),
        };
      },
    };
    return { queue, run };
  } catch (err) {
    console.error("[outbox] could not work the notification outbox:", err);
    return { queue: null, run: { ...run, processed: false, error: err instanceof Error ? err.message : String(err) } };
  }
}

/** Send one claimed row and write its result (through the queue's bounded writer, round 3m), only while it still holds `token`. */
async function sendClaimedNotice(row: Claimed, id: number, token: string, chatNow: ChatNow | null, alert: string, run: NoticeRun, write: Writer): Promise<void> {
  const to = row.recipient ?? alert;
  const mail = renderNotice(row, chatNow);
  const sent = await sendMail({ to, subject: mail.subject, text: mail.text, html: mail.html });
  if (sent.ok) {
    // Queued is accepted, not delivered (audit round 3); with no id it can never be checked: "sent".
    const status = sent.delivery === "delivered" ? "delivered" : sent.messageId ? "accepted" : "sent";
    const done = await write(async (tx) => {
      const [r] = await tx`
        UPDATE notification_outbox
           SET status = ${status}, message_id = ${sent.messageId ?? null}, sent_at = NOW(),
               outcome_at = CASE WHEN ${status} = 'delivered' THEN NOW() ELSE NULL END,
               last_error = NULL, claim_token = NULL, claimed_until = NULL, updated_at = NOW()
         WHERE id = ${id} AND claim_token = ${token}::uuid AND status = 'claimed'
         RETURNING id, kind, outage_id`;
      if (r && status === "delivered" && r.kind === "chat_outage") await resolveEarlierSameOutage(tx, id);
      return Boolean(r);
    });
    if (done) run.sent++;
    else {
      run.lostClaims++;
      console.error(`[outbox] notification ${id} was sent, but its claim had been taken over meanwhile; its result was not written (it may be sent twice).`);
    }
    return;
  }
  const err = (sent.error ?? "send failed").slice(0, 500);
  const r = await write((tx) => recordNoticeSendFailure(tx, id, token, row.attempts, err));
  if (!r) run.lostClaims++;
  else if (r.status === "failed") {
    run.gaveUp++;
    console.error(`[outbox] gave up on notification ${id} (${noticeLabel(row.kind)}) after ${NOTICE_MAX_TRIES} tries: ${err}. Reported by the health check until acknowledged.`);
  } else {
    run.failed++;
    console.error(`[outbox] notification ${id} (${noticeLabel(row.kind)}) did not send (try ${row.attempts}): ${err}`);
  }
}

/**
 * A send failed: back to pending, not due again until its retry wait
 * (noticeRetryMinutes, round 3o) has passed, or "failed" (gave up) after
 * NOTICE_MAX_TRIES. Only while the row still holds this claim. `attempts` is
 * the row's count including this try (the claim adds it). Null when the
 * claim had been taken over.
 */
export async function recordNoticeSendFailure(tx: Db, id: number, token: string, attempts: number, err: string): Promise<{ status: string } | null> {
  const [r] = await tx`
    UPDATE notification_outbox
       SET status = CASE WHEN attempts >= ${NOTICE_MAX_TRIES} THEN 'failed' ELSE 'pending' END,
           failure = CASE WHEN attempts >= ${NOTICE_MAX_TRIES} THEN 'gave_up' ELSE NULL END,
           last_error = ${err}, next_attempt_at = NOW() + make_interval(mins => ${noticeRetryMinutes(attempts)}),
           claim_token = NULL, claimed_until = NULL, updated_at = NOW()
     WHERE id = ${id} AND claim_token = ${token}::uuid AND status = 'claimed'
     RETURNING status`;
  return r ? { status: String(r.status) } : null;
}

/**
 * Send due notifications on their own (after an admin action or an account
 * change, lib/admin-notice.ts sendNoticesSoon). No send STARTS at or after
 * `startBy` (epoch ms), so with startBy = hard stop - SEND_WORST_CASE_MS the
 * last one ends before the stop. Each row is tried at most once per call.
 * The support-alerts cron does not call this: it works the outbox together
 * with the other queues (lib/send-queue.ts runSendQueues).
 */
export async function processNotices(opts: { max: number; startBy: number; kinds?: NoticeKind[] }): Promise<NoticeRun> {
  const { queue, run } = await prepareNoticeQueue(opts);
  if (queue) await runSendQueues([queue], { startBy: opts.startBy, start: 0 });
  return run;
}

/**
 * A chat-outage alert was delivered: the owner was told about that outage, so
 * the earlier alerts about the SAME outage that are unresolved (accepted,
 * sent, failed) are resolved. Alerts about other outages, later alerts and
 * waiting (pending) ones are not touched.
 */
async function resolveEarlierSameOutage(tx: Db, deliveredId: number): Promise<void> {
  await tx`
    UPDATE notification_outbox o
       SET status = 'acknowledged', acknowledged_at = NOW(),
           acknowledged_by = 'resolved: a later alert about the same outage was delivered (#' || d.id || ')', updated_at = NOW()
      FROM notification_outbox d
     WHERE d.id = ${deliveredId} AND d.kind = 'chat_outage' AND d.outage_id IS NOT NULL
       AND o.kind = 'chat_outage' AND o.outage_id = d.outage_id AND o.id < d.id
       AND o.status IN ('accepted', 'sent', 'failed')`;
}

// ------------------------------------------------------------ acknowledging

export interface NoticeNeedingAck {
  id: number;
  kind: NoticeKind;
  /** The row's status as shown; the acknowledgement must match it. */
  status: string;
  reason: "bounced" | "gave-up" | "unconfirmed";
  /** For "unconfirmed": never confirmable (no id), accepted too long, or no outcome within the log's 31 days. */
  how: "no-message-id" | "accepted-too-long" | "no-outcome" | null;
  at: string;
  subject: string;
  error: string | null;
  /** Round 3l: sent to the account's own address (an account-change notice's own copy), not to ALERT_EMAIL. */
  toAccount: boolean;
  /**
   * Round 3m, account-change notices only: which account (its number, never
   * its address) and which change, so an admin can follow it up. Only the
   * admin-only Admin > Support view shows it.
   */
  account: { userId: number; change: string } | null;
  /**
   * Round 3o, admin-action notices only: what was done, to what, and by whom
   * (the admin's sign-in email), as frozen in the notice, so the owner knows
   * what they are acknowledging. Only the admin-only Admin > Support view shows it.
   */
  adminAction: { action: string; target: string; actor: string; at: string | null } | null;
}

function needingAckFrom(r: Record<string, unknown>): NoticeNeedingAck {
  const failure = r.failure as string | null;
  const status = String(r.status);
  const reason = failure === "bounced" ? "bounced" : failure === "gave_up" ? "gave-up" : "unconfirmed";
  const how = reason !== "unconfirmed" ? null : status === "sent" ? "no-message-id" : status === "accepted" ? "accepted-too-long" : "no-outcome";
  return {
    id: Number(r.id),
    kind: r.kind as NoticeKind,
    status,
    reason,
    how,
    at: iso(r.sent_at) ?? iso(r.created_at) ?? "",
    subject: String(r.subject ?? ""),
    error: (r.last_error as string | null) ?? null,
    toAccount: r.to_account === true,
    account: accountOf(r),
    adminAction: adminActionOf(r),
  };
}

function adminActionOf(r: Record<string, unknown>): NoticeNeedingAck["adminAction"] {
  if (r.kind !== "admin_action") return null;
  const d = (r.details ?? {}) as Record<string, unknown>;
  const text = (v: unknown, max: number) => (typeof v === "string" ? v.trim().slice(0, max) : "");
  const action = text(d.action, 200);
  const target = text(d.target, 300);
  const actor = text(d.actor, 200);
  if (!action && !target && !actor) return null;
  return { action: action || "An admin action", target, actor, at: text(d.at, 40) || null };
}

function accountOf(r: Record<string, unknown>): NoticeNeedingAck["account"] {
  if (r.kind !== "account_change") return null;
  const d = (r.details ?? {}) as Record<string, unknown>;
  const userId = Number(d.userId);
  const change = accountChangeFrom(d.change);
  if (!Number.isInteger(userId) || userId <= 0) return null;
  return { userId, change: change ? accountChangeLabel(change) : "an account change" };
}

/** Rows that need an admin to acknowledge them, newest first. */
export async function noticesNeedingAck(): Promise<NoticeNeedingAck[]> {
  await ensureNotificationOutboxTable();
  const rows = await getDb()`
    SELECT id, kind, status, failure, subject, last_error, created_at, sent_at, (recipient IS NOT NULL) AS to_account,
           CASE WHEN kind IN ('account_change', 'admin_action') THEN details ELSE NULL END AS details
      FROM notification_outbox
     WHERE acknowledged_at IS NULL
       AND (status IN ('failed', 'sent') OR (status = 'accepted' AND sent_at < NOW() - make_interval(hours => ${UNCONFIRMED_HOURS})))
     ORDER BY COALESCE(sent_at, created_at) DESC, id DESC`;
  return rows.map(needingAckFrom);
}

/**
 * "I know about it" for EXACTLY the notices shown (each id with the status it
 * had): all of them in one transaction, or none if any changed meanwhile or
 * no longer needs it (false). A final one (failed, sent) becomes
 * "acknowledged"; one still "accepted" keeps being checked, so a later bounce
 * is reported again.
 */
export async function acknowledgeNotices(by: string, shown: { id: number; status: string }[]): Promise<boolean> {
  if (!shown.length || shown.length > ACK_BATCH) return false;
  await ensureNotificationOutboxTable();
  const ids = shown.map((s) => s.id);
  return bounded(undefined, async (tx) => {
    const rows = await tx`
      SELECT id, status, acknowledged_at, (status = 'accepted' AND sent_at < NOW() - make_interval(hours => ${UNCONFIRMED_HOURS})) AS overdue
        FROM notification_outbox WHERE id = ANY(${ids}::bigint[]) FOR UPDATE`;
    const byId = new Map(rows.map((r) => [Number(r.id), r]));
    for (const s of shown) {
      const r = byId.get(s.id);
      const needs = r && !r.acknowledged_at && (r.status === "failed" || r.status === "sent" || (r.status === "accepted" && r.overdue));
      if (!r || !needs || r.status !== s.status) return false;
    }
    await tx`
      UPDATE notification_outbox
         SET status = CASE WHEN status IN ('failed', 'sent') THEN 'acknowledged' ELSE status END,
             acknowledged_by = ${by.slice(0, 200)}, acknowledged_at = NOW(), updated_at = NOW()
       WHERE id = ANY(${ids}::bigint[])`;
    console.error(`[outbox] ${by} acknowledged ${ids.length} notification(s): ${ids.join(", ")}.`);
    return true;
  });
}

// ------------------------------------------------------------ health

export interface NoticeHealth {
  /** Waiting to be sent (pending or claimed). */
  waiting: number;
  /** The oldest waiting one, minutes since it was queued. */
  oldestWaitingMinutes: number | null;
  /** Per kind: the most failed sends any row waiting to retry has had, and the oldest waiting one's age in minutes. */
  byKind: Record<string, { failedTries: number; oldestWaitingMinutes: number | null }>;
  needing: NoticeNeedingAck[];
  /** Per kind: the newest row's status (for the health JSON), and whether one is waiting. */
  chat: { waiting: boolean; waitingSince: string | null; tries: number; lastError: string | null; newestStatus: string | null; gaveUpUnacked: boolean };
}

export async function noticeHealth(): Promise<NoticeHealth> {
  await ensureNotificationOutboxTable();
  const sql = getDb();
  const [w] = await sql`
    SELECT COUNT(*)::int AS n, MIN(created_at) AS oldest
      FROM notification_outbox WHERE status IN ('pending', 'claimed')`;
  // A pending row's attempts are its failed sends (a claimed one's include the send under way).
  const k = await sql`
    SELECT kind, COALESCE(MAX(attempts) FILTER (WHERE status = 'pending'), 0)::int AS failed, MIN(created_at) AS oldest
      FROM notification_outbox WHERE status IN ('pending', 'claimed') GROUP BY kind`;
  const minutes = (v: unknown) => (v ? Math.floor((Date.now() - new Date(v as string).getTime()) / 60_000) : null);
  const [c] = await sql`
    SELECT (SELECT MIN(created_at) FROM notification_outbox WHERE kind = 'chat_outage' AND status IN ('pending', 'claimed')) AS waiting_since,
           (SELECT COALESCE(MAX(attempts), 0)::int FROM notification_outbox WHERE kind = 'chat_outage' AND status = 'pending') AS tries,
           (SELECT last_error FROM notification_outbox WHERE kind = 'chat_outage' AND status IN ('pending', 'claimed') ORDER BY id LIMIT 1) AS last_error,
           (SELECT status FROM notification_outbox WHERE kind = 'chat_outage' AND status NOT IN ('pending', 'claimed') ORDER BY id DESC LIMIT 1) AS newest,
           EXISTS (SELECT 1 FROM notification_outbox WHERE kind = 'chat_outage' AND failure = 'gave_up' AND acknowledged_at IS NULL) AS gave_up`;
  const needing = await noticesNeedingAck();
  return {
    waiting: Number(w?.n) || 0,
    oldestWaitingMinutes: minutes(w?.oldest),
    byKind: Object.fromEntries(k.map((r) => [String(r.kind), { failedTries: Number(r.failed) || 0, oldestWaitingMinutes: minutes(r.oldest) }])),
    needing,
    chat: {
      waiting: Boolean(c?.waiting_since),
      waitingSince: iso(c?.waiting_since),
      tries: Number(c?.tries) || 0,
      lastError: (c?.last_error as string | null) ?? null,
      newestStatus: (c?.newest as string | null) ?? null,
      gaveUpUnacked: c?.gave_up === true,
    },
  };
}

// ------------------------------------------------------------ the delivery check

/** "Accepted" notifications to look up, the ones checked longest ago first (never-checked first). */
export async function noticesAwaitingDelivery(session: DeadlineSession | undefined, limit: number): Promise<{ id: number; messageId: string; at: string }[]> {
  if (limit <= 0) return [];
  // One read: bounded by the run's deadline when it has one, a plain statement (no transaction) otherwise.
  const read = (tx: Db) => tx`
    SELECT id, message_id, sent_at FROM notification_outbox
     WHERE status = 'accepted' AND message_id IS NOT NULL
     ORDER BY delivery_checked_at ASC NULLS FIRST, id ASC
     LIMIT ${limit}`;
  const rows = session ? await bounded(session, read) : await read(getDb());
  return rows.map((r) => ({ id: Number(r.id), messageId: String(r.message_id), at: iso(r.sent_at) ?? "" }));
}

export type NoticeOutcome = "delivered" | "unconfirmed" | { bounced: string };

/**
 * Record final outcomes (one transaction: the caller passes a small batch,
 * lib/support.ts NOTICE_WRITE_BATCH, round 3k), and stamp every row looked up
 * (`looked`) so the next run takes others first. Each outcome applies only
 * while the row still holds that message id as "accepted", so recording it
 * twice (an uncertain commit checked again) changes nothing the second time.
 *
 * Round 3l: a row another worker holds locked right now is SKIPPED (FOR
 * UPDATE SKIP LOCKED), never waited for: only it is put off (not recorded,
 * not stamped, so it comes first next run; counted in `busy`), and the rest
 * of the batch is written. Any other lock wait (an earlier alert about the
 * same outage being resolved) is capped by `lockWaitMs`.
 */
export async function recordNoticeOutcomes(
  session: DeadlineSession | undefined,
  outcomes: { id: number; messageId: string; outcome: NoticeOutcome }[],
  looked: number[],
  opts: { lockWaitMs?: number } = {},
): Promise<{ delivered: number; bounced: number; unconfirmed: number; busy: number }> {
  const tally = { delivered: 0, bounced: 0, unconfirmed: 0, busy: 0 };
  const bounces: string[] = [];
  await bounded(
    session,
    async (tx) => {
      tally.delivered = tally.bounced = tally.unconfirmed = tally.busy = 0;
      bounces.length = 0;
      const ids = [...new Set([...outcomes.map((o) => o.id), ...looked])];
      if (!ids.length) return;
      // The rows free right now; a locked one is left alone (one row never holds up the batch).
      const free = new Set((await tx`SELECT id FROM notification_outbox WHERE id = ANY(${ids}::bigint[]) FOR UPDATE SKIP LOCKED`).map((r) => Number(r.id)));
      tally.busy = ids.filter((id) => !free.has(id)).length;
      for (const o of outcomes) {
        if (!free.has(o.id)) continue;
        const delivered = o.outcome === "delivered";
        const bounce = typeof o.outcome === "object" ? o.outcome.bounced.slice(0, 300) : null;
        // Delivered; bounced (news: any earlier acknowledgement was for an unknown
        // outcome, so it is dropped); or no outcome within the log's 31 days
        // (failed "unconfirmed", or resolved if an admin already acknowledged it).
        const [row] = await tx`
          UPDATE notification_outbox
             SET status = CASE
                            WHEN ${delivered}::boolean THEN 'delivered'
                            WHEN ${bounce === null}::boolean AND acknowledged_at IS NOT NULL THEN 'acknowledged'
                            ELSE 'failed' END,
                 failure = CASE WHEN ${delivered}::boolean THEN NULL WHEN ${bounce !== null}::boolean THEN 'bounced' ELSE 'unconfirmed' END,
                 last_error = CASE WHEN ${delivered}::boolean THEN NULL WHEN ${bounce !== null}::boolean THEN ${`bounced at the mail server (${bounce ?? ""})`} ELSE 'no final outcome in the delivery log within 31 days' END,
                 acknowledged_at = CASE WHEN ${bounce !== null}::boolean THEN NULL ELSE acknowledged_at END,
                 acknowledged_by = CASE WHEN ${bounce !== null}::boolean THEN NULL ELSE acknowledged_by END,
                 outcome_at = NOW(), updated_at = NOW()
           WHERE id = ${o.id} AND message_id = ${o.messageId} AND status = 'accepted'
           RETURNING id, kind`;
        if (!row) continue;
        if (delivered) {
          tally.delivered++;
          if (row.kind === "chat_outage") await resolveEarlierSameOutage(tx, o.id);
        } else if (bounce !== null) {
          tally.bounced++;
          bounces.push(`${noticeLabel(String(row.kind))} #${o.id}: ${bounce}`);
        } else tally.unconfirmed++;
      }
      const stamp = looked.filter((id) => free.has(id));
      if (stamp.length) await tx`UPDATE notification_outbox SET delivery_checked_at = NOW() WHERE id = ANY(${stamp}::bigint[])`;
    },
    { lockWaitMs: opts.lockWaitMs },
  );
  for (const b of bounces) console.error(`[outbox] a notification BOUNCED (${b}); its recipient was not told by it. Reported by the health check until acknowledged.`);
  return tally;
}

/** Remove delivered and acknowledged rows older than NOTICE_RETENTION_DAYS. Unresolved rows stay. */
export async function purgeResolvedNotices(session?: DeadlineSession): Promise<number> {
  await withinDeadline(ensureNotificationOutboxTable(), session?.deadline);
  // Round 3m: bounded by the caller's deadline, and a row someone holds is skipped (next run takes it), never waited for.
  const rows = await bounded(
    session,
    (tx) => tx`
      DELETE FROM notification_outbox
       WHERE id IN (SELECT id FROM notification_outbox
                     WHERE status IN ('delivered', 'acknowledged') AND updated_at < NOW() - make_interval(days => ${NOTICE_RETENTION_DAYS})
                     FOR UPDATE SKIP LOCKED)
       RETURNING id`,
    { lockWaitMs: 2_000 },
  );
  return rows.length;
}
