import "server-only";
import { createHash, createHmac } from "node:crypto";

/* Invitation installers live in a private Cloudflare R2 bucket of their own
 * (makobot-invite-releases, created 2026-12-09). Nothing in it is public: an
 * invited person gets a link that works for ten minutes, signed here. The token
 * this site holds can only READ that one bucket (Cloudflare token "makobot.com
 * invite downloads (read only)"); uploads come from the build machine with a
 * separate write token (MakoBot publish.ps1 -Edition public).
 *
 * Plain AWS Signature Version 4 against R2's S3 endpoint, no SDK, same as
 * makopulse-rmm/lib/r2.ts. */

const REGION = "auto";
const SERVICE = "s3";

function cfg() {
  const account = process.env.R2_ACCOUNT_ID;
  const bucket = process.env.R2_INVITE_BUCKET;
  const keyId = process.env.R2_INVITE_ACCESS_KEY_ID;
  const secret = process.env.R2_INVITE_SECRET_ACCESS_KEY;
  if (!account || !bucket || !keyId || !secret) throw new Error("Invitation download storage is not set up on this server.");
  return { host: `${account}.r2.cloudflarestorage.com`, bucket, keyId, secret };
}

const sha256hex = (b: Buffer | string) => createHash("sha256").update(b).digest("hex");
const hmac = (k: Buffer | string, s: string) => createHmac("sha256", k).update(s, "utf8").digest();

/* Object names are written by the build script only: "builds/<n>/MakoBot-Invite-Setup.exe".
   Anything else is refused, so a name can never smuggle "../" or query text into a URL. */
export function checkObjectKey(key: string): string {
  if (!/^builds\/\d{1,6}\/[A-Za-z0-9._-]{1,80}$/.test(key) || key.includes("..")) throw new Error("bad storage key");
  return key;
}

function stamp(now = new Date()) {
  const iso = now.toISOString().replace(/[:-]|\.\d{3}/g, "");
  return { amzDate: iso, day: iso.slice(0, 8) };
}

function signingKey(secret: string, day: string) {
  return hmac(hmac(hmac(hmac(`AWS4${secret}`, day), REGION), SERVICE), "aws4_request");
}

