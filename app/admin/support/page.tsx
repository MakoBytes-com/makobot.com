"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { outcomeUnknown, unknownOutcomeMessage, readAnswer, answerConfirms, answerError } from "@/lib/admin-outcome";
import { replyDeliveryOverdue, UNCONFIRMED_HOURS } from "@/lib/delivery-rules";

/**
 * The support inbox. Everything the help chat on the site could not answer
 * lands here with the chat that came before it. A reply goes to the visitor
 * by email from support@makobot.com and stays on the ticket.
 */

interface Turn {
  role: "user" | "assistant";
  text: string;
  /** An assistant line the site did not sign (audit round 3). */
  unverified?: boolean;
}

interface Reply {
  by: string;
  text: string;
  at: string;
  emailed?: boolean;
  /** Email tries so far, when the first one failed. */
  tries?: number;
  nextAt?: string;
  lastError?: string;
  /** Stopped retrying after the last try (lib/support.ts MAX_REPLY_TRIES). */
  gaveUp?: boolean;
  /** An admin recorded "delivery given up" for it: who and when. */
  deliveryResolved?: { by: string; at: string };
  /**
   * What Cloudflare said (audit round 3): "accepted" = queued, not confirmed
   * yet; "delivered"; "bounced" = it never arrived (then emailed is false);
   * "unconfirmed" = no outcome could be found.
   */
  delivery?: "delivered" | "accepted" | "bounced" | "unconfirmed";
  bounce?: { at: string; status: string; cause: string };
  acceptedAt?: string;
  /** An admin noted that its delivery was never confirmed (audit round 3b): who and when. */
  deliveryChecked?: { by: string; at: string };
}

/**
 * When a reply's delivery is unknown, and when overdue (round 3p): the SAME
 * rules the server applies (lib/delivery-rules.ts). The warning counts exactly
 * the overdue ones, the button sends exactly those, and the server notes only those.
 */
const deliveryOverdue = replyDeliveryOverdue;

/** One of the owner's notifications that needs acknowledging (round 3j: lib/outbox.ts). */
interface Notice {
  id: number;
  kind: "chat_outage" | "admin_action" | "account_change";
  /** The status it was shown with; the acknowledgement must match it. */
  status: string;
  reason: "bounced" | "gave-up" | "unconfirmed";
  how: "no-message-id" | "accepted-too-long" | "no-outcome" | null;
  at: string;
  subject: string;
  error: string | null;
  /** Sent to the account's own address (an account-change notice), not to you. */
  toAccount?: boolean;
  /** Account-change notices: which account (its number) and which change (round 3m). */
  account?: { userId: number; change: string } | null;
  /** Admin-action notices: what was done, to what, by whom (round 3o). */
  adminAction?: { action: string; target: string; actor: string; at: string | null } | null;
}

interface Notices {
  /** At most one batch, newest first. */
  items: Notice[];
  /** How many more wait behind this batch (round 3i); they show once these are noted. */
  more: number;
}

interface Ticket {
  id: string;
  user_id: number | null;
  email: string;
  name: string | null;
  subject: string;
  message: string;
  transcript: Turn[];
  replies: Reply[];
  status: "open" | "answered" | "closed";
  page: string | null;
  created_at: string;
  updated_at: string;
  alert_state?: "pending" | "sent" | "failed";
  alert_attempts?: number;
  alert_last_error?: string | null;
  alert_delivery?: "delivered" | "accepted" | "bounced" | "unconfirmed" | null;
}

function when(iso: string): string {
  const d = new Date(iso);
  return d.toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
}

/**
 * The result of an action on a ticket or on the notices banner (round 3o).
 * Kept at PAGE level, never in the row: the reload after an action can move a
 * ticket to the other section, or remove the banner, which unmounts whatever
 * held the message, so an "outcome unknown" warning would never be seen.
 */
type ActionMsg = { ok?: string; error?: string; about?: string };
type Report = (m: ActionMsg | null) => void;

