/**
 * Whether the support chat can actually answer, kept where the owner can see it.
 *
 * Added 2026-10-13. The chat's AI provider account had been closed and the
 * chat failed every question for weeks, because a failed answer was only ever
 * a console line. A failure is recorded in site_settings ("support_chat_health")
 * and ALERT_EMAIL is told (at most once every six hours while it lasts).
 *
 * Audit round 2 (ChatGPT M1): the record is SAVED FIRST and the email is NOT
 * sent from the chat request: it is queued, and the support-alerts cron sends
 * it and retries a failed send. A later successful answer ends the outage but
 * never drops an alert that has not been sent: that email then says the chat
 * was down and has recovered.
 *
 * Audit round 3j: the alerts are no longer kept in this record. Each alert is
 * its own row in the notification outbox (lib/outbox.ts), with the details of
 * ITS outage frozen in it, claimed and completed per row: a second outage can
 * no longer overwrite the first one's waiting alert, and a send finishing for
 * one outage can no longer clear another's. This record keeps only the chat's
 * own state, and each outage episode's id (outageId), which every alert row
 * carries. The row is written in the same locked transaction that records the
 * failure. Alert state left in this record by earlier code is moved into rows
 * the first time the record is touched (migrateLegacyChatAlerts).
 *
 * Read-modify-write runs under a transaction-level advisory lock, so the chat
 * route and the cron never overwrite each other's changes.
 *
 * Nothing here may break the chat: the chat-side functions (recordChatFailure,
 * recordChatSuccess) swallow their errors. Everything else does NOT (audit
 * round 2h): readChatHealth says plainly when the record could not be read
 * ({ok: false}), and the health endpoint and the cron report that as a
 * failure, never as "healthy, nothing owed".
 *
 * SERVER ONLY.
 */

import { randomUUID } from "node:crypto";
import { getDb, ensureSettingsTable, ensureNotificationOutboxTable, insertNoticeTx } from "./db";
import { bounded, withinDeadline, type DeadlineSession } from "./db-deadline";
import { noticeHealth, NOTICE_MAX_TRIES, UNCONFIRMED_HOURS } from "./outbox";

export { UNCONFIRMED_HOURS };
export const ALERT_MAX_TRIES = NOTICE_MAX_TRIES;

const KEY = "support_chat_health";
const ALERT_EVERY_MS = 6 * 60 * 60_000;

type Db = ReturnType<typeof getDb>;

/** The chat's own state (stored). */
export interface ChatState {
  failing: boolean;
  /** When the current (or last) run of failures started. */
  firstFailureAt: string | null;
  lastFailureAt: string | null;
  /** Failed answers since firstFailureAt. */
  failures: number;
  lastReason: string | null;
  lastBilling: boolean;
  lastOkAt: string | null;
  /** The outage episode now (or last) under way (round 3i): set when an outage starts, kept through its recovery. */
  outageId?: string | null;
}

/**
 * The chat's state plus a summary of its alerts, read from the outbox (round
 * 3j: derived, never stored here): for the health check's JSON.
 */
export interface ChatHealth extends ChatState {
  /** A chat-outage alert is waiting to be sent. */
  alertPending: boolean;
  alertPendingSince: string | null;
  alertTries: number;
  alertLastError: string | null;
  /** An alert whose sending attempts ran out, not yet acknowledged. */
  alertGaveUp: boolean;
  /** The newest finished alert's status in the outbox (accepted, sent, delivered, failed, acknowledged). */
  lastAlertStatus: string | null;
}

const HEALTHY: ChatState = {
  failing: false,
  firstFailureAt: null,
  lastFailureAt: null,
  failures: 0,
  lastReason: null,
  lastBilling: false,
  lastOkAt: null,
  outageId: null,
};

/** Alert fields earlier code kept in the record (round 2 to round 3i); moved into outbox rows (round 3j). */
const LEGACY_KEYS = [
  "lastAlertAt",
  "alertPending",
  "alertPendingSince",
  "alertTries",
  "alertLastError",
  "alertGaveUp",
  "lastAlertMessageId",
  "lastAlertDelivery",
  "lastAlertChecked",
  "lastAlertBounce",
  "lastAlertOutage",
  "earlierAlerts",
] as const;

type Raw = Record<string, unknown>;

