import { NextRequest, NextResponse } from "next/server";
import { getAppVersionStatus, ensureAppVersionsTable } from "@/lib/db";
import { latestPublicVersion } from "@/lib/build";
import { signAppStatus, NONCE_RX, type Signed } from "@/lib/invite-sign";
import { rateLimit, ipOf } from "@/lib/ratelimit";

// Public, lightweight, cacheable endpoint MakoBot pings on startup + hourly.
//
// GET /api/app-status?version=2.0.0.103&nonce=<fresh per request>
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
//
// SIGNED "blocked" (audit round 1b, 2026-12-11). MakoBot now pauses work only
// on a "blocked" that carries `signed`: makobot.com's Ed25519 + ML-DSA-65
// signatures (the invitation check-in's keys, lib/invite-sign.ts
// signAppStatus) over { v: 1, kind: "app-status", version, nonce, status,
// iat }. Without the nonce the copy sent, or without the signing keys on this
// server, a "blocked" goes out unsigned and the app treats it as "unknown"
// (fail open), so the kill switch only works with both in place.

export async function GET(request: NextRequest) {
  const { searchParams } = new URL(request.url);
  const version = (searchParams.get("version") || "").trim().slice(0, 60);
  const nonce = searchParams.get("nonce") || "";
  const hasNonce = NONCE_RX.test(nonce);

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

  const status = row?.status ?? "unknown";
  const body: Record<string, unknown> = {
    currentVersion: version || null,
    status,
    message: row?.message ?? null,
    latestVersion: latest,
    downloadUrl: "https://www.makobot.com/api/download",
  };

  // An answer carrying a nonce is unique to that request: never cache it.
  if (!hasNonce) return cacheableJson(body);
  if (status === "blocked" && version) {
    // Signing is the only costly part (ML-DSA-65), so it is rate-limited per
    // IP; a real copy asks once an hour.
    if (rateLimit(`app-status-sign:${ipOf(request) ?? "unknown"}`, 30, 60_000).ok) {
      try {
        body.signed = signAppStatus({ version, nonce, status }) satisfies Signed;
      } catch (err) {
        // Keys missing or broken: the block goes out unsigned, which the app
        // ignores. Loud, because it means the kill switch is not working.
        console.error("[app-status] could not sign a BLOCKED answer; MakoBot will ignore it:", err);
      }
    }
  }
  const res = NextResponse.json(body);
  res.headers.set("Cache-Control", "no-store");
  return res;
}

function cacheableJson(body: Record<string, unknown>) {
  // Cache 60s at the edge — admin status flips propagate within a minute,
  // which is fine for the kill-switch use case (vs. once-an-hour client poll).
  const res = NextResponse.json(body);
  res.headers.set("Cache-Control", "public, s-maxage=60, stale-while-revalidate=300");
  return res;
}
