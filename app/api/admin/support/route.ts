import { NextResponse, after } from "next/server";
import { auth } from "@/lib/auth";
import { listTickets, openTicketCount, replyTicket, setTicketStatus, resolveUndeliveredReplies, acknowledgeUnconfirmedReplies, UndeliveredReplyError, UndeliveredSetChangedError, UnconfirmedSetChangedError, TicketFullError, MAX_REPLIES_PER_TICKET, unalertedTicketCount, failedAlertCount, processTicketAlerts, TICKET_RETENTION_DAYS, type ReplyRef } from "@/lib/support";
import { noticesNeedingAck, acknowledgeNotices, ACK_BATCH } from "@/lib/outbox";
import { readChatHealth } from "@/lib/support-health";
import { badJsonBody, readJsonObject, refuseUnlessSameOriginJson } from "@/lib/request-guard";
import { actorName } from "@/lib/admin-notice";

/** The support inbox: list, reply, and change status. Admin only. Replies are emailed to the visitor. */

export const runtime = "nodejs";
export const maxDuration = 60;

export async function GET() {
  const session = await auth();
  if (!session?.user?.isAdmin) return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  try {
    // Reading the chat record first moves any alert state earlier code left in it into the outbox (round 3j),
    // so it is listed below. Its own errors are the health check's to report, not this page's.
    await readChatHealth();
    const [tickets, open, unalerted, failedAlerts, needing] = await Promise.all([listTickets(), openTicketCount(), unalertedTicketCount(), failedAlertCount(), noticesNeedingAck()]);
    // The owner's notifications (round 3j: the outbox, lib/outbox.ts: Help chat outage alerts and admin-action
    // notices) that bounced, were given up on, or were never confirmed, and nobody has acknowledged. In batches
    // the acknowledgement accepts (ACK_BATCH), the OLDEST first, with how many more wait (round 3i), so noting
    // what is shown always works and the next batch appears. `items` is newest first.
    const batch = needing.slice(-ACK_BATCH);
    const notices = batch.length ? { items: batch, more: needing.length - batch.length } : null;
    // Opening the inbox also nudges any owner alerts still waiting to go.
    if (unalerted > 0)
      after(async () => {
        try {
          const r = await processTicketAlerts({ max: 5, budgetMs: 20_000 });
          if (!r.processed) console.error("[admin-support] could not process waiting alerts:", r.error);
        } catch (err) {
          console.error("[admin-support] after-response alert retry failed:", err);
        }
      });
    return NextResponse.json({ tickets, open, unalerted, failedAlerts, notices, retentionDays: TICKET_RETENTION_DAYS });
  } catch (err) {
    console.error("[admin-support] list failed:", err);
    return NextResponse.json({ error: err instanceof Error ? err.message : "Could not load tickets." }, { status: 500 });
  }
}

