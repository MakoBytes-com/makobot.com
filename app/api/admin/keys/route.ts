import { NextRequest, NextResponse } from "next/server";
import { auth } from "@/lib/auth";
import { ensureUpdateEventsTable, getAllKeys, updateKeyStatus, updateKeyTier } from "@/lib/db";
import { badJsonBody, badPaging, readJsonObject, readPaging, refuseUnlessSameOriginJson } from "@/lib/request-guard";
import { isFreshSignIn, REAUTH_BODY } from "@/lib/fresh-sign-in";
import { actorName, adminNotice, sendNoticesSoon } from "@/lib/admin-notice";

export async function GET(req: NextRequest) {
  const session = await auth();
  if (!session?.user?.isAdmin) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }

  // Whole numbers in range, or a 400 (audit round 3, Claude L6).
  const paging = readPaging(req.url);
  if (!paging) return badPaging();
  const { limit, offset } = paging;

  // getAllKeys joins update_events; make sure it exists on a fresh database
  // (normally created lazily by /api/update-installed).
  await ensureUpdateEventsTable();
  const keys = await getAllKeys(limit, offset);
  return NextResponse.json({ keys });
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
  const id = Number(body?.keyId);
  const status = body?.status;
  const tier = body?.tier;
  if (!Number.isInteger(id) || id <= 0) return NextResponse.json({ error: "A valid keyId is required." }, { status: 400 });
  if (status !== undefined && status !== "active" && status !== "revoked") {
    return NextResponse.json({ error: "status must be active or revoked." }, { status: 400 });
  }
  if (tier !== undefined && tier !== "free" && tier !== "pro") {
    return NextResponse.json({ error: "tier must be free or pro." }, { status: 400 });
  }
  if (status === undefined && tier === undefined) return NextResponse.json({ error: "Nothing to change." }, { status: 400 });
  // Revoking a key stops that copy of MakoBot: a sign-in from the last 10
  // minutes, and ALERT_EMAIL is told (audit round 3, Claude M2).
  if (status === "revoked" && !isFreshSignIn(session.user.authAt)) return NextResponse.json(REAUTH_BODY, { status: 403 });

  // A revoke's notice is saved in the same transaction as the revoke (audit round 3j), then sent.
  const notice = status === "revoked" ? adminNotice({ actor: actorName(session.user), action: "Revoked a licence key", target: `key ${id}` }) : undefined;
  if (status && !(await updateKeyStatus(id, status, notice))) return NextResponse.json({ error: "That key no longer exists." }, { status: 404 });
  if (notice) sendNoticesSoon();
  if (tier && !(await updateKeyTier(id, tier))) return NextResponse.json({ error: "That key no longer exists." }, { status: 404 });

  return NextResponse.json({ ok: true, status, tier });
}
