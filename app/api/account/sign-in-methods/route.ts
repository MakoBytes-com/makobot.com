import { NextRequest, NextResponse } from "next/server";
import { auth } from "@/lib/auth";
import { createLinkIntent, listSignInMethods, unlinkIdentity, type SignInProvider } from "@/lib/db";
import { isSameOrigin, LINK_COOKIE_MAX_AGE, LINK_COOKIE_PATH, LINK_COOKIE_PLAIN, LINK_COOKIE_SECURE } from "@/lib/account-link";
import { rateLimit } from "@/lib/ratelimit";
import { isFreshSignIn, REAUTH_BODY } from "@/lib/fresh-sign-in";
import { sendNoticesSoon } from "@/lib/admin-notice";
import { microsoftSignInConfigured } from "@/lib/microsoft-signin";

/**
 * "Sign-in methods" on /get-key (audit round 1e). Signed in only.
 *   GET    → the providers linked to this account
 *   POST   {provider}             → start linking one (sets the one-time link cookie)
 *   DELETE {provider, accountId}  → unlink one, only while another remains
 * POST and DELETE must come from this site (Origin / Sec-Fetch-Site) and be
 * JSON, and need a sign-in from the last 10 minutes (audit round 2, M3:
 * answered 403 {reauth: true}, and the page offers "Sign in again"). Both
 * email the account (lib/account-notice.ts). See lib/account-link.ts for the
 * whole flow.
 */

export const dynamic = "force-dynamic";
const NO_STORE = { "Cache-Control": "no-store" };

function json(body: unknown, status = 200) {
  return NextResponse.json(body, { status, headers: NO_STORE });
}

async function currentUser(): Promise<{ id: number; fresh: boolean } | null> {
  const session = await auth();
  const id = Number(session?.user?.id);
  return Number.isInteger(id) && id > 0 ? { id, fresh: isFreshSignIn(session?.user?.authAt) } : null;
}

async function currentUserId(): Promise<number | null> {
  return (await currentUser())?.id ?? null;
}

function isProvider(v: unknown): v is SignInProvider {
  return v === "google" || v === "github" || v === "microsoft";
}

async function readJson(req: NextRequest): Promise<Record<string, unknown> | null> {
  if (!(req.headers.get("content-type") || "").toLowerCase().startsWith("application/json")) return null;
  try {
    const body = await req.json();
    return body && typeof body === "object" && !Array.isArray(body) ? (body as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

const UNAVAILABLE = "Sign-in methods aren't available right now. Try again later.";

export async function GET() {
  const userId = await currentUserId();
  if (!userId) return json({ error: "Sign in first." }, 401);
  try {
    const methods = await listSignInMethods(userId);
    return json({ methods: methods.map((m) => ({ provider: m.provider, accountId: m.accountId, email: m.email })) });
  } catch (err) {
    console.error("[account] listing sign-in methods failed:", err);
    return json({ error: UNAVAILABLE }, 503);
  }
}

export async function POST(req: NextRequest) {
  if (!isSameOrigin(req)) return json({ error: "Forbidden" }, 403);
  const me = await currentUser();
  if (!me) return json({ error: "Sign in first." }, 401);
  if (!me.fresh) return json(REAUTH_BODY, 403);
  const userId = me.id;
  const body = await readJson(req);
  if (!body || !isProvider(body.provider)) return json({ error: "Choose Google, GitHub or Microsoft." }, 400);
  if (body.provider === "microsoft" && !microsoftSignInConfigured()) return json({ error: "Microsoft sign-in isn't available on this site right now." }, 400);
  if (!rateLimit(`link-start:${userId}`, 10, 10 * 60_000).ok) return json({ error: "Too many tries. Wait a few minutes." }, 429);

  let token: string;
  try {
    token = await createLinkIntent(userId, body.provider);
  } catch (err) {
    console.error("[account] could not start linking:", err);
    return json({ error: UNAVAILABLE }, 503);
  }
  const secure = new URL(req.url).protocol === "https:";
  const res = json({ ok: true });
  res.cookies.set({
    name: secure ? LINK_COOKIE_SECURE : LINK_COOKIE_PLAIN,
    value: token,
    httpOnly: true,
    secure,
    sameSite: "lax",
    path: LINK_COOKIE_PATH,
    maxAge: LINK_COOKIE_MAX_AGE,
  });
  return res;
}

export async function DELETE(req: NextRequest) {
  if (!isSameOrigin(req)) return json({ error: "Forbidden" }, 403);
  const me = await currentUser();
  if (!me) return json({ error: "Sign in first." }, 401);
  if (!me.fresh) return json(REAUTH_BODY, 403);
  const userId = me.id;
  const body = await readJson(req);
  if (!body || !isProvider(body.provider) || typeof body.accountId !== "string" || !/^[0-9A-Za-z_-]{1,255}$/.test(body.accountId)) {
    return json({ error: "Unknown sign-in method." }, 400);
  }
  try {
    const r = await unlinkIdentity(userId, body.provider, body.accountId);
    if (r === "last") return json({ error: "You need at least one way to sign in. Link another method first." }, 409);
    if (r === "not-found") return json({ error: "That sign-in method isn't linked to your account." }, 404);
    // The account's notice was queued in the unlink's own transaction (round 3l); sent now, retried by the cron.
    sendNoticesSoon();
    return json({ ok: true });
  } catch (err) {
    console.error("[account] unlink failed:", err);
    return json({ error: UNAVAILABLE }, 503);
  }
}
