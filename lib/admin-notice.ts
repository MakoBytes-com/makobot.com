/**
 * "An admin just did something that cannot easily be undone" emails (audit
 * round 3, Claude M2).
 *
 * Deleting an account, revoking a licence key, re-issuing, switching off or
 * deleting an invitation, switching every invitation off, removing a
 * computer from an invitation, raising the lowest allowed build,
 * withdrawing an approved build and blocking a build each email ALERT_EMAIL
 * (who did it, what, to what, when), so an action taken with a stolen
 * session cookie does not go unnoticed. (Since 2026-12-11 the admin session
 * itself lasts only 12 hours after the Microsoft sign-in, lib/microsoft-signin.ts.)
 *
 * Audit round 3j: the notice is no longer a one-off send whose failure was
 * only logged. `adminNotice()` builds an outbox row (lib/outbox.ts) that the
 * action's own database function writes in the SAME transaction as the
 * action, so the notice exists exactly when the action happened. It is then
 * sent (right after the response by `sendNoticesSoon`, and by the
 * support-alerts cron), retried, checked for delivery and reported by the
 * health check like every owner notification.
 *
 * SERVER ONLY.
 */

import { after } from "next/server";
import type { NoticeInput } from "./db";
import { processNotices } from "./outbox";

export interface AdminAction {
  /** Who did it: the session's email, or "admin #<id>" when it has none. */
  actor: string;
  /** What was done, in a few words, e.g. "Deleted a user account". */
  action: string;
  /** What it was done to, e.g. "user 42" or "invitation 7". Never a secret (no keys, no links). */
  target: string;
}

/** The outbox row for an admin action: pass it to the action's database function, which saves it in the same transaction. */
export function adminNotice(a: AdminAction): NoticeInput {
  return {
    kind: "admin_action",
    subject: `[makobot.com] ${a.action}`.slice(0, 300),
    details: { actor: a.actor.slice(0, 200), action: a.action.slice(0, 200), target: a.target.slice(0, 300), at: new Date().toISOString() },
  };
}

/**
 * Try to send waiting admin-action and account-change notices now (round 3l:
 * account changes too): after the response, or at once outside a request. Never in the way: the row is already saved, and anything
 * not sent here is sent (and retried) by the support-alerts cron.
 */
export function sendNoticesSoon(): void {
  const go = async () => {
    try {
      const r = await processNotices({ max: 3, startBy: Date.now() + 5_000, kinds: ["admin_action", "account_change"] });
      if (!r.processed) console.error("[admin-notice] could not send waiting notices now; the cron retries:", r.error);
    } catch (err) {
      console.error("[admin-notice] sending waiting notices failed; the cron retries:", err);
    }
  };
  try {
    after(go);
  } catch {
    // Outside a request (a script or a test): just start it.
    void go();
  }
}

/** How an admin is named in a notice. */
export function actorName(user: { email?: string | null; id?: string | number | null }): string {
  const email = String(user.email ?? "").trim();
  return email || `admin #${user.id ?? "?"}`;
}
