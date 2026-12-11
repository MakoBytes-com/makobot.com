/**
 * Whether the support chat can actually answer, kept where the owner can see it.
 *
 * Added 2026-10-13. The chat's AI provider account had been closed and the
 * chat failed every question for weeks, because a failed answer was only ever
 * a console line. A failure is recorded in site_settings ("support_chat_health")
 * and ALERT_EMAIL is told (at most once every six hours while it lasts).
 *
 * Audit round 2 (ChatGPT M1): the record is SAVED FIRST and the email is NOT
 * sent from the chat request any more. The chat route only marks an alert as
 * owed (`alertPending`); the support-alerts cron (every 10 minutes) sends it
 * and retries a failed send, up to ALERT_MAX_TRIES. A later successful
 * answer ends the outage but never clears an alert that has not been
 * delivered: that email then says the chat was down and has recovered. So
 * the chat request's own time (two model attempts of up to 25 s each) never
 * has an email send added to it, and a send failure never loses the record.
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

import { getDb, ensureSettingsTable } from "./db";
import { sendMail, mailConfigured } from "./mail";
import { renderEmail } from "./email-template";

const KEY = "support_chat_health";
const ALERT_EVERY_MS = 6 * 60 * 60_000;
export const ALERT_MAX_TRIES = 8;
const BILLING_URL = "https://console.anthropic.com/settings/billing";

export interface ChatHealth {
  failing: boolean;
  /** When the current (or last) run of failures started. */
  firstFailureAt: string | null;
  lastFailureAt: string | null;
  /** Failed answers since firstFailureAt. */
  failures: number;
  lastReason: string | null;
  lastBilling: boolean;
  lastAlertAt: string | null;
  lastOkAt: string | null;
  /** An alert is owed and has not been delivered yet. */
  alertPending: boolean;
  /** When the owed alert became owed (for the health check's "overdue", even before a first try). */
  alertPendingSince: string | null;
  alertTries: number;
  alertLastError: string | null;
  /**
   * Gave up after ALERT_MAX_TRIES. While set, no new alert is owed for the
   * SAME outage (ChatGPT round 2b: more failed questions used to start the
   * alert again from zero, keeping the cron red for ever). A successful
   * answer ends the outage; the next failure after it is a new outage and
   * starts fresh. The health check reports it until a day after the last
   * failure.
   */
  alertGaveUp: boolean;
}

const HEALTHY: ChatHealth = {
  failing: false,
  firstFailureAt: null,
  lastFailureAt: null,
  failures: 0,
  lastReason: null,
  lastBilling: false,
  lastAlertAt: null,
  lastOkAt: null,
  alertPending: false,
  alertPendingSince: null,
  alertTries: 0,
  alertLastError: null,
  alertGaveUp: false,
};

/** The stored record; null when it is there but unreadable. No record yet = healthy. */
function parse(raw: unknown): ChatHealth | null {
  if (!raw) return { ...HEALTHY };
  try {
    const v = JSON.parse(String(raw));
    return v && typeof v === "object" && !Array.isArray(v) ? { ...HEALTHY, ...(v as Partial<ChatHealth>) } : null;
  } catch {
    return null;
  }
}

/** Read, change and save the record in one locked transaction. */
async function update(change: (h: ChatHealth) => ChatHealth | null): Promise<ChatHealth> {
  await ensureSettingsTable();
  return getDb().begin(async (tx) => {
    await tx`SELECT pg_advisory_xact_lock(hashtext('makobot.chat-health'))`;
    const [row] = await tx`SELECT value FROM site_settings WHERE key = ${KEY}`;
    // An unreadable record is replaced by the next write (logged), so a
    // corrupt value cannot stop failures being recorded.
    const parsed = parse(row?.value);
    if (!parsed) console.error("[support-chat] the chat health record was unreadable; it is being rewritten.");
    const before = parsed ?? { ...HEALTHY };
    const after = change(before);
    if (!after) return before;
    await tx`INSERT INTO site_settings (key, value, updated_at) VALUES (${KEY}, ${JSON.stringify(after)}, NOW())
             ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = NOW()`;
    return after;
  }) as Promise<ChatHealth>;
}

/** The record, or why it could not be read: never "healthy" by default (audit round 2h). */
export type ChatHealthRead = { ok: true; health: ChatHealth } | { ok: false; reason: string };

export async function readChatHealth(): Promise<ChatHealthRead> {
  try {
    await ensureSettingsTable();
    const [row] = await getDb()`SELECT value FROM site_settings WHERE key = ${KEY}`;
    const health = parse(row?.value);
    return health ? { ok: true, health } : { ok: false, reason: "the Help chat health record is unreadable" };
  } catch (err) {
    console.error("[support-chat] could not read the chat health record:", err);
    return { ok: false, reason: "the Help chat health record could not be read" };
  }
}

