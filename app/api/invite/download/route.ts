import { NextRequest, NextResponse } from "next/server";
import { rateLimit } from "@/lib/ratelimit";
import { presignGet } from "@/lib/r2";
import { getSwitches, inviteByLink, latestApprovedBuild, noteLinkUse } from "@/lib/invites";

// The private invitation page (/invite/<token>) asks here for a ten-minute link
// to the newest approved installer.
//
// POST { token } -> { url, build } | { error }

export async function POST(req: NextRequest) {
  const ip = (req.headers.get("x-forwarded-for")?.split(",")[0] || req.headers.get("x-real-ip") || "unknown").slice(0, 100);
  if (!rateLimit(`invite-download:${ip}`, 10, 60_000).ok) return NextResponse.json({ error: "Too many tries. Wait a minute and try again." }, { status: 429 });

  const body = await req.json().catch(() => ({}));
  const token = typeof body.token === "string" ? body.token.slice(0, 80) : "";

  try {
    const invite = await inviteByLink(token);
    if (!invite) return NextResponse.json({ error: "This invitation link is not valid. It may have been replaced by a newer one." }, { status: 404 });
    if (invite.status !== "active") return NextResponse.json({ error: "This invitation has been switched off. Email support@makobot.com." }, { status: 403 });
    const sw = await getSwitches();
    if (sw.allOff) return NextResponse.json({ error: sw.allOffMessage || "MakoBot downloads are paused for a short while. Try again later." }, { status: 503 });

    const latest = await latestApprovedBuild();
    if (!latest) return NextResponse.json({ error: "The download is being prepared. Try again a little later." }, { status: 503 });

    await noteLinkUse(Number(invite.id), true);
    const res = NextResponse.json({ url: presignGet(latest.object_key, 600, "MakoBot-Setup.exe"), build: latest.build, size: Number(latest.size_bytes) });
    res.headers.set("Cache-Control", "no-store");
    return res;
  } catch {
    return NextResponse.json({ error: "Downloads are unavailable right now. Try again in a few minutes." }, { status: 503 });
  }
}
