/**
 * When an emailed reply's delivery counts as unknown, and when as overdue
 * (audit rounds 3b, 3p). ONE definition for the server (lib/support.ts: the
 * health check's counts and "Delivery not confirmed: noted") and the page
 * (Admin > Support: the warning and the button), so what is shown, what is
 * sent and what the server accepts are the same replies.
 *
 * Client-safe: no server imports.
 */

/** An email only "accepted" (queued) this long after it went counts as not confirmed. */
export const UNCONFIRMED_HOURS = 6;

/** The parts of a ticket reply these rules read. */
export type ReplyDeliveryFields = {
  at: string;
  emailed?: boolean;
  delivery?: string;
  acceptedAt?: string;
  deliveryChecked?: unknown;
};

/** Emailed, delivery still not known ("accepted" or "unconfirmed"), and nobody has noted it. */
export function replyDeliveryUnknown(r: ReplyDeliveryFields): boolean {
  return r.emailed !== false && (r.delivery === "accepted" || r.delivery === "unconfirmed") && !r.deliveryChecked;
}

/**
 * Of those, the ones the health check reports at `now` (epoch ms): never
 * confirmed ("unconfirmed"), or only "accepted" for more than
 * UNCONFIRMED_HOURS since it went (the same test as lib/support.ts
 * replyHealth's SQL). Only these are shown as overdue and only these can be
 * noted (round 3p).
 */
export function replyDeliveryOverdue(r: ReplyDeliveryFields, now: number): boolean {
  if (!replyDeliveryUnknown(r)) return false;
  if (r.delivery === "unconfirmed") return true;
  const went = new Date(r.acceptedAt ?? r.at).getTime();
  return Number.isFinite(went) && now - went > UNCONFIRMED_HOURS * 3_600_000;
}
