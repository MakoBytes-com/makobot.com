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
