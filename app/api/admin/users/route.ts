import { NextRequest, NextResponse } from "next/server";
import { auth } from "@/lib/auth";
import { getAllUsers, setUserAdmin, demoteAdmin, deleteUser, getUserById } from "@/lib/db";

export async function GET(req: NextRequest) {
  const session = await auth();
  if (!session?.user?.isAdmin) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }

  const { searchParams } = new URL(req.url);
  const limit = parseInt(searchParams.get("limit") || "100");
  const offset = parseInt(searchParams.get("offset") || "0");

  const users = await getAllUsers(limit, offset);
  return NextResponse.json({ users });
}

export async function PATCH(req: NextRequest) {
  const session = await auth();
  if (!session?.user?.isAdmin) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }

  const body = await req.json().catch(() => ({}));
  const id = Number(body?.userId);
  const isAdmin = body?.isAdmin;
  if (!Number.isInteger(id) || id <= 0 || typeof isAdmin !== "boolean") {
    return NextResponse.json({ error: "A valid userId and a true/false isAdmin are required." }, { status: 400 });
  }

  // The session carries the signed-in account's users.id (lib/auth.ts binds
  // it at sign-in), so "who am I" never depends on an email lookup.
  const meId = Number(session.user.id);
  if (!Number.isInteger(meId) || meId <= 0) {
    return NextResponse.json({ error: "Sign in again, then retry." }, { status: 403 });
  }

  if (!isAdmin) {
    // Never demote yourself (you would lose /admin mid-session), and never
    // remove the last admin (nobody could get back in until an OWNER_EMAILS
    // sign-in re-promotes one). Checked and applied in one serialised
    // transaction, so two admins demoting each other cannot both succeed.
    const result = await demoteAdmin(id, meId);
    if (result === "self") return NextResponse.json({ error: "You can't remove your own admin access." }, { status: 400 });
    if (result === "not-admin") return NextResponse.json({ error: "Your admin access was removed. Nothing was changed." }, { status: 403 });
    if (result === "missing") return NextResponse.json({ error: "That user no longer exists." }, { status: 404 });
    if (result === "last-admin") {
      return NextResponse.json({ error: "That is the last admin. Make someone else an admin first." }, { status: 400 });
    }
    return NextResponse.json({ ok: true, isAdmin: false });
  }

  const changed = await setUserAdmin(id, true);
  if (!changed) return NextResponse.json({ error: "That user no longer exists." }, { status: 404 });
  return NextResponse.json({ ok: true, isAdmin });
}

export async function DELETE(req: NextRequest) {
  const session = await auth();
  if (!session?.user?.isAdmin) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }

  const { userId } = await req.json();
  const id = Number(userId);
  if (!Number.isInteger(id) || id <= 0) {
    return NextResponse.json({ error: "A valid userId is required" }, { status: 400 });
  }

  // Guard 1: never delete the account you are signed in as. Deleting yourself
  // ends your own session mid-request and, if you were the only admin, locks
  // everyone out of /admin permanently — OWNER_EMAILS would re-promote on the
  // next sign-in, but only after re-creating the account from scratch.
  const meId = Number(session.user.id);
  if (!Number.isInteger(meId) || meId <= 0 || meId === id) {
    return NextResponse.json(
      { error: meId === id ? "You can't delete the account you're signed in as." : "Sign in again, then retry." },
      { status: 400 },
    );
  }

  // Guard 2: admins are protected. Demote first, then delete — makes removing
  // another admin a deliberate two-step rather than one mis-click.
  const target = await getUserById(id);
  if (!target) {
    return NextResponse.json({ error: "That user no longer exists." }, { status: 404 });
  }
  if (target.is_admin) {
    return NextResponse.json(
      { error: "That user is an admin. Turn off their admin access first, then delete." },
      { status: 400 },
    );
  }

  try {
    const removed = await deleteUser(id);
    return NextResponse.json({ ok: true, email: target.email, removed });
  } catch (err) {
    // Most likely a foreign key this schema grew after deleteUser() was written.
    // Say so plainly instead of a bare 500 — the message reaches the admin UI.
    return NextResponse.json(
      { error: `Could not delete this user: ${(err as Error).message}` }, // admin-only route: the reason helps the admin
      { status: 500 },
    );
  }
}
