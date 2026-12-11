import { NextResponse } from "next/server";

/**
 * "Tell me when MakoBot is back" (2026-11-01 to 2026-12-09). Closed: MakoBot
 * is by invitation now (lib/offline.ts), the signup form is gone from the
 * site, and the privacy policy describes the list as something people could
 * join earlier. The people already on it are kept in Admin > Waitlist; this
 * route no longer adds anyone, so it is not an open, unused write endpoint.
 */

export const runtime = "nodejs";

export async function POST() {
  return NextResponse.json(
    { error: "The waiting list is closed. MakoBot is by invitation: email support@makobot.com to ask for one." },
    { status: 410 }
  );
}
