import { NextRequest, NextResponse } from "next/server";
import { auth } from "@/lib/auth";
import { getSetting, setSetting } from "@/lib/db";
import { badJsonBody, readJsonObject, refuseUnlessSameOriginJson } from "@/lib/request-guard";

// Runtime switches an admin can flip without a redeploy. Deliberately a short
// allowlist — this endpoint must never become a way to write arbitrary keys.
const ALLOWED = new Set(["downloads_enabled", "downloads_message"]);

export async function GET() {
  const session = await auth();
  if (!session?.user?.isAdmin) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }

  const downloadsEnabled = (await getSetting("downloads_enabled")) !== "off";
  const downloadsMessage = (await getSetting("downloads_message")) || "";

  return NextResponse.json({ downloadsEnabled, downloadsMessage });
}

export async function PATCH(req: NextRequest) {
  // Same-origin JSON only (audit round 2, L2; lib/request-guard.ts).
  const refused = refuseUnlessSameOriginJson(req);
  if (refused) return refused;
  const session = await auth();
  if (!session?.user?.isAdmin) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }

  const body = await readJsonObject(req);
  if (!body) return badJsonBody();
  // The signed-in account's users.id, bound at sign-in (lib/auth.ts).
  const meId = Number(session.user.id) > 0 ? Number(session.user.id) : null;

  if (typeof body.downloadsEnabled === "boolean") {
    if (!ALLOWED.has("downloads_enabled")) {
      return NextResponse.json({ error: "Unknown setting" }, { status: 400 });
    }
    await setSetting("downloads_enabled", body.downloadsEnabled ? "on" : "off", meId);
  }

  if (typeof body.downloadsMessage === "string") {
    // Shown to visitors on /get-key, so keep it short and plain.
    await setSetting("downloads_message", body.downloadsMessage.slice(0, 300), meId);
  }

  const downloadsEnabled = (await getSetting("downloads_enabled")) !== "off";
  const downloadsMessage = (await getSetting("downloads_message")) || "";
  return NextResponse.json({ ok: true, downloadsEnabled, downloadsMessage });
}