/** A question could not be answered. Records it, and marks an alert as owed when one is due. */
export async function recordChatFailure(reason: string, billing: boolean): Promise<void> {
  try {
    const now = new Date();
    await update((h) => {
      const newOutage = !h.failing;
      // Exhausted for this outage: owe nothing more until a new outage.
      const exhausted = h.alertGaveUp && !newOutage;
      const due = !exhausted && (!h.lastAlertAt || now.getTime() - new Date(h.lastAlertAt).getTime() >= ALERT_EVERY_MS);
      const pending = h.alertPending || due;
      return {
        ...h,
        failing: true,
        firstFailureAt: newOutage ? now.toISOString() : h.firstFailureAt,
        lastFailureAt: now.toISOString(),
        failures: newOutage ? 1 : h.failures + 1,
        lastReason: reason,
        lastBilling: billing,
        alertPending: pending,
        alertPendingSince: h.alertPending ? (h.alertPendingSince ?? now.toISOString()) : pending ? now.toISOString() : null,
        alertTries: h.alertPending ? h.alertTries : 0,
        alertGaveUp: newOutage ? false : h.alertGaveUp,
      };
    });
  } catch (err) {
    console.error("[support-chat] could not record the failure:", err);
  }
}

/**
 * A question was answered. Writes only when this ends a run of failures, so a
 * healthy chat costs no database write per question. An owed alert stays
 * owed (it will say the chat has recovered).
 */
export async function recordChatSuccess(): Promise<void> {
  try {
    const read = await readChatHealth();
    // Unreadable: nothing to do from the chat request (the cron and the health check report it).
    if (!read.ok || !read.health.failing) return;
    await update((cur) => (cur.failing ? { ...cur, failing: false, lastOkAt: new Date().toISOString() } : null));
  } catch (err) {
    console.error("[support-chat] could not record the recovery:", err);
  }
}

export type ChatAlertRun = "none" | "sent" | "failed" | "gave-up" | "not-configured" | "unavailable";

/**
 * Deliver an owed chat-outage alert (called by the support-alerts cron).
 * A failed send is kept owed and retried on the next run, up to
 * ALERT_MAX_TRIES; then it is given up on (logged, and reported by the
 * health check) so it cannot keep the cron red for ever. "unavailable" =
 * the record could not be read, so whether an alert is owed is unknown: the
 * cron reports that as a failure (audit round 2h), never as "none".
 */
export async function deliverChatHealthAlert(): Promise<ChatAlertRun> {
  const read = await readChatHealth();
  if (!read.ok) return "unavailable";
  const h = read.health;
  if (!h.alertPending) return "none";
  const to = process.env.ALERT_EMAIL;
  if (!to || !mailConfigured()) {
    console.error("[support-chat] a chat-outage alert is owed, but ALERT_EMAIL or mail is not set up.");
    return "not-configured";
  }
  const mail = renderAlert(h);
  const sent = await sendMail({ to, subject: h.failing ? "[makobot.com] The Help chat cannot answer" : "[makobot.com] The Help chat was down", text: mail.text, html: mail.html });
  const now = new Date().toISOString();
  let outcome: ChatAlertRun = sent.ok ? "sent" : "failed";
  await update((cur) => {
    if (sent.ok) return { ...cur, alertPending: false, alertPendingSince: null, alertTries: 0, alertLastError: null, lastAlertAt: now };
    const tries = cur.alertTries + 1;
    if (tries >= ALERT_MAX_TRIES) {
      outcome = "gave-up";
      return { ...cur, alertPending: false, alertPendingSince: null, alertTries: tries, alertLastError: sent.error ?? "send failed", alertGaveUp: true };
    }
    return { ...cur, alertTries: tries, alertLastError: sent.error ?? "send failed" };
  });
  if (!sent.ok) console.error(`[support-chat] chat-outage alert did not send (${outcome}):`, sent.error);
  return outcome;
}

function renderAlert(h: ChatHealth) {
  const billing = h.lastBilling;
  return renderEmail({
    preheader: h.failing ? `Visitors are getting no answers: ${h.lastReason ?? "unknown reason"}` : `The Help chat could not answer for a while: ${h.lastReason ?? "unknown reason"}`,
    kicker: h.failing ? "Help chat is down" : "Help chat was down",
    title: h.failing ? "The Help chat on makobot.com cannot answer" : "The Help chat on makobot.com was down and has recovered",
    blocks: [
      {
        rows: [
          { label: "Why", value: h.lastReason ?? "Unknown" },
          { label: "Failing since", value: h.firstFailureAt ? new Date(h.firstFailureAt).toUTCString() : "Unknown" },
          ...(h.failing ? [] : [{ label: "Answering again since", value: h.lastOkAt ? new Date(h.lastOkAt).toUTCString() : "Unknown" }]),
          { label: "Questions missed", value: String(h.failures) },
        ],
      },
      h.failing && billing
        ? { text: "Adding credit to the Anthropic account fixes it. The chat starts answering again on its own; nothing needs redeploying." }
        : { text: "Visitors were offered \"Talk to a person\" instead, so tickets still arrive." },
      ...(h.failing && billing ? [{ button: { label: "Add Anthropic credit", href: BILLING_URL } }] : []),
    ],
    outro: "This email repeats at most every six hours while the chat keeps failing.",
  });
}