/** The stored record (with any legacy alert fields still in it); null when it is there but unreadable. No record yet = healthy. */
function parse(raw: unknown): Raw | null {
  if (!raw) return { ...HEALTHY };
  try {
    const v = JSON.parse(String(raw));
    return v && typeof v === "object" && !Array.isArray(v) ? { ...HEALTHY, ...(v as Raw) } : null;
  } catch {
    return null;
  }
}

function stateOf(v: Raw): ChatState {
  return {
    failing: v.failing === true,
    firstFailureAt: (v.firstFailureAt as string | null) ?? null,
    lastFailureAt: (v.lastFailureAt as string | null) ?? null,
    failures: Number(v.failures) || 0,
    lastReason: (v.lastReason as string | null) ?? null,
    lastBilling: v.lastBilling === true,
    lastOkAt: (v.lastOkAt as string | null) ?? null,
    outageId: (v.outageId as string | null) ?? null,
  };
}

const hasLegacy = (v: Raw) => LEGACY_KEYS.some((k) => k in v);

/** The outage under way; a record from before outage ids gets a pseudo-id from its first failure. */
function currentOutage(s: ChatState): string | null {
  return s.outageId || (s.firstFailureAt ? `legacy-outage:${s.firstFailureAt}` : null);
}

/**
 * Move alert state that earlier code kept in this record into outbox rows
 * (round 3j), inside the caller's locked transaction, so it is removed from
 * the record exactly when the rows exist. Every row has a dedupe key, so
 * running it twice adds nothing. Nothing is dropped: a waiting alert stays
 * waiting (with its tries), one given up on stays failed, and every alert
 * whose delivery was unresolved keeps its state, message id and any
 * acknowledgement. The last alert sent by code that kept no delivery state
 * is carried over as resolved history (it keeps the six-hour rhythm).
 */
async function migrateLegacyChatAlerts(tx: Db, v: Raw, s: ChatState): Promise<number> {
  const outage = currentOutage(s);
  const details = { reason: s.lastReason, billing: s.lastBilling, firstFailureAt: s.firstFailureAt, failures: s.failures, outageId: outage, carriedOver: true };
  let added = 0;
  const put = async (r: {
    dedupe: string;
    outage: string | null;
    status: string;
    failure?: string | null;
    attempts?: number;
    messageId?: string | null;
    lastError?: string | null;
    createdAt?: string | null;
    sentAt?: string | null;
    ackBy?: string | null;
    ackAt?: string | null;
  }) => {
    const rows = await tx`
      INSERT INTO notification_outbox (kind, outage_id, dedupe_key, subject, details, status, failure, attempts, message_id, last_error,
                                       created_at, sent_at, acknowledged_by, acknowledged_at)
      VALUES ('chat_outage', ${r.outage}, ${r.dedupe}, '[makobot.com] The Help chat cannot answer', ${tx.json(details as never)}, ${r.status},
              ${r.failure ?? null}, ${r.attempts ?? 0}, ${r.messageId ?? null}, ${r.lastError ?? null},
              COALESCE(${r.createdAt ?? null}::timestamptz, NOW()), ${r.sentAt ?? null}::timestamptz, ${r.ackBy ?? null}, ${r.ackAt ?? null}::timestamptz)
      ON CONFLICT (dedupe_key) DO NOTHING RETURNING id`;
    added += rows.length;
  };
  // An alert that was sent: its delivery state as the record had it.
  const sentAlert = async (a: { at: string; outage?: unknown; messageId?: unknown; delivery?: unknown; bounce?: unknown; checked?: unknown }) => {
    const d = a.delivery;
    const id = typeof a.messageId === "string" && a.messageId ? a.messageId : null;
    const checked = a.checked && typeof a.checked === "object" ? (a.checked as { by?: string; at?: string }) : null;
    // Its outage as recorded; with none (code before outage ids) an outage of its own, so no other alert's
    // delivery resolves it: only its own outcome or an acknowledgement (round 3i).
    const o = typeof a.outage === "string" && a.outage ? a.outage : `legacy-alert:${a.at}`;
    // History only (no delivery state): counted under the record's outage when sent during it, for the six-hour rhythm.
    const during = outage && s.firstFailureAt && a.at >= s.firstFailureAt ? outage : o;
    const base = { dedupe: `legacy:alert:${a.at}`, outage: o, createdAt: a.at, sentAt: a.at, messageId: id, ackBy: checked?.by ?? null, ackAt: checked?.at ?? null };
    if (d === "delivered") return put({ ...base, status: "delivered" });
    if (d === "bounced") return put({ ...base, status: checked ? "acknowledged" : "failed", failure: "bounced", lastError: typeof a.bounce === "string" ? a.bounce : "bounced" });
    if (d === "unconfirmed") return put({ ...base, ...(id ? { status: checked ? "acknowledged" : "failed", failure: "unconfirmed" } : { status: checked ? "acknowledged" : "sent" }) });
    if (d === "accepted") return put({ ...base, status: id ? "accepted" : checked ? "acknowledged" : "sent" });
    // Sent by code that kept no delivery state: history only, resolved.
    return put({ ...base, outage: during, status: "acknowledged", ackBy: "carried over: sent before delivery was tracked", ackAt: new Date().toISOString() });
  };
  if (typeof v.lastAlertAt === "string" && v.lastAlertAt)
    await sentAlert({ at: v.lastAlertAt, outage: v.lastAlertOutage, messageId: v.lastAlertMessageId, delivery: v.lastAlertDelivery, bounce: v.lastAlertBounce, checked: v.lastAlertChecked });
  for (const a of Array.isArray(v.earlierAlerts) ? (v.earlierAlerts as Raw[]) : []) if (a && typeof a.at === "string") await sentAlert(a as { at: string });
  if (v.alertPending === true)
    await put({
      dedupe: `legacy:pending:${String(v.alertPendingSince ?? s.firstFailureAt ?? "")}`,
      outage,
      status: "pending",
      attempts: Number(v.alertTries) || 0,
      lastError: (v.alertLastError as string | null) ?? null,
      createdAt: (v.alertPendingSince as string | null) ?? s.firstFailureAt,
    });
  else if (v.alertGaveUp === true)
    await put({ dedupe: `legacy:gave_up:${s.firstFailureAt ?? ""}`, outage, status: "failed", failure: "gave_up", attempts: Number(v.alertTries) || 0, lastError: (v.alertLastError as string | null) ?? "sending attempts ran out" });
  console.error(`[support-chat] moved the chat-outage alert state out of the chat health record into the notification outbox (${added} row(s)).`);
  return added;
}

