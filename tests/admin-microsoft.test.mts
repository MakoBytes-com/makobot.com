// The one admin (2026-12-11): only the configured Mako Logics Microsoft
// account, for 12 hours after its sign-in. Checked offline: no database, no
// network. The ids below are made up for the test.
//
//   npm run test:admin
//   (node --test tests/admin-microsoft.test.mts)

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = join(fileURLToPath(new URL(".", import.meta.url)), "..");
const read = (p: string) => readFileSync(join(ROOT, p), "utf8");

const TENANT = "11111111-2222-3333-4444-555555555555";
const ADMIN = "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee";
const OTHER = "99999999-8888-7777-6666-555555555555";
const PERSONAL_TENANT = "9188040d-6c67-4c5b-b112-36a304b66dad"; // Microsoft's tenant for personal accounts

process.env.AUTH_MICROSOFT_ENTRA_ID_ID = "test-client";
process.env.AUTH_MICROSOFT_ENTRA_ID_SECRET = "test-secret";
process.env.AUTH_MICROSOFT_ENTRA_ID_ISSUER = `https://login.microsoftonline.com/${TENANT}/v2.0`;
process.env.ADMIN_MICROSOFT_OID = ADMIN.toUpperCase();

type Mod = typeof import("../lib/microsoft-signin");
const ms: Mod = await import(pathToFileURL(join(ROOT, "lib/microsoft-signin.ts")).href);

test("sign-in goes through the common endpoint, so any Microsoft account can use it", () => {
  const cfg = ms.microsoftConfig();
  assert.ok(cfg);
  assert.equal(cfg.issuer, "https://login.microsoftonline.com/common/v2.0");
  assert.equal(cfg.tenantId, TENANT);
});

test("only the configured account in our tenant, as a member, is the admin", () => {
  assert.equal(ms.isAdminMicrosoftAccount({ tid: TENANT, oid: ADMIN, acct: 0 }), true);
  assert.equal(ms.isAdminMicrosoftAccount({ tid: TENANT.toUpperCase(), oid: ADMIN, acct: "0" }), true);
  // Someone else in Mako Logics
  assert.equal(ms.isAdminMicrosoftAccount({ tid: TENANT, oid: OTHER, acct: 0 }), false);
  // A guest in our tenant, or the claim missing: never
  assert.equal(ms.isAdminMicrosoftAccount({ tid: TENANT, oid: ADMIN, acct: 1 }), false);
  assert.equal(ms.isAdminMicrosoftAccount({ tid: TENANT, oid: ADMIN }), false);
  // The same object id from another tenant or a personal account: never
  assert.equal(ms.isAdminMicrosoftAccount({ tid: PERSONAL_TENANT, oid: ADMIN, acct: 0 }), false);
  assert.equal(ms.isAdminMicrosoftAccount({ tid: OTHER, oid: ADMIN, acct: 0 }), false);
  assert.equal(ms.isAdminMicrosoftAccount({}), false);
});

test("a personal Microsoft address is never treated as proven", () => {
  assert.equal(ms.microsoftEmailIsTrusted("someone@outlook.com", { tid: PERSONAL_TENANT, acct: 0 }), false);
  assert.equal(ms.microsoftEmailIsTrusted("someone@makologics.com", { tid: PERSONAL_TENANT, acct: 0 }), false);
  assert.equal(ms.microsoftEmailIsTrusted("staff@makologics.com", { tid: TENANT, acct: 0 }), true);
});

test("admin rights last 12 hours after the Microsoft sign-in, then stop", () => {
  const now = Date.UTC(2026, 11, 11, 12, 0, 0);
  const at = now / 1000;
  assert.equal(ms.ADMIN_SESSION_SECONDS, 12 * 60 * 60);
  assert.equal(ms.adminSessionStillValid(ADMIN, at, now), true);
  assert.equal(ms.adminSessionStillValid(ADMIN, at - ms.ADMIN_SESSION_SECONDS + 1, now), true);
  assert.equal(ms.adminSessionStillValid(ADMIN, at - ms.ADMIN_SESSION_SECONDS - 1, now), false);
  // No sign-in time, a nonsense one, or one in the future
  assert.equal(ms.adminSessionStillValid(ADMIN, undefined, now), false);
  assert.equal(ms.adminSessionStillValid(ADMIN, 0, now), false);
  assert.equal(ms.adminSessionStillValid(ADMIN, at + 3600, now), false);
  // A session recorded for someone else, or none
  assert.equal(ms.adminSessionStillValid(OTHER, at, now), false);
  assert.equal(ms.adminSessionStillValid(undefined, at, now), false);
});

test("with no admin configured, nobody is an admin", () => {
  const saved = process.env.ADMIN_MICROSOFT_OID;
  try {
    for (const v of ["", "not-a-guid"]) {
      process.env.ADMIN_MICROSOFT_OID = v;
      assert.equal(ms.isAdminMicrosoftAccount({ tid: TENANT, oid: ADMIN, acct: 0 }), false);
      assert.equal(ms.adminSessionStillValid(ADMIN, Date.now() / 1000), false);
    }
  } finally {
    process.env.ADMIN_MICROSOFT_OID = saved;
  }
});

test("changing the configured admin takes admin from an existing session", () => {
  const saved = process.env.ADMIN_MICROSOFT_OID;
  try {
    process.env.ADMIN_MICROSOFT_OID = OTHER;
    assert.equal(ms.adminSessionStillValid(ADMIN, Date.now() / 1000), false);
  } finally {
    process.env.ADMIN_MICROSOFT_OID = saved;
  }
});

test("admin comes only from the Microsoft check: no email list, no grant button", () => {
  const auth = read("lib/auth.ts");
  assert.doesNotMatch(auth, /process\.env\.OWNER_EMAILS/);
  assert.match(auth, /provider === "microsoft" && isAdminMicrosoftAccount\(p\)/);
  assert.match(auth, /claims\.idp\.startsWith\("microsoft:"\) && adminSessionStillValid\(/);
  const users = read("app/api/admin/users/route.ts");
  assert.doesNotMatch(users, /setUserAdmin|demoteAdmin/);
  assert.doesNotMatch(read("lib/db.ts"), /export async function (setUserAdmin|demoteAdmin|promoteOwnerIfBound)/);
});
