/**
 * What the outbox's notification emails say (audit round 3j; account changes since round 3l). Each outbox row
 * (lib/outbox.ts) carries its own frozen details; this turns one row into an
 * email. No database access here.
 *
 * SERVER ONLY.
 */

import { renderEmail } from "./email-template";
import { accountChangeFrom, describeAccountChange, ACCOUNT_CHANGE_ADVICE } from "./account-notice";

const BILLING_URL = "https://console.anthropic.com/settings/billing";

/** The chat's state when the alert is sent, used only to say whether THIS row's outage is still going on. */
export type ChatNow = { outageId: string | null; failing: boolean; lastOkAt: string | null; failures: number };

export interface NoticeRowForEmail {
  kind: string;
  subject: string;
  outage_id: string | null;
  details: Record<string, unknown>;
  /** Round 3l: the row's own recipient (an account's own copy); null or missing: the owner. */
  recipient?: string | null;
}

const str = (v: unknown) => (typeof v === "string" && v ? v : null);
const utc = (v: unknown) => (str(v) ? new Date(String(v)).toUTCString() : "Unknown");

export function renderNotice(row: NoticeRowForEmail, chatNow: ChatNow | null): { subject: string; text: string; html: string } {
  if (row.kind === "chat_outage") return renderChatOutage(row, chatNow);
  if (row.kind === "account_change") return renderAccountChange(row);
  return renderAdminAction(row);
}

/**
 * "Something changed on your account" (lib/account-notice.ts; round 3l: from
 * the outbox). The account's own copy (a row with its own recipient), or the
 * owner's copy (no recipient: ALERT_EMAIL), which also says which account.
 */
function renderAccountChange(row: NoticeRowForEmail) {
  const d = row.details ?? {};
  const change = accountChangeFrom(d.change);
  const { title, what } = change ? describeAccountChange(change) : { title: "Something changed on your MakoBot account", what: "A sign-in setting on your MakoBot account changed." };
  const ownerCopy = !row.recipient;
  const mail = renderEmail({
    preheader: what,
    kicker: "Account change",
    title,
    blocks: [
      { text: what },
      { rows: [{ label: "When", value: utc(d.at) }, ...(ownerCopy && d.userId != null ? [{ label: "Account", value: `user ${String(d.userId)}` }] : [])] },
      { text: ACCOUNT_CHANGE_ADVICE },
    ],
  });
  return { subject: row.subject || `[makobot.com] ${title}`, text: mail.text, html: mail.html };
}

/**
 * Whether THIS row's outage is still going on, from the chat's state now
 * (round 3o: only what that state proves):
 *   failing    the current outage is this one, and the chat is failing;
 *   recovered  the current outage is this one and the chat answers again, or
 *              a later outage has begun (a new one only starts after the chat
 *              answered again), or no outage is recorded and the chat is not
 *              failing;
 *   unknown    no readable state (missing or unreadable record), or a failing
 *              chat with no outage id to compare: never called recovered.
 */
export function chatOutageState(rowOutageId: string | null, now: ChatNow | null): "failing" | "recovered" | "unknown" {
  if (now == null) return "unknown";
  if (now.outageId != null && rowOutageId != null && now.outageId === rowOutageId) return now.failing ? "failing" : "recovered";
  if (now.outageId != null && rowOutageId != null) return "recovered";
  return now.failing ? "unknown" : "recovered";
}

/**
 * A Help chat outage alert. The details are the outage's as they were when
 * the alert was queued; whether it is still going on is decided only for
 * THIS row's outage (chatOutageState). When that cannot be told (round 3o),
 * the email says the current status is unknown, never that it recovered.
 */
function renderChatOutage(row: NoticeRowForEmail, now: ChatNow | null) {
  const d = row.details ?? {};
  const state = chatOutageState(row.outage_id, now);
  const same = now != null && now.outageId != null && now.outageId === row.outage_id;
  const failing = state === "failing";
  const unknown = state === "unknown";
  const billing = d.billing === true;
  const reason = str(d.reason) ?? "unknown reason";
  const failures = Math.max(Number(d.failures) || 0, same && now ? now.failures : 0);
  const okAt = same && now && !now.failing ? now.lastOkAt : null;
  const statusRow = failing
    ? []
    : unknown
      ? [{ label: "Now", value: "Unknown: the chat's current status could not be read. Check that it answers on makobot.com." }]
      : [{ label: "Answering again since", value: okAt ? utc(okAt) : "Unknown time (it has answered since)" }];
  const mail = renderEmail({
    preheader: failing
      ? `Visitors are getting no answers: ${reason}`
      : unknown
        ? `The Help chat could not answer: ${reason}. Its current status is unknown.`
        : `The Help chat could not answer for a while: ${reason}`,
    kicker: failing ? "Help chat is down" : unknown ? "Help chat was down; status unknown" : "Help chat was down",
    title: failing
      ? "The Help chat on makobot.com cannot answer"
      : unknown
        ? "The Help chat on makobot.com could not answer; its current status is unknown"
        : "The Help chat on makobot.com was down and has recovered",
    blocks: [
      {
        rows: [
          { label: "Why", value: reason },
          { label: "Failing since", value: utc(d.firstFailureAt) },
          ...statusRow,
          { label: "Questions missed", value: String(failures) },
        ],
      },
      failing && billing
        ? { text: "Adding credit to the Anthropic account fixes it. The chat starts answering again on its own; nothing needs redeploying." }
        : unknown && billing
          ? { text: "If it is still failing, adding credit to the Anthropic account fixes it. Visitors were offered \"Talk to a person\" instead, so tickets still arrive." }
          : { text: "Visitors were offered \"Talk to a person\" instead, so tickets still arrive." },
      ...((failing || unknown) && billing ? [{ button: { label: "Add Anthropic credit", href: BILLING_URL } }] : []),
    ],
    outro: "This email repeats at most every six hours while the chat keeps failing.",
  });
  const subject = failing
    ? "[makobot.com] The Help chat cannot answer"
    : unknown
      ? "[makobot.com] The Help chat could not answer (status unknown)"
      : "[makobot.com] The Help chat was down";
  return { subject, text: mail.text, html: mail.html };
}

/** "An admin just did something that cannot easily be undone" (lib/admin-notice.ts). */
function renderAdminAction(row: NoticeRowForEmail) {
  const d = row.details ?? {};
  const action = str(d.action) ?? "Admin action";
  const mail = renderEmail({
    preheader: `${action}: ${str(d.target) ?? ""}`,
    kicker: "Admin action",
    title: action,
    blocks: [
      { rows: [{ label: "What", value: str(d.target) ?? "" }, { label: "By", value: str(d.actor) ?? "" }, { label: "When", value: utc(d.at) }] },
      {
        text: "If this was you or another admin, there is nothing to do. If it was not, sign in at makobot.com/get-key, use \"Sign out everywhere\" under Sign-in methods, and check Admin > Users.",
      },
    ],
  });
  return { subject: row.subject || `[makobot.com] ${action}`, text: mail.text, html: mail.html };
}