const enc = (s: string) => encodeURIComponent(s).replace(/[!'()*]/g, (ch) => "%" + ch.charCodeAt(0).toString(16).toUpperCase());

/** A signed GET against the bucket (header-signed, for the server's own reads). */
async function signedGet(objectPath: string, query: Record<string, string> = {}, timeoutMs = 15_000): Promise<Response> {
  const c = cfg();
  const path = `/${c.bucket}${objectPath}`;
  const { amzDate, day } = stamp();
  const payloadHash = sha256hex("");
  const qs = Object.keys(query).sort().map((k) => `${enc(k)}=${enc(query[k])}`).join("&");
  const headers: Record<string, string> = { host: c.host, "x-amz-content-sha256": payloadHash, "x-amz-date": amzDate };
  const names = Object.keys(headers).sort();
  const canonical = ["GET", path, qs, names.map((n) => `${n}:${headers[n]}\n`).join(""), names.join(";"), payloadHash].join("\n");
  const scope = `${day}/${REGION}/${SERVICE}/aws4_request`;
  const toSign = ["AWS4-HMAC-SHA256", amzDate, scope, sha256hex(canonical)].join("\n");
  const sig = createHmac("sha256", signingKey(c.secret, day)).update(toSign, "utf8").digest("hex");
  const auth = `AWS4-HMAC-SHA256 Credential=${c.keyId}/${scope}, SignedHeaders=${names.join(";")}, Signature=${sig}`;
  return fetch(`https://${c.host}${path}${qs ? `?${qs}` : ""}`, {
    headers: { "x-amz-content-sha256": payloadHash, "x-amz-date": amzDate, Authorization: auth },
    signal: AbortSignal.timeout(timeoutMs),
    cache: "no-store",
  });
}

export type UploadedBuild = { build: number; objectKey: string; sha256: string; size: number; uploadedAt: string };

/** Builds the build machine has uploaded: every builds/<n>/manifest.json in the bucket. */
export async function listUploadedBuilds(): Promise<UploadedBuild[]> {
  // Every page of the listing, then the newest 50 by build NUMBER (the bucket
  // sorts names as text, which puts build 999 after build 1000).
  const manifests: { key: string; build: number }[] = [];
  let token = "";
  for (let page = 0; page < 50; page++) {
    const q: Record<string, string> = { "list-type": "2", prefix: "builds/", "max-keys": "1000" };
    if (token) q["continuation-token"] = token;
    const r = await signedGet("", q);
    if (!r.ok) throw new Error(`Invitation storage could not be listed (${r.status}).`);
    const xml = await r.text();
    for (const m of xml.matchAll(/<Key>(builds\/(\d{1,6})\/manifest\.json)<\/Key>/g)) manifests.push({ key: m[1], build: Number(m[2]) });
    token = /<IsTruncated>true<\/IsTruncated>/.test(xml) ? (/<NextContinuationToken>([^<]+)<\/NextContinuationToken>/.exec(xml)?.[1] || "").replace(/&quot;/g, "\"").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&") : "";
    if (!token) break;
    if (page === 49) throw new Error("Invitation storage holds more files than this page can list. Tidy old builds out of the bucket.");
  }
  manifests.sort((a, b) => b.build - a.build);
  const out: UploadedBuild[] = [];
  for (const { key } of manifests.slice(0, 50)) {
    const m = await signedGet(`/${key}`);
    if (!m.ok) continue;
    try {
      const j = await m.json();
      const build = Number(j.build);
      const objectKey = String(j.objectKey || "");
      const sha256 = String(j.sha256 || "").toLowerCase();
      if (!Number.isInteger(build) || !/^[0-9a-f]{64}$/.test(sha256) || objectKey !== `builds/${build}/MakoBot-Invite-Setup.exe`) continue;
      checkObjectKey(objectKey);
      out.push({ build, objectKey, sha256, size: Number(j.size) || 0, uploadedAt: String(j.uploadedAt || "") });
    } catch {
      /* a half-written or odd manifest is simply not offered */
    }
  }
  return out.sort((a, b) => b.build - a.build);
}

/** A download link for one installer that works for `seconds` (at most 600). */
export function presignGet(key: string, seconds = 600, downloadName?: string): string {
  const c = cfg();
  const path = `/${c.bucket}/${checkObjectKey(key)}`;
  const { amzDate, day } = stamp();
  const scope = `${day}/${REGION}/${SERVICE}/aws4_request`;
  const q: Record<string, string> = {
    "X-Amz-Algorithm": "AWS4-HMAC-SHA256",
    "X-Amz-Credential": `${c.keyId}/${scope}`,
    "X-Amz-Date": amzDate,
    "X-Amz-Expires": String(Math.min(Math.max(seconds, 1), 600)),
    "X-Amz-SignedHeaders": "host",
  };
  if (downloadName) q["response-content-disposition"] = `attachment; filename="${downloadName.replace(/[^A-Za-z0-9 ._-]/g, "_").slice(0, 80)}"`;
  const qs = Object.keys(q).sort().map((k) => `${enc(k)}=${enc(q[k])}`).join("&");
  const canonical = ["GET", path, qs, `host:${c.host}\n`, "host", "UNSIGNED-PAYLOAD"].join("\n");
  const toSign = ["AWS4-HMAC-SHA256", amzDate, scope, sha256hex(canonical)].join("\n");
  const sig = createHmac("sha256", signingKey(c.secret, day)).update(toSign, "utf8").digest("hex");
  return `https://${c.host}${path}?${qs}&X-Amz-Signature=${sig}`;
}
