/**
 * Email address rules for anything that ends up in a mail header (audit
 * round 2, M2). The ticket form's address becomes the owner alert's
 * reply_to, so it must be a plain ASCII address the mail service will
 * accept: no display name, no <>,;"() or spaces, no non-ASCII, at most 254
 * characters (local part at most 64), and a real-looking domain.
 */

const LOCAL = /^[A-Za-z0-9!#$%&'*+/=?^_`{|}~-]+(?:\.[A-Za-z0-9!#$%&'*+/=?^_`{|}~-]+)*$/;
const LABEL = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?$/;

export function isStrictEmail(value: unknown): value is string {
  if (typeof value !== "string" || value.length > 254) return false;
  const at = value.lastIndexOf("@");
  if (at < 1 || at !== value.indexOf("@")) return false;
  const local = value.slice(0, at);
  const domain = value.slice(at + 1);
  if (local.length > 64 || !LOCAL.test(local)) return false;
  const labels = domain.split(".");
  if (labels.length < 2 || !labels.every((l) => LABEL.test(l))) return false;
  return /^[A-Za-z]{2,63}$/.test(labels[labels.length - 1]);
}

/** For logs: the domain only, never the person's full address. */
export function maskEmail(value: unknown): string {
  const s = String(value ?? "");
  const at = s.lastIndexOf("@");
  return at >= 0 ? `…@${s.slice(at + 1)}` : "(no address)";
}
