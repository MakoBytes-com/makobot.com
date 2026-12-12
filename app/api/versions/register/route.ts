import { NextRequest, NextResponse } from "next/server";
import { createHash, timingSafeEqual } from "node:crypto";
import { ensureAppVersionsTable, registerAppVersion, getAppVersionStatus } from "@/lib/db";
import { readJsonFields } from "@/lib/request-guard";
import { expireSupersededVersionsSafely, changedAnything } from "@/lib/version-expiry";
import { sendNoticesSoon } from "@/lib/admin-notice";

// Secret-gated version registration for the publish pipeline.
//
// The App Versions / kill-switch registry (app/admin/versions) is otherwise
// a MANUAL list — new builds only appeared if someone clicked "+ Register
// Version". As of Build 316, publish.ps1 POSTs here after every successful
// publish so the registry (and the /api/app-status "latest version" the
// desktop client polls) stays current on its own.
//
// Auth: a dedicated VERSION_REGISTER_KEY secret via the x-register-key
// header — a script can't hold a NextAuth admin session, so the
// session-gated /api/admin/versions POST isn't reachable from the pipeline.
// Registering adds a NEW build as "ok" and never changes the status of one
// it already has (lib/db.ts registerAppVersion): deprecating, blocking and
// unblocking stay deliberate human actions in the admin UI, so a retried or
// repeated publish can never silently lift a block (audit 2026-12-10).

function sameSecret(given: string | null, want: string): boolean {
  // Compare fixed-length digests in constant time, so neither the length nor
  // the first wrong character leaks through the response time.
  const a = createHash("sha256").update(given ?? "").digest();
  const b = createHash("sha256").update(want).digest();
  return timingSafeEqual(a, b);
}

export async function POST(req: NextRequest) {
  const want = process.env.VERSION_REGISTER_KEY;
  if (!want || !sameSecret(req.headers.get("x-register-key"), want)) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }

  try {
    const body = await readJsonFields(req);
    const version = String(body.version || "").trim();
    const buildNumber = parseInt(body.buildNumber);
    if (!version || !Number.isFinite(buildNumber)) {
      return NextResponse.json(
        { error: "version (string) and buildNumber (int) are required" },
        { status: 400 },
      );
    }

    if (version.length > 50) return NextResponse.json({ error: "version is too long" }, { status: 400 });
    await ensureAppVersionsTable();
    const reg = await registerAppVersion(version, buildNumber);
    let status = reg.status;
    // A NEW release: builds with two newer releases expire (lib/version-expiry.ts).
    // A retried registration is not a release, so it never re-blocks a build
    // someone has marked OK since.
    if (reg.created) {
      const expired = await expireSupersededVersionsSafely(`build ${buildNumber} was published`);
      if (changedAnything(expired)) sendNoticesSoon();
      // This build may now be expired, by this run or by another release
      // running at the same moment, so answer with its status as it is now.
      status = String((await getAppVersionStatus(version))?.status ?? status);
    }
    // Deliberately NOT refreshing the public build number here: this route is
    // called by PRIVATE publishes too, and the public site shows only builds
    // approved at /admin/invites (lib/build.ts).
    // status tells the pipeline when it re-registered a build that is blocked or deprecated.
    return NextResponse.json({ ok: true, version, buildNumber, status });
  } catch (err) {
    console.error("[versions/register] failed:", err);
    return NextResponse.json({ error: "Registration failed on the server." }, { status: 500 });
  }
}
