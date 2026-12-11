import { consumeLinkIntent, linkIdentityToUser, LINK_INTENT_TOKEN_RX, type SignInProvider } from "./db";
import { sendNoticesSoon } from "./admin-notice";

/**
 * Linking another sign-in method on purpose (audit round 1e). The flow:
 *
 *   1. /get-key "Sign-in methods" → POST /api/account/sign-in-methods
 *      {provider}. Same-origin only, signed in only, and only with a sign-in
 *      from the last 10 minutes (audit round 2, M3; lib/fresh-sign-in.ts). Makes a one-time,
 *      10-minute intent for THIS account (lib/db.ts createLinkIntent) and puts
 *      its token in an HttpOnly, SameSite=Lax cookie sent only to
 *      /api/auth/callback.
 *   2. The page starts that provider's normal sign-in (Auth.js adds its own
 *      CSRF token, state and PKCE).
 *   3. On the way back lib/auth.ts sees the cookie and, if the browser is
 *      still signed in, calls completeLink: the token is burned, and only an
 *      intent made for the signed-in account and this provider attaches the
 *      identity to it. The existing session is kept as it is (Auth.js does not
 *      issue a new one when signIn answers with a URL).
 *
 * Without a signed-in session the cookie is ignored and it is an ordinary
 * sign-in, under the ordinary rules.
 *
 * Since audit round 1f this is the ONLY way two sign-in methods end up on one
 * account: ordinary sign-in never joins accounts by email.
 */

export const LINK_COOKIE_SECURE = "__Secure-mb-link";
export const LINK_COOKIE_PLAIN = "mb-link";
export const LINK_COOKIE_PATH = "/api/auth/callback";
export const LINK_COOKIE_MAX_AGE = 600;

/** Where the person lands after a link attempt; the page explains each answer. */
export type LinkResult = "linked" | "already" | "taken" | "expired" | "failed";
export const SIGN_IN_METHODS_PAGE = "/get-key";
export function linkResultUrl(result: LinkResult): string {
  return `${SIGN_IN_METHODS_PAGE}?link=${result}#sign-in-methods`;
}

/** The link token from the request's cookies, if it is well formed. */
export function linkTokenFrom(get: (name: string) => string | undefined): string | null {
  for (const name of [LINK_COOKIE_SECURE, LINK_COOKIE_PLAIN]) {
    const v = get(name);
    if (v && LINK_INTENT_TOKEN_RX.test(v)) return v;
  }
  return null;
}

/**
 * Cross-site request refusal for the link/unlink endpoints: the browser's own
 * Origin (or Sec-Fetch-Site) must say the request came from this site. A
 * missing Origin on a POST/DELETE is refused too.
 */
export function isSameOrigin(req: Request): boolean {
  const site = req.headers.get("sec-fetch-site");
  if (site && site !== "same-origin") return false;
  const origin = req.headers.get("origin");
  if (!origin) return false;
  try {
    return new URL(origin).origin === new URL(req.url).origin;
  } catch {
    return false;
  }
}

/**
 * Finish a link on the provider's callback. `sessionUserId` is the account
 * the browser is signed in to right now (0 or less: not signed in, so this is
 * not a link and the caller carries on with a normal sign-in: returns null).
 */
export async function completeLink(a: {
  token: string;
  sessionUserId: number;
  provider: SignInProvider;
  accountId: string;
  email: string | null;
  emailTrusted: boolean;
}): Promise<LinkResult | null> {
  if (!(a.sessionUserId > 0)) return null;
  const key = `${a.provider}:${a.accountId}`;
  try {
    if (!(await consumeLinkIntent(a.token, a.provider, a.sessionUserId))) {
      console.error(`[auth] LINK REFUSED: no live link request from user ${a.sessionUserId} for ${a.provider} (expired, used, or made for another account).`);
      return "expired";
    }
    const outcome = await linkIdentityToUser({ userId: a.sessionUserId, provider: a.provider, accountId: a.accountId, email: a.email, emailTrusted: a.emailTrusted });
    if (outcome === "taken") {
      console.error(`[auth] LINK REFUSED: ${key} already belongs to another account; not moved to user ${a.sessionUserId}.`);
      return "taken";
    }
    if (outcome === "no-account") return "failed";
    console.log(`[auth] LINK ${outcome === "linked" ? "ADDED" : "ALREADY PRESENT"}: ${key} on user ${a.sessionUserId}.`);
    // The account's own email (and ALERT_EMAIL for an admin) hears about it (audit round 2, M3): queued in
    // the link's own transaction (round 3l, lib/db.ts queueAccountNoticesTx), sent now and retried by the cron.
    if (outcome === "linked") sendNoticesSoon();
    return outcome;
  } catch (err) {
    console.error(`[auth] LINK FAILED for user ${a.sessionUserId} (${key}):`, err);
    return "failed";
  }
}
