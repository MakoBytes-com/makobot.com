export const MAKOBOT_BUILD = process.env.NEXT_PUBLIC_MAKOBOT_BUILD ?? "419";
export const MAKOBOT_VERSION = process.env.NEXT_PUBLIC_MAKOBOT_VERSION ?? "3.0.0";
// When this deployment was built (next.config.ts env, fixed at build time).
// Drives the sitemap's lastmod and the JSON-LD dateModified.
export const SITE_BUILT_AT = process.env.SITE_BUILT_AT || new Date().toISOString();
export const PRIVACY_LAST_UPDATED = "December 11, 2026";
export const TERMS_LAST_UPDATED = "December 11, 2026";
