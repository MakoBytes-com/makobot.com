import { NextRequest, NextResponse } from "next/server";
import { getAppVersionStatus, ensureAppVersionsTable } from "@/lib/db";
import { latestPublicVersion } from "@/lib/build";

// Public, lightweight, cacheable endpoint MakoBot pings on startup + hourly.
//
// GET /api/app-status?version=2.0.0.103
//
// Response shape (always 200, never an error — defensive client design):
//   {
//     "currentVersion": "2.0.0.103",
//     "status": "ok" | "deprecated" | "blocked" | "unknown" | "error",
//     "message": "...optional message to show user...",
//     "latestVersion": "2.0.0.105",
//     "downloadUrl": "https://www.makobot.com/api/download"
//   }
//
// 'unknown' = we don't have a row for this version. Default behavior in the
// client should be to allow it (don't lock out users on a build we forgot
// to register). Client logs the unknown response so we can backfill.

export async function GET(request: NextRequest) {
  const { searchParams } = new URL(request.url);
  const version = (searchParams.get("version") || "").trim();

  let row: Awaited<ReturnType<typeof getAppVersionStatus>> | null = null;
  // "latest" is the newest PUBLIC build approved at /admin/invites. It is never
  // read from app_versions: private builds register there too (so the kill
  // switch can reach them), and this endpoint is public — it must not
  // advertise a private build. (2026-12-09: it said 3.0.0.465, a private one.)
  let latest: string | null = null;
  try {
    // Ensure table exists on first request (idempotent — fast NOOP after first run).
    await ensureAppVersionsTable();
    if (version) row = await getAppVersionStatus(version);
    latest = await latestPublicVersion();
  } catch {
    // DB error — say so, rather than claiming "ok". An outage must not lock
    // anyone out, and it doesn't: the app treats "error" (and any word it does
    // not know) as "no answer" and keeps working. But "ok" is a real answer,
    // and it told a BLOCKED build its block was lifted, so the withdrawn
    // build's background jobs restarted for as long as the database was down.
    // Not cached: an outage answer must not outlive the outage at the edge.
    const res = NextResponse.json({
      currentVersion: version || null,
      status: "error",
      message: null,
      latestVersion: null,
      downloadUrl: "https://www.makobot.com/api/download",
    });
    res.headers.set("Cache-Control", "no-store");
    return res;
  }

  return cacheableJson({
    currentVersion: version || null,
    status: row?.status ?? "unknown",
    message: row?.message ?? null,
    latestVersion: latest,
    downloadUrl: "https://www.makobot.com/api/download",
  });
}

function cacheableJson(body: Record<string, unknown>) {
  // Cache 60s at the edge — admin status flips propagate within a minute,
  // which is fine for the kill-switch use case (vs. once-an-hour client poll).
  const res = NextResponse.json(body);
  res.headers.set("Cache-Control", "public, s-maxage=60, stale-while-revalidate=300");
  return res;
}
