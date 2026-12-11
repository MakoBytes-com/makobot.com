import { NextRequest, NextResponse } from "next/server";
import { parseMinBuild, MIN_BUILD_ERROR } from "@/lib/min-build";
import { auth } from "@/lib/auth";
import { listUploadedBuilds } from "@/lib/r2";
import { refreshShownBuild } from "@/lib/build";
import { badJsonBody, readJsonObject, refuseUnlessSameOriginJson } from "@/lib/request-guard";
import { isFreshSignIn, REAUTH_BODY } from "@/lib/fresh-sign-in";
import { actorName, adminNotice, sendNoticesSoon } from "@/lib/admin-notice";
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
  return {
    userId: session.user.id ? Number(session.user.id) : null,
    email: session.user.email || null,
    authAt: session.user.authAt,
    actor: actorName(session.user),
  };
}

/**
 * Actions that cut someone off or cannot be undone (audit round 3, Claude
 * M2): they need a sign-in from the last 10 minutes, like granting admin, and
 * ALERT_EMAIL is told about each. Switching things back ON, creating,
 * approving a build and switching all invitations back on do not.
 */
function cutsOff(body: Record<string, unknown>): boolean {
  switch (body.action) {
    case "reissue":
    case "off":
    case "delete":
    case "removeInstall":
    case "minBuild":
    case "withdrawBuild":
      return true;
    case "allOff":
      return Boolean(body.on);
    default:
      return false;
  }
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
  if (cutsOff(body) && !isFreshSignIn(who.authAt)) return NextResponse.json(REAUTH_BODY, { status: 403 });
  const id = Number(body.id);
  // An admin's notice is passed INTO the action's own write, which saves it in
  // the same transaction (audit round 3j): it exists exactly when the action
  // happened. sendNoticesSoon() then sends it; the cron retries.
  const told = (action: string, target: string) => adminNotice({ actor: who.actor, action, target });
  // Ids must be whole positive numbers: anything else is a 400, never a database error (audit round 3, Claude L6).
  const needsId = ["reissue", "off", "on", "delete", "removeInstall"].includes(String(body.action));
  if (needsId && !(Number.isInteger(id) && id > 0)) return NextResponse.json({ error: "A valid invitation id is required." }, { status: 400 });
  try {
    switch (body.action) {
      case "create": {
        const name = str(body.name, 120);
        if (!name) return NextResponse.json({ error: "A name is required." }, { status: 400 });
        const email = str(body.email, 200) || null;
        if (email && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return NextResponse.json({ error: "That email address does not look right." }, { status: 400 });
        const made = await createInvite({ name, email, note: str(body.note, 500) || null, by: who.email });
        return NextResponse.json({ ok: true, id: made.id, key: made.key, link: `${SITE}/invite/${made.token}` });
      }
      case "reissue": {
        const made = await reissueInvite(id, told("Re-issued an invitation (the old key and link stop working)", `invitation ${id}`));
        if (!made) return NextResponse.json({ error: "No such invitation." }, { status: 404 });
        sendNoticesSoon();
        return NextResponse.json({ ok: true, id, key: made.key, link: `${SITE}/invite/${made.token}` });
      }
      case "off":
        if (await setInviteStatus(id, "off", str(body.reason, 300) || null, told("Switched an invitation off", `invitation ${id}`))) sendNoticesSoon();
        return NextResponse.json({ ok: true });
      case "on":
        await setInviteStatus(id, "active", null);
        return NextResponse.json({ ok: true });
      case "delete": {
        // Only a switched-off invitation, so a live one is never erased by a mis-click.
        const done = await deleteInvite(id, told("Deleted an invitation", `invitation ${id}`));
        if (done === "missing") return NextResponse.json({ error: "No such invitation." }, { status: 404 });
        // Switched on, perhaps by another admin since this page loaded (round 3o): nothing was deleted.
        if (done === "active") return NextResponse.json({ error: "Not deleted: the invitation is switched on (it may have been switched back on since this page loaded). Switch it off first, then delete it." }, { status: 409 });
        sendNoticesSoon();
        return NextResponse.json({ ok: true });
      }
      case "removeInstall": {
        const row = Number(body.installRowId);
        if (!Number.isInteger(row) || row <= 0) return NextResponse.json({ error: "A valid installRowId is required." }, { status: 400 });
        if (await removeInstall(id, row, told("Removed a computer from an invitation", `invitation ${id}, computer row ${row}`))) sendNoticesSoon();
        return NextResponse.json({ ok: true });
      }
      case "allOff":
        await setAllOff(Boolean(body.on), str(body.message, 500), who.userId, body.on ? told("Switched EVERY invitation off", "all invitations") : undefined);
        if (body.on) sendNoticesSoon();
        return NextResponse.json({ ok: true });
      case "minBuild": {
        // Round 3p: only a whole number, an explicit 0 or an empty field; "47O" is refused, never read as 0 (which clears it).
        const build = parseMinBuild(body.build);
        if (build === null) return NextResponse.json({ error: MIN_BUILD_ERROR }, { status: 400 });
        await setMinBuild(build, who.userId, told("Changed the lowest build invitations may run", build ? `build ${build} and newer` : "no lowest build"));
        sendNoticesSoon();
        return NextResponse.json({ ok: true });
      }
      case "approveBuild": {
        const build = Number(body.build);
        const found = (await listUploadedBuilds()).find((b) => b.build === build);
        if (!found) return NextResponse.json({ error: `Build ${build} is not in storage.` }, { status: 404 });
        await approveBuild({ build, objectKey: found.objectKey, sha256: found.sha256, size: found.size, by: who.email });
        // The public site shows the newest APPROVED public build (lib/build.ts).
        refreshShownBuild();
        return NextResponse.json({ ok: true });
      }
      case "withdrawBuild": {
        const build = Number(body.build);
        if (!Number.isInteger(build) || build <= 0) return NextResponse.json({ error: "A valid build is required." }, { status: 400 });
        const withdrawn = await withdrawBuild(build, told("Withdrew an approved build", `build ${build}`));
        refreshShownBuild();
        if (withdrawn) sendNoticesSoon();
        return NextResponse.json({ ok: true });
      }
      default:
        return NextResponse.json({ error: "Unknown action." }, { status: 400 });
    }
  } catch (e) {
    return NextResponse.json({ error: (e as Error).message }, { status: 500 });
  }
}