const PILL: Record<Ticket["status"], string> = {
  open: "bg-[#fffbeb] text-[#8a4b00] border-[#f5d9a8]",
  answered: "bg-[#ecfdf5] text-[#007956] border-[#a4f4cf]",
  closed: "bg-[#f1f5f9] text-[#555555] border-[#dbdbdb]",
};

export default function AdminSupportPage() {
  const [tickets, setTickets] = useState<Ticket[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState("");
  const [unalerted, setUnalerted] = useState(0);
  const [failedAlerts, setFailedAlerts] = useState(0);
  const [retentionDays, setRetentionDays] = useState(730);
  const [notices, setNotices] = useState<Notices | null>(null);
  const [actionMsg, setActionMsg] = useState<ActionMsg | null>(null);
  // Round 3p: the time "overdue" is judged by, moved on at every reload and
  // every minute, so a reply that crosses six hours while the page is open
  // gets its warning (and its button) without a page reload.
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const tick = setInterval(() => setNow(Date.now()), 60_000);
    return () => clearInterval(tick);
  }, []);
  const actionRef = useRef<HTMLDivElement>(null);
  // A new result is brought into view: the row that caused it may have moved or gone.
  useEffect(() => {
    if (actionMsg) actionRef.current?.scrollIntoView({ block: "nearest" });
  }, [actionMsg]);

  // True only when the page's data was read from the server just now (round 3n).
  const load = useCallback(async (): Promise<boolean> => {
    try {
      const res = await fetch("/api/admin/support", { cache: "no-store" });
      const j = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(j.error ?? "Could not load tickets.");
      if (!Array.isArray(j.tickets)) throw new Error("Could not load tickets: the answer could not be read.");
      setTickets(j.tickets || []);
      setUnalerted(Number(j.unalerted) || 0);
      setFailedAlerts(Number(j.failedAlerts) || 0);
      if (Number(j.retentionDays) > 0) setRetentionDays(Number(j.retentionDays));
      setNotices(
        j.notices && Array.isArray(j.notices.items) && j.notices.items.length
          ? { items: j.notices.items as Notice[], more: Number(j.notices.more) > 0 ? Number(j.notices.more) : 0 }
          : null,
      );
      setLoadError("");
      setNow(Date.now());
      return true;
    } catch (err) {
      // What is on screen (if anything) stays, marked out of date by this message.
      setLoadError(`${err instanceof Error ? err.message : "Could not load tickets."} What is shown may be out of date.`);
      return false;
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    // Every state change happens after the fetch resolves, never synchronously in the effect body.
    const t = setTimeout(() => void load(), 0);
    return () => clearTimeout(t);
  }, [load]);

  const open = tickets.filter((t) => t.status === "open");
  const rest = tickets.filter((t) => t.status !== "open");

  return (
    <div>
      <div className="flex items-baseline justify-between flex-wrap gap-3 mb-2">
        <h1 className="text-2xl font-bold text-[#333333]">Support</h1>
        <p className="text-sm text-[#5e5e5e] tabular-nums">
          {open.length} open, {rest.length} answered or closed
        </p>
      </div>
      <p className="text-sm text-[#5e5e5e] mb-6 max-w-3xl leading-relaxed">
        Everything the help chat on the site could not answer lands here, with the chat that came before it. A reply goes to the visitor by email from
        support@makobot.com and stays on the ticket. New tickets also email you.
      </p>

      {loading && <p className="text-[#5e5e5e]">Loading…</p>}
      {unalerted > 0 && (
        <p role="status" className="text-sm text-[#8a4b00] bg-[#fffbeb] border border-[#f5d9a8] rounded-lg px-3 py-2 mb-4">
          {unalerted === 1 ? "1 new ticket's alert email" : `${unalerted} new tickets' alert emails`} {unalerted === 1 ? "has" : "have"} not gone out yet. They are all listed below;
          each alert is tried again (with a growing wait) when a ticket arrives, when this page opens, and every 10 minutes, up to 8 tries.
        </p>
      )}
      {failedAlerts > 0 && (
        <p role="alert" className="text-sm text-[#a8232b] bg-[#fef2f2] border border-[#ffcaca] rounded-lg px-3 py-2 mb-4">
          {failedAlerts === 1 ? "1 open ticket's alert email" : `${failedAlerts} open tickets' alert emails`} could not be sent after 8 tries, or bounced, and{" "}
          {failedAlerts === 1 ? "is" : "are"} no longer retried. {failedAlerts === 1 ? "It is" : "They are"} marked &quot;alert failed&quot; below; check the mail setup
          and answer {failedAlerts === 1 ? "it" : "them"} here.
        </p>
      )}
      {loadError && (
        <p role="alert" className="text-sm text-[#a8232b] bg-[#fef2f2] border border-[#ffcaca] rounded-lg px-3 py-2 mb-4">
          {loadError}
        </p>
      )}
      <div ref={actionRef} aria-live="polite">
        {actionMsg?.error && (
          <p role="alert" className="text-sm text-[#a8232b] bg-[#fef2f2] border border-[#ffcaca] rounded-lg px-3 py-2 mb-4">
            {actionMsg.about ? `${actionMsg.about}: ` : ""}
            {actionMsg.error}
            <button type="button" onClick={() => setActionMsg(null)} className="ml-3 underline font-semibold">
              Dismiss
            </button>
          </p>
        )}
        {actionMsg?.ok && (
          <p className="text-sm font-bold text-[#007956] mb-4">
            {actionMsg.about ? `${actionMsg.about}: ` : ""}
            {actionMsg.ok}
          </p>
        )}
      </div>
      {notices && <NoticesBanner notices={notices} onChange={load} report={setActionMsg} />}

      {!loading && (
        <>
          <Section title="Open" empty="Nothing waiting.">
            {open.map((t) => (
              <TicketRow key={t.id} ticket={t} retentionDays={retentionDays} now={now} onChange={load} report={setActionMsg} />
            ))}
          </Section>
          <Section title="Answered and closed" empty="None yet.">
            {rest.map((t) => (
              <TicketRow key={t.id} ticket={t} retentionDays={retentionDays} now={now} onChange={load} report={setActionMsg} />
            ))}
          </Section>
        </>
      )}
    </div>
  );
}

