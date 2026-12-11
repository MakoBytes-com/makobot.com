import { NextResponse } from "next/server";
import { processTicketAlerts, purgeOldTickets, retryUnsentReplies, MAX_ALERT_ATTEMPTS } from "@/lib/support";
import { deliverChatHealthAlert } from "@/lib/support-health";
import { bearerMatches } from "@/lib/bearer";

/**
 * The support desk's timer, every 10 minutes (vercel.json; the team's Vercel
 * plan already runs other projects' crons every minute). Vercel Cron calls it
 * with "Authorization: Bearer $CRON_SECRET"; with no CRON_SECRET set it
 * refuses everything, so it can never be triggered from outside. Each run:
 *   1. applies the two-year ticket retention (resolved tickets only);
 *   2. sends owner alerts for new tickets that could not be sent when they
 *      arrived (lib/support.ts processTicketAlerts);
 *   3. sends an owed "Help chat is down" alert (lib/support-health.ts);
 *   4. retries visitor replies whose email did not go (retryUnsentReplies).
 *
 * Answers: 200 when everything due went (or nothing was due); 502 when
 * something was tried and did not go (it stays queued with its backoff);
 * 503 when the queue could not be worked at all (database down, migration
 * missing, mail or ALERT_EMAIL not set). Something given up on after its
 * last try (MAX_ALERT_ATTEMPTS) does NOT fail the run: it is flagged in
 * Admin > Support and by app/api/health/support-alerts (audit round 2, M2).
 *
 * Time: maxDuration is 60 s and one email can take up to 20 s (lib/mail.ts),
 * so no new send STARTS after 35 s: the last one ends by about 55 s.
 */

export const runtime = "nodejs";
export const maxDuration = 60;

const START_NOTHING_AFTER_MS = 35_000;

export async function GET(request: Request) {
  const secret = process.env.CRON_SECRET;
  if (!secret) return NextResponse.json({ error: "Not configured." }, { status: 503 });
  if (!bearerMatches(request, secret)) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }
  const started = Date.now();
  const left = () => Math.max(0, START_NOTHING_AFTER_MS - (Date.now() - started));

  await purgeOldTickets();

  const r = await processTicketAlerts({ max: 10, budgetMs: Math.min(15_000, left()) });
  if (r.gaveUp > 0) console.error(`[cron support-alerts] gave up on ${r.gaveUp} ticket alert(s) after ${MAX_ALERT_ATTEMPTS} tries; they are flagged in Admin > Support.`);

  let chat: Awaited<ReturnType<typeof deliverChatHealthAlert>> | "skipped" = "skipped";
  if (left() > 0) {
    try {
      chat = await deliverChatHealthAlert();
    } catch (err) {
      console.error("[cron support-alerts] chat-outage alert check failed:", err);
      chat = "failed";
    }
  }

  let replies = { sent: 0, failed: 0, gaveUp: 0 };
  if (left() > 0) {
    try {
      replies = await retryUnsentReplies({ budgetMs: left() });
    } catch (err) {
      console.error("[cron support-alerts] retrying unsent replies failed:", err);
      replies = { ...replies, failed: replies.failed + 1 };
    }
  }

  const summary = { sent: r.sent, failed: r.failed, gaveUp: r.gaveUp, chatAlert: chat, replies };
  // Could not work through the queue at all (database down, migration
  // missing): fail the run so it shows red, never "ok" with zero sent, which
  // would look exactly like an empty queue.
  if (!r.processed) {
    console.error("[cron support-alerts] could not process the alert queue:", r.error);
    return NextResponse.json({ ok: false, error: "Could not process the alert queue.", ...summary }, { status: 503 });
  }
  if (chat === "not-configured") {
    return NextResponse.json({ ok: false, error: "A chat-outage alert is owed but mail is not set up.", ...summary }, { status: 503 });
  }
  // The chat health record could not be read: whether an alert is owed is
  // unknown, which is a failed run, not "nothing owed" (audit round 2h).
  if (chat === "unavailable") {
    console.error("[cron support-alerts] the Help chat health record could not be read.");
    return NextResponse.json({ ok: false, error: "The Help chat health record could not be read.", ...summary }, { status: 503 });
  }
  // Something was tried and did not go: a failed run. It stays queued with
  // its backoff, exactly as recorded; the cron only reports it.
  if (r.failed > 0 || chat === "failed" || replies.failed > 0) {
    console.error(`[cron support-alerts] not everything went: ${JSON.stringify(summary)}`);
    return NextResponse.json({ ok: false, error: "Some emails could not be sent.", ...summary }, { status: 502 });
  }
  return NextResponse.json({ ok: true, ...summary });
}