export async function POST(request: Request) {
  // Same-origin JSON only (audit round 2, L2; lib/request-guard.ts).
  const refused = refuseUnlessSameOriginJson(request);
  if (refused) return refused;
  const session = await auth();
  // Admin is enough (audit round 3, Claude L2): an admin whose account has no
  // email (a GitHub account with no public address) could not reply at all.
  // The reply is recorded as theirs by email, or "admin #<id>" without one.
  if (!session?.user?.isAdmin) return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  const by = actorName(session.user);
  const body = await readJsonObject(request);
  if (!body) return badJsonBody();
  const action = typeof body.action === "string" ? body.action : "";
  if (action === "notices-noted") {
    // "I know about it" for the notifications shown (round 3j): each one's id AND the status it was shown with,
    // at most one batch. If any changed since the page loaded, nothing is recorded (409).
    const raw: unknown[] = Array.isArray(body.notices) ? body.notices.slice(0, ACK_BATCH + 1) : [];
    const shown = raw.map((x) => {
      const o = (x && typeof x === "object" ? x : {}) as { id?: unknown; status?: unknown };
      const id = Number(o.id);
      const status = typeof o.status === "string" && ["failed", "sent", "accepted"].includes(o.status) ? o.status : "";
      return { id: Number.isSafeInteger(id) && id > 0 ? id : 0, status };
    });
    if (!shown.length || shown.length > ACK_BATCH || shown.some((x) => !x.id || !x.status)) return NextResponse.json({ error: "Which notification? Reload the page and try again." }, { status: 400 });
    try {
      if (!(await acknowledgeNotices(by, shown)))
        return NextResponse.json({ error: "A notification changed since this page loaded (it bounced, was confirmed, or was already noted). Nothing was recorded. Reload the page and look again.", changed: true }, { status: 409 });
      return NextResponse.json({ ok: true });
    } catch (err) {
      console.error("[admin-support] notification note failed:", err);
      return NextResponse.json({ error: "That did not work." }, { status: 500 });
    }
  }
  const id = typeof body.id === "string" ? body.id : "";
  if (!/^[0-9a-f-]{36}$/i.test(id)) return NextResponse.json({ error: "Which ticket?" }, { status: 400 });
  try {
    if (action === "reply") {
      const text = typeof body.text === "string" ? body.text.trim().slice(0, 6000) : "";
      if (text.length < 2) return NextResponse.json({ error: "Write the reply first." }, { status: 400 });
      try {
        const t = await replyTicket(id, by, text);
        return NextResponse.json({ ok: true, ticket: t });
      } catch (err) {
        if (err instanceof TicketFullError) return NextResponse.json({ error: err.message }, { status: 409 });
        throw err;
      }
    }
    if (action === "status") {
      const status = body.status === "open" || body.status === "answered" || body.status === "closed" ? body.status : null;
      if (!status) return NextResponse.json({ error: "open, answered or closed." }, { status: 400 });
      try {
        await setTicketStatus(id, status);
      } catch (err) {
        if (err instanceof UndeliveredReplyError) return NextResponse.json({ error: err.message, undelivered: true }, { status: 409 });
        throw err;
      }
      return NextResponse.json({ ok: true });
    }
    if (action === "delivery-noted") {
      // "Delivery not confirmed: noted" (audit round 3b): the exact replies the admin was shown.
      const refs = readReplyRefs(body.replies);
      if (!refs) return NextResponse.json({ error: "Which replies? Reload the page and try again." }, { status: 400 });
      try {
        const marked = await acknowledgeUnconfirmedReplies(id, by, refs);
        if (!marked) return NextResponse.json({ error: "No reply on this ticket is waiting for its delivery to be confirmed.", changed: true }, { status: 409 });
        return NextResponse.json({ ok: true, marked });
      } catch (err) {
        if (err instanceof UnconfirmedSetChangedError) return NextResponse.json({ error: err.message, changed: true }, { status: 409 });
        throw err;
      }
    }
    if (action === "delivery-given-up") {
      // An explicit, recorded decision (audit round 2d): who and when go on each reply.
      // The exact replies the admin was shown (audit round 2e): position and time.
      // At most MAX_REPLIES_PER_TICKET: a ticket cannot hold more replies than
      // that (replyTicket refuses more), so any list the page shows fits.
      const raw = Array.isArray(body.replies) ? body.replies : null;
      if (raw && raw.length > MAX_REPLIES_PER_TICKET) return NextResponse.json({ error: "More replies than one ticket can hold. Reload the page and try again." }, { status: 400 });
      const refs = raw
        ?.map((r) => (r && typeof r === "object" ? (r as Record<string, unknown>) : {}))
        .filter((r) => Number.isInteger(r.index) && (r.index as number) >= 0 && typeof r.at === "string" && (r.at as string).length <= 40)
        .map((r) => ({ index: r.index as number, at: r.at as string }));
      if (!raw || !refs || refs.length !== raw.length || refs.length === 0) return NextResponse.json({ error: "Which replies? Reload the page and try again." }, { status: 400 });
      try {
        const marked = await resolveUndeliveredReplies(id, by, refs);
        if (!marked) return NextResponse.json({ error: "No reply on this ticket is waiting to be delivered.", changed: true }, { status: 409 });
        return NextResponse.json({ ok: true, marked });
      } catch (err) {
        if (err instanceof UndeliveredSetChangedError) return NextResponse.json({ error: err.message, changed: true }, { status: 409 });
        throw err;
      }
    }
    return NextResponse.json({ error: `Unknown action: ${action}` }, { status: 400 });
  } catch (err) {
    return NextResponse.json({ error: err instanceof Error ? err.message : "That did not work." }, { status: 500 });
  }
}

/** The replies an admin was shown, by position and time; null when the list is missing, empty, too long or malformed. */
function readReplyRefs(raw: unknown): ReplyRef[] | null {
  if (!Array.isArray(raw) || raw.length === 0 || raw.length > MAX_REPLIES_PER_TICKET) return null;
  const refs = raw
    .map((r) => (r && typeof r === "object" ? (r as Record<string, unknown>) : {}))
    .filter((r) => Number.isInteger(r.index) && (r.index as number) >= 0 && typeof r.at === "string" && (r.at as string).length <= 40)
    .map((r) => ({ index: r.index as number, at: r.at as string }));
  return refs.length === raw.length ? refs : null;
}
