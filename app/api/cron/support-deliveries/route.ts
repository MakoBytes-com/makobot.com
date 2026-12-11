import { NextResponse } from "next/server";
import { reconcileDeliveries, deliveryCheckAnswer, type DeliveryCheckRun } from "@/lib/support";
import { bearerMatches } from "@/lib/bearer";

/**
 * The delivery check's own timer, every 10 minutes, five minutes after the
 * sending timer (vercel.json; audit round 3j). Before round 3j it ran at the
 * end of the support-alerts cron and got only the time the sends left over:
 * a sustained backlog of alerts could keep it from running at all, and with
 * it every bounce report. Now nothing else runs here.
 *
 * It checks, in Cloudflare's delivery log (asked through the mail gate), the
 * final outcome of emails Cloudflare only accepted (queued): a bounced
 * visitor reply goes back to Open and is flagged; an owner alert or
 * notification is recorded delivered or failed (lib/support.ts
 * reconcileDeliveries, lib/outbox.ts). Called with
 * "Authorization: Bearer $CRON_SECRET"; with no CRON_SECRET set it refuses
 * everything.
 *
 * Answers: 200 when the check ran (including when the time ran out between
 * tasks: the rest is first next run), or was unavailable (mail not configured
 * here, or the mail gate not offering the status lookup or holding no
 * analytics key, round 3e: the health check reports anything left
 * unconfirmed); 503 when database work failed (round 3o: the database did not
 * answer by the deadline, a connection broke, a commit got no answer); 502
 * when the delivery log could not be read, an outcome could not be recorded,
 * or an email bounced.
 *
 * Time: maxDuration is 60 s; the run's absolute deadline (DEADLINE_MS) covers
 * every database step and the lookup (lib/db-deadline.ts), so it ends,
 * cleanly, well inside it. Whatever it did not record is first next run.
 */

export const runtime = "nodejs";
export const maxDuration = 60;

/** The check's whole budget, from the start of the request; the rest of maxDuration is margin. */
const DEADLINE_MS = 45_000;

export async function GET(request: Request) {
  const secret = process.env.CRON_SECRET;
  if (!secret) return NextResponse.json({ error: "Not configured." }, { status: 503 });
  if (!bearerMatches(request, secret)) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }
  const started = Date.now();
  let deliveries: DeliveryCheckRun;
  try {
    deliveries = await reconcileDeliveries({ deadline: started + DEADLINE_MS });
  } catch (err) {
    console.error("[cron support-deliveries] checking email delivery failed:", err);
    deliveries = { checked: false, error: err instanceof Error ? err.message : String(err), delivered: 0, bounced: 0, unconfirmed: 0, waiting: 0 };
  }
  // Round 3o: failed database work (a stall through the deadline, a broken
  // connection, a commit with no answer) is 503, never "ok"; running out of
  // time between tasks is normal (lib/support.ts deliveryCheckAnswer).
  const answer = deliveryCheckAnswer(deliveries);
  if (!answer.ok) {
    console.error(`[cron support-deliveries] ${JSON.stringify(deliveries)}`);
    return NextResponse.json({ ok: false, error: answer.error, deliveries }, { status: answer.status });
  }
  return NextResponse.json({ ok: true, deliveries });
}
