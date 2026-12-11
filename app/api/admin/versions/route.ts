import { NextRequest, NextResponse } from "next/server";
import { auth } from "@/lib/auth";
import {
  ensureAppVersionsTable,
  listAppVersions,
  setAppVersionStatus,
  insertAppVersion,
} from "@/lib/db";
import { refreshShownBuild } from "@/lib/build";
import { badJsonBody, readJsonObject, refuseUnlessSameOriginJson } from "@/lib/request-guard";
import { isFreshSignIn, REAUTH_BODY } from "@/lib/fresh-sign-in";
import { actorName, adminNotice, sendNoticesSoon } from "@/lib/admin-notice";

// Blocking a build stops every copy running it: that needs a sign-in from
// the last 10 minutes, and ALERT_EMAIL is told (audit round 3, Claude M2).

// Admin CRUD for the app_versions kill-switch table. Any change can move the
// latest approved build, which the site prints — so each one refreshes it.

export async function GET() {
  const session = await auth();
  if (!session?.user?.isAdmin) return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  await ensureAppVersionsTable();
  const versions = await listAppVersions();
  return NextResponse.json({ versions });
}

// POST — register a NEW version row (an existing one is never overwritten: 409).
// Body: { version, buildNumber, status?, message? }
export async function POST(req: NextRequest) {
  // Same-origin JSON only (audit round 2, L2; lib/request-guard.ts).
  const refused = refuseUnlessSameOriginJson(req);
  if (refused) return refused;
  const session = await auth();
  if (!session?.user?.isAdmin) return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  try {
    const body = await readJsonObject(req);
    if (!body) return badJsonBody();
    const version = String(body.version || "").trim();
    const buildNumber = parseInt(String(body.buildNumber ?? ""), 10);
    if (!version || !Number.isFinite(buildNumber)) {
      return NextResponse.json({ error: "version (string) and buildNumber (int) are required" }, { status: 400 });
    }
    const status = body.status === "ok" || body.status === "deprecated" || body.status === "blocked"
      ? body.status : "ok";
    const message = typeof body.message === "string" ? body.message : null;
    if (status === "blocked" && !isFreshSignIn(session.user.authAt)) return NextResponse.json(REAUTH_BODY, { status: 403 });

    await ensureAppVersionsTable();
    // A block's notice is saved in the same transaction as the new row (audit round 3j), then sent.
    const notice = status === "blocked" ? adminNotice({ actor: actorName(session.user), action: "Blocked a MakoBot build", target: `version ${version.slice(0, 40)} (build ${buildNumber})` }) : undefined;
    if (!(await insertAppVersion({ version, buildNumber, status, message, notice }))) {
      return NextResponse.json({ error: `Version ${version.slice(0, 40)} is already registered; its status was left as it is. Use Mark OK, Deprecate or Block on its row.` }, { status: 409 });
    }
    refreshShownBuild();
    if (notice) sendNoticesSoon();
    return NextResponse.json({ ok: true });
  } catch (err) {
    return NextResponse.json({ error: (err as Error).message }, { status: 500 });
  }
}

// PATCH — flip status / edit message on an existing row.
// Body: { version, status, message? }
export async function PATCH(req: NextRequest) {
  // Same-origin JSON only (audit round 2, L2; lib/request-guard.ts).
  const refused = refuseUnlessSameOriginJson(req);
  if (refused) return refused;
  const session = await auth();
  if (!session?.user?.isAdmin) return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  try {
    const body = await readJsonObject(req);
    if (!body) return badJsonBody();
    const version = String(body.version || "").trim();
    const status = body.status;
    if (!version || (status !== "ok" && status !== "deprecated" && status !== "blocked")) {
      return NextResponse.json({ error: "version + status (ok/deprecated/blocked) required" }, { status: 400 });
    }
    const message = typeof body.message === "string" ? body.message : null;
    if (status === "blocked" && !isFreshSignIn(session.user.authAt)) return NextResponse.json(REAUTH_BODY, { status: 403 });
    const notice = status === "blocked" ? adminNotice({ actor: actorName(session.user), action: "Blocked a MakoBot build", target: `version ${version.slice(0, 40)}` }) : undefined;
    if (!(await setAppVersionStatus(version, status, message, notice))) {
      return NextResponse.json({ error: `There is no version ${version.slice(0, 40)}. Nothing was changed.` }, { status: 404 });
    }
    refreshShownBuild();
    if (notice) sendNoticesSoon();
    return NextResponse.json({ ok: true });
  } catch (err) {
    return NextResponse.json({ error: (err as Error).message }, { status: 500 });
  }
}
