import { NextResponse } from "next/server";
import { rateLimit, clientKey, rateLimitHeaders, ipOf } from "@/lib/ratelimit";
import { verifyTurnstile } from "@/lib/turnstile";
import { checkChatPass, issueChatPass, takeDailyBudget } from "@/lib/chat-guard";
import { answerSupport, type ChatTurn } from "@/lib/support";
import { llmConfigured, describeFailure } from "@/lib/llm";
import { recordChatFailure, recordChatSuccess } from "@/lib/support-health";
import { badJsonBody, readJsonObject } from "@/lib/request-guard";
import { signAssistantTurn } from "@/lib/chat-turn-sign";

/**
 * Every answer goes back with `sig`, the site's signature over its exact
 * text (lib/chat-turn-sign.ts, audit round 3), so a ticket can tell the
 * assistant's real lines from ones typed into the transcript by hand.
 */
function answer(body: { answer: string; escalate: boolean; pass?: string | null }, init?: ResponseInit) {
  const { pass, ...rest } = body;
  const sig = signAssistantTurn(rest.answer);
  return NextResponse.json({ ...rest, ...(sig ? { sig } : {}), ...(pass ? { pass } : {}) }, init);
}

/**
 * The support chat. Public, short messages only, nothing stored: the
 * transcript lives in the visitor's browser until they choose to send it with
 * a ticket. Every answer is a paid Claude call, so (lib/chat-guard.ts) the
 * first question needs a Turnstile check, which earns a two-hour signed chat
 * pass; each IP is rate-limited; and a site-wide daily cap bounds the spend.
 */

export const runtime = "nodejs";
export const maxDuration = 60;

const LIMIT = 40;
const WINDOW_MS = 60 * 60_000;

export async function POST(request: Request) {
  const rl = rateLimit(clientKey(request, "support-chat"), LIMIT, WINDOW_MS);
  if (!rl.ok) {
    return NextResponse.json(
      { error: "That is a lot of messages in an hour. Email support@makobot.com and a person will answer." },
      { status: 429, headers: rateLimitHeaders(rl, LIMIT) }
    );
  }
  if (!llmConfigured()) {
    await recordChatFailure("ANTHROPIC_API_KEY is not set on the site.", false);
    return answer({ answer: "The assistant is not available right now. Use 'Talk to a person' and we will answer by email.", escalate: true });
  }

  // A JSON object or a 400: `null`, an array or a bare value used to reach
  // `body.pass` and give a 500 (audit round 3, Claude L1).
  const body: { turns?: unknown; pass?: unknown; turnstileToken?: unknown } | null = await readJsonObject(request);
  if (!body) return badJsonBody();

  // A chat pass, or a fresh human check that earns one. The pass is issued
  // ONLY when Cloudflare positively confirms the token (verified). Unlike the
  // ticket form, the chat does not fail open: with no Turnstile secret, a
  // Cloudflare timeout, an unreadable answer, or no AUTH_SECRET to sign the
  // pass, the visitor is pointed to email instead (audit round 1b).
  const ip = ipOf(request);
  let pass: string | null = null;
  if (!checkChatPass(body.pass, ip)) {
    const unavailable = () =>
      NextResponse.json(
        {
          error: "The human check is unavailable right now, so the assistant can't answer. Email support@makobot.com and a person will reply.",
          verificationUnavailable: true,
        },
        { status: 503 }
      );
    if (!process.env.TURNSTILE_SECRET_KEY || !process.env.AUTH_SECRET) {
      console.error("[support-chat] TURNSTILE_SECRET_KEY or AUTH_SECRET is not set: the chat cannot issue passes.");
      return unavailable();
    }
    const token = typeof body.turnstileToken === "string" && body.turnstileToken ? body.turnstileToken : null;
    if (!token) {
      return NextResponse.json({ error: "Please complete the quick human check, then send again.", needCheck: true }, { status: 401 });
    }
    // Only a token from the chat's own widget (app/support-chat.tsx, action "support-chat-ask").
    const check = await verifyTurnstile(token, ip, { actions: ["support-chat-ask"] });
    if (!check.verified) {
      if (check.ok) {
        // ok without verified = Cloudflare could not be asked or answered oddly.
        console.error("[support-chat] Turnstile verification unavailable:", check.errors);
        return unavailable();
      }
      return NextResponse.json({ error: "The human check did not pass. Try it again, or email support@makobot.com.", needCheck: true }, { status: 401 });
    }
    pass = issueChatPass(ip);
    if (!pass) return unavailable();
  }
  const turns: ChatTurn[] = Array.isArray(body.turns)
    ? body.turns
        .filter((t): t is { role: string; text: string } => typeof t === "object" && t !== null && typeof (t as { text?: unknown }).text === "string")
        .map((t) => ({ role: t.role === "assistant" ? "assistant" : "user", text: String(t.text).slice(0, 1500) }) as ChatTurn)
        .slice(-10)
    : [];
  if (!turns.length || turns[turns.length - 1].role !== "user") return NextResponse.json({ error: "Say something first." }, { status: 400 });

  // Site-wide budget, counted only for a question that will really be sent.
  if (!(await takeDailyBudget())) {
    return answer({
      answer: "The assistant has answered as many questions as it can today. Use 'Talk to a person' and we will reply by email.",
      escalate: true,
      pass,
    });
  }
  try {
    const a = await answerSupport(turns);
    await recordChatSuccess();
    return answer({ ...a, pass });
  } catch (err) {
    console.error("[support-chat] failed:", err);
    const { reason, billing } = describeFailure(err);
    await recordChatFailure(reason, billing);
    return answer({ answer: "I could not answer just now. Use 'Talk to a person' and we will reply by email.", escalate: true, pass });
  }
}
