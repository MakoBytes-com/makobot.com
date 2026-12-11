import type { MetadataRoute } from "next";
import { PAGE_LAST_UPDATED, PRIVACY_LAST_UPDATED, TERMS_LAST_UPDATED } from "@/lib/version";

// Every page's lastmod is the date its content last changed (lib/version.ts),
// never the build time (audit round 2, L13).
const day = (d: string) => new Date(`${d} UTC`);
const PRIVACY = day(PRIVACY_LAST_UPDATED);
const TERMS = day(TERMS_LAST_UPDATED);

// The Skills Exchange was removed on 2026-08-24. This used to query
// exchange_listings / _stacks / _collections to emit thousands of per-listing
// URLs; all of those routes are gone, so the sitemap is now the static set of
// real pages. No DB call is needed any more.
export default async function sitemap(): Promise<MetadataRoute.Sitemap> {
  return [
    { url: "https://www.makobot.com",          lastModified: day(PAGE_LAST_UPDATED.home), changeFrequency: "weekly",  priority: 1 },
    // /get-key only offers sign-in and an invitation request: low priority.
    { url: "https://www.makobot.com/get-key",  lastModified: day(PAGE_LAST_UPDATED.getKey), changeFrequency: "monthly", priority: 0.3 },
    { url: "https://www.makobot.com/compare",  lastModified: day(PAGE_LAST_UPDATED.compare), changeFrequency: "monthly", priority: 0.7 },
    { url: "https://www.makobot.com/contact",  lastModified: day(PAGE_LAST_UPDATED.contact), changeFrequency: "yearly",  priority: 0.5 },
    { url: "https://www.makobot.com/privacy",  lastModified: PRIVACY, changeFrequency: "yearly",  priority: 0.3 },
    { url: "https://www.makobot.com/terms",    lastModified: TERMS, changeFrequency: "yearly",  priority: 0.3 },
  ];
}