/**
 * Read, change and save the record in one locked transaction (any legacy
 * alert state is moved to the outbox first, round 3j). `queue` runs in the
 * same transaction with the saved state, to add an outbox row. With a
 * `session` (the delivery check's), everything is bounded by its deadline.
 */
async function update(
  change: (s: ChatState) => ChatState | null,
  opts: { session?: DeadlineSession; queue?: (tx: Db, s: ChatState) => Promise<void> } = {},
): Promise<ChatState> {
  // Both tables first, outside the lock (once per instance), bounded like the rest.
  await withinDeadline(Promise.all([ensureSettingsTable(), ensureNotificationOutboxTable()]), opts.session?.deadline);
  return bounded(opts.session, async (tx) => {
    await tx`SELECT pg_advisory_xact_lock(hashtext('makobot.chat-health'))`;
    const [row] = await tx`SELECT value FROM site_settings WHERE key = ${KEY}`;
    // An unreadable record is replaced by the next write (logged), so a
    // corrupt value cannot stop failures being recorded.
    const parsed = parse(row?.value);
    if (!parsed) console.error("[support-chat] the chat health record was unreadable; it is being rewritten.");
    const raw = parsed ?? { ...HEALTHY };
    let before = stateOf(raw);
    const legacy = hasLegacy(raw);
    if (legacy) {
      await migrateLegacyChatAlerts(tx, raw, before);
      before = { ...before, outageId: currentOutage(before) };
    }
    const changed = change(before);
    const after = changed ?? before;
    if (changed && opts.queue) await opts.queue(tx, after);
    if (!changed && !legacy) return before;
    await tx`INSERT INTO site_settings (key, value, updated_at) VALUES (${KEY}, ${JSON.stringify(after)}, NOW())
             ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = NOW()`;
    return after;
  });
}

/** The record (and its alerts' summary from the outbox), or why it could not be read: never "healthy" by default (audit round 2h). */
export type ChatHealthRead = { ok: true; health: ChatHealth } | { ok: false; reason: string };

/**
 * The support-alerts cron's check before it sends (round 3m), bounded by
 * `session`'s deadline: the record is readable, and any alert state earlier
 * code left in it is moved into the outbox first. Never throws.
 */