const NOTICE_NAME: Record<Notice["kind"], string> = {
  chat_outage: "Help chat outage alert",
  admin_action: "Admin-action notice",
  account_change: "Account-change notice",
};

/** Who it went to: you (ALERT_EMAIL), or the account it is about (its own copy). */
const toWhom = (n: Notice) => (n.toAccount ? "to the account's own address" : "to you");

/** Which account and which change, for an account-change notice (round 3m), linked to it in Admin > Users. */
function AccountOf({ n }: { n: Notice }) {
  if (!n.account) return null;
  return (
    <>
      {" "}
      (
      <a href={`/admin/users?user=${n.account.userId}#user-${n.account.userId}`} className="underline font-semibold">
        user {n.account.userId}
      </a>
      : {n.account.change})
    </>
  );
}

/** What an admin-action notice was about (round 3o): the action, what it was done to, who did it and when. */
function ActionOf({ n }: { n: Notice }) {
  const a = n.adminAction;
  if (!a) return null;
  return (
    <>
      {" "}
      (<b>{a.action}</b>
      {a.target ? `: ${a.target}` : ""}
      {a.actor ? `, by ${a.actor}` : ""}
      {a.at ? `, ${when(a.at)}` : ""})
    </>
  );
}

function noticeWhy(n: Notice): string {
  if (n.reason === "bounced") return `bounced${n.error ? ` (${n.error})` : ""}`;
  if (n.reason === "gave-up") return `could not be sent after 8 tries${n.error ? ` (${n.error})` : ""}`;
  if (n.how === "no-message-id") return "never confirmed as delivered (no message id to check)";
  if (n.how === "no-outcome") return "no delivery outcome within 31 days";
  return `not confirmed as delivered after ${UNCONFIRMED_HOURS} hours`;
}

