// Audit round 3o (ChatGPT r3n findings), checked offline: no real database,
// no network beyond a local socket that never answers, nothing written.
//
//   1  the delivery check: database work that failed (a stall through the
//      deadline, a broken connection, a commit with no answer) makes the cron
//      answer 503, never 200 ok:true; a busy row or the time running out
//      between tasks does not.
//   2  deleting an invitation reads its status with the row locked and
//      deletes only while it is still 'off': one switched back on is never
//      erased.
//   4  a Help chat outage email says the chat recovered only when the chat's
//      state proves it; a missing or unreadable state is "status unknown".
//
//   npm run test:3o
//   (node --conditions=react-server --test tests/round-3o.test.mts)

import { test, after } from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { createServer, type Socket } from "node:net";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = join(fileURLToPath(new URL(".", import.meta.url)), "..");

// As Next resolves them: "@/x" from the project root, and extensionless
// relative imports from inside lib/ and app/ (Node needs the ".ts").
registerHooks({
  resolve(specifier, context, next) {
    const tryFile = (base: string) => {
      for (const ext of [".ts", ".tsx", "/index.ts"]) if (existsSync(base + ext)) return pathToFileURL(base + ext).href;
      return null;
    };
    if (specifier.startsWith("@/")) {
      const hit = tryFile(join(ROOT, specifier.slice(2)));
      if (hit) return next(hit, context);
    }
    if (specifier.startsWith(".") && !/\.[cm]?[jt]sx?$/.test(specifier) && /\/(lib|app)\//.test(context.parentURL ?? "")) {
      const hit = tryFile(fileURLToPath(new URL(specifier, context.parentURL)));
      if (hit) return next(hit, context);
    }
    try {
      return next(specifier, context);
    } catch (err) {
      // "next/cache", "next/server": the next package has no exports map, so Node wants the ".js".
      if (/^next\/[a-z-]+$/.test(specifier)) return next(`${specifier}.js`, context);
      throw err;
    }
  },
});

// ─── a database that accepts connections and never answers ───

const sockets = new Set<Socket>();
const silent = createServer((s) => {
  sockets.add(s);
  s.on("error", () => {});
  s.on("close", () => sockets.delete(s));
});
await new Promise<void>((r) => silent.listen(0, "127.0.0.1", () => r()));
const port = (silent.address() as { port: number }).port;
after(() => {
  for (const s of sockets) s.destroy();
  silent.close();
});

// Test-only settings: the local silent socket above, and dummy mail settings
// so the delivery check counts as configured. Nothing reaches a real service:
// the database never answers, so the run never gets as far as the lookup.
delete process.env.VERCEL_ENV;
process.env.DATABASE_URL = `postgres://test:test@127.0.0.1:${port}/test`;
process.env.CLOUDFLARE_ACCOUNT_ID = "test-account";
process.env.CLOUDFLARE_EMAIL_TOKEN = "test-token";
process.env.CRON_SECRET = "test-cron-secret-0123456789";

const url = (p: string) => pathToFileURL(join(ROOT, p)).href;
type SupportMod = typeof import("../lib/support");
type InvitesMod = typeof import("../lib/invites");
type NoticeMod = typeof import("../lib/notice-email");
type OutboxMod = typeof import("../lib/outbox");
type RouteMod = typeof import("../app/api/cron/support-deliveries/route");
const { reconcileDeliveries, deliveryCheckAnswer }: SupportMod = await import(url("lib/support.ts"));
const { deleteInviteTx }: InvitesMod = await import(url("lib/invites.ts"));
const { renderNotice, chatOutageState }: NoticeMod = await import(url("lib/notice-email.ts"));
const { chatNowFrom }: OutboxMod = await import(url("lib/outbox.ts"));

// ─── 1: the delivery check's answer ───

type Run = Parameters<SupportMod["deliveryCheckAnswer"]>[0];
const base: Run = { checked: true, delivered: 0, bounced: 0, unconfirmed: 0, waiting: 0 };

test("1: failed database work is 503, never ok", () => {
  const a = deliveryCheckAnswer({ ...base, checked: false, outOfTime: true, dbFailures: ["no answer from the database while reading the tickets to check"] });
  assert.equal(a.status, 503);
  assert.equal(a.ok, false);
  assert.match(a.error ?? "", /database failed/);
  // Even with other results recorded, a failure wins.
  assert.equal(deliveryCheckAnswer({ ...base, delivered: 3, uncertain: 1, dbFailures: ["ticket x: the commit got no answer"] }).status, 503);
});

