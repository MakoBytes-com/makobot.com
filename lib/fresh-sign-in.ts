/**
 * "Did this person sign in a moment ago?" (audit round 2, M3).
 *
 * A session token records when its sign-in happened (`authAt`, Unix seconds,
 * set by lib/auth.ts only when the provider sign-in completes; re-checking an
 * existing session never changes it). Changing how an account can be signed
 * in to, or who is an admin, needs a sign-in from the last
 * FRESH_SIGN_IN_SECONDS: a copied session cookie alone is not enough. A
 * token without the stamp (one from before this change) is never fresh.
 *
 * No server-only imports: the page uses it too, to say so up front.
 */

export const FRESH_SIGN_IN_SECONDS = 10 * 60;

export function isFreshSignIn(authAt: unknown, nowMs: number = Date.now()): boolean {
  const at = Number(authAt);
  if (!Number.isFinite(at) || at <= 0) return false;
  const age = nowMs / 1000 - at;
  // A little room for clock skew between instances, never a stamp from the future.
  return age >= -60 && age <= FRESH_SIGN_IN_SECONDS;
}

/** The answer a route gives when the sign-in is too old; the page offers "Sign in again". */
export const REAUTH_BODY = {
  error: "For safety, sign in again first: this needs a sign-in from the last 10 minutes.",
  reauth: true,
} as const;
