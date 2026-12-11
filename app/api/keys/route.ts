import { NextResponse } from "next/server";
import { auth } from "@/lib/auth";
import { getKeyByUserId, getOrCreateLicenseKey } from "@/lib/db";
import { refuseUnlessSameOriginJson } from "@/lib/request-guard";
import { generateLicenseKey } from "@/lib/keys";
import { MAKOBOT_OFFLINE, OFFLINE_MESSAGE } from "@/lib/offline";

// Old-style MAKO- licence keys (audit 2026-12-10). The current invitation
// builds of MakoBot ignore them completely: they only accept an MKI-
// invitation key and never call /api/validate-key (checked in the MakoBot
// source, shell/src/invite.js and tools/edition.mjs, Build 472). A MAKO- key
// still activates OLDER direct-download builds and the owner's own private
// build. So while MakoBot is by invitation only, no new key is handed to
// anyone but an admin: otherwise anyone holding an old installer could sign
// in here and activate it without an invitation. Existing keys keep working
// and GET still shows a signed-in person the key they already have.
export async function POST(req: Request) {
  // Same-origin only, like every other route that changes something (audit round 3, Claude L5). No body is needed.
  const refused = refuseUnlessSameOriginJson(req, { body: false });
  if (refused) return refused;
  const session = await auth();
  if (!session?.user?.email || !session.user.id) {
    return NextResponse.json({ error: "Not authenticated" }, { status: 401 });
  }

  const userId = parseInt(session.user.id);

  // Check if user already has a key
  const existingKey = await getKeyByUserId(userId);
  if (existingKey) {
    return NextResponse.json({ key: existingKey.key, tier: existingKey.tier, status: existingKey.status });
  }

  if (MAKOBOT_OFFLINE && !session.user.isAdmin) {
    return NextResponse.json({ error: OFFLINE_MESSAGE }, { status: 410 });
  }

  // Generate and store a new key, once: two requests at once get the same one.
  const email = session.user.email;
  const { record } = await getOrCreateLicenseKey(userId, () => generateLicenseKey(email), "free");

  return NextResponse.json({ key: record.key, tier: record.tier, status: record.status });
}

export async function GET() {
  const session = await auth();
  if (!session?.user?.id) {
    return NextResponse.json({ error: "Not authenticated" }, { status: 401 });
  }

  const userId = parseInt(session.user.id);
  const existingKey = await getKeyByUserId(userId);

  if (!existingKey) {
    return NextResponse.json({ key: null });
  }

  return NextResponse.json({ key: existingKey.key, tier: existingKey.tier, status: existingKey.status });
}
