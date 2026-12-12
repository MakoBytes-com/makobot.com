// Automatic build expiry (2026-12-11), checked offline: reads source files only,
// no database, no network, nothing written.
//
//   every place a release happens runs the rule, and the rule keeps its
//   promises: two newer releases, blocked as "Expired", hand blocks untouched,
//   the newest approved public build never withdrawn, an alert in the same
//   transaction, and a failure that never breaks the release itself.
//
//   npm run test:expiry

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(fileURLToPath(new URL(".", import.meta.url)), "..");
const read = (p: string) => readFileSync(join(ROOT, p), "utf8");

const RELEASE_PATHS = [
  "app/api/versions/register/route.ts",
  "app/api/admin/versions/route.ts",
  "app/api/admin/versions/backfill/route.ts",
  "app/api/admin/invites/route.ts",
  "scripts/approve-build.mts",
];

test("every release path runs the expiry rule", () => {
  for (const p of RELEASE_PATHS) {
    assert.match(read(p), /await expireSupersededVersionsSafely\(/, `${p} does not run the expiry rule`);
  }
});

test("the invitations route runs it on approve, after the build is approved", () => {
  const src = read("app/api/admin/invites/route.ts");
  const approve = src.indexOf("await approveBuild(");
  const expire = src.indexOf("await expireSupersededVersionsSafely(");
  assert.ok(approve > 0 && expire > approve, "expiry must run after approveBuild");
});

test("the rule: two newer releases, Expired, one-way, newest approved kept, alert in the same transaction", () => {
  const src = read("lib/version-expiry.ts");
  assert.match(src, /export const KEEP_RELEASES = 2;/);
  assert.match(src, /export const EXPIRED_MESSAGE = "Expired";/);
  // Releases come from both pages, each build number once.
  assert.match(src, /SELECT build_number AS b FROM app_versions\s+UNION\s+SELECT build AS b FROM invite_builds/);
  // Never re-touches a hand block (keeps its own message).
  assert.match(src, /WHERE v\.status <> 'blocked'/);
  // Only approved public builds are withdrawn, never the newest approved one.
  assert.match(src, /WHERE ib\.status = 'approved'\s+AND ib\.build < \(SELECT MAX\(build\) FROM invite_builds WHERE status = 'approved'\)/);
  // Alert saved inside the same transaction, behind a lock.
  assert.match(src, /pg_advisory_xact_lock/);
  assert.match(src, /await insertNoticeTx\(t, notice\)/);
  // Never moves anything back to ok/approved.
  assert.doesNotMatch(src, /SET status = 'ok'|SET status = 'approved'/);
});

test("a hand withdrawal and the rule take turns on the same lock (ChatGPT HIGH)", () => {
  const inv = read("lib/invites.ts");
  assert.match(inv, /export const BUILD_LIST_LOCK = "makobot\.version-expiry";/);
  assert.match(inv, /export async function withdrawBuild[\s\S]*?pg_advisory_xact_lock\(hashtext\(\$\{BUILD_LIST_LOCK\}\)\)[\s\S]*?UPDATE invite_builds SET status = 'withdrawn'/);
  assert.match(read("lib/version-expiry.ts"), /pg_advisory_xact_lock\(hashtext\(\$\{BUILD_LIST_LOCK\}\)\)/);
});

test("the rule can never hang a release (time limits inside its transaction)", () => {
  const src = read("lib/version-expiry.ts");
  assert.match(src, /SET LOCAL lock_timeout = '5s'/);
  assert.match(src, /SET LOCAL statement_timeout = '10s'/);
  // ...and the caller stops waiting even when no connection is free.
  assert.match(src, /export const EXPIRY_DEADLINE_MS = 15_000;/);
  assert.match(src, /return await Promise\.race\(\[run, deadline\]\);/);
});

test("the answer gives each build's status as it is after the rule ran", () => {
  assert.match(read("app/api/versions/register/route.ts"), /status = String\(\(await getAppVersionStatus\(version\)\)\?\.status \?\? status\);/);
  assert.match(read("app/api/admin/versions/backfill/route.ts"), /r\.status = String\(\(await getAppVersionStatus\(r\.version\)\)/);
});

test("a retried registration is not a release (Mark OK holds until a real one)", () => {
  assert.match(read("lib/db.ts"), /RETURNING status, \(xmax = 0\) AS created/);
  assert.match(read("app/api/versions/register/route.ts"), /if \(reg\.created\) \{\s+const expired = await expireSupersededVersionsSafely/);
  assert.match(read("app/api/admin/versions/backfill/route.ts"), /const expired = added \? await expireSupersededVersionsSafely/);
});

test("a failure never turns a release into an error", () => {
  const src = read("lib/version-expiry.ts");
  assert.match(src, /export async function expireSupersededVersionsSafely[\s\S]*?try \{[\s\S]*?catch \(err\)[\s\S]*?return \{ blocked: \[\], withdrawn: \[\] \};/);
});
