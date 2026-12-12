import { NextResponse } from "next/server";
import { auth } from "@/lib/auth";
import { ensureAppVersionsTable, registerAppVersion, getAppVersionStatus } from "@/lib/db";
import { refuseUnlessSameOriginJson } from "@/lib/request-guard";
import { expireSupersededVersionsSafely, changedAnything } from "@/lib/version-expiry";
import { sendNoticesSoon } from "@/lib/admin-notice";

// One-shot backfill of Builds 88-103 into the kill-switch registry.
// Idempotent: re-run safely. A version already in the registry keeps the
// status and message it has (registerAppVersion), so re-running this can
// never silently lift a block set since.
// Hit this once after deploying Build 103 to seed the table.

const BUILDS = [
  { build: 88,  status: "deprecated" as const },
  { build: 89,  status: "deprecated" as const },
  { build: 90,  status: "deprecated" as const },
  { build: 91,  status: "deprecated" as const },
  { build: 92,  status: "deprecated" as const },
  { build: 93,  status: "deprecated" as const },
  { build: 94,  status: "deprecated" as const },
  { build: 95,  status: "deprecated" as const },
  { build: 96,  status: "deprecated" as const },
  { build: 97,  status: "deprecated" as const },
  { build: 98,  status: "deprecated" as const },
  { build: 99,  status: "deprecated" as const },
  { build: 100, status: "deprecated" as const },
  { build: 101, status: "deprecated" as const },
  { build: 102, status: "deprecated" as const },
  { build: 103, status: "ok"         as const },
];

export async function POST(req: Request) {
  // Same-origin JSON only (audit round 2, L2; lib/request-guard.ts).
  const refused = refuseUnlessSameOriginJson(req, { body: false });
  if (refused) return refused;
  const session = await auth();
  if (!session?.user?.isAdmin) return NextResponse.json({ error: "Forbidden" }, { status: 403 });

  await ensureAppVersionsTable();

  const results: Array<{ version: string; build: number; status: string }> = [];
  let added = false;
  for (const b of BUILDS) {
    const version = `2.0.0.${b.build}`;
    const message = b.status === "deprecated" ? "Please update — Build 103 is current." : null;
    const reg = await registerAppVersion(version, b.build, { status: b.status, message });
    added ||= reg.created;
    results.push({ version, build: b.build, status: reg.status });
  }
  // Only when it added a build (a re-run is not a release): builds with two
  // newer releases expire (lib/version-expiry.ts).
  const expired = added ? await expireSupersededVersionsSafely("the old-build backfill") : { blocked: [], withdrawn: [] };
  if (changedAnything(expired)) sendNoticesSoon();
  // Report each build's status as it is now, after any run of the rule.
  if (added) for (const r of results) r.status = String((await getAppVersionStatus(r.version))?.status ?? r.status);

  return NextResponse.json({ ok: true, count: results.length, results, expired });
}
