import { getSessionAccount, isUnverifiedPlaceholderEmail, type SignInProvider } from "./db";

/**
 * Session binding (audit round 1g). A session token carries:
 *   uid  the account (users.id) it signed in to,
 *   idp  the identity it signed in WITH ("google:<sub>" / "github:<id>"),
 *   sv   the account's session_version at that moment.
 * lib/auth.ts's jwt callback runs this on EVERY request that reads the
 * session (auth(), useSession, /api/auth/session). It answers null, and the
 * person is signed out (Auth.js clears the cookie), when:
 *   - the token is from before this change (no uid / idp / sv), or
 *   - the account no longer exists, or
 *   - the account's session_version has moved on (a method was unlinked, or
 *     its admin rights changed), or
 *   - the identity it signed in with is no longer linked to the account.
 * Checked fresh every time (one or two small queries), no cache, so an
 * unlink or demotion takes effect on the very next request everywhere.
 */

export interface SessionClaims {
  uid: number;
  idp: string;
  sv: number;
  /** Display email: empty for an account with only a placeholder. */
  email: string;
  isAdmin: boolean;
}

const IDP_RX = /^(google|github|microsoft):([0-9A-Za-z_-]{1,255})$/;

function parseIdp(idp: unknown): { provider: SignInProvider; accountId: string } | null {
  const m = typeof idp === "string" ? IDP_RX.exec(idp) : null;
  return m ? { provider: m[1] as SignInProvider, accountId: m[2] } : null;
}

function claimsFrom(uid: number, idp: string, a: { email: string; isAdmin: boolean; sessionVersion: number }): SessionClaims {
  return { uid, idp, sv: a.sessionVersion, email: isUnverifiedPlaceholderEmail(a.email) ? "" : a.email, isAdmin: a.isAdmin };
}

/** Claims for a brand-new session, right after a successful sign-in; null = do not sign in. */
export async function claimsForSignIn(uid: number, provider: SignInProvider, accountId: string): Promise<SessionClaims | null> {
  if (!Number.isInteger(uid) || uid <= 0) return null;
  const a = await getSessionAccount(uid, provider, accountId);
  if (!a || !a.linked) return null;
  return claimsFrom(uid, `${provider}:${accountId}`, a);
}

/** Re-check an existing session's token; null = treat as signed out. */
export async function recheckSession(token: { uid?: unknown; idp?: unknown; sv?: unknown }): Promise<SessionClaims | null> {
  const uid = Number(token.uid);
  const sv = Number(token.sv);
  const idp = parseIdp(token.idp);
  if (!Number.isInteger(uid) || uid <= 0 || !Number.isInteger(sv) || sv < 0 || !idp) return null;
  const a = await getSessionAccount(uid, idp.provider, idp.accountId);
  if (!a) return null;
  if (a.sessionVersion !== sv) return null;
  if (!a.linked) return null;
  return claimsFrom(uid, `${idp.provider}:${idp.accountId}`, a);
}
