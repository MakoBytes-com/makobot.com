// Audit round 3n (ChatGPT r3m findings), checked offline: no database, no
// network, nothing written anywhere.
//
//   HIGH   run-time schema setup runs NO DDL when the catalog shows nothing
//          missing, and DDL in app code exists only inside ensureSchema steps
//          (lib/schema-ensure.ts), never as a bare statement on the pool.
//   MED 2  a claim that was STARTED and then got no database answer is a
//          failure (queue.failed, listed in failures), never a quiet "stopped".
//   MED 3  a 2xx whose body is lost or does not confirm is not a success.
//   MED 4  an unknown outcome only calls the shown data current when the
//          reload worked.
//
//   npm run test:3n
//   (node --conditions=react-server --test tests/round-3n.test.mts)

import { test } from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = join(fileURLToPath(new URL(".", import.meta.url)), "..");

// The lib files import each other without an extension ("./db"), as Next
// resolves them; Node needs the ".ts". Only relative, extensionless imports
// from inside lib/ are touched.
registerHooks({
  resolve(specifier, context, next) {
    if (specifier.startsWith(".") && !/\.[cm]?[jt]sx?$/.test(specifier) && context.parentURL?.includes("/lib/")) {
      const candidate = new URL(`${specifier}.ts`, context.parentURL);
      if (existsSync(fileURLToPath(candidate))) return next(candidate.href, context);
    }
    return next(specifier, context);
  },
});

const lib = (name: string) => pathToFileURL(join(ROOT, "lib", `${name}.ts`)).href;
type SendQueueMod = typeof import("../lib/send-queue");
type DeadlineMod = typeof import("../lib/db-deadline");
type SchemaMod = typeof import("../lib/schema-ensure");
type OutcomeMod = typeof import("../lib/admin-outcome");
const { sendOne, CLAIM_MIN_MS }: SendQueueMod = await import(lib("send-queue"));
const { OutOfTimeError, ConnectionLostError }: DeadlineMod = await import(lib("db-deadline"));
const { ensureSchema }: SchemaMod = await import(lib("schema-ensure"));
const { answerConfirms, readAnswer, answerError, unknownOutcomeMessage, outcomeUnknown }: OutcomeMod = await import(lib("admin-outcome"));

// ─── MEDIUM 2: a started claim with no answer is a failure ───

type Queue = Parameters<SendQueueMod["sendOne"]>[0];
type Session = Parameters<SendQueueMod["sendOne"]>[1];

function fakeQueue() {
  const failed: unknown[] = [];
  let claims = 0;
  const q: Queue = {
    name: "test queue",
    max: 5,
    claim: async () => {
      claims++;
      return null;
    },
    failed: (err) => void failed.push(err),
  };
  return { q, failed, claimsMade: () => claims };
}

/** A claims session whose transaction fails with `err` (as DeadlineSession.tx does at its deadline). */
function failingSession(err: unknown, started: { n: number }): Session {
  return {
    tx: async () => {
      started.n++;
      throw err;
    },
  } as unknown as Session;
}

const neverWrite = (async () => {
  throw new Error("no result write is expected in this test");
}) as Parameters<SendQueueMod["sendOne"]>[2];

test("a claim that was started and got no answer by the cut-off is reported as a database failure", async () => {
  const { q, failed } = fakeQueue();
  const started = { n: 0 };
  const failures: { queue: string; reason: string }[] = [];
  const step = await sendOne(q, failingSession(new OutOfTimeError(), started), neverWrite, Date.now() + 30_000, failures);
  assert.equal(started.n, 1, "the claim was started");
  assert.equal(step, "error", "never a quiet 'stopped'");
  assert.equal(failed.length, 1, "queue.failed() was told");
  assert.equal(failures.length, 1, "listed in the run's failures (the cron then answers 503)");
  assert.match(failures[0].reason, /did not answer in time/);
});

test("Postgres stopping the claim at our limit (57014) is a failure too", async () => {
  const { q, failed } = fakeQueue();
  const failures: { queue: string; reason: string }[] = [];
  const err = Object.assign(new Error("canceling statement due to statement timeout"), { code: "57014" });
  const step = await sendOne(q, failingSession(err, { n: 0 }), neverWrite, Date.now() + 30_000, failures);
  assert.equal(step, "error");
  assert.equal(failed.length, 1);
  assert.equal(failures.length, 1);
});

test("a broken connection during the claim is a failure", async () => {
  const { q } = fakeQueue();
  const failures: { queue: string; reason: string }[] = [];
  const step = await sendOne(q, failingSession(new ConnectionLostError(), { n: 0 }), neverWrite, Date.now() + 30_000, failures);
  assert.equal(step, "error");
  assert.match(failures[0].reason, /connection broke/);
});

