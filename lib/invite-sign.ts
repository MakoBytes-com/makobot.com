import "server-only";
import { createPrivateKey, sign as edSign } from "node:crypto";
import { ml_dsa65 } from "@noble/post-quantum/ml-dsa.js";

/* Every answer this site gives an invited copy of MakoBot (activation, check-in)
 * is signed twice: Ed25519, and NIST's post-quantum ML-DSA-65 (FIPS 204). The app
 * holds both public keys (MakoBot src/invitekeys.js) and acts on an answer only
 * when BOTH signatures check, so a forged "you are still allowed" (or a forged
 * "you are switched off") needs both broken at once, the hybrid CNSA 2.0 asks for.
 *
 * The signed bytes are the UTF-8 of DOMAIN + the JSON text sent as `p`, so the
 * app verifies exactly what it then parses. The private halves come from the
 * environment variables INVITE_SIGN_ED25519 (PKCS#8 DER,
 * base64) and INVITE_SIGN_MLDSA_SEED (32-byte seed, base64), production only. */

export const SIGN_DOMAIN = "makobot-invite-v1\n";

let cached: { ed: ReturnType<typeof createPrivateKey>; ml: Uint8Array } | null = null;

function keys() {
  if (cached) return cached;
  const edB64 = process.env.INVITE_SIGN_ED25519;
  const seedB64 = process.env.INVITE_SIGN_MLDSA_SEED;
  if (!edB64 || !seedB64) throw new Error("Invitation signing keys are not set on this server.");
  const ed = createPrivateKey({ key: Buffer.from(edB64, "base64"), format: "der", type: "pkcs8" });
  const seed = Buffer.from(seedB64, "base64");
  if (seed.length !== 32) throw new Error("INVITE_SIGN_MLDSA_SEED must be 32 bytes.");
  const ml = ml_dsa65.keygen(new Uint8Array(seed)).secretKey;
  cached = { ed, ml };
  return cached;
}

export type Signed = { p: string; ed: string; ml: string };

export function signPayload(payload: Record<string, unknown>): Signed {
  const k = keys();
  const p = JSON.stringify(payload);
  const msg = Buffer.from(SIGN_DOMAIN + p, "utf8");
  const ed = edSign(null, msg, k.ed).toString("base64");
  const ml = Buffer.from(ml_dsa65.sign(new Uint8Array(msg), k.ml)).toString("base64");
  return { p, ed, ml };
}

/** Same rules as the invitation check-in's ID_RX: what MakoBot sends as a nonce (18 random bytes, base64url = 24 chars). */
export const NONCE_RX = /^[A-Za-z0-9_-]{16,64}$/;

/**
 * The signed form of an /api/app-status (kill switch) answer. Same keys, same
 * domain prefix and same { p, ed, ml } shape as the check-in. The payload
 * names the exact build and echoes the nonce the copy sent with this request,
 * with the signing time in milliseconds, so it cannot be replayed to another
 * build, another request, or more than an hour later. MakoBot's
 * shell/src/killswitch.js verifySignedStatus() checks exactly:
 *   SIGN_DOMAIN + p verified by BOTH keys; p = { v: 1, kind: "app-status",
 *   version (=== the build that asked), nonce (=== the one it sent), status,
 *   iat (within 1 hour of its clock) }.
 * Test: tests/app-status-signing.test.mts.
 */
export function signAppStatus(a: { version: string; nonce: string; status: string; now?: number }): Signed {
  if (!a.version || !NONCE_RX.test(a.nonce)) throw new Error("A version and a well-formed nonce are required.");
  return signPayload({ v: 1, kind: "app-status", version: a.version, nonce: a.nonce, status: a.status, iat: a.now ?? Date.now() });
}