export async function checkChatRecord(session?: DeadlineSession): Promise<{ ok: true } | { ok: false; reason: string }> {
  try {
    await withinDeadline(ensureSettingsTable(), session?.deadline);
    const [row] = await bounded(session, (tx) => tx`SELECT value FROM site_settings WHERE key = ${KEY}`);
    const raw = parse(row?.value);
    if (!raw) return { ok: false, reason: "the Help chat health record is unreadable" };
    if (hasLegacy(raw)) await update(() => null, { session });
    return { ok: true };
  } catch (err) {
    console.error("[support-chat] could not read the chat health record:", err);
    return { ok: false, reason: "the Help chat health record could not be read" };
  }
}

export async function readChatHealth(): Promise<ChatHealthRead> {
  try {
    await ensureSettingsTable();
    const [row] = await getDb()`SELECT value FROM site_settings WHERE key = ${KEY}`;
    let raw = parse(row?.value);
    if (!raw) return { ok: false, reason: "the Help chat health record is unreadable" };
    // Alert state from earlier code still in the record: move it now (round 3j), then read again.
    if (hasLegacy(raw)) raw = { ...(await update(() => null)) };
    const n = await noticeHealth();
    return {
      ok: true,
      health: {
        ...stateOf(raw),
        alertPending: n.chat.waiting,
        alertPendingSince: n.chat.waitingSince,
        alertTries: n.chat.tries,
        alertLastError: n.chat.lastError,
        alertGaveUp: n.chat.gaveUpUnacked,
        lastAlertStatus: n.chat.newestStatus,
      },
    };
  } catch (err) {
    console.error("[support-chat] could not read the chat health record:", err);
    return { ok: false, reason: "the Help chat health record could not be read" };
  }
}

/**
 * Queue this outage's alert when one is due (round 3j), in the transaction
 * that records the failure. Due: no alert for THIS outage is waiting, none was
 * queued in the last six hours, and its sending attempts have not run out
 * (round 2b: more failed questions in the same outage do not start the alert
 * again; a new outage does). The row freezes this outage's details.
 */
async function queueChatAlertIfDue(tx: Db, s: ChatState): Promise<void> {
  const outage = currentOutage(s);
  if (!s.failing || !outage) return;
  const rows = await tx`SELECT status, failure, created_at FROM notification_outbox WHERE kind = 'chat_outage' AND outage_id = ${outage}`;
  if (rows.some((r) => r.status === "pending" || r.status === "claimed")) return;
  if (rows.some((r) => r.failure === "gave_up")) return;
  if (rows.some((r) => Date.now() - new Date(r.created_at as string).getTime() < ALERT_EVERY_MS)) return;
  await insertNoticeTx(tx, {
    kind: "chat_outage",
    outageId: outage,
    dedupeKey: `chat:${outage}:${rows.length}`,
    subject: "[makobot.com] The Help chat cannot answer",
    details: { reason: s.lastReason, billing: s.lastBilling, firstFailureAt: s.firstFailureAt, failures: s.failures, outageId: outage },
  });
}

/** A question could not be answered. Records it, and queues this outage's alert when one is due. */
export async function recordChatFailure(reason: string, billing: boolean): Promise<void> {
  try {
    const now = new Date();
    await update(
      (s) => {
        const newOutage = !s.failing;
        return {
          ...s,
          failing: true,
          firstFailureAt: newOutage ? now.toISOString() : s.firstFailureAt,
          // Round 3i: a new outage episode gets its own id; within one it stays.
          outageId: newOutage ? `outage:${now.toISOString()}:${randomUUID().slice(0, 8)}` : currentOutage(s),
          lastFailureAt: now.toISOString(),
          failures: newOutage ? 1 : s.failures + 1,
          lastReason: reason,
          lastBilling: billing,
        };
      },
      { queue: queueChatAlertIfDue },
    );
  } catch (err) {
    console.error("[support-chat] could not record the failure:", err);
  }
}

/**
 * A question was answered. Writes only when this ends a run of failures, so a
 * healthy chat costs no database write per question. A queued alert stays
 * queued (it will say the chat has recovered).
 */
export async function recordChatSuccess(): Promise<void> {
  try {
    await ensureSettingsTable();
    const [row] = await getDb()`SELECT value FROM site_settings WHERE key = ${KEY}`;
    const raw = parse(row?.value);
    // Unreadable: nothing to do from the chat request (the cron and the health check report it).
    if (!raw || raw.failing !== true) return;
    await update((s) => (s.failing ? { ...s, failing: false, lastOkAt: new Date().toISOString() } : null));
  } catch (err) {
    console.error("[support-chat] could not record the recovery:", err);
  }
}