test("reaching the cut-off BEFORE a claim starts is a normal stop: no claim, no failure", async () => {
  const { q, failed } = fakeQueue();
  const started = { n: 0 };
  const failures: { queue: string; reason: string }[] = [];
  const step = await sendOne(q, failingSession(new OutOfTimeError(), started), neverWrite, Date.now() + CLAIM_MIN_MS - 1, failures);
  assert.equal(step, "stopped");
  assert.equal(started.n, 0, "no claim is started with less than CLAIM_MIN_MS left");
  assert.equal(failed.length, 0);
  assert.equal(failures.length, 0);
});

test("an empty queue is 'empty', not a failure", async () => {
  const { q, failed } = fakeQueue();
  const session = { tx: async (fn: (tx: unknown) => Promise<unknown>) => fn({}) } as unknown as Session;
  const step = await sendOne(q, session, neverWrite, Date.now() + 30_000);
  assert.equal(step, "empty");
  assert.equal(failed.length, 0);
});

// ─── HIGH: no DDL when nothing is missing ───

type Db = Parameters<SchemaMod["ensureSchema"]>[0];

/** A stand-in for the pool: answers the catalog probe with `gaps`, records every statement sent. */
function fakeDb(gaps: string[]) {
  const sent: string[] = [];
  const sql = ((strings: TemplateStringsArray) => {
    sent.push(strings.join("?"));
    return Promise.resolve(gaps.map((gap) => ({ gap })));
  }) as unknown as Db;
  return { sql, sent };
}

test("a database with nothing missing gets the catalog probe only: no DDL, no extra connection", async () => {
  const { sql, sent } = fakeDb([]);
  let planned = 0;
  const done = await ensureSchema(sql, "notification_outbox", { relations: ["notification_outbox"], rls: ["notification_outbox"] }, () => {
    planned++;
    return [{ what: "rls:notification_outbox", run: async () => assert.fail("no DDL may run") }];
  });
  assert.deepEqual(done, []);
  assert.equal(planned, 0, "no steps are even planned");
  assert.equal(sent.length, 1, "one statement: the probe");
  assert.match(sent[0], /to_regclass/);
  assert.doesNotMatch(sent[0], /\b(ALTER|CREATE|DROP|REVOKE|GRANT)\b/i, "the probe reads the catalog only");
});

test("gaps that plan no step run nothing either", async () => {
  const { sql, sent } = fakeDb(["column:t.c"]);
  const done = await ensureSchema(sql, "t", { columns: [["t", "c"]] }, () => []);
  assert.deepEqual(done, []);
  assert.equal(sent.length, 1);
});

// DDL in run-time code only ever runs as an ensureSchema step (on its own
// connection, lock waits capped, and only for a real gap), or in the admin's
// explicit optimize-db route (CREATE INDEX CONCURRENTLY, by hand).
// SQL keywords in capitals (as this codebase writes SQL), so prose such as "revoke" or "grant" in a comment does not count.
const DDL_WORDS = /\b(ALTER\s+TABLE|CREATE\s+(UNIQUE\s+)?INDEX|CREATE\s+TABLE|DROP\s+TABLE|REVOKE\s+ALL|GRANT\s+(ALL|SELECT|INSERT|UPDATE|DELETE))\b/;
const DDL_ALLOWED_WITHOUT_ENSURE = new Set(["app/api/admin/optimize-db/route.ts"]);

function runtimeSources(): { file: string; text: string }[] {
  const out: { file: string; text: string }[] = [];
  const walk = (p: string) => {
    const st = statSync(p);
    if (st.isDirectory()) {
      if (["node_modules", ".next"].includes(p.split(sep).pop() ?? "")) return;
      for (const e of readdirSync(p)) walk(join(p, e));
    } else if (/\.(ts|tsx)$/.test(p)) {
      out.push({ file: relative(ROOT, p).split(sep).join("/"), text: readFileSync(p, "utf8") });
    }
  };
  for (const d of ["app", "lib"]) walk(join(ROOT, d));
  return out;
}

