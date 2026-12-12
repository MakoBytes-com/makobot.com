import { NextRequest, NextResponse } from "next/server";
import { auth } from "@/lib/auth";
import { getAllUsers, getUserForAdmin, deleteUser } from "@/lib/db";
import { badJsonBody, badPaging, readJsonObject, readPaging, refuseUnlessSameOriginJson } from "@/lib/request-guard";
import { actorName, adminNotice, sendNoticesSoon } from "@/lib/admin-notice";

export async function GET(req: NextRequest) {
  const session = await auth();
  if (!session?.user?.isAdmin) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }

  // One account by id (audit round 3n), for a link to "user N" from Admin > Support.
  const idParam = new URL(req.url).searchParams.get("id");
  if (idParam !== null) {
    const id = /^[1-9][0-9]{0,9}$/.test(idParam) ? Number(idParam) : NaN;
    if (!Number.isSafeInteger(id)) return NextResponse.json({ error: "A valid user id is required." }, { status: 400 });
    const user = await getUserForAdmin(id);
    if (!user) return NextResponse.json({ error: "That user no longer exists.", users: [] }, { status: 404 });
    return NextResponse.json({ users: [user] });
  }

  // Whole numbers in range, or a 400 (audit round 3, Claude L6).
  const paging = readPaging(req.url);
  if (!paging) return badPaging();
  const { limit, offset } = paging;

  const users = await getAllUsers(limit, offset);
  return NextResponse.json({ users });
}

export async function PATCH(req: NextRequest) {
  const refused = refuseUnlessSameOriginJson(req);
  if (refused) return refused;
  const session = await auth();
  if (!session?.user?.isAdmin) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }
  // Admin access can no longer be granted or removed here (2026-12-11):
  // it comes only from the site owner's Microsoft sign-in
  // (lib/microsoft-signin.ts ADMIN_MICROSOFT_OID), which also clears the flag
  // on every other account (lib/db.ts makeSoleAdmin). Nothing is changed.
  return NextResponse.json(
    { error: "Admin access comes only from the site owner's Microsoft sign-in. It can't be changed here, and nothing was changed." },
    { status: 409 },
  );
}

export async function DELETE(req: NextRequest) {
  const refused = refuseUnlessSameOriginJson(req);
  if (refused) return refused;
  const session = await auth();
  if (!session?.user?.isAdmin) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }

  const body = await readJsonObject(req);
  if (!body) return badJsonBody();
  const id = Number(body?.userId);
  if (!Number.isInteger(id) || id <= 0) {
    return NextResponse.json({ error: "A valid userId is required" }, { status: 400 });
  }

  // Guard 1: never delete the account you are signed in as. Deleting yourself
  // ends your own session mid-request (the admin is whoever holds the admin
  // Microsoft account, so the next sign-in would make a new account).
  const meId = Number(session.user.id);
  if (!Number.isInteger(meId) || meId <= 0 || meId === id) {
    return NextResponse.json(
      { error: meId === id ? "You can't delete the account you're signed in as." : "Sign in again, then retry." },
      { status: 400 },
    );
  }

  // Deleting an account cannot be undone: ALERT_EMAIL is told (audit round 3,
  // Claude M2). The admin session itself lasts only 12 hours after the
  // Microsoft sign-in (lib/microsoft-signin.ts).

  // Guard 2: the admin account is protected.
  // Checked inside deleteUser's transaction, under the admin-membership lock
  // with the row locked, so a promotion racing this delete cannot slip in
  // between the check and the delete (ChatGPT round 2, M3).
  try {
    // The notice is saved in deleteUser's own transaction: it exists exactly
    // when the account was deleted (audit round 3j), then is sent.
    const actor = actorName(session.user);
    const r = await deleteUser(id, meId, (keysRevoked) => adminNotice({ actor, action: "Deleted a user account", target: `user ${id} (${keysRevoked} key(s) revoked)` }));
    if (!r.ok) {
      if (r.reason === "missing") return NextResponse.json({ error: "That user no longer exists." }, { status: 404 });
      if (r.reason === "admin") {
        return NextResponse.json({ error: "That account is the site's admin and can't be deleted." }, { status: 400 });
      }
      return NextResponse.json({ error: "You can't delete the account you're signed in as." }, { status: 400 });
    }
    sendNoticesSoon();
    return NextResponse.json({ ok: true, email: r.email, removed: { keysRevoked: r.keysRevoked, downloadsDetached: r.downloadsDetached } });
  } catch (err) {
    // Most likely a foreign key this schema grew after deleteUser() was written.
    // Say so plainly instead of a bare 500 — the message reaches the admin UI.
    return NextResponse.json(
      { error: `Could not delete this user: ${(err as Error).message}` }, // admin-only route: the reason helps the admin
      { status: 500 },
    );
  }
}
