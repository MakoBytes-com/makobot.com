import { NextResponse, after } from "next/server";
import { auth } from "@/lib/auth";
import { listTickets, openTicketCount, replyTicket, setTicketStatus, resolveUndeliveredReplies, UndeliveredReplyError, UndeliveredSetChangedError, TicketFullError, MAX_REPLIES_PER_TICKET, unalertedTicketCount, failedAlertCount, processTicketAlerts, TICKET_RETENTION_DAYS } from "@/lib/support";
import { badJsonBody, readJsonObject, refuseUnlessSameOriginJson } from "@/lib/request-guard";

/** The support inbox: list, reply, and change status. Admin only. Replies are emailed to the visitor. */

export const runtime = "nodejs";
export const maxDuration = 60;

export async function GET() {
  const session = await auth();
  if (!session?.user?.isAdmin) return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  try {
    const [tickets, open, unalerted, failedAlerts] = await Promise.all([listTickets(), openTicketCount(), unalertedTicketCount(), failedAlertCount()]);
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
    return NextResponse.json({ tickets, open, unalerted, failedAlerts, retentionDays: TICKET_RETENTION_DAYS });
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
  if (!session?.user?.isAdmin || !session.user.email) return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  const body = await readJsonObject(request);
  if (!body) return badJsonBody();
  const id = typeof body.id === "string" ? body.id : "";
  if (!/^[0-9a-f-]{36}$/i.test(id)) return NextResponse.json({ error: "Which ticket?" }, { status: 400 });
  const action = typeof body.action === "string" ? body.action : "";
  try {
    if (action === "reply") {
      const text = typeof body.text === "string" ? body.text.trim().slice(0, 6000) : "";
      if (text.length < 2) return NextResponse.json({ error: "Write the reply first." }, { status: 400 });
      try {
        const t = await replyTicket(id, session.user.email, text);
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
        const marked = await resolveUndeliveredReplies(id, session.user.email, refs);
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
