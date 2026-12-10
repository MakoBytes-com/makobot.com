import { NextRequest, NextResponse } from "next/server";
import { rateLimit } from "@/lib/ratelimit";
import { signPayload } from "@/lib/invite-sign";
import {
  GRACE_DAYS,
  buildStatusOf,
  getSwitches,
  inviteByKey,
  latestApprovedBuild,
  looksLikeKey,
  recordInstall,
} from "@/lib/invites";

// An invited copy of MakoBot checks in here when its key is first entered and
// every 15 minutes after (MakoBot src/invite.js).
//
// POST { key, installId, build, nonce }
//   installId: a random id the copy made for itself (identifies the computer,
//              carries nothing about it); nonce: fresh per request.
//
// The answer is SIGNED (lib/invite-sign.ts) and carries the copy's installId and
// nonce back, so it cannot be replayed to another computer or another time:
//   { p: JSON, ed: sig, ml: sig } where p = {
//     v: 1, kind: "checkin", installId, nonce, iat, until,
//     status: "active" | "off" | "unknown" | "too_many" | "update_required",
//     message, latest: { build, sha256, size } | null, minBuild }
// `until` is how long the copy may keep working without another answer
// (GRACE_DAYS when active; now when not), so an outage here never locks anyone
// out, but a switched-off copy stops at its next check-in.

const ID_RX = /^[A-Za-z0-9_-]{16,64}$/;

export async function POST(req: NextRequest) {
  const ip = (req.headers.get("x-forwarded-for")?.split(",")[0] || req.headers.get("x-real-ip") || "unknown").slice(0, 100);
  // One copy calls every 15 minutes; a person entering a key tries a few times.
  if (!rateLimit(`invite-checkin:${ip}`, 30, 60_000).ok) {
    return NextResponse.json({ error: "Too many requests" }, { status: 429 });
  }

  const body = await req.json().catch(() => ({}));
  const key = typeof body.key === "string" ? body.key.slice(0, 60) : "";
  const installId = typeof body.installId === "string" ? body.installId : "";
  const nonce = typeof body.nonce === "string" ? body.nonce : "";
  const build = Number.isInteger(body.build) && body.build > 0 && body.build < 1_000_000 ? body.build : null;
  if (!ID_RX.test(installId) || !ID_RX.test(nonce)) {
    return NextResponse.json({ error: "Bad request" }, { status: 400 });
  }

  const now = Date.now();
  const answer = (status: string, message: string, extra: Record<string, unknown> = {}) => {
    // update_required keeps the grace window: the copy must stay able to fetch
    // and install the update (the app blocks normal use until it has).
    const active = status === "active" || status === "update_required";
    const res = NextResponse.json(
      signPayload({
        v: 1,
        kind: "checkin",
        installId,
        nonce,
        iat: now,
        until: active ? now + GRACE_DAYS * 86_400_000 : now,
        status,
        message,
        latest: null,
        minBuild: 0,
        ...extra,
      })
    );
    res.headers.set("Cache-Control", "no-store");
    return res;
  };

  try {
    if (!looksLikeKey(key)) return answer("unknown", "That invitation key is not one we issued. Check it against your invitation email.");
    const invite = await inviteByKey(key);
    if (!invite) return answer("unknown", "That invitation key is not one we issued, or it has been replaced. Check your newest invitation email.");

    const sw = await getSwitches();
    if (sw.allOff) return answer("off", sw.allOffMessage || "MakoBot is paused for everyone for a short while. It will start working again on its own.");
    if (invite.status !== "active") return answer("off", invite.off_reason || "This invitation has been switched off. Email support@makobot.com if you think that is a mistake.");

    const rec = await recordInstall(Number(invite.id), key, installId, build);
    if (rec === "stale") return answer("unknown", "That invitation key has just been replaced or switched off. Check your newest invitation email.");
    if (rec === "too_many") {
      return answer("too_many", "This invitation is already in use on the most computers it allows. Email support@makobot.com to move it to this one.");
    }

    const latest = await latestApprovedBuild();
    const latestOut = latest && (!build || latest.build > build)
      ? { build: latest.build, sha256: latest.sha256, size: Number(latest.size_bytes) }
      : null;

    let status = "active";
    let message = "";
    if (build) {
      const own = await buildStatusOf(build);
      // Only ever demand an update there is to install: an approved build newer
      // than this one that also meets the minimum. Withdrawing the newest build,
      // or setting the minimum past every approved one, must not strand anybody.
      const replacement = latestOut && (!sw.minBuild || latestOut.build >= sw.minBuild);
      // 2026-12-10, Russell: "For future releases, I want to force the update.
      // I don't want to give people the choice." So any newer approved build is
      // required, not just offered. Copies from Build 473 on install it by
      // themselves; older ones are held until their Install button is pressed.
      if (replacement) {
        status = "update_required";
        message = own === "withdrawn"
          ? "This version of MakoBot has been withdrawn. MakoBot is installing the update."
          : `MakoBot is installing a required update (Build ${latestOut.build}).`;
      }
    }
    return answer(status, message, { latest: latestOut, minBuild: sw.minBuild });
  } catch {
    // Not signed: the app treats an unsigned or failed answer as "no answer" and
    // keeps working on its last good one, so an outage here locks nobody out.
    return NextResponse.json({ error: "Check-in is unavailable right now." }, { status: 503 });
  }
}
