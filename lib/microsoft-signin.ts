/**
 * Sign in with Microsoft (audit round 2c; the fleet standard for staff).
 *
 * One Entra app registration, "makobot.com sign-in", SINGLE-TENANT on the
 * Mako Logics tenant (signInAudience AzureADMyOrg), so only accounts in that
 * tenant can use it. Auth.js's Microsoft Entra ID provider, with:
 *   AUTH_MICROSOFT_ENTRA_ID_ID      the app (client) id
 *   AUTH_MICROSOFT_ENTRA_ID_SECRET  its client secret
 *   AUTH_MICROSOFT_ENTRA_ID_ISSUER  https://login.microsoftonline.com/<tenant id>/v2.0
 * With any of them missing the provider is simply not offered (previews,
 * local builds), and a link request for it is refused.
 *
 * Identity: the ID token's "sub" (stable per user for this app). The token
 * must come from our tenant ("tid" equal to the issuer's tenant). The email
 * counts as PROVEN only for a tenant MEMBER (optional claim "acct" = 0, not
 * a guest) whose address is on a Mako Logics domain: a guest's address is
 * their own and proves nothing here.
 */

export const MICROSOFT_PROVIDER_ID = "microsoft-entra-id";
const STAFF_DOMAINS = ["makologics.com"];

export function microsoftConfig(): { clientId: string; clientSecret: string; issuer: string; tenantId: string } | null {
  const clientId = (process.env.AUTH_MICROSOFT_ENTRA_ID_ID || "").trim();
  const clientSecret = (process.env.AUTH_MICROSOFT_ENTRA_ID_SECRET || "").trim();
  const issuer = (process.env.AUTH_MICROSOFT_ENTRA_ID_ISSUER || "").trim();
  const tenantId = /^https:\/\/login\.microsoftonline\.com\/([0-9a-f-]{36})\/v2\.0\/?$/i.exec(issuer)?.[1]?.toLowerCase();
  if (!clientId || !clientSecret || !tenantId) return null;
  return { clientId, clientSecret, issuer: `https://login.microsoftonline.com/${tenantId}/v2.0`, tenantId };
}

export function microsoftSignInConfigured(): boolean {
  return microsoftConfig() !== null;
}

/** The ID token belongs to our tenant. */
export function microsoftTenantMatches(tid: unknown): boolean {
  const cfg = microsoftConfig();
  return Boolean(cfg && typeof tid === "string" && tid.toLowerCase() === cfg.tenantId);
}

/** A Microsoft sign-in's email is proven: our tenant, a member (not a guest), a staff domain. */
export function microsoftEmailIsTrusted(email: string, claims: { tid?: unknown; acct?: unknown }): boolean {
  const domain = email.trim().toLowerCase().split("@")[1] || "";
  return microsoftTenantMatches(claims.tid) && Number(claims.acct) === 0 && STAFF_DOMAINS.includes(domain);
}
