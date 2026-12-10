import { revalidatePath, revalidateTag, unstable_cache } from "next/cache";
import { latestApprovedBuild } from "./invites";
import { MAKOBOT_BUILD, MAKOBOT_VERSION } from "./version";

// The build number the public site shows: the newest PUBLIC (invitation
// edition) build approved at /admin/invites, and nothing else.
//
// Why: there are two editions. The private build (publish.ps1's default
// edition) is for the owner only and must never be advertised. Until
// 2026-12-09 this read the app_versions kill-switch registry, which every
// PRIVATE publish writes to, so the home page and llms.txt announced
// "build 465", a private build, as the last release. app_versions still
// records private builds (the kill switch needs a row to target), but nothing
// public reads it for "latest" any more. MAKOBOT_BUILD in version.ts is the
// fallback for a build or preview with no database.
export const BUILD_TAG = "makobot-build";

export const latestBuild = unstable_cache(
  async (): Promise<string> => {
    try {
      const row = await latestApprovedBuild();
      const n = Number(row?.build);
      return Number.isInteger(n) && n > 0 ? String(n) : MAKOBOT_BUILD;
    } catch {
      return MAKOBOT_BUILD;
    }
  },
  ["makobot-latest-public-build"],
  { tags: [BUILD_TAG], revalidate: 3600 },
);

/** The full version string ("3.0.0.462") of the newest approved public build, or null. */
export async function latestPublicVersion(): Promise<string | null> {
  const row = await latestApprovedBuild();
  const n = Number(row?.build);
  return Number.isInteger(n) && n > 0 ? `${MAKOBOT_VERSION}.${n}` : null;
}

/**
 * Call after anything changes which public build is approved (approved or
 * withdrawn at /admin/invites): expires the cached number and the static
 * pages that print it, so they follow at once rather than within the hour.
 */
export function refreshShownBuild() {
  revalidateTag(BUILD_TAG, { expire: 0 });
  for (const p of ["/", "/llms.txt", "/llms-full.txt"]) revalidatePath(p);
}