test("1: running out of time between tasks, or a busy row, is a normal 200", () => {
  assert.deepEqual(deliveryCheckAnswer({ ...base, deferred: 4 }), { status: 200, ok: true });
  assert.deepEqual(deliveryCheckAnswer({ ...base, deferred: 2, busy: 2 }), { status: 200, ok: true });
  assert.deepEqual(deliveryCheckAnswer({ ...base, checked: false, notConfigured: true }), { status: 200, ok: true });
  assert.deepEqual(deliveryCheckAnswer({ ...base, checked: false, unavailable: true, reason: "old gate" }), { status: 200, ok: true });
});

test("1: an unreadable delivery log or a bounce is still 502", () => {
  assert.equal(deliveryCheckAnswer({ ...base, checked: false, error: "HTTP 500" }).status, 502);
  assert.equal(deliveryCheckAnswer({ ...base, bounced: 1 }).status, 502);
});

test("1: a database error thrown out of the run (not a timeout) is a database failure too", async () => {
  const { isDatabaseError, OutOfTimeError }: typeof import("../lib/db-deadline") = await import(url("lib/db-deadline.ts"));
  assert.equal(isDatabaseError(Object.assign(new Error("write CONNECT_TIMEOUT"), { code: "CONNECT_TIMEOUT" })), true);
  assert.equal(isDatabaseError(Object.assign(new Error("relation does not exist"), { code: "42P01" })), true);
  assert.equal(isDatabaseError(new OutOfTimeError()), true);
  assert.equal(isDatabaseError(new TypeError("x is undefined")), false);
});

test("1: a database that never answers through the whole deadline is reported as a failure", async () => {
  const run = await reconcileDeliveries({ deadline: Date.now() + 400 });
  assert.equal(run.checked, false);
  assert.ok(run.dbFailures && run.dbFailures.length > 0, `dbFailures listed: ${JSON.stringify(run)}`);
  assert.equal(deliveryCheckAnswer(run).status, 503);
});

test("1: the cron answers 503 (not 200 ok:true) when the database stalls", async (t) => {
  // The route's own 45 s deadline is too long for a test: its whole run is
  // checked above with a short deadline; here, the route's mapping, with the
  // run's database work cut short by our own deadline.
  const { GET }: RouteMod = await import(url("app/api/cron/support-deliveries/route.ts"));
  const realNow = Date.now;
  // Make the route's 45 s budget pass in moments: its first clock reading
  // (the run's start) is real, every later one 44.6 s ahead, so the run's
  // deadline is about 0.4 s away.
  let readings = 0;
  Date.now = () => realNow() + (readings++ === 0 ? 0 : 44_600);
  t.after(() => {
    Date.now = realNow;
  });
  const req = new Request("https://www.makobot.com/api/cron/support-deliveries", { headers: { authorization: `Bearer ${process.env.CRON_SECRET}` } });
  const started = realNow();
  const res = await GET(req);
  Date.now = realNow;
  assert.ok(realNow() - started < 10_000, "ended at the run's deadline, not a connection timeout");
  const body = (await res.json()) as { ok?: boolean; deliveries?: Run };
  assert.equal(res.status, 503, JSON.stringify(body));
  assert.equal(body.ok, false);
  assert.ok(body.deliveries?.dbFailures?.length);
});

// ─── 2: deleting an invitation ───

type Tx = Parameters<InvitesMod["deleteInviteTx"]>[0];

/** A stand-in transaction: each statement answered in turn from `answers`; every statement's text recorded. */
function fakeTx(answers: Record<string, unknown>[][]) {
  const sent: string[] = [];
  const tx = ((strings: TemplateStringsArray) => {
    sent.push(strings.join("?").replace(/\s+/g, " ").trim());
    return Promise.resolve(answers.shift() ?? []);
  }) as unknown as Tx;
  return { tx, sent };
}

test("2: a switched-off invitation is deleted, its status read with the row locked and the delete conditional", async () => {
  const { tx, sent } = fakeTx([[{}], [{ status: "off" }], [{ id: 7 }]]);
  assert.equal(await deleteInviteTx(tx, 7), "ok");
  assert.match(sent[1], /SELECT status FROM invites WHERE id = \? FOR UPDATE/);
  assert.match(sent[2], /DELETE FROM invites WHERE id = \? AND status = 'off' RETURNING id/);
});

