import { NextResponse } from "next/server";
import { auth } from "@/lib/auth";
import {
  getUserCount,
  getKeyCount,
  getActiveKeyCount,
  getDownloadCount,
  getUniqueDownloaders,
  getPageViewCount,
  getUniqueVisitors,
  getSignupsPerDay,
  getDownloadsPerDay,
  getPageViewsPerDay,
  getTopPages,
  getTopReferrers,
  getOutsideReferrals,
  getRecentEvents,
  getRecentDownloads,
} from "@/lib/db";

export async function GET() {
  const session = await auth();
  if (!session?.user?.isAdmin) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }

  try {
    // Serial execution — Promise.all was hanging in production for unknown
    // reasons (timing endpoint shows queries finish in 46ms total when serial,
    // so total wall time is fine). Stop fighting it; ship working dashboard.
    const totalUsers = await getUserCount();
    const totalKeys = await getKeyCount();
    const activeKeys = await getActiveKeyCount();
    const totalDownloads = await getDownloadCount();
    const uniqueDownloaders = await getUniqueDownloaders();
    const pageViews30d = await getPageViewCount(30);
    const uniqueVisitors30d = await getUniqueVisitors(30);
    const signupsPerDay = await getSignupsPerDay(30);
    const downloadsPerDay = await getDownloadsPerDay(30);
    const pageViewsPerDay = await getPageViewsPerDay(30);
    const topPages = await getTopPages(30, 10);
    const topReferrers = await getTopReferrers(30, 10);
    const outsideReferrals = await getOutsideReferrals(30, 25);
    const recentEvents = await getRecentEvents(20);
    const recentDownloads = await getRecentDownloads(20);

    return NextResponse.json({
      totals: { totalUsers, totalKeys, activeKeys, totalDownloads, uniqueDownloaders, pageViews30d, uniqueVisitors30d },
      charts: { signupsPerDay, downloadsPerDay, pageViewsPerDay },
      topPages,
      topReferrers,
      outsideReferrals,
      recentEvents,
      recentDownloads,
    });
  } catch (err) {
    // The full error, stack included, goes to the server log only; the
    // dashboard shows a short message (audit round 3, Claude L6: no stack or
    // file paths in a response).
    const e = err as Error;
    console.error("[/api/admin/stats] failed:", e);
    return NextResponse.json({ error: `Stats query failed: ${String(e?.message || "unknown error").split("\n")[0].slice(0, 200)}` }, { status: 500 });
  }
}
