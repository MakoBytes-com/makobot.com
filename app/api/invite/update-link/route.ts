import { NextRequest, NextResponse } from "next/server";
import { rateLimit } from "@/lib/ratelimit";
import { presignGet } from "@/lib/r2";
import { getDb } from "@/lib/db";
import { getSwitches, inviteByKey, latestApprovedBuild, looksLikeKey } from "@/lib/invites";

// An invited copy asks here for a ten-minute link to the newest approved build
// once its signed check-in has told it one exists.
//
// POST { key, installId } -> { build, sha256, size, url }
//
// The link itself is not trusted by the app: it checks the downloaded file's
// SHA-256 against the value in its SIGNED check-in answer, and the file's
// Authenticode signature (Mako Logics LLC), before running it.

const ID_RX = /^[A-Za-z0-9_-]{16,64}$/;

export async function POST(req: NextRequest) {
  const ip = (req.headers.get("x-forwarded-for")?.split(",")[0] || req.headers.get("x-real-ip") || "unknown").slice(0, 100);
  if (!rateLimit(`invite-update:${ip}`, 10, 60_000).ok) return NextResponse.json({ error: "Too many requests" }, { status: 429 });

  const body = await req.json().catch(() => ({}));
  const key = typeof body.key === "string" ? body.key.slice(0, 60) : "";
  const installId = typeof body.installId === "string" ? body.installId : "";
  if (!looksLikeKey(key) || !ID_RX.test(installId)) return NextResponse.json({ error: "Bad request" }, { status: 400 });

  try {
    const invite = await inviteByKey(key);
    const sw = await getSwitches();
    if (!invite || invite.status !== "active" || sw.allOff) return NextResponse.json({ error: "This invitation cannot download updates." }, { status: 403 });
    const [known] = await getDb()`SELECT id FROM invite_installs WHERE invite_id = ${invite.id} AND install_id = ${installId}`;
    if (!known) return NextResponse.json({ error: "This computer has not checked in with this invitation." }, { status: 403 });

    const latest = await latestApprovedBuild();
    if (!latest) return NextResponse.json({ error: "No update is available yet." }, { status: 404 });
    const res = NextResponse.json({
      build: latest.build,
      sha256: latest.sha256,
      size: Number(latest.size_bytes),
      url: presignGet(latest.object_key, 600, "MakoBot-Setup.exe"),
    });
    res.headers.set("Cache-Control", "no-store");
    return res;
  } catch {
    return NextResponse.json({ error: "Updates are unavailable right now." }, { status: 503 });
  }
}
