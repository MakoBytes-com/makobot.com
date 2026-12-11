import type { MetadataRoute } from "next";
import { SITE_BUILT_AT, PRIVACY_LAST_UPDATED, TERMS_LAST_UPDATED } from "@/lib/version";

// The legal pages carry their own real "last updated" dates; every other page
// is as new as the deployment that built it.
const BUILT = new Date(SITE_BUILT_AT);
const PRIVACY = new Date(`${PRIVACY_LAST_UPDATED} UTC`);
const TERMS = new Date(`${TERMS_LAST_UPDATED} UTC`);

// The Skills Exchange was removed on 2026-08-24. This used to query
// exchange_listings / _stacks / _collections to emit thousands of per-listing
// URLs; all of those routes are gone, so the sitemap is now the static set of
// real pages. No DB call is needed any more.
export default async function sitemap(): Promise<MetadataRoute.Sitemap> {
  return [
    { url: "https://www.makobot.com",          lastModified: BUILT, changeFrequency: "weekly",  priority: 1 },
    { url: "https://www.makobot.com/get-key",  lastModified: BUILT, changeFrequency: "monthly", priority: 0.8 },
    { url: "https://www.makobot.com/compare",  lastModified: BUILT, changeFrequency: "monthly", priority: 0.7 },
    { url: "https://www.makobot.com/contact",  lastModified: BUILT, changeFrequency: "yearly",  priority: 0.5 },
    { url: "https://www.makobot.com/privacy",  lastModified: PRIVACY, changeFrequency: "yearly",  priority: 0.3 },
    { url: "https://www.makobot.com/terms",    lastModified: TERMS, changeFrequency: "yearly",  priority: 0.3 },
  ];
}
