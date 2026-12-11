import { NextResponse } from "next/server";
import { prepareTicketAlertQueue, prepareReplyRetryQueue, purgeOldTickets, MAX_ALERT_ATTEMPTS, type ReplyRetryRun } from "@/lib/support";
import { checkChatRecord } from "@/lib/support-health";
import { prepareNoticeQueue, purgeResolvedNotices, SEND_WORST_CASE_MS } from "@/lib/outbox";
import { runSendQueues, RESULT_WRITE_MS, type SendQueue } from "@/lib/send-queue";
import { DeadlineSession } from "@/lib/db-deadline";
import { bearerMatches } from "@/lib/bearer";

/**
 * The support desk's sending timer, every 10 minutes (vercel.json; the team's
 * Vercel plan already runs other projects' crons every minute). Vercel Cron
 * calls it with "Authorization: Bearer $CRON_SECRET"; with no CRON_SECRET set
 * it refuses everything, so it can never be triggered from outside. Each run:
 *   1. applies the two-year ticket retention (resolved tickets only) and the
 *      notification outbox's retention (resolved rows only);
 *   2. sends what waits in the three send queues, FAIRLY (round 3l: one
 *      scheduler, lib/send-queue.ts runSendQueues): owner alerts for new
 *      tickets that could not be sent when they arrived (lib/support.ts), the
 *      notification outbox (Help chat outage alerts, admin-action and
 *      account-change notices, lib/outbox.ts), and visitor replies whose email
 *      did not go. Round robin, one send per queue per turn, the first queue
 *      changing every run, so every queue gets a send while time allows and
 *      none is starved by a backlog in another across runs. Each send is one
 *      claimed item, the claim bounded by the cut-off and the cut-off checked
 *      again right before the send.
 * Checking what finally happened to emails Cloudflare only accepted is NOT
 * done here (round 3j): it runs from its own cron, support-deliveries, so a
 * backlog of sends here can never take its time.
 *
 * Answers: 200 when everything due went (or nothing was due); 502 when
 * something was tried and did not go (it stays queued with its backoff);
 * 503 when a queue could not be worked at all (database down, migration
 * missing, mail or ALERT_EMAIL not set, the chat health record unreadable).
 * An owner alert or notification given up on after its last try does NOT
 * fail the run: it is flagged in Admin > Support and by
 * app/api/health/support-alerts until acknowledged (audit round 2, M2). A
 * visitor reply given up on in THIS run does fail it (502), once (audit
 * round 3): the visitor was not reached.
 *
 * Time (round 3m: EVERY database step is bounded, lib/db-deadline.ts):
 *   - cleanup (the two retention purges) by CLEANUP_MS, skipping rows someone
 *     holds; a cleanup that fails or runs out is logged and never stops sending;
 *   - preparation (the chat record check, each queue's table check and count)
 *     by PREPARE_BY_MS; a queue that cannot be prepared is reported (503);
 *   - sends: maxDuration is 60 s, one email takes up to SEND_WORST_CASE_MS
 *     (20 s, lib/mail.ts) and recording its result up to RESULT_WRITE_MS (4 s,
 *     its own deadline, lib/send-queue.ts), so no send STARTS after 33 s and
 *     nothing at all runs past HARD_STOP_MS (58 s).
 * A database failure while sending (a broken connection, an unanswered
 * commit, a result that could not be recorded) is reported as such (503,
 * `sendFailures`), never "ok"; running out of time at the cut-off is normal.
 */

export const runtime = "nodejs";
export const maxDuration = 60;

/** The retention purges get this long; past it they stop (and are retried next run). */
const CLEANUP_MS = 5_000;
/** The chat record check ends by this point... */
const CHAT_CHECK_BY_MS = 8_000;
/** ...and the queues' preparation (each its own table check and count) by this one. */
const PREPARE_BY_MS = 12_000;
/** Nothing runs past this (maxDuration less a margin). */
const HARD_STOP_MS = 58_000;
/** No send starts after this: maxDuration less the longest send, the longest result write and a margin (33 s). */
const START_NOTHING_AFTER_MS = 60_000 - SEND_WORST_CASE_MS - RESULT_WRITE_MS - 3_000;

