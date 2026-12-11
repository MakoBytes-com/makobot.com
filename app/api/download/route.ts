import { NextRequest, NextResponse } from "next/server";
import { auth } from "@/lib/auth";
import { trackDownload, trackEvent, downloadsEnabled, getSetting } from "@/lib/db";
import { MAKOBOT_OFFLINE, OFFLINE_MESSAGE } from "@/lib/offline";
import { ipOf } from "@/lib/ratelimit";

export async function POST(req: NextRequest) {
  const session = await auth();
  if (!session?.user?.id) {
    return NextResponse.json({ error: "Not authenticated" }, { status: 401 });
  }

  // Taken offline by the owner (lib/offline.ts). Not tied to the database, so a
  // settings outage cannot reopen downloads while the product is pulled.
  if (MAKOBOT_OFFLINE) {
    return NextResponse.json({ error: OFFLINE_MESSAGE, paused: true }, { status: 503 });
  }

  // Master switch. Checked BEFORE the download is recorded, so a paused period
  // doesn't inflate the download numbers with attempts that never got a file.
  if (!(await downloadsEnabled())) {
    const message =
      (await getSetting("downloads_message")) ||
      "Downloads are paused for a short while. Please check back soon.";
    return NextResponse.json({ error: message, paused: true }, { status: 503 });
  }

  const ip = ipOf(req) ?? "unknown";
  const userAgent = req.headers.get("user-agent") || "unknown";
  const userId = parseInt(session.user.id);

  const build = process.env.CURRENT_BUILD?.trim() || "unknown";
  const version = `v2.0.0 Build ${build}`;

  await trackDownload(userId, ip, userAgent, version);
  // No email in the event: the user_id already links it, and deleting the
  // account clears that link (lib/db.ts deleteUser); an email in the data
  // would outlive the deletion.
  await trackEvent("download", { version }, userId, ip);

  // Return the download URL — configure via env var
  const downloadUrl = process.env.DOWNLOAD_URL || "#";
  return NextResponse.json({ url: downloadUrl });
}
