// One-shot backfill of the app_versions kill-switch table for Builds 88-103.
// Safe to re-run: a build that is not in the table yet is added with the
// status below; a build that IS there keeps its status and message (only its
// build number is refreshed), exactly like registerAppVersion in lib/db.ts
// and POST /api/versions/register. Audit round 3: this used to overwrite
// status and message on conflict, so re-running it lifted any block set in
// Admin > Versions (88-102 back to deprecated, 103 back to ok).
//
// The statuses below are only the STARTING values for a missing row: Build
// 103 "ok", Builds 88-102 "deprecated" (still installable, with a soft
// "please update" banner). Change a status in Admin > Versions instead.
//
// Usage:
//   node scripts/backfill-versions.mjs
//
// Reads DATABASE_URL from .env.production by default, or from env.

import postgres from "postgres";
import fs from "node:fs";

let dbUrl = process.env.DATABASE_URL;
for (const envFile of [".env.production", ".env.local"]) {
  if (dbUrl) break;
  try {
    const env = Object.fromEntries(
      fs.readFileSync(envFile, "utf8")
        .split("\n").filter(Boolean).map(l => l.match(/^([^=]+)="?(.*?)"?$/)?.slice(1) ?? [])
        .filter(p => p.length === 2)
    );
    dbUrl = env.DATABASE_URL;
  } catch { /* fall through */ }
}
if (!dbUrl) {
  console.error("DATABASE_URL not set in env or .env.production");
  process.exit(1);
}

const sql = postgres(dbUrl, { ssl: "require", max: 1, prepare: false });

const builds = [
  { build: 88,  version: "2.0.0.88",  status: "deprecated", message: "Please update — Build 103 is current." },
  { build: 89,  version: "2.0.0.89",  status: "deprecated", message: "Please update — Build 103 is current." },
  { build: 90,  version: "2.0.0.90",  status: "deprecated", message: "Please update — Build 103 is current." },
  { build: 91,  version: "2.0.0.91",  status: "deprecated", message: "Please update — Build 103 is current." },
  { build: 92,  version: "2.0.0.92",  status: "deprecated", message: "Please update — Build 103 is current." },
  { build: 93,  version: "2.0.0.93",  status: "deprecated", message: "Please update — Build 103 is current." },
  { build: 94,  version: "2.0.0.94",  status: "deprecated", message: "Please update — Build 103 is current." },
  { build: 95,  version: "2.0.0.95",  status: "deprecated", message: "Please update — Build 103 is current." },
  { build: 96,  version: "2.0.0.96",  status: "deprecated", message: "Please update — Build 103 is current." },
  { build: 97,  version: "2.0.0.97",  status: "deprecated", message: "Please update — Build 103 is current." },
  { build: 98,  version: "2.0.0.98",  status: "deprecated", message: "Please update — Build 103 is current." },
  { build: 99,  version: "2.0.0.99",  status: "deprecated", message: "Please update — Build 103 is current." },
  { build: 100, version: "2.0.0.100", status: "deprecated", message: "Please update — Build 103 is current." },
  { build: 101, version: "2.0.0.101", status: "deprecated", message: "Please update — Build 103 is current." },
  { build: 102, version: "2.0.0.102", status: "deprecated", message: "Please update — Build 103 is current." },
  { build: 103, version: "2.0.0.103", status: "ok",         message: null },
];

try {
  await sql`
    CREATE TABLE IF NOT EXISTS app_versions (
      version VARCHAR(50) PRIMARY KEY,
      build_number INTEGER NOT NULL,
      status VARCHAR(20) NOT NULL DEFAULT 'ok',
      message TEXT,
      released_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `;
  await sql`
    DO $$ BEGIN
      IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'app_versions_status_chk') THEN
        ALTER TABLE app_versions ADD CONSTRAINT app_versions_status_chk
          CHECK (status IN ('ok', 'deprecated', 'blocked'));
      END IF;
    END $$
  `;

  for (const b of builds) {
    await sql`
      INSERT INTO app_versions (version, build_number, status, message, updated_at)
      VALUES (${b.version}, ${b.build}, ${b.status}, ${b.message}, NOW())
      ON CONFLICT (version) DO NOTHING
    `;
    // An existing row is left exactly as it is: its status may be a block set in Admin.
    const [row] = await sql`
      UPDATE app_versions SET build_number = ${b.build}, updated_at = NOW()
       WHERE version = ${b.version} AND build_number IS DISTINCT FROM ${b.build}
      RETURNING version`;
    const [now] = await sql`SELECT status FROM app_versions WHERE version = ${b.version}`;
    console.log(`✓ ${b.version}  build=${b.build}  status=${now?.status}${now?.status !== b.status ? " (kept: already set)" : ""}${row ? " (build number refreshed)" : ""}`);
  }

  console.log("\nFinal table:");
  const rows = await sql`SELECT version, build_number, status, message FROM app_versions ORDER BY build_number DESC`;
  for (const r of rows) {
    console.log(`  ${r.version}  build=${r.build_number}  status=${r.status}` + (r.message ? `  "${r.message}"` : ""));
  }
} finally {
  await sql.end();
}
