import { NextRequest, NextResponse } from "next/server";
import { setupDatabase } from "@/lib/db";
import { sameSecretValue } from "@/lib/bearer";

/**
 * One-off table setup for a brand-new database, behind "x-setup-key:
 * $SETUP_KEY". Refuses everything when SETUP_KEY is not set (production
 * leaves it unset: the schema comes from db/migrations). Audit round 2, L3:
 * the key is compared in constant time, and a failure is logged here rather
 * than its text returned to the caller.
 */
export async function POST(req: NextRequest) {
  if (!sameSecretValue(req.headers.get("x-setup-key"), process.env.SETUP_KEY)) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }

  try {
    await setupDatabase();
    return NextResponse.json({ ok: true, message: "Database tables created" });
  } catch (err) {
    console.error("[admin/setup] setupDatabase failed:", err);
    return NextResponse.json({ error: "Setup failed; see the server log." }, { status: 500 });
  }
}