/**
 * The outbox's notifications (Help chat outage alerts, admin-action notices,
 * account-change notices, round 3l)
 * that bounced, were given up on, or were never confirmed as delivered
 * (round 3j: the outbox). The health check reports them until noted here. One
 * batch at a time (round 3i), and the button records exactly the ones shown.
 */
function NoticesBanner({ notices, onChange, report }: { notices: Notices; onChange: () => Promise<boolean>; report: Report }) {
  const [busy, setBusy] = useState(false);
  const items = notices.items;
  // Round 3o: the result goes to the page (report): noting the last notices removes this banner.
  const setError = (error: string) => report({ error, about: "Notification emails" });
  async function note() {
    setBusy(true);
    report(null);
    const what = "Noting these notifications";
    try {
      const res = await fetch("/api/admin/support", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        // Exactly what this banner shows: if any of them changed since, nothing is recorded.
        body: JSON.stringify({ action: "notices-noted", notices: items.map((n) => ({ id: n.id, status: n.status })) }),
      });
      const j = await readAnswer(res);
      if (res.ok && answerConfirms(j)) {
        report({ ok: "Noted.", about: "Notification emails" });
        await onChange();
        return;
      }
      // A server error, or a 2xx whose body was lost (rounds 3m, 3n): it may have been recorded. The reload shows what is.
      const unknown = res.ok || outcomeUnknown(res.status);
      const reloaded = await onChange().catch(() => false);
      setError(unknown ? unknownOutcomeMessage(what, answerError(res, j), reloaded, "This page") : answerError(res, j));
    } catch (err) {
      // No answer: it may have been recorded anyway.
      const reloaded = await onChange().catch(() => false);
      setError(unknownOutcomeMessage(what, err instanceof Error ? err.message : "the network request failed", reloaded, "This page"));
    } finally {
      setBusy(false);
    }
  }
  return (
    <div role="alert" className="text-sm text-[#8a4b00] bg-[#fffbeb] border border-[#f5d9a8] rounded-lg px-3 py-2 mb-4">
      {items.length === 1 && notices.more === 0 ? (
        <>
          A {NOTICE_NAME[items[0].kind].toLowerCase()}
          <AccountOf n={items[0]} />
          <ActionOf n={items[0]} /> {toWhom(items[0])} ({when(items[0].at)}) {noticeWhy(items[0])}. Check{" "}
          {items[0].toAccount ? "that account's email address" : "ALERT_EMAIL"}
          {items[0].kind === "chat_outage" ? " and that the chat works" : ""}, then note it here; the health check reports it until you do.
        </>
      ) : (
        <>
          {items.length + notices.more} notification emails may not have arrived. Check ALERT_EMAIL (or, for one sent to an account&apos;s own address, that address), then note them here; the health check reports them until you do.
          <ul className="list-disc ml-5 mt-1">
            {items.map((n) => (
              <li key={n.id}>
                {NOTICE_NAME[n.kind] ?? "Notification"}
                <AccountOf n={n} />
                <ActionOf n={n} /> {toWhom(n)}, {when(n.at)}: {noticeWhy(n)}
              </li>
            ))}
          </ul>
          {notices.more > 0 && (
            <span className="block mt-1">
              These are the oldest {items.length}. {notices.more} more {notices.more === 1 ? "is" : "are"} waiting and will show here once you note these.
            </span>
          )}
        </>
      )}
      <button
        type="button"
        disabled={busy}
        onClick={() => void note()}
        className="ml-3 px-3 py-1 rounded-lg border border-[#f5d9a8] font-semibold hover:bg-white disabled:opacity-50 focus:outline-none focus-visible:ring-2 focus-visible:ring-[#3a94d6]"
      >
        {busy ? "Recording…" : "I know about it"}
      </button>
    </div>
  );
}