test("run-time DDL only inside ensureSchema steps (no bare ALTER/CREATE/REVOKE on the pool)", () => {
  const bad: string[] = [];
  for (const { file, text } of runtimeSources()) {
    if (DDL_ALLOWED_WITHOUT_ENSURE.has(file) || file === "lib/schema-ensure.ts") continue;
    if (!DDL_WORDS.test(text)) continue;
    if (!/\bensureSchema\(/.test(text)) {
      bad.push(`${file}: DDL without ensureSchema`);
      continue;
    }
    // Every DDL template must sit inside an ensureSchema(...) call's plan.
    const lines = text.split("\n");
    lines.forEach((line, i) => {
      if (!DDL_WORDS.test(line)) return;
      if (/^\s*(\/\/|\*|--)/.test(line)) return; // a comment
      const before = lines.slice(0, i + 1).join("\n");
      const opened = before.lastIndexOf("ensureSchema(");
      if (opened < 0) bad.push(`${file}:${i + 1}: DDL outside ensureSchema`);
    });
  }
  assert.deepEqual(bad, []);
});

test("notification_outbox's RLS is switched on by migration 20261216, not left to run time", () => {
  const m = readFileSync(join(ROOT, "db", "migrations", "20261216_notification_outbox.sql"), "utf8");
  assert.match(m, /ALTER TABLE makobot\.notification_outbox ENABLE ROW LEVEL SECURITY/);
  const db = readFileSync(join(ROOT, "lib", "db.ts"), "utf8");
  assert.match(db, /rls: \["notification_outbox"\]/, "the run-time check asks the catalog first");
});

// ─── MEDIUM 3: an unreadable 2xx is not a success ───

test("only ok:true with every required field confirms", () => {
  assert.equal(answerConfirms(null), false, "a lost body");
  assert.equal(answerConfirms({}), false, "an empty object");
  assert.equal(answerConfirms({ ok: true }), true);
  assert.equal(answerConfirms({ ok: true }, ["email"]), false, "a required field missing");
  assert.equal(answerConfirms({ ok: true, email: null }, ["email"]), false);
  assert.equal(answerConfirms({ ok: true, email: "a@b.c" }, ["email"]), true);
  assert.equal(answerConfirms({ ok: "true" }), false);
});

test("readAnswer: a cut-off or non-object body is null, never {}", async () => {
  assert.equal(await readAnswer(new Response("{\"ok\":tr", { status: 200 })), null);
  assert.equal(await readAnswer(new Response("", { status: 200 })), null);
  assert.equal(await readAnswer(new Response("[1,2]", { status: 200 })), null);
  assert.deepEqual(await readAnswer(new Response("{\"ok\":true}", { status: 200 })), { ok: true });
});

test("a 2xx without a readable body is described as such", () => {
  assert.equal(answerError(new Response("", { status: 200 }), null), "the answer could not be read");
  assert.equal(answerError(new Response("", { status: 502 }), null), "HTTP 502");
  assert.equal(answerError(null, null), "the network request failed");
  assert.equal(outcomeUnknown(null), true);
  assert.equal(outcomeUnknown(503), true);
  assert.equal(outcomeUnknown(409), false);
});

// ─── MEDIUM 4: "current" only after a reload that worked ───

test("the unknown-outcome message calls the shown data current only when the reload worked", () => {
  const ok = unknownOutcomeMessage("Blocking build 103", "HTTP 502", true);
  assert.match(ok, /may or may not have been applied/);
  assert.match(ok, /has been reloaded from the server/);
  const failed = unknownOutcomeMessage("Blocking build 103", "HTTP 502", false);
  assert.match(failed, /may or may not have been applied/);
  assert.doesNotMatch(failed, /has been reloaded|in effect now|current/i);
  assert.match(failed, /may be out of date/);
});

test("every caller of unknownOutcomeMessage passes whether its reload worked", () => {
  const bad: string[] = [];
  for (const { file, text } of runtimeSources()) {
    if (file === "lib/admin-outcome.ts") continue;
    const calls = text.match(/unknownOutcomeMessage\([^;]*\)/g) ?? [];
    for (const c of calls) if (!/\breloaded\b/.test(c)) bad.push(`${file}: ${c.slice(0, 80)}`);
  }
  assert.deepEqual(bad, []);
});

test("sign-in methods: an uncertain Unlink calls the list current only after a successful reload", () => {
  const src = readFileSync(join(ROOT, "app", "get-key", "sign-in-methods.tsx"), "utf8");
  const fn = src.slice(src.indexOf("async function unlinkUnconfirmed"));
  assert.match(fn, /const reloaded = await load\(\)/);
  assert.match(fn, /reloaded\s*\?/);
  // The failed-reload branch (after the ":" of `reloaded ? ... : ...`) never calls the list current.
  const ternary = fn.slice(fn.indexOf("reloaded\n") >= 0 ? fn.indexOf("reloaded\n") : fn.indexOf("reloaded ?"));
  const failedBranch = ternary.slice(ternary.indexOf(": `"), ternary.indexOf(");"));
  assert.match(failedBranch, /failed to update/);
  assert.doesNotMatch(failedBranch, /current data|reflects/);
  // A failed load keeps the list last read (never swaps in an empty one) and marks it stale.
  assert.match(src, /setMethods\(\(prev\) => prev \?\? \[\]\)/);
  assert.match(src, /setStale\(true\)/);
});
