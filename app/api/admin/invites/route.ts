import { NextRequest, NextResponse } from "next/server";
import { auth } from "@/lib/auth";
import { listUploadedBuilds } from "@/lib/r2";
import { refreshShownBuild } from "@/lib/build";
import { badJsonBody, readJsonObject, refuseUnlessSameOriginJson } from "@/lib/request-guard";
import {
  approveBuild,
  createInvite,
  getSwitches,
  listApprovedBuilds,
  listInvites,
  reissueInvite,
  removeInstall,
  deleteInvite,
  setAllOff,
  setInviteStatus,
  setMinBuild,
  withdrawBuild,
  MAX_INSTALLS,
  GRACE_DAYS,
} from "@/lib/invites";

// Admin for MakoBot invitations (lib/invites.ts). Every action needs an admin
// session. A new key and link are returned ONCE, at creation or re-issue; only
// their fingerprints are stored.

const SITE = "https://www.makobot.com";

async function admin() {
  const session = await auth();
  if (!session?.user?.isAdmin) return null;
  return { userId: session.user.id ? Number(session.user.id) : null, email: session.user.email || null };
}

export async function GET() {
  const who = await admin();
  if (!who) return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  try {
    const [invites, approved, switches] = await Promise.all([listInvites(), listApprovedBuilds(), getSwitches()]);
    let uploaded: Awaited<ReturnType<typeof listUploadedBuilds>> = [];
    let storageError = "";
    try {
      uploaded = await listUploadedBuilds();
    } catch (e) {
      storageError = (e as Error).message;
    }
    return NextResponse.json({ invites, approved, uploaded, storageError, switches, maxInstalls: MAX_INSTALLS, graceDays: GRACE_DAYS });
  } catch (e) {
    return NextResponse.json({ error: (e as Error).message }, { status: 500 });
  }
}

const str = (v: unknown, max: number) => (typeof v === "string" ? v.trim().slice(0, max) : "");

export async function POST(req: NextRequest) {
  // Same-origin JSON only (audit round 2, L2; lib/request-guard.ts).
  const refused = refuseUnlessSameOriginJson(req);
  if (refused) return refused;
  const who = await admin();
  if (!who) return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  const body = await readJsonObject(req);
  if (!body) return badJsonBody();
  const id = Number(body.id);
  try {
    switch (body.action) {
      case "create": {
        const name = str(body.name, 120);
        if (!name) return NextResponse.json({ error: "A name is required." }, { status: 400 });
        const email = str(body.email, 200) || null;
        if (email && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return NextResponse.json({ error: "That email address does not look right." }, { status: 400 });
        const made = await createInvite({ name, email, note: str(body.note, 500) || null, by: who.email });
        return NextResponse.json({ id: made.id, key: made.key, link: `${SITE}/invite/${made.token}` });
      }
      case "reissue": {
        const made = await reissueInvite(id);
        if (!made) return NextResponse.json({ error: "No such invitation." }, { status: 404 });
        return NextResponse.json({ id, key: made.key, link: `${SITE}/invite/${made.token}` });
      }
      case "off":
        await setInviteStatus(id, "off", str(body.reason, 300) || null);
        return NextResponse.json({ ok: true });
      case "on":
        await setInviteStatus(id, "active", null);
        return NextResponse.json({ ok: true });
      case "delete": {
        // Only a switched-off invitation, so a live one is never erased by a mis-click.
        const done = await deleteInvite(id);
        if (done === "missing") return NextResponse.json({ error: "No such invitation." }, { status: 404 });
        if (done === "active") return NextResponse.json({ error: "Switch the invitation off first, then delete it." }, { status: 400 });
        return NextResponse.json({ ok: true });
      }
      case "removeInstall":
        await removeInstall(id, Number(body.installRowId));
        return NextResponse.json({ ok: true });
      case "allOff":
        await setAllOff(Boolean(body.on), str(body.message, 500), who.userId);
        return NextResponse.json({ ok: true });
      case "minBuild":
        await setMinBuild(Number(body.build) || 0, who.userId);
        return NextResponse.json({ ok: true });
      case "approveBuild": {
        const build = Number(body.build);
        const found = (await listUploadedBuilds()).find((b) => b.build === build);
        if (!found) return NextResponse.json({ error: `Build ${build} is not in storage.` }, { status: 404 });
        await approveBuild({ build, objectKey: found.objectKey, sha256: found.sha256, size: found.size, by: who.email });
        // The public site shows the newest APPROVED public build (lib/build.ts).
        refreshShownBuild();
        return NextResponse.json({ ok: true });
      }
      case "withdrawBuild":
        await withdrawBuild(Number(body.build));
        refreshShownBuild();
        return NextResponse.json({ ok: true });
      default:
        return NextResponse.json({ error: "Unknown action." }, { status: 400 });
    }
  } catch (e) {
    return NextResponse.json({ error: (e as Error).message }, { status: 500 });
  }
}