test("2: switched back on (by another admin) before the delete: NOT deleted, reported as switched on", async () => {
  // Read as 'off', but the conditional DELETE finds it switched on: no row deleted.
  const { tx, sent } = fakeTx([[{}], [{ status: "off" }], [], [{ status: "active" }]]);
  assert.equal(await deleteInviteTx(tx, 7), "active");
  assert.equal(sent.filter((q) => q.startsWith("DELETE")).length, 1, "one conditional DELETE, which removed nothing");
});

test("2: an invitation that is switched on is never deleted", async () => {
  const { tx, sent } = fakeTx([[{}], [{ status: "active" }]]);
  assert.equal(await deleteInviteTx(tx, 7), "active");
  assert.equal(sent.some((q) => q.startsWith("DELETE")), false);
});

test("2: a missing invitation is 'missing', and so is one deleted meanwhile", async () => {
  assert.equal(await deleteInviteTx(fakeTx([[{}], []]).tx, 7), "missing");
  assert.equal(await deleteInviteTx(fakeTx([[{}], [{ status: "off" }], [], []]).tx, 7), "missing");
});

// ─── 4: the outage email says "recovered" only when the state proves it ───

const row = { kind: "chat_outage", subject: "[makobot.com] The Help chat cannot answer", outage_id: "outage:A", details: { reason: "credit balance too low", billing: true, firstFailureAt: "2026-12-11T10:00:00Z", failures: 3 } };
const RECOVERED = /has recovered|has answered since|Answering again since/i;

test("4: no chat state (missing or unreadable record): status unknown, never recovered", () => {
  const m = renderNotice(row, null);
  assert.match(m.subject, /status unknown/);
  assert.doesNotMatch(m.text, RECOVERED);
  assert.match(m.text, /could not be read/);
  assert.match(m.text, /Add Anthropic credit/, "the billing fix is still offered when it may still be failing");
});

test("4: the record is read strictly: anything not saying whether the chat fails is unknown", () => {
  assert.equal(chatNowFrom(undefined), null);
  assert.equal(chatNowFrom({ value: "not json" }), null);
  assert.equal(chatNowFrom({ value: "{}" }), null, "no 'failing' field: unknown, not 'not failing'");
  assert.equal(chatNowFrom({ value: "[]" }), null);
  assert.equal(chatNowFrom({ value: JSON.stringify({ failing: "no" }) }), null);
  assert.deepEqual(chatNowFrom({ value: JSON.stringify({ failing: false, outageId: "outage:A", lastOkAt: "2026-12-11T11:00:00Z", failures: 3 }) }), {
    failing: false,
    outageId: "outage:A",
    lastOkAt: "2026-12-11T11:00:00Z",
    failures: 3,
  });
});

test("4: the state decides only what it proves", () => {
  const now = (o: Partial<{ outageId: string | null; failing: boolean }>) => ({ outageId: null, failing: false, lastOkAt: null, failures: 0, ...o });
  assert.equal(chatOutageState("outage:A", null), "unknown");
  assert.equal(chatOutageState("outage:A", now({ outageId: "outage:A", failing: true })), "failing");
  assert.equal(chatOutageState("outage:A", now({ outageId: "outage:A", failing: false })), "recovered");
  // A later outage only starts after the chat answered again.
  assert.equal(chatOutageState("outage:A", now({ outageId: "outage:B", failing: true })), "recovered");
  // Failing with no outage id to compare: cannot tell.
  assert.equal(chatOutageState("outage:A", now({ outageId: null, failing: true })), "unknown");
  assert.equal(chatOutageState(null, now({ outageId: "outage:B", failing: true })), "unknown");
  assert.equal(chatOutageState("outage:A", now({ outageId: null, failing: false })), "recovered");
});

test("4: a proven recovery and a live outage are still worded as before", () => {
  const rec = renderNotice(row, { outageId: "outage:A", failing: false, lastOkAt: "2026-12-11T11:00:00Z", failures: 3 });
  assert.match(rec.text, /has recovered/);
  assert.equal(rec.subject, "[makobot.com] The Help chat was down");
  const down = renderNotice(row, { outageId: "outage:A", failing: true, lastOkAt: null, failures: 5 });
  assert.equal(down.subject, "[makobot.com] The Help chat cannot answer");
  assert.doesNotMatch(down.text, RECOVERED);
});