function Section({ title, empty, children }: { title: string; empty: string; children: React.ReactNode[] }) {
  return (
    <section className="bg-[#f8f9fb] border border-[#dbdbdb] rounded-xl p-5 mb-6">
      <h2 className="text-xs font-extrabold uppercase tracking-[0.08em] text-[#5e5e5e] mb-3">{title}</h2>
      {children.length === 0 ? <p className="text-sm text-[#5e5e5e]">{empty}</p> : children}
    </section>
  );
}

function TicketRow({
  ticket,
  retentionDays,
  now,
  onChange,
  report,
}: {
  ticket: Ticket;
  retentionDays: number;
  /** The page's clock (round 3p): moves on at every reload and every minute. */
  now: number;
  onChange: () => Promise<boolean>;
  report: Report;
}) {
  const [open, setOpen] = useState(ticket.status === "open");
  // Kept past the two-year retention only because it is still unresolved
  // (lib/support.ts purgeOldTickets): resolve it and it is deleted.
  const pastRetention = now - new Date(ticket.created_at).getTime() > retentionDays * 86_400_000;
  // Replies the visitor never got and nobody has resolved: they keep the
  // ticket Open and undeletable (lib/support.ts, audit round 2d).
  const unsentReplies = ticket.replies.filter((r) => r.emailed === false && !r.deliveryResolved).length;
  const bouncedReplies = ticket.replies.filter((r) => r.emailed === false && !r.deliveryResolved && r.delivery === "bounced").length;
  // Emailed replies whose delivery was never confirmed (audit round 3b): the
  // health check reports them and retention keeps the ticket until noted.
  // Round 3p: exactly the replies counted here are the ones the button sends (overdueRefs).
  const overdueRefs = ticket.replies.flatMap((r, index) => (deliveryOverdue(r, now) ? [{ index, at: r.at }] : []));
  const overdueReplies = overdueRefs.length;
  // The new-ticket alert email to the owner went, but its delivery is not
  // known (audit round 3e): shown here, with how it clears.
  const alertUnknown = ticket.alert_state === "sent" && (ticket.alert_delivery === "accepted" || ticket.alert_delivery === "unconfirmed");
  const [text, setText] = useState("");
  const [busy, setBusy] = useState("");
  // Round 3o: results go to the page (report), not this row: the reload can move this ticket to the other section.
  const about = `Ticket "${ticket.subject}" (${ticket.email})`;
  const setMsg = (m: { ok?: string; error?: string }) => report(m.ok || m.error ? { ...m, about } : null);

  async function act(action: string, extra: Record<string, unknown>, okText: string) {
    setBusy(action);
    setMsg({});
    try {
      const res = await fetch("/api/admin/support", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action, id: ticket.id, ...extra }),
      });
      const j = await readAnswer(res);
      if (res.ok && answerConfirms(j)) {
        setMsg({ ok: okText });
        if (action === "reply") setText("");
        await onChange();
        return;
      }
      // A server error, or a 2xx whose body was lost (rounds 3m, 3n): it may have been saved, so the ticket is reloaded and the message says so.
      if (res.ok || outcomeUnknown(res.status)) {
        const reloaded = await onChange().catch(() => false);
        setMsg({ error: unknownOutcomeMessage("That change", answerError(res, j), reloaded, "The ticket") });
        return;
      }
      setMsg({ error: answerError(res, j) });
      // A reply whose email failed is still saved on the ticket, and a
      // refused "Delivery given up" means the ticket changed: show it as it is now.
      if (action === "reply" || action === "delivery-given-up" || action === "delivery-noted") await onChange().catch(() => false);
    } catch (err) {
      // No answer: it may have been saved anyway (audit round 3m).
      const reloaded = await onChange().catch(() => false);
      setMsg({ error: unknownOutcomeMessage("That change", err instanceof Error ? err.message : "the network request failed", reloaded, "The ticket") });
    } finally {
      setBusy("");
    }
  }

  return (
    <article className={`bg-white border rounded-xl mb-3 overflow-hidden ${ticket.status === "open" ? "border-[#f5d9a8]" : "border-[#dbdbdb]"}`}>
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        className="w-full flex flex-wrap items-center gap-x-3 gap-y-1 px-4 py-3 text-left hover:bg-[#f1f5f9] focus:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[#3a94d6]"
      >
        <span className={`inline-block text-[11px] font-extrabold uppercase tracking-[0.06em] px-2.5 py-0.5 rounded-full border ${PILL[ticket.status]}`}>{ticket.status}</span>
        <b className="text-[15px] text-[#333333]">{ticket.subject}</b>
        <span className="text-sm text-[#5e5e5e]">
          {ticket.email}
          {ticket.name ? ` · ${ticket.name}` : ""} · {when(ticket.created_at)}
          {ticket.user_id ? " · signed in" : " · visitor"}
        </span>
        {ticket.alert_state === "failed" && <Flag>alert failed</Flag>}
        {ticket.alert_state === "pending" && <Flag tone="amber">alert not sent yet</Flag>}
        {alertUnknown && ticket.status === "open" && <Flag tone="amber">alert delivery not confirmed</Flag>}
        {unsentReplies > 0 && <Flag>{unsentReplies === 1 ? "reply not emailed" : `${unsentReplies} replies not emailed`}</Flag>}
        {bouncedReplies > 0 && <Flag>{bouncedReplies === 1 ? "reply bounced" : `${bouncedReplies} replies bounced`}</Flag>}
        {overdueReplies > 0 && <Flag tone="amber">{overdueReplies === 1 ? "delivery not confirmed" : `${overdueReplies} deliveries not confirmed`}</Flag>}
        {pastRetention && <Flag tone="amber">past two years: resolve to delete</Flag>}
      </button>

      {open && (
        <div className="border-t border-[#e4ebf3] px-4 pb-4 pt-2 flex flex-col gap-3">
          <p className="whitespace-pre-wrap text-[15px] leading-relaxed text-[#333333] mt-2">{ticket.message}</p>
          {ticket.page && <p className="text-sm text-[#5e5e5e]">From {ticket.page}</p>}
          {ticket.alert_state === "failed" && (
            <p className="text-sm text-[#a8232b]">
              {ticket.alert_delivery === "bounced"
                ? `The new-ticket alert email to you bounced at your mail server${ticket.alert_last_error ? ` (${ticket.alert_last_error})` : ""}; check ALERT_EMAIL.`
                : `The new-ticket alert email to you failed ${ticket.alert_attempts ?? 8} times and is no longer retried${ticket.alert_last_error ? ` (last error: ${ticket.alert_last_error})` : ""}.`}
            </p>
          )}
          {alertUnknown && (
            <p className="text-sm text-[#8a4b00]">
              {ticket.alert_delivery === "unconfirmed"
                ? "The new-ticket alert email to you was sent, but its delivery could never be confirmed."
                : "The new-ticket alert email to you was accepted by the mail service; its delivery is not confirmed yet."}{" "}
              {ticket.status === "open"
                ? `${ticket.alert_delivery === "unconfirmed" ? "The health check reports it" : `The health check reports it if it is still not confirmed ${UNCONFIRMED_HOURS} hours after it went`} while this ticket is open. Answering or closing the ticket clears it: that shows you know about the ticket.`
                : "The ticket is answered or closed, so the health check does not count it."}
            </p>
          )}
          {pastRetention && (
            <p className="text-sm text-[#8a4b00]">
              This ticket is older than the two years the privacy page allows. It was kept because it is unresolved; answer or close it and it is deleted
              automatically.
            </p>
          )}

          {ticket.transcript.length > 0 && (
            <details className="text-sm">
              <summary className="cursor-pointer font-semibold text-[#004d88]">The chat before they asked for a person ({ticket.transcript.length} messages)</summary>
              <div className="flex flex-col gap-2 mt-2">
                {ticket.transcript.map((t, i) => (
                  <p
                    key={i}
                    className={`max-w-[88%] px-3 py-2 rounded-xl whitespace-pre-wrap leading-relaxed ${
                      t.role === "user" ? "self-end bg-[#0061aa] text-white rounded-br-sm" : "self-start bg-[#f1f5f9] text-[#333333] rounded-bl-sm"
                    }`}
                  >
                    {t.role === "assistant" && t.unverified && (
                      // The site did not sign this line (lib/chat-turn-sign.ts, audit round 3): the visitor's browser sent it.
                      <span className="block text-[11px] font-bold text-[#a8232b] mb-1">Not verified: sent by the visitor&apos;s browser; the site cannot confirm the assistant said this.</span>
                    )}
                    {t.text}
                  </p>
                ))}
              </div>
            </details>
          )}

          {ticket.replies.map((r, i) => (
            <div key={i} className="border-l-[3px] border-[#99c3e7] pl-3 py-1">
              <span className="text-sm text-[#5e5e5e]">
                {r.by} · {when(r.at)}
                {r.emailed === false &&
                  (r.deliveryResolved ? (
                    <b className="text-[#5e5e5e]">
                      {" "}
                      · not emailed: delivery given up by {r.deliveryResolved.by} · {when(r.deliveryResolved.at)}
                    </b>
                  ) : r.delivery === "bounced" ? (
                    <b className="text-[#a8232b]">
                      {" "}
                      · bounced: the visitor&apos;s mail server refused it{r.bounce ? ` (${r.bounce.cause}, ${when(r.bounce.at)})` : ""}. Reach them another way,
                      then press &quot;Delivery given up&quot;
                    </b>
                  ) : r.gaveUp ? (
                    <b className="text-[#a8232b]"> · not emailed: gave up after {r.tries ?? 8} tries{r.lastError ? ` (${r.lastError})` : ""}</b>
                  ) : (
                    <b className="text-[#a8232b]">
                      {" "}
                      · not emailed yet{r.tries ? ` (${r.tries} ${r.tries === 1 ? "try" : "tries"})` : ""}, retried automatically
                    </b>
                  ))}
                {r.emailed !== false && r.delivery === "accepted" && <span> · accepted by the mail service, delivery not confirmed yet</span>}
                {r.emailed !== false && r.delivery === "unconfirmed" && <span> · emailed, but its delivery could not be confirmed</span>}
                {r.emailed !== false && r.deliveryChecked && (
                  <span>
                    {" "}
                    · noted by {r.deliveryChecked.by} · {when(r.deliveryChecked.at)}
                  </span>
                )}
              </span>
              <p className="whitespace-pre-wrap leading-relaxed text-[#333333] mt-1">{r.text}</p>
            </div>
          ))}

          {overdueReplies > 0 && (
            <div className="flex flex-col gap-2">
              <p className="text-sm text-[#8a4b00]">
                {overdueReplies === 1 ? "A reply was" : `${overdueReplies} replies were`} handed to the mail service but never confirmed as delivered to {ticket.email}. Check
                with them another way if it matters, then note it: the health check reports it, and the ticket is kept past two years, until you do. If it later
                turns out to have bounced, it is flagged again.
              </p>
              <div>
                <button
                  type="button"
                  disabled={!!busy}
                  onClick={() =>
                    void act(
                      "delivery-noted",
                      // Exactly the overdue replies counted above (round 3p): the server notes only these, only while still overdue.
                      { replies: overdueRefs },
                      "Noted: delivery not confirmed.",
                    )
                  }
                  className="px-4 py-2 rounded-lg border border-[#f5d9a8] text-sm font-semibold text-[#8a4b00] hover:bg-[#fffbeb] disabled:opacity-50 focus:outline-none focus-visible:ring-2 focus-visible:ring-[#3a94d6]"
                >
                  {busy === "delivery-noted" ? "Recording…" : "Delivery not confirmed: noted"}
                </button>
              </div>
            </div>
          )}

          {ticket.status !== "closed" ? (
            <form
              className="flex flex-col gap-2"
              onSubmit={(e) => {
                e.preventDefault();
                void act("reply", { text }, "Reply sent by email and kept here.");
              }}
            >
              <label htmlFor={`reply-${ticket.id}`} className="sr-only">
                Reply to {ticket.email}
              </label>
              <textarea
                id={`reply-${ticket.id}`}
                rows={4}
                value={text}
                onChange={(e) => setText(e.target.value)}
                placeholder={`Reply to ${ticket.email}. It goes out by email.`}
                maxLength={6000}
                className="w-full text-[15px] px-3 py-2.5 border border-[#cfd9e5] rounded-lg focus:outline-none focus-visible:ring-2 focus-visible:ring-[#3a94d6]"
              />
              <div className="flex flex-wrap items-center gap-3">
                <button
                  type="submit"
                  disabled={!!busy || text.trim().length < 2}
                  className="px-4 py-2 rounded-lg bg-[#0061aa] hover:bg-[#004d88] text-white text-sm font-semibold disabled:opacity-50 disabled:cursor-not-allowed focus:outline-none focus-visible:ring-2 focus-visible:ring-offset-2 focus-visible:ring-[#0061aa]"
                >
                  {busy === "reply" ? "Sending…" : "Send reply"}
                </button>
                <button
                  type="button"
                  disabled={!!busy}
                  onClick={() => act("status", { status: "closed" }, "Closed.")}
                  className="px-4 py-2 rounded-lg border border-[#cfd9e5] text-sm font-semibold text-[#3d5273] hover:bg-[#f1f5f9] disabled:opacity-50 focus:outline-none focus-visible:ring-2 focus-visible:ring-[#3a94d6]"
                >
                  Close ticket
                </button>
                {unsentReplies > 0 && (
                  <button
                    type="button"
                    disabled={!!busy}
                    onClick={() => {
                      if (
                        window.confirm(
                          `Record that ${ticket.email} will not get the ${unsentReplies === 1 ? "unsent reply" : `${unsentReplies} unsent replies`} by email? Do this only once you have reached them another way, or decided not to. It stops the retries, is recorded on the ticket with your name, and lets the ticket be closed.`,
                        )
                      )
                        void act(
                          "delivery-given-up",
                          // Exactly the replies shown here (audit round 2e): if the set changed meanwhile, nothing is recorded.
                          { replies: ticket.replies.flatMap((r, index) => (r.emailed === false && !r.deliveryResolved ? [{ index, at: r.at }] : [])) },
                          "Recorded: delivery given up. The ticket can now be closed.",
                        );
                    }}
                    className="px-4 py-2 rounded-lg border border-[#ffcaca] text-sm font-semibold text-[#a8232b] hover:bg-[#fef2f2] disabled:opacity-50 focus:outline-none focus-visible:ring-2 focus-visible:ring-[#3a94d6]"
                  >
                    {busy === "delivery-given-up" ? "Recording…" : "Delivery given up"}
                  </button>
                )}
              </div>
              {unsentReplies > 0 && (
                <p className="text-sm text-[#8a4b00]">
                  This ticket stays Open while a reply is undelivered. Once you have reached {ticket.email} another way, press &ldquo;Delivery given up&rdquo;;
                  then it can be closed.
                </p>
              )}
            </form>
          ) : (
            <div>
              <button
                type="button"
                disabled={!!busy}
                onClick={() => act("status", { status: "open" }, "Reopened.")}
                className="px-4 py-2 rounded-lg border border-[#cfd9e5] text-sm font-semibold text-[#3d5273] hover:bg-[#f1f5f9] disabled:opacity-50 focus:outline-none focus-visible:ring-2 focus-visible:ring-[#3a94d6]"
              >
                Reopen
              </button>
            </div>
          )}

        </div>
      )}
    </article>
  );
}

function Flag({ children, tone = "red" }: { children: React.ReactNode; tone?: "red" | "amber" }) {
  const cls = tone === "red" ? "bg-[#fef2f2] text-[#a8232b] border-[#ffcaca]" : "bg-[#fffbeb] text-[#8a4b00] border-[#f5d9a8]";
  return <span className={`inline-block text-[11px] font-extrabold uppercase tracking-[0.06em] px-2.5 py-0.5 rounded-full border ${cls}`}>{children}</span>;
}
