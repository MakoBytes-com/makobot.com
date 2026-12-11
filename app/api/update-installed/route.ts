import { readJsonObject, badJsonBody } from "@/lib/request-guard";
import { NextRequest, NextResponse } from "next/server";
import { ensureUpdateEventsTable, recordUpdateEvent, licenseKeyFingerprint } from "@/lib/db";
import { rateLimit, ipOf, ipPrefix } from "@/lib/ratelimit";

// Older MakoBot builds (the retired C# engine, Build 103 on) POST here from
// UpdateChecker.LaunchInstaller right before launching an auto-update. The
// current invitation builds never call it (checked against the MakoBot source
// 2026-12-10); it stays only so those older copies keep updating quietly.
// Best-effort: the client treats any answer as fine and never retries.
//
// Body: { fromVersion: "2.0.0.102", toVersion: "2.0.0.103", licenseKey?: "MAKO-..." }
//
// What is kept (audit 2026-12-10): the two version strings, the first three
// parts of the IP address, the browser string, and a one-way fingerprint of
// the licence key (lib/db.ts licenseKeyFingerprint), never the key itself,
// which is the credential. The fingerprint still lets Admin > Keys show which
// version each key is running.

const KEY_RX = /^MAKO-[A-F0-9]{4}-[A-F0-9]{4}-[A-F0-9]{4}-[A-F0-9]{4}$/;

export async function POST(request: NextRequest) {
  const ip = ipOf(request);
  // One update at a time per computer; 10 a minute is far above real use.
  if (!rateLimit(`update-installed:${ip ?? "unknown"}`, 10, 60_000).ok) {
    return NextResponse.json({ ok: false }, { status: 429 });
  }
  try {
    // A JSON object with at least one version, or 400 (audit round 3, Claude
    // L1): a null or empty body used to be saved as an all-blank event. The
    // older builds send both versions every time and ignore the answer.
    const body = await readJsonObject(request);
    if (!body) return badJsonBody();
    const version = (v: unknown) => (typeof v === "string" && /^[0-9A-Za-z.\- ]{1,50}$/.test(v) ? v : null);
    const fromVersion = version(body.fromVersion);
    const toVersion = version(body.toVersion);
    if (!fromVersion && !toVersion) return NextResponse.json({ ok: false, error: "fromVersion or toVersion is required." }, { status: 400 });
    const rawKey = typeof body.licenseKey === "string" ? body.licenseKey.trim().toUpperCase().slice(0, 50) : "";
    const keyPrint = KEY_RX.test(rawKey) ? licenseKeyFingerprint(rawKey) : null;
    const userAgent = request.headers.get("user-agent")?.slice(0, 300) || null;

    await ensureUpdateEventsTable();
    await recordUpdateEvent({ fromVersion, toVersion, licenseKey: keyPrint, ip: ipPrefix(ip), userAgent });
    return NextResponse.json({ ok: true });
  } catch (err) {
    // Best-effort. If our DB is down, the desktop client just doesn't know
    // we missed this event; far better than blocking the user's update. The
    // reason stays in the server log, never in the answer.
    console.error("[update-installed] could not record the event:", err);
    return NextResponse.json({ ok: false }, { status: 200 });
  }
}
