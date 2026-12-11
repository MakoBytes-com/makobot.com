import { NextRequest, NextResponse } from "next/server";
import { auth } from "@/lib/auth";
import { bumpSessionVersion } from "@/lib/db";
import { refuseUnlessSameOriginJson } from "@/lib/request-guard";
import { rateLimit } from "@/lib/ratelimit";
import { sendNoticesSoon } from "@/lib/admin-notice";

/**
 * "Sign out everywhere" (audit round 2, M3). Moves the account's
 * session_version on, so every session of it, on every device and including
 * a copied cookie, fails its next re-check (lib/session-check.ts) and is
 * signed out. This browser is signed out too; the page then reloads to the
 * sign-in buttons. Same-origin JSON POST, signed in only. No fresh sign-in
 * is needed: it only ever takes access away.
 */

export const dynamic = "force-dynamic";
const NO_STORE = { "Cache-Control": "no-store" };

export async function POST(req: NextRequest) {
  const refused = refuseUnlessSameOriginJson(req);
  if (refused) return refused;
  const session = await auth();
  const userId = Number(session?.user?.id);
  if (!Number.isInteger(userId) || userId <= 0) return NextResponse.json({ error: "Sign in first." }, { status: 401, headers: NO_STORE });
  if (!rateLimit(`sign-out-everywhere:${userId}`, 5, 10 * 60_000).ok) {
    return NextResponse.json({ error: "Too many tries. Wait a few minutes." }, { status: 429, headers: NO_STORE });
  }
  try {
    if (!(await bumpSessionVersion(userId))) return NextResponse.json({ error: "That account no longer exists." }, { status: 404, headers: NO_STORE });
  } catch (err) {
    console.error("[account] sign out everywhere failed:", err);
    return NextResponse.json({ error: "That didn't work. Try again in a minute." }, { status: 503, headers: NO_STORE });
  }
  console.log(`[auth] SIGNED OUT EVERYWHERE: user ${userId}.`);
  // The account's notice was queued in the same transaction (round 3l); sent now, retried by the cron.
  sendNoticesSoon();
  return NextResponse.json({ ok: true }, { headers: NO_STORE });
}
