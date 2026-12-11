"use client";

import { useCallback, useEffect, useState } from "react";

/**
 * The support inbox. Everything the help chat on the site could not answer
 * lands here with the chat that came before it. A reply goes to the visitor
 * by email from support@makobot.com and stays on the ticket.
 */

interface Turn {
  role: "user" | "assistant";
  text: string;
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
}

function when(iso: string): string {
  const d = new Date(iso);
  return d.toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
}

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

  const load = useCallback(async () => {
    try {
      const res = await fetch("/api/admin/support", { cache: "no-store" });
      const j = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(j.error ?? "Could not load tickets.");
      setTickets(j.tickets || []);
      setUnalerted(Number(j.unalerted) || 0);
      setFailedAlerts(Number(j.failedAlerts) || 0);
      if (Number(j.retentionDays) > 0) setRetentionDays(Number(j.retentionDays));
      setLoadError("");
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : "Could not load tickets.");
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
          {failedAlerts === 1 ? "1 open ticket's alert email" : `${failedAlerts} open tickets' alert emails`} could not be sent after 8 tries and{" "}
          {failedAlerts === 1 ? "is" : "are"} no longer retried. {failedAlerts === 1 ? "It is" : "They are"} marked &quot;alert failed&quot; below; check the mail setup
          and answer {failedAlerts === 1 ? "it" : "them"} here.
        </p>
      )}
      {loadError && (
        <p role="alert" className="text-sm text-[#a8232b] bg-[#fef2f2] border border-[#ffcaca] rounded-lg px-3 py-2 mb-4">
          {loadError}
        </p>
      )}

      {!loading && (
        <>
          <Section title="Open" empty="Nothing waiting.">
            {open.map((t) => (
              <TicketRow key={t.id} ticket={t} retentionDays={retentionDays} onChange={load} />
            ))}
          </Section>
          <Section title="Answered and closed" empty="None yet.">
            {rest.map((t) => (
              <TicketRow key={t.id} ticket={t} retentionDays={retentionDays} onChange={load} />
            ))}
          </Section>
        </>
      )}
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

function TicketRow({ ticket, retentionDays, onChange }: { ticket: Ticket; retentionDays: number; onChange: () => Promise<void> }) {
  const [open, setOpen] = useState(ticket.status === "open");
  // Kept past the two-year retention only because it is still unresolved
  // (lib/support.ts purgeOldTickets): resolve it and it is deleted.
  const [pastRetention] = useState(() => Date.now() - new Date(ticket.created_at).getTime() > retentionDays * 86_400_000);
  // Replies the visitor never got and nobody has resolved: they keep the
  // ticket Open and undeletable (lib/support.ts, audit round 2d).
  const unsentReplies = ticket.replies.filter((r) => r.emailed === false && !r.deliveryResolved).length;
  const [text, setText] = useState("");
  const [busy, setBusy] = useState("");
  const [msg, setMsg] = useState<{ ok?: string; error?: string }>({});

  async function act(action: string, extra: Record<string, unknown>, okText: string) {
    setBusy(action);
    setMsg({});
    try {
      const res = await fetch("/api/admin/support", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action, id: ticket.id, ...extra }),
      });
      const j = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(j.error ?? "That did not work.");
      setMsg({ ok: okText });
      if (action === "reply") setText("");
      await onChange();
    } catch (err) {
      setMsg({ error: err instanceof Error ? err.message : "That did not work." });
      // A reply whose email failed is still saved on the ticket, and a
      // refused "Delivery given up" means the ticket changed: show it as it is now.
      if (action === "reply" || action === "delivery-given-up") await onChange().catch(() => {});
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
        {unsentReplies > 0 && <Flag>{unsentReplies === 1 ? "reply not emailed" : `${unsentReplies} replies not emailed`}</Flag>}
        {pastRetention && <Flag tone="amber">past two years: resolve to delete</Flag>}
      </button>

      {open && (
        <div className="border-t border-[#e4ebf3] px-4 pb-4 pt-2 flex flex-col gap-3">
          <p className="whitespace-pre-wrap text-[15px] leading-relaxed text-[#333333] mt-2">{ticket.message}</p>
          {ticket.page && <p className="text-sm text-[#5e5e5e]">From {ticket.page}</p>}
          {ticket.alert_state === "failed" && (
            <p className="text-sm text-[#a8232b]">
              The new-ticket alert email to you failed {ticket.alert_attempts ?? 8} times and is no longer retried
              {ticket.alert_last_error ? ` (last error: ${ticket.alert_last_error})` : ""}.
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
                  ) : r.gaveUp ? (
                    <b className="text-[#a8232b]"> · not emailed: gave up after {r.tries ?? 8} tries{r.lastError ? ` (${r.lastError})` : ""}</b>
                  ) : (
                    <b className="text-[#a8232b]">
                      {" "}
                      · not emailed yet{r.tries ? ` (${r.tries} ${r.tries === 1 ? "try" : "tries"})` : ""}, retried automatically
                    </b>
                  ))}
              </span>
              <p className="whitespace-pre-wrap leading-relaxed text-[#333333] mt-1">{r.text}</p>
            </div>
          ))}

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

          {msg.error && (
            <p role="alert" className="text-sm text-[#a8232b] bg-[#fef2f2] border border-[#ffcaca] rounded-lg px-3 py-2">
              {msg.error}
            </p>
          )}
          {msg.ok && <p className="text-sm font-bold text-[#007956]">{msg.ok}</p>}
        </div>
      )}
    </article>
  );
}

function Flag({ children, tone = "red" }: { children: React.ReactNode; tone?: "red" | "amber" }) {
  const cls = tone === "red" ? "bg-[#fef2f2] text-[#a8232b] border-[#ffcaca]" : "bg-[#fffbeb] text-[#8a4b00] border-[#f5d9a8]";
  return <span className={`inline-block text-[11px] font-extrabold uppercase tracking-[0.06em] px-2.5 py-0.5 rounded-full border ${cls}`}>{children}</span>;
}