export async function GET(request: Request) {
  const secret = process.env.CRON_SECRET;
  if (!secret) return NextResponse.json({ error: "Not configured." }, { status: 503 });
  if (!bearerMatches(request, secret)) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }
  const started = Date.now();
  const startBy = started + START_NOTHING_AFTER_MS;
  const left = () => Math.max(0, startBy - Date.now());

  // Cleanup, bounded; it never stops the sending (round 3m).
  const cleanup = new DeadlineSession(started + CLEANUP_MS);
  try {
    await purgeOldTickets(cleanup);
    try {
      await purgeResolvedNotices(cleanup);
    } catch (err) {
      console.error("[cron support-alerts] the notification outbox's retention did not run (next run tries again):", err);
    }
  } finally {
    cleanup.close();
  }

  const chatCheck = new DeadlineSession(started + CHAT_CHECK_BY_MS);
  let chat: "ok" | "unavailable";
  try {
    // The chat's own record must be readable (round 2h); checking it also moves
    // any alert state earlier code left in it into the outbox (round 3j), so it
    // is read BEFORE the queues are worked.
    chat = (await checkChatRecord(chatCheck)).ok ? "ok" : "unavailable";
  } finally {
    chatCheck.close();
  }
  const prep = new DeadlineSession(started + PREPARE_BY_MS);
  let alerts: Awaited<ReturnType<typeof prepareTicketAlertQueue>>;
  let outbox: Awaited<ReturnType<typeof prepareNoticeQueue>>;
  let replies: ReplyRetryRun = { sent: 0, failed: 0, gaveUp: 0 };
  let replyQueue: SendQueue | null = null;
  try {
    alerts = await prepareTicketAlertQueue({ max: 10 }, prep);
    outbox = await prepareNoticeQueue({ max: 10 }, prep);
    try {
      const q = await prepareReplyRetryQueue({ max: 10 }, prep);
      replies = q.run;
      replyQueue = q.queue;
    } catch (err) {
      console.error("[cron support-alerts] retrying unsent replies failed:", err);
      replies = { ...replies, error: err instanceof Error ? err.message : String(err) };
    }
  } finally {
    prep.close();
  }
  const r = alerts.run;
  const notices = outbox.run;
  const queues = [alerts.queue, outbox.queue, replyQueue].filter((q): q is SendQueue => q !== null);
  const sched = left() > 0 ? await runSendQueues(queues, { startBy, hardStop: started + HARD_STOP_MS }) : null;
  if (r.gaveUp > 0) console.error(`[cron support-alerts] gave up on ${r.gaveUp} ticket alert(s) after ${MAX_ALERT_ATTEMPTS} tries; they are flagged in Admin > Support.`);
  if (replies.error) replies = { ...replies, failed: replies.failed + 1 };

  const scheduler = sched ? { first: sched.first, sends: sched.sends, released: sched.released, stoppedEarly: sched.stoppedEarly } : null;
  const sendFailures = sched?.failures ?? [];
  const summary = { sent: r.sent, failed: r.failed, gaveUp: r.gaveUp, chatAlert: chat, notices, replies, scheduler, sendFailures };
  // A database failure while sending (round 3m): never "ok", whatever else went.
  if (sendFailures.length) {
    console.error(`[cron support-alerts] the database failed while sending: ${sendFailures.map((f) => `${f.queue}: ${f.reason}`).join("; ")}`);
    return NextResponse.json({ ok: false, error: `The database failed while sending (${sendFailures.map((f) => f.queue).join(", ")}).`, ...summary }, { status: 503 });
  }
  // Could not work through a queue at all (database down, migration
  // missing): fail the run so it shows red, never "ok" with zero sent, which
  // would look exactly like an empty queue.
  if (!r.processed) {
    console.error("[cron support-alerts] could not process the alert queue:", r.error);
    return NextResponse.json({ ok: false, error: "Could not process the alert queue.", ...summary }, { status: 503 });
  }
  if (!notices.processed) {
    return NextResponse.json({ ok: false, error: "Could not work the notification outbox.", ...summary }, { status: 503 });
  }
  if (notices.notConfigured) {
    return NextResponse.json({ ok: false, error: "Notifications are waiting but mail is not set up.", ...summary }, { status: 503 });
  }
  // The chat health record could not be read: whether an alert is owed is
  // unknown, which is a failed run, not "nothing owed" (audit round 2h).
  if (chat === "unavailable") {
    console.error("[cron support-alerts] the Help chat health record could not be read.");
    return NextResponse.json({ ok: false, error: "The Help chat health record could not be read.", ...summary }, { status: 503 });
  }
  // Something was tried and did not go: a failed run. It stays queued with
  // its backoff, exactly as recorded; the cron only reports it.
  if (r.failed > 0 || notices.failed > 0 || replies.failed > 0 || replies.gaveUp > 0) {
    console.error(`[cron support-alerts] not everything went: ${JSON.stringify(summary)}`);
    return NextResponse.json({ ok: false, error: "Some emails could not be sent.", ...summary }, { status: 502 });
  }
  return NextResponse.json({ ok: true, ...summary });
}
