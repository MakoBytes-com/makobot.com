import { NextResponse } from "next/server";
import { timingSafeEqual, createHash } from "node:crypto";
import { processTicketAlerts } from "@/lib/support";

/**
 * Answers: 200 all pending alerts sent (or none waiting); 502 some were tried
 * and failed (they stay pending with their backoff); 503 nothing could be
 * done (database down, migration missing, mail or ALERT_EMAIL not set).
 *
 * Daily safety net for owner alerts that could not be sent when their ticket
 * arrived (lib/support.ts processTicketAlerts). Vercel Cron calls it with
 * "Authorization: Bearer $CRON_SECRET" (vercel.json). With no CRON_SECRET
 * set it refuses everything, so it can never be triggered from outside.
 * Bounded: at most 10 emails and a 40-second budget per call.
 */

export const runtime = "nodejs";
export const maxDuration = 60;

const digest = (s: string) => createHash("sha256").update(s).digest();

export async function GET(request: Request) {
  const secret = process.env.CRON_SECRET;
  if (!secret) return NextResponse.json({ error: "Not configured." }, { status: 503 });
  const given = request.headers.get("authorization") ?? "";
  if (!timingSafeEqual(digest(given), digest(`Bearer ${secret}`))) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }
  const r = await processTicketAlerts({ max: 10, budgetMs: 40_000 });
  // Could not work through the queue at all (database down, migration
  // missing): fail the cron run so it shows red in Vercel, never "ok" with
  // zero sent, which would look exactly like an empty queue.
  if (!r.processed) {
    console.error("[cron support-alerts] could not process the alert queue:", r.error);
    return NextResponse.json({ ok: false, error: "Could not process the alert queue.", sent: r.sent, failed: r.failed }, { status: 503 });
  }
  // Some alerts were tried and did not go (mail rejected, bounced, timed
  // out): also a failed run (audit round 1d). Those tickets stay pending with
  // their backoff, exactly as recorded; the cron only reports it.
  if (r.failed > 0) {
    console.error(`[cron support-alerts] ${r.failed} alert(s) failed to send (${r.sent} sent); they stay pending.`);
    return NextResponse.json({ ok: false, error: "Some alerts could not be sent.", sent: r.sent, failed: r.failed }, { status: 502 });
  }
  return NextResponse.json({ ok: true, sent: r.sent, failed: r.failed });
}
