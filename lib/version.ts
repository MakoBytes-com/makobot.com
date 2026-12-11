export const MAKOBOT_BUILD = process.env.NEXT_PUBLIC_MAKOBOT_BUILD ?? "419";
export const MAKOBOT_VERSION = process.env.NEXT_PUBLIC_MAKOBOT_VERSION ?? "3.0.0";
// When this deployment was built (next.config.ts env, fixed at build time).
// Drives the sitemap's lastmod and the JSON-LD dateModified.
export const SITE_BUILT_AT = process.env.SITE_BUILT_AT || new Date().toISOString();
export const PRIVACY_LAST_UPDATED = "December 11, 2026";
export const TERMS_LAST_UPDATED = "December 11, 2026";
// When each public page's CONTENT last changed, for the sitemap's lastmod
// (audit round 2, L13: the build time on every deploy told crawlers nothing).
// Bump the page's date when its words change, not on every deploy.
export const PAGE_LAST_UPDATED = {
  home: "December 11, 2026",
  getKey: "December 11, 2026",
  compare: "December 11, 2026",
  contact: "December 11, 2026",
} as const;
