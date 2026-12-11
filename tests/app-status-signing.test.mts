// The kill switch's signed "blocked" (audit round 1b, 2026-12-11).
//
// Signs with the site's real code (lib/invite-sign.ts signAppStatus) using
// FIXED TEST-ONLY keys, then verifies with the same rules MakoBot's
// shell/src/killswitch.js verifySignedStatus() applies. When the MakoBot
// repository is next door (C:\Dev\MakoBot), the app's real verifier is run
// against the same signed answers too, so a change on either side that breaks
// the pair fails here.
//
//   npm run test:signing
//   (node --conditions=react-server --test tests/app-status-signing.test.mts)

import { test } from "node:test";
import assert from "node:assert/strict";
import { createPrivateKey, createPublicKey, verify as edVerify } from "node:crypto";
import { existsSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { ml_dsa65 } from "@noble/post-quantum/ml-dsa.js";

// TEST-ONLY key material: fixed seeds so every run uses the same vectors.
// They sign nothing real; production keys live only in Vercel's environment.
const ED_SEED = Buffer.alloc(32, 0x11);
const ML_SEED = Buffer.alloc(32, 0x22);
const edPriv = createPrivateKey({ key: Buffer.concat([Buffer.from("302e020100300506032b657004220420", "hex"), ED_SEED]), format: "der", type: "pkcs8" });
const edPub = createPublicKey(edPriv);
const mlPub = ml_dsa65.keygen(new Uint8Array(ML_SEED)).publicKey;
process.env.INVITE_SIGN_ED25519 = edPriv.export({ format: "der", type: "pkcs8" }).toString("base64");
process.env.INVITE_SIGN_MLDSA_SEED = ML_SEED.toString("base64");

// Loaded by URL so tsc does not need allowImportingTsExtensions; Node runs the
// .ts directly (type stripping). Typed from the module itself.
type SignMod = typeof import("../lib/invite-sign");
const { signAppStatus, SIGN_DOMAIN }: SignMod = await import(new URL("../lib/invite-sign.ts", import.meta.url).href);

// The fixed vector.
const VERSION = "3.0.0.473";
const NONCE = "AbCdEfGhIjKlMnOpQrStUvWx"; // 24 chars, like randomBytes(18).base64url
const IAT = 1_796_968_800_000; // 2026-12-11 (ms)

// MakoBot's rules, mirrored from shell/src/killswitch.js verifySignedStatus.
function verifyLikeTheApp(signed: { p: string; ed: string; ml: string }, { version, nonce, now }: { version: string; nonce: string; now: number }) {
  try {
    if (!signed || typeof signed.p !== "string" || typeof signed.ed !== "string" || typeof signed.ml !== "string") return null;
    const msg = Buffer.from(SIGN_DOMAIN + signed.p, "utf8");
    if (!edVerify(null, msg, edPub, Buffer.from(signed.ed, "base64"))) return null;
    if (!ml_dsa65.verify(new Uint8Array(Buffer.from(signed.ml, "base64")), new Uint8Array(msg), mlPub)) return null;
    const p = JSON.parse(signed.p);
    if (p?.v !== 1 || p.kind !== "app-status") return null;
    if (String(p.version) !== String(version)) return null;
    if (!nonce || p.nonce !== nonce) return null;
    if (!Number.isFinite(p.iat) || Math.abs(now - p.iat) > 60 * 60 * 1000) return null;
    return p;
  } catch {
    return null;
  }
}

const signed = signAppStatus({ version: VERSION, nonce: NONCE, status: "blocked", now: IAT });

test("the payload is exactly what the app expects", () => {
  assert.equal(SIGN_DOMAIN, "makobot-invite-v1\n");
  assert.deepEqual(JSON.parse(signed.p), { v: 1, kind: "app-status", version: VERSION, nonce: NONCE, status: "blocked", iat: IAT });
});

test("Ed25519 over the fixed vector is deterministic", () => {
  const again = signAppStatus({ version: VERSION, nonce: NONCE, status: "blocked", now: IAT });
  assert.equal(again.p, signed.p);
  assert.equal(again.ed, signed.ed);
});

test("a signed blocked verifies for this build, this nonce, within the hour", () => {
  const p = verifyLikeTheApp(signed, { version: VERSION, nonce: NONCE, now: IAT + 59 * 60_000 });
  assert.equal(p?.status, "blocked");
});

test("replays and forgeries are refused", () => {
  assert.equal(verifyLikeTheApp(signed, { version: "3.0.0.474", nonce: NONCE, now: IAT }), null, "another build");
  assert.equal(verifyLikeTheApp(signed, { version: VERSION, nonce: "ZZZZZZZZZZZZZZZZZZZZZZZZ", now: IAT }), null, "another request's nonce");
  assert.equal(verifyLikeTheApp(signed, { version: VERSION, nonce: NONCE, now: IAT + 61 * 60_000 }), null, "stale");
  const tampered = { ...signed, p: signed.p.replace('"blocked"', '"blockeD"') };
  assert.equal(verifyLikeTheApp(tampered, { version: VERSION, nonce: NONCE, now: IAT }), null, "changed payload");
  assert.equal(verifyLikeTheApp({ ...signed, ml: Buffer.alloc(3309).toString("base64") }, { version: VERSION, nonce: NONCE, now: IAT }), null, "ML-DSA signature missing");
  assert.equal(verifyLikeTheApp({ ...signed, ed: Buffer.alloc(64).toString("base64") }, { version: VERSION, nonce: NONCE, now: IAT }), null, "Ed25519 signature missing");
});

test("a malformed nonce is refused before anything is signed", () => {
  assert.throws(() => signAppStatus({ version: VERSION, nonce: "short", status: "blocked", now: IAT }));
  assert.throws(() => signAppStatus({ version: "", nonce: NONCE, status: "blocked", now: IAT }));
});

const DESKTOP = "C:/Dev/MakoBot/shell/src/killswitch.js";
test("MakoBot's own verifier accepts it (when the MakoBot repo is present)", { skip: !existsSync(DESKTOP) && "MakoBot repo not present" }, async () => {
  const ks = await import(pathToFileURL(DESKTOP).href);
  const keys = { ed: edPub, ml: mlPub };
  const p = ks.verifySignedStatus(signed, { version: VERSION, nonce: NONCE, now: IAT + 1000, keys });
  assert.equal(p?.status, "blocked");
  assert.equal(ks.verifySignedStatus(signed, { version: "3.0.0.474", nonce: NONCE, now: IAT, keys }), null);
  assert.equal(ks.verifySignedStatus(signed, { version: VERSION, nonce: "ZZZZZZZZZZZZZZZZZZZZZZZZ", now: IAT, keys }), null);
  assert.equal(ks.verifySignedStatus(signed, { version: VERSION, nonce: NONCE, now: IAT + 2 * 3600_000, keys }), null);
  // Its real keys must NOT accept a test-key signature.
  assert.equal(ks.verifySignedStatus(signed, { version: VERSION, nonce: NONCE, now: IAT }), null);
  // And the full ask() path: a signed "blocked" from this route's shape pauses work.
  const answer = await ks.ask(VERSION, {
    keys,
    now: () => IAT + 1000,
    fetchImpl: async (url: string) => {
      const n = new URL(url).searchParams.get("nonce")!;
      const body = { currentVersion: VERSION, status: "blocked", message: null, latestVersion: null, downloadUrl: "https://www.makobot.com/api/download", signed: signAppStatus({ version: VERSION, nonce: n, status: "blocked", now: IAT }) };
      return { ok: true, json: async () => body };
    },
  });
  assert.equal(answer.status, "blocked");
  assert.equal(ks.stopsWork(answer.status), true);
});
