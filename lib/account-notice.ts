/**
 * "Something changed on your account" emails (audit round 2, M3).
 *
 * Sent when a sign-in method is linked or unlinked, when admin rights are
 * given or taken away, and when someone signs the account out everywhere.
 * It goes to the account's own email (never a placeholder address, see
 * lib/db.ts isUnverifiedPlaceholderEmail) and, for an admin account or an
 * admin change, to ALERT_EMAIL as well, so a change made with a stolen
 * session does not go unnoticed.
 *
 * Never fatal and never in the way: the change has already happened, so a
 * mail failure is only logged (addresses masked, lib/mail.ts). Callers run it
 * after the response with scheduleNotice().
 *
 * SERVER ONLY.
 */

import { after } from "next/server";
import { getUserById, isUnverifiedPlaceholderEmail } from "./db";
import { sendMail, mailConfigured } from "./mail";
import { renderEmail } from "./email-template";
import { isStrictEmail } from "./email-address";

export type AccountChange =
  | { kind: "linked"; provider: "google" | "github" | "microsoft" }
  | { kind: "unlinked"; provider: "google" | "github" | "microsoft" }
  | { kind: "admin-granted" }
  | { kind: "admin-removed" }
  | { kind: "signed-out-everywhere" };

const PROVIDER = { google: "Google", github: "GitHub", microsoft: "Microsoft" } as const;

function describe(c: AccountChange): { title: string; what: string } {
  switch (c.kind) {
    case "linked":
      return { title: `${PROVIDER[c.provider]} was linked to your MakoBot account`, what: `A ${PROVIDER[c.provider]} account can now be used to sign in to your MakoBot account.` };
    case "unlinked":
      return { title: `${PROVIDER[c.provider]} was unlinked from your MakoBot account`, what: `A ${PROVIDER[c.provider]} account can no longer sign in to your MakoBot account, and every session was signed out.` };
    case "admin-granted":
      return { title: "Your MakoBot account was made an admin", what: "Your account now has admin access to makobot.com." };
    case "admin-removed":
      return { title: "Admin access was removed from your MakoBot account", what: "Your account no longer has admin access to makobot.com." };
    case "signed-out-everywhere":
      return { title: "Your MakoBot account was signed out everywhere", what: "Every browser signed in to your MakoBot account has been signed out." };
  }
}

export async function sendAccountNotice(userId: number, change: AccountChange): Promise<void> {
  try {
    if (!mailConfigured()) {
      console.error(`[account-notice] mail is not set up; no notice for user ${userId} (${change.kind}).`);
      return;
    }
    const user = await getUserById(userId);
    if (!user) return;
    const { title, what } = describe(change);
    const when = new Date().toUTCString();
    const to = new Set<string>();
    const own = String(user.email ?? "").trim();
    if (own && !isUnverifiedPlaceholderEmail(own) && isStrictEmail(own)) to.add(own.toLowerCase());
    const alert = (process.env.ALERT_EMAIL || "").trim();
    const adminChange = change.kind === "admin-granted" || change.kind === "admin-removed";
    if (alert && (user.is_admin || adminChange)) to.add(alert.toLowerCase());
    for (const addr of to) {
      const mail = renderEmail({
        preheader: what,
        kicker: "Account change",
        title,
        blocks: [
          { text: what },
          { rows: [{ label: "When", value: when }, ...(addr === alert.toLowerCase() && addr !== own.toLowerCase() ? [{ label: "Account", value: `user ${userId}` }] : [])] },
          {
            text: "If this was you, there is nothing to do. If it was not, sign in at makobot.com/get-key, use \"Sign out everywhere\" under Sign-in methods, unlink anything you do not recognise, and email support@makobot.com.",
          },
        ],
      });
      const sent = await sendMail({ to: addr, subject: `[makobot.com] ${title}`, text: mail.text, html: mail.html });
      if (!sent.ok) console.error(`[account-notice] notice for user ${userId} (${change.kind}) did not send:`, sent.error);
    }
  } catch (err) {
    console.error(`[account-notice] notice for user ${userId} (${change.kind}) failed:`, err);
  }
}

/** Send after the response when possible, so the request never waits on mail. */
export function scheduleNotice(userId: number, change: AccountChange): void {
  try {
    after(() => sendAccountNotice(userId, change));
  } catch {
    // Outside a request (a script or a test): just start it.
    void sendAccountNotice(userId, change);
  }
}
