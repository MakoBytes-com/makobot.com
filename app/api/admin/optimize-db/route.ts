import { NextResponse } from "next/server";
import { auth } from "@/lib/auth";
import { getDb, dedicatedDb } from "@/lib/db";
import { refuseUnlessSameOriginJson } from "@/lib/request-guard";

// One-shot DB optimization — adds indexes the post-Neon→Supabase migration
// didn't carry over. Idempotent (CREATE INDEX IF NOT EXISTS), admin-gated.
//
// The dashboard times out without these indexes because the analytics
// queries do `WHERE created_at > ...` against page_views / events / downloads
// — a sequential scan of every row in those tables. With proper indexes
// these queries return in milliseconds.
//
// POST /api/admin/optimize-db once (signed in as an admin, from the site,
// e.g. in the browser console: fetch("/api/admin/optimize-db", {method:"POST",
// headers:{"Content-Type":"application/json"}, body:"{}"})) and the dashboard
// is fast for good. It was a GET until audit round 2 (L2): a GET that changes
// the database can be set off by any other site's link, since a top-level
// navigation carries the SameSite=Lax session cookie.
export const runtime = "nodejs";
export const maxDuration = 60;

/** How long the index builds may take in all. */
const BUDGET_MS = 50_000;
/** No statement starts with less than this left. */
const MIN_LEFT_MS = 1_000;

// Each index targets a known-slow query in the admin dashboard.
// BRIN would be even better for time-series but BTREE is universally
// available + Supabase's autovacuum keeps them lean.
const INDEXES = [
  { name: "idx_page_views_created_at", table: "page_views", on: "ON page_views (created_at DESC)" },
  { name: "idx_page_views_path", table: "page_views", on: "ON page_views (path)" },
  { name: "idx_page_views_referrer", table: "page_views", on: "ON page_views (referrer) WHERE referrer IS NOT NULL" },
  { name: "idx_page_views_ip", table: "page_views", on: "ON page_views (ip)" },
  { name: "idx_events_created_at", table: "events", on: "ON events (created_at DESC)" },
  { name: "idx_events_type", table: "events", on: "ON events (type)" },
  { name: "idx_downloads_created_at", table: "downloads", on: "ON downloads (created_at DESC)" },
  { name: "idx_downloads_user_id", table: "downloads", on: "ON downloads (user_id)" },
  { name: "idx_license_keys_user_id", table: "license_keys", on: "ON license_keys (user_id)" },
  { name: "idx_license_keys_status", table: "license_keys", on: "ON license_keys (status)" },
  { name: "idx_users_email_lower", table: "users", on: "ON users (LOWER(email))" },
  { name: "idx_users_created_at", table: "users", on: "ON users (created_at DESC)" },
];

export async function POST(req: Request) {
  const refused = refuseUnlessSameOriginJson(req);
  if (refused) return refused;
  const session = await auth();
  if (!session?.user?.isAdmin) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }

  // Audit round 3n: index builds never hold up the site's reads and writes.
  // The catalog is read first, and only an index that is missing (or left
  // invalid by an interrupted build) is built, on a connection of its own:
  //   - CONCURRENTLY: it (and DROP INDEX CONCURRENTLY, and ANALYZE) takes only
  //     SHARE UPDATE EXCLUSIVE, which never blocks a read or a write, even
  //     while it is still waiting for its own lock;
  //   - NO session-level SET (lock_timeout / statement_timeout): DATABASE_URL
  //     is Supabase's TRANSACTION pooler, where a SET stays on a shared server
  //     connection and live traffic inherits it (the fleet's 2026-10-15
  //     outage). CONCURRENTLY cannot run inside a transaction, so SET LOCAL is
  //     not available either;
  //   - instead each statement is raced against the time budget: at the
  //     budget it is cancelled (a cancel request to the server) and the
  //     connection destroyed. A build cut off that way leaves an invalid
  //     index, which the next run drops and builds again.
  const names = INDEXES.map((i) => i.name);
  const shape = await getDb()`
    SELECT n AS name, to_regclass(n) IS NOT NULL AS present,
           COALESCE((SELECT i.indisvalid FROM pg_index i WHERE i.indexrelid = to_regclass(n)), false) AS valid
      FROM unnest(${names}::text[]) AS n`;
  const already = shape.filter((r) => r.valid === true).map((r) => String(r.name));
  const todo = INDEXES.filter((i) => !already.includes(i.name));
  const created: string[] = [];
  const errors: { name: string; error: string }[] = [];
  if (todo.length) {
    const stopAt = Date.now() + BUDGET_MS;
    const c = dedicatedDb();
    const destroy = () => void Promise.resolve(c.end({ timeout: 0 })).catch(() => {});
    const kill = setTimeout(destroy, BUDGET_MS);
    let cutOff = false;
    const outOfTime = () => new Error("out of time (run it again to finish)");
    // One statement, given only the time left: at the budget it is cancelled on the server and the connection destroyed.
    const run = async (text: string) => {
      const left = Math.floor(stopAt - Date.now());
      if (cutOff || left < MIN_LEFT_MS) throw outOfTime();
      const q = c.unsafe(text) as unknown as PromiseLike<unknown> & { cancel?: () => unknown };
      const work = Promise.resolve(q);
      work.catch(() => {});
      let timer: ReturnType<typeof setTimeout> | undefined;
      const late = new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          cutOff = true;
          try {
            void Promise.resolve(q.cancel?.()).catch(() => {});
          } catch {
            /* the connection is destroyed next anyway */
          }
          destroy();
          reject(outOfTime());
        }, left);
      });
      try {
        return await Promise.race([work, late]);
      } finally {
        clearTimeout(timer);
      }
    };
    const touched = new Set<string>();
    try {
      for (const idx of todo) {
        try {
          // An interrupted CONCURRENTLY build leaves an invalid index that IF NOT EXISTS would skip.
          if (shape.some((r) => r.name === idx.name && r.present === true)) await run(`DROP INDEX CONCURRENTLY IF EXISTS ${idx.name}`);
          await run(`CREATE INDEX CONCURRENTLY IF NOT EXISTS ${idx.name} ${idx.on}`);
          created.push(idx.name);
          touched.add(idx.table);
        } catch (err) {
          errors.push({ name: idx.name, error: (err as Error).message });
        }
      }
      // ANALYZE what changed, so the planner uses the new indexes at once (same budget).
      for (const t of touched) {
        try {
          await run(`ANALYZE ${t}`);
        } catch {
          /* the next autovacuum analyses it */
        }
      }
    } finally {
      clearTimeout(kill);
      void Promise.resolve(c.end({ timeout: 1 })).catch(() => {});
    }
  }

  return NextResponse.json({
    ranAt: new Date().toISOString(),
    indexesCreatedOrAlreadyExisted: [...already, ...created],
    created,
    errors,
    nextStep: errors.length ? "Some indexes were not built (see errors); run it again." : "Reload /admin: the dashboard should be fast now.",
  });
}
