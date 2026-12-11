/**
 * "Something changed on your account" emails (audit round 2, M3): what they
 * say. No database access and no sending here.
 *
 * Sent when a sign-in method is linked or unlinked, when admin rights are
 * given or taken away, and when someone signs the account out everywhere.
 * They go to the account's own email (never a placeholder address, see
 * lib/db.ts isUnverifiedPlaceholderEmail) and, for an admin account, to
 * ALERT_EMAIL as well, so a change made with a stolen session does not go
 * unnoticed. For admin rights given or removed, the owner is told by the
 * admin-action notice instead (lib/admin-notice.ts), which also names who
 * did it.
 *
 * Audit round 3l: these are no longer one-off sends whose failure was only
 * logged. lib/db.ts queueAccountNoticesTx writes them as outbox rows
 * (kind 'account_change', lib/outbox.ts) in the SAME transaction as the
 * change itself, and they are sent, retried and checked for delivery like
 * every notification (lib/send-queue.ts): right after the response
 * (lib/admin-notice.ts sendNoticesSoon) and by the support-alerts cron.
 *
 * SERVER ONLY.
 */

export type AccountChange =
  | { kind: "linked"; provider: "google" | "github" | "microsoft" }
  | { kind: "unlinked"; provider: "google" | "github" | "microsoft" }
  | { kind: "admin-granted" }
  | { kind: "admin-removed" }
  | { kind: "signed-out-everywhere" };

const PROVIDER = { google: "Google", github: "GitHub", microsoft: "Microsoft" } as const;

/** A change read back from an outbox row's frozen details; null when it is not one this code knows. */
export function accountChangeFrom(v: unknown): AccountChange | null {
  const c = v as { kind?: unknown; provider?: unknown } | null;
  if (!c || typeof c !== "object") return null;
  if ((c.kind === "linked" || c.kind === "unlinked") && typeof c.provider === "string" && c.provider in PROVIDER) {
    return { kind: c.kind, provider: c.provider as keyof typeof PROVIDER };
  }
  if (c.kind === "admin-granted" || c.kind === "admin-removed" || c.kind === "signed-out-everywhere") return { kind: c.kind };
  return null;
}

export function describeAccountChange(c: AccountChange): { title: string; what: string } {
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

/** A few words for Admin > Support (round 3m), e.g. "GitHub unlinked". Admin view only. */
export function accountChangeLabel(c: AccountChange): string {
  switch (c.kind) {
    case "linked":
      return `${PROVIDER[c.provider]} linked`;
    case "unlinked":
      return `${PROVIDER[c.provider]} unlinked`;
    case "admin-granted":
      return "made an admin";
    case "admin-removed":
      return "admin access removed";
    case "signed-out-everywhere":
      return "signed out everywhere";
  }
}

/** The advice at the end of every account-change email. */
export const ACCOUNT_CHANGE_ADVICE =
  "If this was you, there is nothing to do. If it was not, sign in at makobot.com/get-key, use \"Sign out everywhere\" under Sign-in methods, unlink anything you do not recognise, and email support@makobot.com.";
