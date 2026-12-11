import NextAuth from "next-auth";
import Google from "next-auth/providers/google";
import GitHub from "next-auth/providers/github";
import { cookies } from "next/headers";
import { findOrCreateUser, findUserIdForIdentity, promoteOwnerIfBound, LinkRefusedError, type SignInProvider } from "./db";
import { claimsForSignIn, recheckSession, type SessionClaims } from "./session-check";
import { completeLink, linkResultUrl, linkTokenFrom, LINK_COOKIE_PATH, LINK_COOKIE_PLAIN, LINK_COOKIE_SECURE } from "./account-link";

// Owner-email allowlist. Comma-separated list of emails in OWNER_EMAILS env var.
// On every sign-in we re-assert is_admin = true for these accounts so a bad
// migration, accidental UPDATE, or someone clearing the flag in the DB can't
// lock the owner out of /admin. Auto-promotion runs only on a successful
// OAuth sign-in, never via session-only callbacks (so a stolen session
// can't escalate). Since audit round 1d each allowlisted email is bound to the
// provider identity (Google sub / GitHub id) first seen for it with a
// provider-proven email, so the email alone, arriving from a different
// identity, promotes nobody. More identities are added only by the signed-in
// owner linking them (round 1e), and a bound identity is recognised by its
// stable id whatever email it reports later (round 1f).
const OWNER_EMAILS = (process.env.OWNER_EMAILS || "")
  .split(",")
  .map(e => e.trim().toLowerCase())
  .filter(Boolean);

/**
 * True only when the sign-in provider says it has verified this email.
 * Google puts email_verified in the ID token. GitHub's profile carries no
 * such flag (Auth.js picks the primary address without checking it), so the
 * address list is fetched with the sign-in's own token (the default
 * "user:email" scope allows it) and the matching entry must be verified.
 */
async function providerVerifiedEmail(
  provider: string,
  profile: { email?: string | null; email_verified?: unknown },
  accessToken: string | undefined
): Promise<boolean> {
  const email = (profile.email || "").trim().toLowerCase();
  if (!email) return false;
  if (provider === "google") return profile.email_verified === true;
  if (provider === "github") {
    if (!accessToken) return false;
    try {
      const res = await fetch("https://api.github.com/user/emails", {
        headers: { Authorization: `Bearer ${accessToken}`, Accept: "application/vnd.github+json", "User-Agent": "makobot.com" },
        signal: AbortSignal.timeout(8000),
      });
      if (!res.ok) return false;
      const list = (await res.json()) as { email?: string; verified?: boolean }[];
      return Array.isArray(list) && list.some((e) => (e.email || "").toLowerCase() === email && e.verified === true);
    } catch {
      return false;
    }
  }
  return false;
}

/**
 * Whether the provider's verified email proves the person controls that
 * mailbox NOW, strongly enough to become an account's email or to first bind
 * an owner email (audit rounds 1d, 1f; accounts are never JOINED by email
 * any more, proven or not). Google documents that
 * email_verified can be true for a non-Gmail address whose mailbox or domain
 * has since changed hands; only a Gmail address, or a Workspace account whose
 * "hd" claim is the email's own domain, is proof. GitHub: providerVerifiedEmail
 * above already required GitHub's per-address `verified` flag.
 */
export function emailIsTrusted(provider: SignInProvider, email: string, hd: unknown): boolean {
  const domain = email.trim().toLowerCase().split("@")[1] || "";
  if (!domain) return false;
  if (provider === "github") return true;
  if (domain === "gmail.com" || domain === "googlemail.com") return true;
  return typeof hd === "string" && hd.trim().toLowerCase() === domain;
}

/** Where a refused sign-in sends the person: the sign-in page explains it. */
function linkRefusedUrl(provider: SignInProvider): string {
  return `/get-key?error=link-refused&provider=${provider}`;
}

/**
 * A provider callback carrying a link cookie from a signed-in browser is a
 * link, not a sign-in: returns where to send the person. Null means "not a
 * link" (no cookie, or nobody signed in), and sign-in carries on as normal.
 */
async function handleLinkCallback(provider: SignInProvider, accountId: string, email: string | null, emailTrusted: () => Promise<boolean>): Promise<string | null> {
  const jar = await cookies();
  const token = linkTokenFrom((name) => jar.get(name)?.value);
  if (!token) return null;
  for (const name of [LINK_COOKIE_SECURE, LINK_COOKIE_PLAIN]) {
    try {
      jar.delete({ name, path: LINK_COOKIE_PATH });
    } catch {
      /* single use is enforced in the database; the cookie expires in 10 minutes anyway */
    }
  }
  // `auth` is defined below; this only runs at request time, long after.
  const session = await auth();
  const sessionUserId = Number(session?.user?.id);
  const uid = Number.isInteger(sessionUserId) ? sessionUserId : 0;
  const result = await completeLink({ token, sessionUserId: uid, provider, accountId, email, emailTrusted: uid > 0 && email ? await emailTrusted() : false, ownerEmails: OWNER_EMAILS });
  return result ? linkResultUrl(result) : null;
}

