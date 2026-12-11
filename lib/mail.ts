/**
 * Outbound email through Cloudflare Email Service. Ported from handpenned's
 * lib/mail.ts (the fleet reference) on 2026-09-06. makobot.com was onboarded
 * as a sending domain the same day; support@makobot.com forwards to the
 * owner through Email Routing, so replies to anything we send come back.
 *
 * Fails loud rather than silent: a caller that expects a mail to go out and
 * gets `ok: false` can tell the user, instead of leaving them waiting on a
 * message that was never sent.
 *
 * SERVER ONLY.
 */

import { isStrictEmail, maskEmail } from "./email-address";

/** The Mako mail gate (MakoBytes-com/mail-gate): this site sends, and asks for delivery status, only through it. */
export const MAIL_GATE_URL = "https://mako-mail-gate.makologics.workers.dev";

export interface MailResult {
  ok: boolean;
  error?: string;
  /** Cloudflare's Message-ID for the email, kept so its final outcome can be checked later (lib/mail-delivery.ts). */
  messageId?: string;
  /**
   * When ok: "delivered" = Cloudflare already handed it to the recipient's
   * mail server; "accepted" = Cloudflare queued it and is still trying, so it
   * can yet fail (audit round 3). Callers that keep a record must store
   * "accepted", never treat it as delivered.
   */
  delivery?: "delivered" | "accepted";
}

export const SUPPORT_ADDRESS = "support@makobot.com";

export function mailConfigured(): boolean {
  return Boolean(process.env.CLOUDFLARE_ACCOUNT_ID && process.env.CLOUDFLARE_EMAIL_TOKEN && process.env.MAIL_FROM);
}

interface SendResponse {
  success: boolean;
  errors?: { code?: number; message?: string }[];
  result?: {
    message_id?: string;
    delivered?: string[];
    queued?: string[];
    permanent_bounces?: string[];
    suppressed_recipients?: string[];
  };
}

export async function sendMail(input: { to: string; subject: string; text: string; html: string; replyTo?: string }): Promise<MailResult> {
  const account = process.env.CLOUDFLARE_ACCOUNT_ID;
  const token = process.env.CLOUDFLARE_EMAIL_TOKEN;
  const from = process.env.MAIL_FROM;
  if (!account || !token || !from) {
    console.error("[mail] CLOUDFLARE_ACCOUNT_ID / CLOUDFLARE_EMAIL_TOKEN / MAIL_FROM missing. Mail NOT sent:", input.subject);
    return { ok: false, error: "Email is not configured on this deployment." };
  }

  // Never put an unchecked address in a header (audit round 2, M2): a bad
  // reply_to falls back to the support address rather than reaching the gate.
  let replyTo = input.replyTo ?? SUPPORT_ADDRESS;
  if (!isStrictEmail(replyTo)) {
    console.error("[mail] reply-to address refused, using the support address instead:", maskEmail(replyTo));
    replyTo = SUPPORT_ADDRESS;
  }
  if (!isStrictEmail(input.to)) {
    console.error("[mail] recipient address refused; mail NOT sent:", maskEmail(input.to));
    return { ok: false, error: "That is not an address we can send to." };
  }

  try {
    // Through the Mako mail gate (MakoBytes-com/mail-gate): CLOUDFLARE_EMAIL_TOKEN holds this site's gate password, and the gate lets it send only as its own domain.
    const res = await fetch(`${MAIL_GATE_URL}/client/v4/accounts/${account}/email/sending/send`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        from,
        to: input.to,
        reply_to: replyTo,
        subject: input.subject,
        text: input.text,
        html: input.html,
      }),
      cache: "no-store",
      signal: AbortSignal.timeout(20_000),
    });

    const json = (await res.json().catch(() => ({}))) as SendResponse;
    if (!res.ok || !json.success) {
      const why = (json.errors?.map((e) => e.message).filter(Boolean).join("; ") || `HTTP ${res.status}`).replace(/[^\s<>"',;()]+@[^\s<>"',;()]+/g, (m) => maskEmail(m));
      console.error("[mail] Cloudflare rejected the message:", why);
      return { ok: false, error: why };
    }

    // Sent only when Cloudflare lists the recipient as delivered or queued
    // (audit round 1b): a 200 can still carry a bounce or a suppression, or
    // name nobody at all. Compared case-insensitively.
    const norm = (list?: string[]) => (Array.isArray(list) ? list.map((a) => String(a).toLowerCase()) : []);
    const to = input.to.trim().toLowerCase();
    const bounced = norm(json.result?.permanent_bounces);
    const suppressed = norm(json.result?.suppressed_recipients);
    if (bounced.includes(to) || suppressed.includes(to)) {
      const why = bounced.includes(to) ? "That address bounced permanently." : "That address is on the suppression list.";
      // Logs carry the domain only, never the person's address (audit round 2, L6).
      console.error("[mail] not deliverable:", maskEmail(input.to), why);
      return { ok: false, error: why };
    }
    const delivered = norm(json.result?.delivered).includes(to);
    if (!delivered && !norm(json.result?.queued).includes(to)) {
      const r = json.result;
      console.error("[mail] Cloudflare did not report the recipient as delivered or queued:", maskEmail(input.to),
        `(delivered ${r?.delivered?.length ?? 0}, queued ${r?.queued?.length ?? 0}, bounced ${r?.permanent_bounces?.length ?? 0}, suppressed ${r?.suppressed_recipients?.length ?? 0})`);
      return { ok: false, error: "Cloudflare did not confirm delivery to that address." };
    }

    // Queued is ACCEPTED, not delivered (audit round 3): Cloudflare may still
    // fail to deliver it after its own retries. The message id is returned so
    // a caller that keeps a record can check the final outcome later.
    const messageId = typeof json.result?.message_id === "string" && json.result.message_id.trim() ? json.result.message_id.trim().slice(0, 300) : undefined;
    if (!delivered) console.warn("[mail] accepted and queued by Cloudflare, not delivered yet:", maskEmail(input.to), messageId ? "" : "(no message id returned, so its outcome cannot be checked)");
    return { ok: true, messageId, delivery: delivered ? "delivered" : "accepted" };
  } catch (err) {
    console.error("[mail] send failed:", err);
    return { ok: false, error: err instanceof Error ? err.message : "send failed" };
  }
}

export function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c] as string);
}
