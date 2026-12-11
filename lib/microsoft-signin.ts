/**
 * Sign in with Microsoft.
 *
 * One Entra app registration, "makobot.com sign-in", in the Mako Logics
 * tenant, open to every Microsoft account (signInAudience
 * AzureADandPersonalMicrosoftAccount, 2026-12-11) so customers can use any
 * work, school or personal Microsoft account. Auth.js's Microsoft Entra ID
 * provider signs in through the "common" endpoint and then, for each sign-in,
 * re-reads the metadata of the tenant that issued the ID token and validates
 * the token fully against it (signature, issuer, audience, nonce):
 * @auth/core lib/actions/callback/oauth/callback.js, "microsoft-entra-id".
 *   AUTH_MICROSOFT_ENTRA_ID_ID      the app (client) id
 *   AUTH_MICROSOFT_ENTRA_ID_SECRET  its client secret
 *   AUTH_MICROSOFT_ENTRA_ID_ISSUER  https://login.microsoftonline.com/<Mako Logics tenant id>/v2.0
 *                                   (names OUR tenant; sign-in itself uses "common")
 *   ADMIN_MICROSOFT_OID             the object id of the ONE account that is the
 *                                   site's admin (the owner's Mako Logics account)
 * With the first three missing the provider is simply not offered (previews,
 * local builds). With ADMIN_MICROSOFT_OID missing nobody is an admin.
 *
 * Identity: the ID token's "sub" (stable per user for this app). The email
 * counts as PROVEN only for a Mako Logics tenant MEMBER (optional claim
 * "acct" = 0, not a guest) on a Mako Logics domain; any other Microsoft
 * account signs in with its email unproven.
 *
 * Admin (2026-12-11: one sign-in for the admin, the owner's Microsoft
 * account): the admin is decided ONLY here, from a validated Microsoft ID
 * token whose tenant is ours and whose object id is ADMIN_MICROSOFT_OID.
 * No email, no other provider and no database flag can make anyone an admin.
 */

export const MICROSOFT_PROVIDER_ID = "microsoft-entra-id";
const STAFF_DOMAINS = ["makologics.com"];
const COMMON_ISSUER = "https://login.microsoftonline.com/common/v2.0";
const GUID_RX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** How long admin rights last after the Microsoft sign-in, then sign in again. */
export const ADMIN_SESSION_SECONDS = 12 * 60 * 60;

export function microsoftConfig(): { clientId: string; clientSecret: string; issuer: string; tenantId: string } | null {
  const clientId = (process.env.AUTH_MICROSOFT_ENTRA_ID_ID || "").trim();
  const clientSecret = (process.env.AUTH_MICROSOFT_ENTRA_ID_SECRET || "").trim();
  const ourIssuer = (process.env.AUTH_MICROSOFT_ENTRA_ID_ISSUER || "").trim();
  const tenantId = /^https:\/\/login\.microsoftonline\.com\/([0-9a-f-]{36})\/v2\.0\/?$/i.exec(ourIssuer)?.[1]?.toLowerCase();
  if (!clientId || !clientSecret || !tenantId) return null;
  return { clientId, clientSecret, issuer: COMMON_ISSUER, tenantId };
}

export function microsoftSignInConfigured(): boolean {
  return microsoftConfig() !== null;
}

/** The ID token belongs to the Mako Logics tenant. */
export function microsoftTenantMatches(tid: unknown): boolean {
  const cfg = microsoftConfig();
  return Boolean(cfg && typeof tid === "string" && tid.toLowerCase() === cfg.tenantId);
}

/** A Microsoft sign-in's email is proven: our tenant, a member (not a guest), a staff domain. */
export function microsoftEmailIsTrusted(email: string, claims: { tid?: unknown; acct?: unknown }): boolean {
  const domain = email.trim().toLowerCase().split("@")[1] || "";
  return microsoftTenantMatches(claims.tid) && Number(claims.acct) === 0 && STAFF_DOMAINS.includes(domain);
}

/** The configured admin's object id, or null (then nobody is an admin). */
function adminObjectId(): string | null {
  const oid = (process.env.ADMIN_MICROSOFT_OID || "").trim().toLowerCase();
  return GUID_RX.test(oid) ? oid : null;
}

/**
 * True when these validated ID-token claims are the site's admin: the Mako
 * Logics tenant, a member (not a guest), and exactly ADMIN_MICROSOFT_OID.
 */
export function isAdminMicrosoftAccount(claims: { tid?: unknown; oid?: unknown; acct?: unknown }): boolean {
  const admin = adminObjectId();
  return Boolean(
    admin &&
      microsoftTenantMatches(claims.tid) &&
      Number(claims.acct) === 0 &&
      typeof claims.oid === "string" &&
      claims.oid.toLowerCase() === admin,
  );
}

/**
 * Re-checked on every request: a session keeps admin rights only while its
 * recorded object id is STILL the configured admin and the sign-in is younger
 * than ADMIN_SESSION_SECONDS. Changing ADMIN_MICROSOFT_OID takes admin away
 * from an existing session on its next request.
 */
export function adminSessionStillValid(adminOid: unknown, authAt: unknown, nowMs: number = Date.now()): boolean {
  const admin = adminObjectId();
  const at = Number(authAt);
  if (!admin || typeof adminOid !== "string" || adminOid.toLowerCase() !== admin) return false;
  if (!Number.isFinite(at) || at <= 0) return false;
  const age = nowMs / 1000 - at;
  return age >= -60 && age <= ADMIN_SESSION_SECONDS;
}
