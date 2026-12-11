import { NextResponse } from "next/server";
import { alertHealth, replyHealth, OVERDUE_MINUTES, UNCONFIRMED_HOURS } from "@/lib/support";
import { deliveryCheckConfigured } from "@/lib/mail-delivery";
import { readChatHealth } from "@/lib/support-health";
import { noticeHealth, noticeLabel, type NoticeNeedingAck } from "@/lib/outbox";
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
 * configured, or the database or the chat health record cannot be read.
 * Visitor replies too (audit round 3): one saved but not emailed for more
 * than 60 minutes, or overdue for its retry (the cron is not getting to it),
 * or given up on (out of tries, or bounced at the visitor's mail server)
 * with no admin having recorded "Delivery given up"; and any email
 * Cloudflare only accepted (queued) more than UNCONFIRMED_HOURS ago with no
 * confirmed outcome, or whose delivery could never be confirmed, until an
 * admin acknowledges it (audit round 3b): replies, owner alerts of open
 * tickets, and every notification to the owner in the outbox (round 3j: Help
 * chat outage alerts, admin-action and account-change notices; waiting too long, failing,
 * given up, bounced or unconfirmed). Counts and ages only: no
 * ticket content, no addresses.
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
    // The chat record first: reading it moves any alert state earlier code left in it into the outbox
    // (round 3j), so the outbox read after it sees those rows too.
    const chatRead = await readChatHealth();
    const [tickets, replies, outbox] = await Promise.all([alertHealth(), replyHealth(), noticeHealth()]);
    // Unreadable is a 503 with the reason, never "healthy" (audit round 2h).
    if (!chatRead.ok) {
      return NextResponse.json({ ok: false, problems: [chatRead.reason] }, { status: 503, headers: NO_STORE });
    }
    const chat = chatRead.health;
    const problems: string[] = [];
    if (!mailConfigured() || !process.env.ALERT_EMAIL) problems.push("mail or ALERT_EMAIL is not configured");
    if (tickets.oldestPendingMinutes != null && tickets.oldestPendingMinutes > STALE_MINUTES)
      problems.push(`an owner alert has waited ${tickets.oldestPendingMinutes} minutes`);
    if (tickets.failedOpen > 0) problems.push(`${tickets.failedOpen} open ticket(s) whose owner alert was given up on or bounced`);
    if (replies.oldestUnsentMinutes != null && replies.oldestUnsentMinutes > STALE_MINUTES)
      problems.push(`a reply to a visitor has waited ${replies.oldestUnsentMinutes} minutes to be emailed`);
    if (replies.overdue > 0) problems.push(`${replies.overdue} reply email(s) more than ${OVERDUE_MINUTES} minutes overdue for a retry (is the support-alerts cron running?)`);
    if (replies.exhausted > 0)
      problems.push(`${replies.exhausted} reply email(s) never reached the visitor (${replies.bounced} bounced, ${replies.exhausted - replies.bounced} out of tries) and nobody has recorded "Delivery given up"`);
    // Delivery status comes through the mail gate (round 3e); this site holds no analytics key of its own.
    const notChecking = deliveryCheckConfigured() ? "" : " (mail is not configured, so delivery is not being checked)";
    if (replies.unconfirmed > 0)
      problems.push(`${replies.unconfirmed} email(s) with no confirmed delivery (accepted by Cloudflare more than ${UNCONFIRMED_HOURS} hours ago, or never confirmed) that nobody has acknowledged in Admin > Support` + notChecking);
    // The owner's notifications (round 3j: the outbox, lib/outbox.ts: Help chat
    // outage alerts, admin-action and account-change notices), EVERY one, the same rules as
    // before for all of them: bounced, sending given up, or no confirmed
    // delivery (never confirmable, "accepted" more than UNCONFIRMED_HOURS, or
    // no outcome within the log's 31 days), each reported until an admin
    // acknowledges it in Admin > Support.
    const one_ = (label: string) => (/^[aeiou]/i.test(label) ? `an ${label}` : `a ${label}`);
    const plural = (n: number, one: string) => (n === 1 ? one_(one) : `${n} ${one}s`);
    const byKind = new Map<string, NoticeNeedingAck[]>();
    for (const n of outbox.needing) byKind.set(n.kind, [...(byKind.get(n.kind) ?? []), n]);
    for (const [kind, list] of byKind) {
      const label = noticeLabel(kind);
      const bounced = list.filter((n) => n.reason === "bounced");
      const gaveUp = list.filter((n) => n.reason === "gave-up");
      const unconfirmed = list.filter((n) => n.reason === "unconfirmed");
      const them = (n: number) => (n === 1 ? "it" : "them");
      if (bounced.length)
        problems.push(`${plural(bounced.length, label)} BOUNCED, so ${kind === "account_change" ? "its recipient" : "the owner"} was never told by ${them(bounced.length)}${bounced[0].error ? ` (${bounced[0].error})` : ""}, and nobody has acknowledged ${them(bounced.length)} in Admin > Support`);
      if (gaveUp.length) problems.push(`${plural(gaveUp.length, label)} ${gaveUp.length === 1 ? "was" : "were"} given up on (${gaveUp.length === 1 ? "its" : "their"} sending attempts ran out), and nobody has acknowledged ${them(gaveUp.length)} in Admin > Support`);
      if (unconfirmed.length) {
        const how = [...new Set(unconfirmed.map((n) => (n.how === "no-message-id" ? "never confirmed" : n.how === "no-outcome" ? "no outcome within 31 days" : `accepted by Cloudflare more than ${UNCONFIRMED_HOURS} hours ago`)))].join(", or ");
        problems.push(`${plural(unconfirmed.length, label)} ${unconfirmed.length === 1 ? "has" : "have"} no confirmed delivery (${how}) and nobody has acknowledged ${them(unconfirmed.length)} in Admin > Support` + notChecking);
      }
    }
    // Waiting to be sent: failing sends, or owed too long even untried (the cron may not be running; round 2b).
    for (const [kind, w] of Object.entries(outbox.byKind)) {
      if (w.failedTries > 0) problems.push(`${one_(noticeLabel(kind))} has failed ${w.failedTries} time(s)`);
      if (w.oldestWaitingMinutes != null && w.oldestWaitingMinutes > STALE_MINUTES) problems.push(`${one_(noticeLabel(kind))} has been owed for ${w.oldestWaitingMinutes} minutes`);
    }
    const chatNeeds = (byKind.get("chat_outage") ?? []).some((n) => n.reason === "bounced") ? "bounced" : (byKind.get("chat_outage") ?? []).length ? "unconfirmed" : null;
    const owedMinutes = chat.alertPending && chat.alertPendingSince ? Math.floor((Date.now() - new Date(chat.alertPendingSince).getTime()) / 60_000) : null;
    const body = {
      ok: problems.length === 0,
      problems,
      pendingAlerts: tickets.pending,
      oldestPendingMinutes: tickets.oldestPendingMinutes,
      failedAlertsOpen: tickets.failedOpen,
      replies,
      deliveryCheck: deliveryCheckConfigured() ? "on" : "not-configured",
      chat: {
        failing: chat.failing,
        alertPending: chat.alertPending,
        alertOwedMinutes: owedMinutes,
        alertTries: chat.alertTries,
        alertGaveUp: chat.alertGaveUp,
        alertStatus: chat.lastAlertStatus,
        alertUnconfirmed: chatNeeds === "unconfirmed",
        alertNeedsAck: chatNeeds,
        alertsNeedingAck: (byKind.get("chat_outage") ?? []).length,
      },
      // Round 3j: every notification to the owner (the outbox), counts only.
      notices: { waiting: outbox.waiting, oldestWaitingMinutes: outbox.oldestWaitingMinutes, needingAck: outbox.needing.length, adminNeedingAck: (byKind.get("admin_action") ?? []).length },
    };
    return NextResponse.json(body, { status: body.ok ? 200 : 503, headers: NO_STORE });
  } catch (err) {
    console.error("[health support-alerts] could not read the queue:", err);
    return NextResponse.json({ ok: false, problems: ["the database could not be read"] }, { status: 503, headers: NO_STORE });
  }
}
