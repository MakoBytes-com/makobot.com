import { NextResponse } from "next/server";
import { isSameOrigin } from "./account-link";

/**
 * For every admin (and account) request that changes something (audit
 * round 2, L2): it must come from this site, by the browser's own Origin /
 * Sec-Fetch-Site, and carry a JSON body. A form or a text/plain fetch from
 * another page (even a same-site one, which SameSite=Lax cookies would let
 * through) is refused before the session is even read.
 *
 * Returns the refusal to send, or null when the request may go on.
 */
export function refuseUnlessSameOriginJson(req: Request, opts: { body?: boolean } = {}): NextResponse | null {
  if (!isSameOrigin(req)) return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  if (opts.body !== false && !(req.headers.get("content-type") || "").toLowerCase().startsWith("application/json")) {
    return NextResponse.json({ error: "Send JSON." }, { status: 415 });
  }
  return null;
}

/**
 * The request's JSON body, only if it is a plain object (audit round 2f):
 * null, an array, a number or a string, and unparseable JSON, all give null,
 * which callers answer with 400 instead of failing on `body.x` with a 500.
 */
export async function readJsonObject(req: Request): Promise<Record<string, unknown> | null> {
  let v: unknown;
  try {
    v = await req.json();
  } catch {
    return null;
  }
  return v !== null && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
}

/** The 400 for a body that is not a JSON object. */
export function badJsonBody() {
  return NextResponse.json({ error: "Malformed request: send a JSON object." }, { status: 400 });
}
