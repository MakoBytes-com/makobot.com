/**
 * Creating tables (and their indexes, columns, constraints) at run time, so a
 * database without a migration still works, WITHOUT ever blocking the tables
 * in use (audit round 3n, HIGH).
 *
 * Before: every cold instance ran its DDL on the shared pool (ALTER TABLE ...
 * ENABLE ROW LEVEL SECURITY, ADD COLUMN IF NOT EXISTS, CREATE INDEX IF NOT
 * EXISTS), even when the migrations had long been applied. Those statements
 * take a table lock BEFORE they find there is nothing to do; queued behind
 * another transaction, an ACCESS EXCLUSIVE request blocks every later read
 * and write of the table, and withinDeadline() only stops waiting, it does not
 * cancel the statement.
 *
 * Now:
 *   1. schemaGaps() reads the system catalog only (no lock on the tables) and
 *      lists what is missing. When nothing is, NO DDL runs at all.
 *   2. What is missing runs in ONE transaction on a connection of its own
 *      (DeadlineSession): lock_timeout SCHEMA_LOCK_WAIT_MS, statement_timeout
 *      the time left of SCHEMA_CHANGE_MS, and at the deadline the statement
 *      is cancelled and the connection destroyed. Every step is idempotent, so
 *      two instances doing it at once is harmless. A change that cannot get
 *      its lock in time fails (and is tried again on the next call) rather
 *      than wait in the lock queue.
 *
 * SERVER ONLY.
 */

import type { getDb } from "./db";
import { DeadlineSession } from "./db-deadline";

type Db = ReturnType<typeof getDb>;

/** The longest a run-time schema change may take in all. */
export const SCHEMA_CHANGE_MS = 10_000;
/** The longest it waits for any one lock (then it gives up and is tried again later). */
export const SCHEMA_LOCK_WAIT_MS = 2_000;

/** What must exist. Names are unqualified (the role's search_path, as everywhere in this app). */
export type SchemaSpec = {
  /** Tables (or indexes, sequences) that must exist. */
  relations?: string[];
  /** [table, column] pairs that must exist. */
  columns?: [string, string][];
  /** [table, constraint name, text its definition must contain]. */
  constraints?: [string, string, string][];
  /** Tables whose row level security must be on. */
  rls?: string[];
  /**
   * Tables the Supabase API roles (anon, authenticated) must have no rights
   * on. Only reported for a table this role owns (otherwise a REVOKE could
   * not change anything and would be tried on every cold start).
   */
  serverOnly?: string[];
};

/**
 * What is missing, read from the catalog only, as keys: "relation:x",
 * "column:t.c", "constraint:t.n", "rls:t", "serverOnly:t". Empty when the
 * shape is right.
 */
export async function schemaGaps(sql: Db, spec: SchemaSpec): Promise<Set<string>> {
  const rel = spec.relations ?? [];
  const cols = spec.columns ?? [];
  const cons = spec.constraints ?? [];
  const rls = spec.rls ?? [];
  const so = spec.serverOnly ?? [];
  const rows = await sql`
    SELECT 'relation:' || n AS gap FROM unnest(${rel}::text[]) AS n WHERE to_regclass(n) IS NULL
    UNION ALL
    SELECT 'column:' || x.t || '.' || x.c FROM unnest(${cols.map((c) => c[0])}::text[], ${cols.map((c) => c[1])}::text[]) AS x(t, c)
     WHERE NOT EXISTS (SELECT 1 FROM pg_attribute a WHERE a.attrelid = to_regclass(x.t) AND a.attname = x.c AND a.attnum > 0 AND NOT a.attisdropped)
    UNION ALL
    SELECT 'constraint:' || x.t || '.' || x.n FROM unnest(${cons.map((c) => c[0])}::text[], ${cons.map((c) => c[1])}::text[], ${cons.map((c) => c[2])}::text[]) AS x(t, n, d)
     WHERE NOT EXISTS (SELECT 1 FROM pg_constraint k WHERE k.conrelid = to_regclass(x.t) AND k.conname = x.n AND strpos(pg_get_constraintdef(k.oid), x.d) > 0)
    UNION ALL
    SELECT 'rls:' || t FROM unnest(${rls}::text[]) AS t
     WHERE NOT COALESCE((SELECT c.relrowsecurity FROM pg_class c WHERE c.oid = to_regclass(t)), false)
    UNION ALL
    SELECT 'serverOnly:' || t FROM unnest(${so}::text[]) AS t
     WHERE EXISTS (SELECT 1 FROM pg_class c, pg_roles r
                    WHERE c.oid = to_regclass(t) AND pg_has_role(c.relowner, 'USAGE')
                      AND r.rolname IN ('anon', 'authenticated')
                      AND has_table_privilege(r.oid, c.oid, 'SELECT, INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER'))`;
  return new Set(rows.map((r) => String(r.gap)));
}

/** One schema change: what it is (for the log) and the statement(s), run inside the change's transaction. */
export type SchemaStep = { what: string; run: (tx: Db) => Promise<unknown> };

/**
 * Bring `name`'s part of the schema to shape: `plan` gets what is missing
 * (from schemaGaps) and returns the steps that add it. Nothing runs when
 * nothing is missing. Otherwise the steps run as described above, and the
 * log says so (running the migrations makes it unnecessary).
 */
export async function ensureSchema(sql: Db, name: string, spec: SchemaSpec, plan: (gaps: Set<string>) => SchemaStep[]): Promise<string[]> {
  const gaps = await schemaGaps(sql, spec);
  if (!gaps.size) return [];
  const steps = plan(gaps);
  if (!steps.length) return [];
  const session = new DeadlineSession(Date.now() + SCHEMA_CHANGE_MS);
  try {
    await session.tx(
      async (tx) => {
        for (const s of steps) await s.run(tx);
      },
      { lockWaitMs: SCHEMA_LOCK_WAIT_MS },
    );
  } finally {
    session.close();
  }
  const done = steps.map((s) => s.what);
  console.warn(`[schema] ${name}: added ${done.join(", ")} (the migrations make this unnecessary).`);
  return done;
}
