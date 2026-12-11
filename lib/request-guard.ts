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
/**
 * For public routes that check every field themselves and answer a bad body
 * their own way: the body when it is a JSON object, otherwise an empty object
 * (audit round 3, Claude L1). `req.json().catch(() => ({}))` let a body of
 * `null` through, and the first `body.x` then gave a 500.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- each field is type-checked where it is read
export async function readJsonFields(req: Request): Promise<Record<string, any>> {
  return (await readJsonObject(req)) ?? {};
}

/**
 * `?limit=` and `?offset=` for the admin lists (audit round 3, Claude L6):
 * whole numbers only, limit 1 to 500 (default 100), offset 0 or more
 * (default 0). Anything else is null, which the route answers with 400,
 * instead of NaN reaching SQL and coming back as a 500.
 */
export function readPaging(url: string): { limit: number; offset: number } | null {
  const q = new URL(url).searchParams;
  const num = (v: string | null, dflt: number) => (v === null || v === "" ? dflt : /^\d{1,9}$/.test(v) ? Number(v) : NaN);
  const limit = num(q.get("limit"), 100);
  const offset = num(q.get("offset"), 0);
  if (!Number.isInteger(limit) || !Number.isInteger(offset) || limit < 1 || offset < 0) return null;
  return { limit: Math.min(limit, 500), offset };
}

export function badPaging() {
  return NextResponse.json({ error: "limit and offset must be whole numbers (limit 1 to 500)." }, { status: 400 });
}

export function badJsonBody() {
  return NextResponse.json({ error: "Malformed request: send a JSON object." }, { status: 400 });
}
