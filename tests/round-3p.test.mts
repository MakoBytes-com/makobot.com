// Audit round 3p (ChatGPT r3o findings), checked offline: no database, no
// network, nothing written anywhere.
//
//   1  a notification whose send failed is not due again until its retry
//      wait has passed (kept in next_attempt_at), so a burst of admin actions
//      during a short mail outage cannot use up all its tries in minutes.
//   2  a delivery-check write that Postgres refuses (a deadlock, a missing
//      permission) is a database failure of the run (503), not a 502.
//
//   npm run test:3p
//   (node --conditions=react-server --test tests/round-3p.test.mts)

import { test } from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = join(fileURLToPath(new URL(".", import.meta.url)), "..");

// As Next resolves them: "@/x" from the project root, extensionless relative
// imports inside lib/ and app/, and next/* subpaths (no exports map).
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
      if (/^next\/[a-z-]+$/.test(specifier)) return next(`${specifier}.js`, context);
      throw err;
    }
  },
});

// No database is ever reached: nothing below opens a connection.
delete process.env.VERCEL_ENV;
process.env.DATABASE_URL = "postgres://test:test@127.0.0.1:1/test";

const url = (p: string) => pathToFileURL(join(ROOT, p)).href;
type OutboxMod = typeof import("../lib/outbox");
type SupportMod = typeof import("../lib/support");
type DeadlineMod = typeof import("../lib/db-deadline");
const { noticeRetryMinutes, recordNoticeSendFailure, NOTICE_MAX_TRIES }: OutboxMod = await import(url("lib/outbox.ts"));
const { runDeliveryTasks, deliveryCheckAnswer, DELIVERY_WRITE_MIN_MS }: SupportMod = await import(url("lib/support.ts"));
const { RowBusyError, UncertainCommitError }: DeadlineMod = await import(url("lib/db-deadline.ts"));

// ─── 1: a failed notification waits before its next try ───

type Db = Parameters<OutboxMod["recordNoticeSendFailure"]>[0];

test("1: the wait grows with each try, like ticket alerts", () => {
  assert.deepEqual([1, 2, 3, 4, 5, 6, 7, 8, 20].map(noticeRetryMinutes), [5, 15, 30, 60, 120, 240, 360, 360, 360]);
  assert.equal(noticeRetryMinutes(0), 5, "never no wait");
  assert.equal(noticeRetryMinutes(Number.NaN), 5);
});

test("1: a failed send is stored with next_attempt_at in the future, never NOW()", async () => {
  const sent: { text: string; values: unknown[] }[] = [];
  const tx = ((strings: TemplateStringsArray, ...values: unknown[]) => {
    sent.push({ text: strings.join("?").replace(/\s+/g, " "), values });
    return Promise.resolve([{ status: "pending" }]);
  }) as unknown as Db;
  const r = await recordNoticeSendFailure(tx, 42, "00000000-0000-0000-0000-000000000000", 3, "mail gate down");
  assert.deepEqual(r, { status: "pending" });
  assert.equal(sent.length, 1);
  assert.match(sent[0].text, /next_attempt_at = NOW\(\) \+ make_interval\(mins => \?\)/);
  assert.doesNotMatch(sent[0].text, /next_attempt_at = NOW\(\),/);
  assert.ok(sent[0].values.includes(30), "the third try waits 30 minutes");
  assert.match(sent[0].text, /WHERE id = \? AND claim_token = \?::uuid AND status = 'claimed'/, "only while it still holds its claim");
});

test("1: senders only take rows that are due", () => {
  const src = readFileSync(join(ROOT, "lib", "outbox.ts"), "utf8");
  assert.match(src, /status = 'pending' AND next_attempt_at <= NOW\(\)/);
});

test("1: eight admin actions during a 4-minute mail outage use ONE try, and the tries span hours", () => {
  // Each admin action starts a sender (lib/admin-notice.ts sendNoticesSoon). The row is due at first.
  let due = 0;
  let attempts = 0;
  for (const minute of [0, 0.5, 1, 1.5, 2, 2.5, 3, 3.5]) {
    if (minute < due) continue; // not due: the sender skips it
    attempts++; // the claim counts the try; the send fails (mail is down)
    due = minute + noticeRetryMinutes(attempts);
  }
  assert.equal(attempts, 1);
  // All tries, if mail stays down: the last comes after more than 13 hours.
  let total = 0;
  for (let a = 1; a < NOTICE_MAX_TRIES; a++) total += noticeRetryMinutes(a);
  assert.ok(total >= 13 * 60, `the ${NOTICE_MAX_TRIES} tries span ${total} minutes`);
});

// ─── 2: a refused delivery-check write is a database failure ───

type Run = Parameters<SupportMod["deliveryCheckAnswer"]>[0];
const fresh = (): Run => ({ checked: true, delivered: 0, bounced: 0, unconfirmed: 0, waiting: 0 });
const failing = (err: unknown) => [{ what: "ticket t1", count: 1, run: async () => Promise.reject(err) }];
const plenty = () => 30_000;

test("2: a deadlock (40P01) while recording outcomes is 503, not 502", async () => {
  const out = fresh();
  await runDeliveryTasks(failing(Object.assign(new Error("deadlock detected"), { code: "40P01" })), out, plenty);
  assert.equal(out.error, "a delivery outcome could not be recorded");
  assert.equal(out.dbFailures?.length, 1);
  assert.match(out.dbFailures?.[0] ?? "", /ticket t1: deadlock detected/);
  assert.equal(deliveryCheckAnswer(out).status, 503);
});

test("2: a missing permission (42501) is 503 too", async () => {
  const out = fresh();
  await runDeliveryTasks(failing(Object.assign(new Error("permission denied for table support_tickets"), { code: "42501" })), out, plenty);
  assert.equal(deliveryCheckAnswer(out).status, 503);
});

test("2: a bug in our own code is still reported (502), not called a database failure", async () => {
  const out = fresh();
  await runDeliveryTasks(failing(new TypeError("x is undefined")), out, plenty);
  assert.equal(out.error, "a delivery outcome could not be recorded");
  assert.equal(out.dbFailures, undefined);
  assert.equal(deliveryCheckAnswer(out).status, 502);
});

test("2: a busy row is normal; a commit with no answer is a failure", async () => {
  const busy = fresh();
  await runDeliveryTasks(failing(new RowBusyError()), busy, plenty);
  assert.equal(busy.busy, 1);
  assert.equal(busy.dbFailures, undefined);
  assert.equal(deliveryCheckAnswer(busy).status, 200);
  const unsure = fresh();
  await runDeliveryTasks(failing(new UncertainCommitError()), unsure, plenty);
  assert.equal(unsure.uncertain, 1);
  assert.equal(deliveryCheckAnswer(unsure).status, 503);
});

test("2: a write not started for lack of time is left for next run, never a failure", async () => {
  const out = fresh();
  let ran = 0;
  await runDeliveryTasks([{ what: "ticket t2", count: 2, run: async () => void ran++ }], out, () => DELIVERY_WRITE_MIN_MS - 1);
  assert.equal(ran, 0);
  assert.equal(out.deferred, 2);
  assert.equal(deliveryCheckAnswer(out).status, 200);
});

test("2: the other tasks still run after one fails", async () => {
  const out = fresh();
  let ran = 0;
  await runDeliveryTasks(
    [...failing(Object.assign(new Error("deadlock detected"), { code: "40P01" })), { what: "notifications 5", count: 1, run: async () => void ran++ }],
    out,
    plenty,
  );
  assert.equal(ran, 1);
});
