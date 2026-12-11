/**
 * What finally happened to an email Cloudflare accepted (audit round 3).
 *
 * The send API (lib/mail.ts) answers at once with each recipient either
 * "delivered" (handed to their mail server already) or "queued" (accepted,
 * Cloudflare keeps trying). A queued message can still fail for good later,
 * and the send API never says so. Cloudflare's email analytics do: one event
 * per delivery attempt, with the message's id, a status (delivered,
 * deliveryFailed, rejected) and whether it is the final event. Kept 31 days.
 *
 * Asked THROUGH THE MAKO MAIL GATE (audit round 3e), with this site's own
 * gate password (CLOUDFLARE_EMAIL_TOKEN, the one it sends with):
 *   POST <gate>/client/v4/accounts/<account>/email/sending/status
 *   { "messageIds": [...] }  (at most GATE_STATUS_MAX_IDS per request)
 * The gate holds the read-only analytics key and answers only for this
 * site's own sending domain and the ids asked, with one answer per message,
 * { messageId, status, errorCause?, at, recipients: { delivered, failed } }:
 * the gate aggregates the final event of every recipient, and ANY failure
 * wins (status "delivered" only when every copy was delivered). Counts
 * only, no recipients, nothing of any other site. makobot.com therefore holds NO account-wide Cloudflare analytics key
 * (one could read every site's mail log, a client's included).
 *
 * A gate that does not offer the lookup yet (404) or has no analytics key
 * (503) is "unavailable": nothing is checked, accepted messages stay
 * "accepted", and the health check reports any that wait too long. Never
 * throws. Read-only: this never sends or changes anything.
 *
 * SERVER ONLY.
 */

import { MAIL_GATE_URL } from "./mail";

/** Cloudflare keeps these events for 31 days; the gate looks back this far. */
export const DELIVERY_LOOKBACK_DAYS = 30;
/** The gate's limit per status request (mail-gate src/index.js STATUS_MAX_IDS). */
export const GATE_STATUS_MAX_IDS = 300;

/** The lookup can be asked: this site can talk to the mail gate (its account and gate password are set). */
export function deliveryCheckConfigured(): boolean {
  return Boolean(process.env.CLOUDFLARE_ACCOUNT_ID && process.env.CLOUDFLARE_EMAIL_TOKEN);
}

/** Message ids are compared without their angle brackets and case-insensitively. */
export function normaliseMessageId(id: string): string {
  return id.trim().replace(/^<|>$/g, "").toLowerCase();
}

export type FinalDelivery = { outcome: "delivered" } | { outcome: "failed"; status: string; cause: string };

export type DeliveryLookup =
  | { ok: true; final: Map<string, FinalDelivery> }
  /** unavailable: the gate does not offer the lookup (404) or has no analytics key (503); not an error of this site's. */
  | { ok: false; reason: string; unavailable?: boolean };

/** recipients is informational here: the status already says "failed" if any copy failed. */
type GateStatus = { messageId?: unknown; status?: unknown; errorCause?: unknown; at?: unknown; recipients?: unknown };

/**
 * The final outcome of each message id that has one, keyed by
 * normaliseMessageId(). An id with no final event yet is simply absent
 * (still in Cloudflare's queue, or not ingested yet). Never throws. At most
 * `timeoutMs` (10 s cap) in all, across the gate requests.
 */
export async function lookUpDeliveries(messageIds: string[], opts: { timeoutMs?: number } = {}): Promise<DeliveryLookup> {
  const account = process.env.CLOUDFLARE_ACCOUNT_ID;
  const password = process.env.CLOUDFLARE_EMAIL_TOKEN;
  if (!account || !password) {
    return { ok: false, unavailable: true, reason: "mail is not configured (CLOUDFLARE_ACCOUNT_ID / CLOUDFLARE_EMAIL_TOKEN), so delivery is not being checked" };
  }
  const ids = [...new Set(messageIds.map((id) => id.trim()).filter(Boolean))];
  const final = new Map<string, FinalDelivery>();
  if (!ids.length) return { ok: true, final };
  const deadline = Date.now() + Math.max(1, Math.min(10_000, opts.timeoutMs ?? 10_000));
  for (let i = 0; i < ids.length; i += GATE_STATUS_MAX_IDS) {
    const chunk = ids.slice(i, i + GATE_STATUS_MAX_IDS);
    const left = deadline - Date.now();
    if (left <= 0) return { ok: false, reason: "the delivery lookup ran out of time" };
    try {
      const res = await fetch(`${MAIL_GATE_URL}/client/v4/accounts/${account}/email/sending/status`, {
        method: "POST",
        headers: { Authorization: `Bearer ${password}`, "Content-Type": "application/json" },
        body: JSON.stringify({ messageIds: chunk }),
        cache: "no-store",
        signal: AbortSignal.timeout(left),
      });
      if (res.status === 404 || res.status === 503) {
        return { ok: false, unavailable: true, reason: `the mail gate's delivery lookup is not available (HTTP ${res.status}); delivery is not being checked` };
      }
      const json = (await res.json().catch(() => null)) as { success?: boolean; result?: GateStatus[]; errors?: { message?: string }[] } | null;
      if (!res.ok || !json || json.success === false || !Array.isArray(json.result)) {
        const why = json?.errors?.map((e) => e?.message).filter(Boolean).join("; ") || `HTTP ${res.status}`;
        return { ok: false, reason: `the mail gate could not read the delivery log (${String(why).slice(0, 200)})` };
      }
      for (const r of json.result) {
        if (typeof r?.messageId !== "string") continue;
        const id = normaliseMessageId(r.messageId);
        const status = typeof r.status === "string" ? r.status : "unknown";
        if (status === "delivered") final.set(id, { outcome: "delivered" });
        // Any other final status (deliveryFailed, rejected, ...) means it never arrived.
        else if (!final.has(id)) final.set(id, { outcome: "failed", status: status.slice(0, 40), cause: String((typeof r.errorCause === "string" && r.errorCause) || status).slice(0, 120) });
      }
    } catch (err) {
      return { ok: false, reason: `the mail gate could not be reached for delivery status (${err instanceof Error ? err.message : String(err)})` };
    }
  }
  return { ok: true, final };
}
