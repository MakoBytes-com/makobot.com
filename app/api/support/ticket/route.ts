import { NextResponse, after } from "next/server";
import { auth } from "@/lib/auth";
import { rateLimit, clientKey, rateLimitHeaders, ipOf, ipPrefix } from "@/lib/ratelimit";
import { createTicket, processTicketAlerts, sendLegacyTicketAlert, oneLine, type ChatTurn } from "@/lib/support";
import { assistantTurnIsGenuine } from "@/lib/chat-turn-sign";
import { verifyTurnstile } from "@/lib/turnstile";
import { isStrictEmail } from "@/lib/email-address";
import { badJsonBody, readJsonObject } from "@/lib/request-guard";

/**
 * A visitor or a signed-in user asks for a person. Saves the ticket and
 * answers straight away; the owner's alert email goes after the response
 * (`after`), with failures retried per ticket (lib/support.ts
 * processTicketAlerts), so mail trouble never delays or fails the visitor.
 */

export const runtime = "nodejs";
// Room for the after-response alert batch (3 emails, 20-second budget).
export const maxDuration = 60;

const LIMIT = 5;
const WINDOW_MS = 60 * 60_000;

export async function POST(request: Request) {
  const rl = rateLimit(clientKey(request, "support-ticket"), LIMIT, WINDOW_MS);
  if (!rl.ok) {
    return NextResponse.json({ error: "Five tickets an hour is the limit. Email support@makobot.com directly." }, { status: 429, headers: rateLimitHeaders(rl, LIMIT) });
  }
  if (!process.env.DATABASE_URL) return NextResponse.json({ error: "Support is not available right now. Email support@makobot.com." }, { status: 503 });

  const body = await readJsonObject(request);
  if (!body) return badJsonBody();

  const session = await auth().catch(() => null);
  const sessionEmail = session?.user?.email?.trim().toLowerCase() || null;
  const sessionUserId = Number(session?.user?.id) > 0 ? Number(session?.user?.id) : null;

  const email = (sessionEmail ?? (typeof body.email === "string" ? body.email : "")).trim().toLowerCase();
  const name = session?.user?.name ?? (typeof body.name === "string" ? oneLine(body.name).slice(0, 80) || null : null);
  const message = typeof body.message === "string" ? body.message.trim().slice(0, 4000) : "";
  // One line (audit round 3, Claude L8): a subject is used in email headers,
  // so line breaks and other control characters become a single space.
  const subject = oneLine(typeof body.subject === "string" ? body.subject : "").slice(0, 120) || oneLine(message.split(/\n/)[0]).slice(0, 80) || "Support request";
  const page = typeof body.page === "string" ? body.page.slice(0, 300) : null;
  // The transcript comes from the visitor's browser. An "assistant" line is
  // the assistant's only if it carries the chat route's signature over its
  // exact text; otherwise it is kept but marked unverified (audit round 3,
  // Claude L7), so a made-up promise never reads as the assistant's.
  const transcript: ChatTurn[] = Array.isArray(body.transcript)
    ? body.transcript
        .filter((t): t is { role: string; text: string; sig?: unknown } => typeof t === "object" && t !== null && typeof (t as { text?: unknown }).text === "string")
        .slice(-20)
        .map((t): ChatTurn => {
          const text = String(t.text);
          if (t.role !== "assistant") return { role: "user", text: text.slice(0, 1500) };
          return assistantTurnIsGenuine(text, t.sig) ? { role: "assistant", text: text.slice(0, 1500) } : { role: "assistant", text: text.slice(0, 1500), unverified: true };
        })
    : [];

  // Strict: the address becomes the owner alert's reply_to (audit round 2, M2).
  if (!isStrictEmail(email)) return NextResponse.json({ error: "Enter an email address we can reply to." }, { status: 400 });
  if (message.length < 5) return NextResponse.json({ error: "Tell us what is going on, in a sentence or two." }, { status: 400 });

  // Every public form gets a captcha, fail-closed when the secret is set.
  // Only an admin skips it: anyone can make a Google or GitHub account, so
  // being signed in alone proves nothing (audit round 2, L11).
  if (!session?.user?.isAdmin) {
    // Only tokens from the two ticket forms: the contact page ("contact") and the chat's "Talk to a person" ("support-chat").
    const turnstile = await verifyTurnstile(typeof body.turnstileToken === "string" ? body.turnstileToken : null, ipOf(request), { actions: ["contact", "support-chat"] });
    if (!turnstile.ok) {
      return NextResponse.json({ error: "The human check did not pass. Reload the page and try again, or email support@makobot.com." }, { status: 400 });
    }
  }

  try {
    const t = await createTicket({
      userId: sessionUserId,
      email,
      name,
      subject,
      message,
      transcript,
      page,
      ipPrefix: ipPrefix(ipOf(request)),
    });
    after(async () => {
      try {
        if (t.legacyAlert) await sendLegacyTicketAlert(t);
        else {
          const r = await processTicketAlerts({ firstId: t.id, max: 3, budgetMs: 20_000 });
          if (!r.processed) console.error("[support-ticket] ticket saved, but its alert could not be processed now; the cron and Admin > Support will retry:", r.error);
        }
      } catch (err) {
        console.error("[support-ticket] after-response alert failed:", err);
      }
    });
    return NextResponse.json({ ok: true, id: t.id });
  } catch (err) {
    console.error("[support-ticket] failed:", err);
    return NextResponse.json({ error: "That did not send. Email support@makobot.com directly." }, { status: 500 });
  }
}
