/**
 * Spend guards for the support chat, which calls a paid Claude model on the
 * Mako Logics Anthropic key (audit 2026-12-10). Three layers:
 *
 *  1. A Cloudflare Turnstile check before the first question. Passing it buys
 *     a signed chat pass (HMAC-SHA-256 with AUTH_SECRET) that is tied to the
 *     visitor's IP and lasts two hours, so a person asks freely afterwards and
 *     a script must solve a captcha per address.
 *  2. A per-IP limit (lib/ratelimit.ts, using Vercel's own client IP).
 *  3. A site-wide daily cap, counted in the database so it holds across every
 *     serverless instance. Past it, the chat offers "Talk to a person" instead
 *     of calling the model. SUPPORT_CHAT_DAILY_CAP overrides the default.
 *
 * SERVER ONLY.
 */

import "server-only";
import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import { getDb, ensureSettingsTable } from "./db";

const PASS_TTL_MS = 2 * 60 * 60_000;
const DEFAULT_DAILY_CAP = 300;

function secret(): string | null {
  return process.env.AUTH_SECRET || null;
}

function ipTag(ip: string | null): string {
  return createHash("sha256").update(`chat-ip:${ip ?? "unknown"}`).digest("base64url").slice(0, 22);
}

function sign(body: string, key: string): string {
  return createHmac("sha256", key).update(`chat-pass:${body}`).digest("base64url");
}

/** A fresh chat pass for this IP, or null when AUTH_SECRET is missing. */
export function issueChatPass(ip: string | null): string | null {
  const key = secret();
  if (!key) return null;
  const body = Buffer.from(JSON.stringify({ e: Date.now() + PASS_TTL_MS, i: ipTag(ip) })).toString("base64url");
  return `${body}.${sign(body, key)}`;
}

/** True when the pass was issued by this site, has not expired, and belongs to this IP. */
export function checkChatPass(pass: unknown, ip: string | null): boolean {
  const key = secret();
  if (!key || typeof pass !== "string" || pass.length > 400) return false;
  const [body, sig] = pass.split(".");
  if (!body || !sig) return false;
  const want = Buffer.from(sign(body, key));
  const got = Buffer.from(sig);
  if (want.length !== got.length || !timingSafeEqual(want, got)) return false;
  try {
    const p = JSON.parse(Buffer.from(body, "base64url").toString("utf8")) as { e?: unknown; i?: unknown };
    return typeof p.e === "number" && p.e > Date.now() && p.i === ipTag(ip);
  } catch {
    return false;
  }
}

export function dailyCap(): number {
  const n = Number(process.env.SUPPORT_CHAT_DAILY_CAP);
  return Number.isInteger(n) && n > 0 ? n : DEFAULT_DAILY_CAP;
}

/**
 * Count one model call against today's (UTC) site-wide budget. Returns false
 * when the budget is spent. Atomic: one upsert, so parallel instances cannot
 * both take the last call. If the database is unreachable the call is
 * refused, because an unmetered paid call is the thing this guards against.
 */
export async function takeDailyBudget(): Promise<boolean> {
  try {
    await ensureSettingsTable();
    const sql = getDb();
    const day = new Date().toISOString().slice(0, 10);
    const key = `support_chat_calls:${day}`;
    const [row] = await sql`
      INSERT INTO site_settings (key, value, updated_at) VALUES (${key}, '1', NOW())
      ON CONFLICT (key) DO UPDATE
        SET value = (CASE WHEN site_settings.value ~ '^[0-9]{1,9}$' THEN site_settings.value::int + 1 ELSE 1 END)::text,
            updated_at = NOW()
      RETURNING value
    `;
    const used = Number(row?.value);
    // The first call of a day clears the counters of earlier days.
    if (used === 1) await sql`DELETE FROM site_settings WHERE key LIKE 'support_chat_calls:%' AND key < ${key}`;
    return Number.isFinite(used) && used <= dailyCap();
  } catch (err) {
    console.error("[support-chat] could not read the daily budget; refusing the call:", err);
    return false;
  }
}