export const { handlers, signIn, signOut, auth } = NextAuth({
  providers: [
    Google({
      clientId: process.env.GOOGLE_CLIENT_ID!,
      clientSecret: process.env.GOOGLE_CLIENT_SECRET!,
    }),
    GitHub({
      clientId: process.env.GITHUB_CLIENT_ID!,
      clientSecret: process.env.GITHUB_CLIENT_SECRET!,
    }),
  ],
  callbacks: {
    async signIn({ user, profile, account }) {
      if (!profile || !account?.providerAccountId) return false;
      if (account.provider !== "google" && account.provider !== "github") return false;
      const provider: SignInProvider = account.provider;
      // Auth.js falls back to a random id when the profile has none; that
      // would make a new account on every sign-in, so insist on the real one
      // (Google "sub", GitHub numeric id), which users.google_id already holds.
      const expectedId = provider === "google" ? profile.sub : profile.id != null ? String(profile.id) : null;
      if (!expectedId || String(account.providerAccountId) !== String(expectedId)) return false;
      const accountId = String(account.providerAccountId);
      const email = (profile.email || "").trim();

      // ONE eligibility rule for signing in and for linking (audit round 1g):
      // a sign-in is the provider's stable id, nothing else. The email only
      // decides whether it is PROVEN (verified by the provider, audit L7, and
      // strong enough per emailIsTrusted), which matters for a new account's
      // email and for the first owner binding, never for whether an
      // already-linked identity may sign in. So every method that can be
      // linked can also sign in, and the last-method rule counts real ones.
      let trusted: boolean | null = null;
      const emailTrusted = async () =>
        (trusted ??= email !== "" && emailIsTrusted(provider, email, (profile as { hd?: unknown }).hd) && (await providerVerifiedEmail(provider, profile, account.access_token)));

      // Linking on purpose (audit round 1e, lib/account-link.ts): the person
      // pressed "Link Google/GitHub" while signed in. The identity is attached
      // to the account they are signed in to, by its stable id, whatever its
      // email, and their session is left exactly as it was.
      const linkHandled = await handleLinkCallback(provider, accountId, email || null, emailTrusted);
      if (linkHandled) return linkHandled;

      // GitHub avatar is profile.avatar_url, Google is profile.picture
      const avatarUrl =
        (profile.avatar_url as string) ||
        (profile.picture as string) ||
        "";

      // GitHub login (username)
      const githubUsername =
        provider === "github" ? (profile.login as string) || undefined : undefined;

      // Resolved by the provider's stable account id ONLY (audit round 1f);
      // the email never joins an existing account. See lib/db.ts.
      const proven = await emailTrusted();
      let dbUser;
      try {
        dbUser = await findOrCreateUser({
          provider,
          accountId,
          email,
          name: (profile.name as string) || (profile.login as string) || "",
          avatar_url: avatarUrl,
          github_username: githubUsername,
          emailTrusted: proven,
        });
      } catch (err) {
        // A sign-in method not linked to any account, whose email an existing
        // account already has: no sign-in, a plain message pointing to
        // Sign-in methods (link it there while signed in the usual way).
        if (err instanceof LinkRefusedError) return linkRefusedUrl(provider);
        throw err;
      }
      const dbUserId = Number(dbUser.id);
      // Handed to the jwt callback below: with no database adapter Auth.js
      // passes this same user object to it during the same sign-in.
      (user as { dbUserId?: number }).dbUserId = dbUserId;

      // Owner auto-promote, bound to the stable provider ids recorded for each
      // OWNER_EMAILS address (lib/db.ts promoteOwnerIfBound): a bound identity
      // is recognised by its id whatever email it reports today, and an
      // allowlisted email arriving with a different id gains nothing.
      try {
        await promoteOwnerIfBound({
          ownerEmails: OWNER_EMAILS,
          email,
          provider,
          accountId,
          userId: dbUserId,
          emailTrusted: proven,
        });
      } catch (err) {
        // Never block sign-in on this; an admin can be set by hand.
        console.error("[auth] owner promotion check failed:", err);
      }

      return true;
    },
    // The session is bound to the account (users.id), the identity it signed
    // in with, and the account's session_version (audit rounds 1b, 1g;
    // lib/session-check.ts), and all three are re-checked on EVERY request.
    // Returning null signs the browser out (Auth.js clears the cookie), so a
    // token from before this change, a deleted account, an unlinked method,
    // or an admin change all lead straight back to the sign-in buttons.
    async jwt({ token, user, account }) {
      const t = token as typeof token & Partial<SessionClaims>;
      if (account) {
        if ((account.provider !== "google" && account.provider !== "github") || !account.providerAccountId) return null;
        const accountId = String(account.providerAccountId);
        let uid = (user as { dbUserId?: number } | undefined)?.dbUserId;
        if (!uid) uid = (await findUserIdForIdentity(account.provider, accountId)) ?? undefined;
        const claims = uid ? await claimsForSignIn(uid, account.provider, accountId) : null;
        return claims ? Object.assign(t, claims) : null;
      }
      let claims: SessionClaims | null;
      try {
        claims = await recheckSession(t);
      } catch (err) {
        // The database could not be asked (an outage, not an answer): grant
        // nothing this time, but keep the cookie so the session works again
        // once the check can run, instead of signing everyone out over a blip.
        console.error("[auth] session re-check failed; no rights for this request:", err);
        return Object.assign(t, { checkFailed: true });
      }
      return claims ? Object.assign(t, claims, { checkFailed: false }) : null;
    },
    async session({ session, token }) {
      // Only reached with a token the jwt callback just re-checked (or one it
      // could not check, which gets no account and no rights).
      const t = token as typeof token & Partial<SessionClaims> & { checkFailed?: boolean };
      if (t.checkFailed) {
        session.user.id = "";
        session.user.email = "";
        session.user.isAdmin = false;
        return session;
      }
      session.user.id = String(t.uid);
      // An account whose email the provider could not prove has a
      // placeholder (lib/db.ts): its session shows no email.
      session.user.email = t.email ?? "";
      session.user.isAdmin = t.isAdmin === true;
      return session;
    },
  },
  pages: {
    signIn: "/get-key",
  },
});
