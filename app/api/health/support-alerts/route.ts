import { NextResponse } from "next/server";
import { alertHealth } from "@/lib/support";
import { readChatHealth } from "@/lib/support-health";
import { mailConfigured } from "@/lib/mail";
import { bearerMatches } from "@/lib/bearer";

/**
 * Read-only health of the owner alerts, for a watcher OUTSIDE the site's own
 * mail path (audit round 2, M1): if alert email itself is broken, the alarm
 * has to come from something that polls this. Token-protected:
 * "Authorization: Bearer <SUPPORT_HEALTH_TOKEN>" if that is set, otherwise
 * the cron's CRON_SECRET. No secret set: 503, nothing disclosed.
 *
 * 200 {ok:true,...} when healthy; 503 {ok:false, problems:[...]} when an
 * owner alert has waited more than 60 minutes, an open ticket's alert was
 * given up on, a chat-outage alert has failed a send, has been owed for more
 * than 60 minutes (even untried), or was given up on, or mail is not
 * configured, or the database or the chat health record cannot be read. Counts and ages only: no ticket content, no addresses.
 */

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
const NO_STORE = { "Cache-Control": "no-store" };
const STALE_MINUTES = 60;

export async function GET(request: Request) {
  const secret = process.env.SUPPORT_HEALTH_TOKEN || process.env.CRON_SECRET;
  if (!secret) return NextResponse.json({ error: "Not configured." }, { status: 503, headers: NO_STORE });
  if (!bearerMatches(request, secret)) return NextResponse.json({ error: "Forbidden" }, { status: 403, headers: NO_STORE });

  try {
    const [tickets, chatRead] = await Promise.all([alertHealth(), readChatHealth()]);
    // Unreadable is a 503 with the reason, never "healthy" (audit round 2h).
    if (!chatRead.ok) {
      return NextResponse.json({ ok: false, problems: [chatRead.reason] }, { status: 503, headers: NO_STORE });
    }
    const chat = chatRead.health;
    const problems: string[] = [];
    if (!mailConfigured() || !process.env.ALERT_EMAIL) problems.push("mail or ALERT_EMAIL is not configured");
    if (tickets.oldestPendingMinutes != null && tickets.oldestPendingMinutes > STALE_MINUTES)
      problems.push(`an owner alert has waited ${tickets.oldestPendingMinutes} minutes`);
    if (tickets.failedOpen > 0) problems.push(`${tickets.failedOpen} open ticket(s) whose owner alert was given up on`);
    if (chat.alertPending && chat.alertTries > 0) problems.push(`a Help chat outage alert has failed ${chat.alertTries} time(s)`);
    // Owed but overdue, even with no try at all yet (the cron may not be
    // running): ChatGPT round 2b. An alert owed before this field existed
    // counts from its first failure.
    const owedSince = chat.alertPendingSince ?? chat.firstFailureAt;
    const owedMinutes = chat.alertPending && owedSince ? Math.floor((Date.now() - new Date(owedSince).getTime()) / 60_000) : null;
    if (owedMinutes != null && owedMinutes > STALE_MINUTES) problems.push(`a Help chat outage alert has been owed for ${owedMinutes} minutes`);
    // Reported while the outage lasts and for a day after it, then it ages out.
    const recent = chat.lastFailureAt != null && Date.now() - new Date(chat.lastFailureAt).getTime() < 24 * 60 * 60_000;
    if (chat.alertGaveUp && (chat.failing || recent)) problems.push("a Help chat outage alert was given up on");
    const body = {
      ok: problems.length === 0,
      problems,
      pendingAlerts: tickets.pending,
      oldestPendingMinutes: tickets.oldestPendingMinutes,
      failedAlertsOpen: tickets.failedOpen,
      chat: { failing: chat.failing, alertPending: chat.alertPending, alertOwedMinutes: owedMinutes, alertTries: chat.alertTries, alertGaveUp: chat.alertGaveUp },
    };
    return NextResponse.json(body, { status: body.ok ? 200 : 503, headers: NO_STORE });
  } catch (err) {
    console.error("[health support-alerts] could not read the queue:", err);
    return NextResponse.json({ ok: false, problems: ["the database could not be read"] }, { status: 503, headers: NO_STORE });
  }
}
