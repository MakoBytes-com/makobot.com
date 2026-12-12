// Audit round 3q (ChatGPT r3p findings), checked offline: no database, no
// network, nothing written anywhere.
//
//   1  "Delivery not confirmed: noted" marks exactly the overdue replies the
//      page showed and sent, and only while each is still overdue; a newer
//      reply whose delivery is unknown but not overdue keeps its warning.
//   2  the Support page judges "overdue" by a clock that moves on (every
//      reload and every minute), not one frozen when the row first appeared.
//   3  a mistyped oldest build ("47O") is refused on the page and on the
//      server; only an explicit 0 or an empty field clears it.
//
//   npm run test:3q
//   (node --conditions=react-server --test tests/round-3q.test.mts)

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
const read = (p: string) => readFileSync(join(ROOT, p), "utf8");
type SupportMod = typeof import("../lib/support");
type RulesMod = typeof import("../lib/delivery-rules");
type MinBuildMod = typeof import("../lib/min-build");
const { repliesToNote, UnconfirmedSetChangedError }: SupportMod = await import(url("lib/support.ts"));
const { replyDeliveryOverdue, UNCONFIRMED_HOURS }: RulesMod = await import(url("lib/delivery-rules.ts"));
const { parseMinBuild, MIN_BUILD_ERROR }: MinBuildMod = await import(url("lib/min-build.ts"));

type Reply = Parameters<SupportMod["repliesToNote"]>[0][number];
const NOW = Date.parse("2026-12-11T18:00:00Z");
const ago = (minutes: number) => new Date(NOW - minutes * 60_000).toISOString();
const reply = (at: string, extra: Partial<Reply> = {}): Reply => ({ by: "admin", text: "hi", at, emailed: true, delivery: "accepted", ...extra }) as Reply;

// ─── 1: the shown, sent and noted sets are the same ───

test("1: with one 7-hour-old and one 1-minute-old unconfirmed reply, only the old one is overdue, and only it is noted", () => {
  const replies = [reply(ago(7 * 60)), reply(ago(1))];
  const shown = replies.flatMap((r, index) => (replyDeliveryOverdue(r, NOW) ? [{ index, at: r.at }] : []));
  assert.deepEqual(shown, [{ index: 0, at: replies[0].at }], "the page shows and sends only the overdue reply");
  assert.deepEqual(repliesToNote(replies, shown, NOW), [0], "the server marks only that one");
});

test("1: a reply sent that is not overdue (yet) is refused: nothing is noted", () => {
  const replies = [reply(ago(7 * 60)), reply(ago(1))];
  assert.throws(() => repliesToNote(replies, [{ index: 0, at: replies[0].at }, { index: 1, at: replies[1].at }], NOW), UnconfirmedSetChangedError);
  assert.throws(() => repliesToNote(replies, [{ index: 1, at: replies[1].at }], NOW), UnconfirmedSetChangedError);
});

test("1: a reply confirmed, bounced or noted meanwhile, or a different reply at that position, is refused", () => {
  const at = ago(7 * 60);
  for (const changed of [reply(at, { delivery: "delivered" }), reply(at, { delivery: "bounced", emailed: false }), reply(at, { deliveryChecked: { by: "x", at: ago(1) } })]) {
    assert.throws(() => repliesToNote([changed], [{ index: 0, at }], NOW), UnconfirmedSetChangedError);
  }
  assert.throws(() => repliesToNote([reply(ago(8 * 60))], [{ index: 0, at }], NOW), UnconfirmedSetChangedError, "same position, another time");
  assert.throws(() => repliesToNote([reply(at)], [{ index: 3, at }], NOW), UnconfirmedSetChangedError, "no such reply");
});

test("1: 'unconfirmed' (no outcome found) is overdue at once; nothing asked, nothing noted", () => {
  const replies = [reply(ago(2), { delivery: "unconfirmed" })];
  assert.deepEqual(repliesToNote(replies, [{ index: 0, at: replies[0].at }], NOW), [0]);
  assert.deepEqual(repliesToNote(replies, [], NOW), []);
});

test("1: the page uses the server's own rule, and sends exactly what it counts", () => {
  const page = read("app/admin/support/page.tsx");
  assert.match(page, /import \{ replyDeliveryOverdue, UNCONFIRMED_HOURS \} from "@\/lib\/delivery-rules"/);
  assert.match(page, /const overdueRefs = ticket\.replies\.flatMap\(\(r, index\) => \(deliveryOverdue\(r, now\)/);
  assert.match(page, /const overdueReplies = overdueRefs\.length/);
  assert.match(page, /\{ replies: overdueRefs \}/);
  assert.doesNotMatch(page, /function deliveryUnknown/, "no second, page-only definition");
  const support = read("lib/support.ts");
  assert.match(support, /const mark = repliesToNote\(replies, expected, Date\.now\(\)\)/);
});

// ─── 2: the clock moves on ───

test("2: a reply crossing six hours becomes overdue as the clock moves on", () => {
  const r = reply(new Date(NOW - (UNCONFIRMED_HOURS * 60 - 1) * 60_000).toISOString());
  assert.equal(replyDeliveryOverdue(r, NOW), false, "5 h 59 min: not yet");
  assert.equal(replyDeliveryOverdue(r, NOW + 2 * 60_000), true, "two minutes later (one page tick): overdue");
});

test("2: the page's clock is refreshed every minute and on every reload, and the rows use it", () => {
  const page = read("app/admin/support/page.tsx");
  assert.match(page, /setInterval\(\(\) => setNow\(Date\.now\(\)\), 60_000\)/);
  assert.match(page, /clearInterval\(tick\)/);
  const load = page.slice(page.indexOf("const load = useCallback"), page.indexOf("}, []);", page.indexOf("const load = useCallback")));
  assert.match(load, /setNow\(Date\.now\(\)\)/, "a successful reload moves the clock on");
  assert.equal((page.match(/<TicketRow [^>]*now=\{now\}/g) ?? []).length, 2, "both sections pass the clock");
  assert.doesNotMatch(page, /const \[loadedAt\] = useState/, "no frozen per-row clock");
});

// ─── 3: a mistyped oldest build is refused ───

test("3: only whole numbers, an explicit 0 or an empty field are accepted", () => {
  assert.equal(parseMinBuild("473"), 473);
  assert.equal(parseMinBuild(" 473 "), 473);
  assert.equal(parseMinBuild(473), 473);
  assert.equal(parseMinBuild("0"), 0);
  assert.equal(parseMinBuild(0), 0);
  assert.equal(parseMinBuild(""), 0);
  assert.equal(parseMinBuild("   "), 0);
  for (const bad of ["47O", "4.5", "-1", "1e3", "0x1F", "47 3", "abc", "1000000000", 4.5, -1, Number.NaN, null, undefined, true, {}]) {
    assert.equal(parseMinBuild(bad), null, `refused: ${String(bad)}`);
  }
  assert.match(MIN_BUILD_ERROR, /whole number/);
});

test("3: the page and the server both use it; nothing reads a typo as 0", () => {
  // The invitation controls moved onto the one Users page (2026-12-11).
  const page = read("app/admin/users/invitations.tsx");
  assert.match(page, /const build = parseMinBuild\(v\)/);
  assert.match(page, /if \(build === null\) \{/);
  assert.doesNotMatch(page, /Number\(v\) \|\| 0/);
  const route = read("app/api/admin/invites/route.ts");
  const minBuild = route.slice(route.indexOf('case "minBuild": {'), route.indexOf('case "approveBuild"'));
  assert.match(minBuild, /const build = parseMinBuild\(body\.build\)/);
  assert.match(minBuild, /if \(build === null\) return NextResponse\.json\(\{ error: MIN_BUILD_ERROR \}, \{ status: 400 \}\)/);
  assert.doesNotMatch(minBuild, /\|\| 0/);
});

test("r3q LOW: a late bounce never reopens a ticket whose reply an admin already marked 'delivery given up'", async () => {
  const { readFileSync } = await import("node:fs");
  const src = readFileSync(new URL("../lib/support.ts", import.meta.url), "utf8");
  // The bounce is still recorded on the reply, but reopening is gated on there being no recorded decision.
  assert.match(src, /if \(!r\.deliveryResolved\) reopen = true;/);
  assert.doesNotMatch(src, /^\s*reopen = true;\s*$/m);
});
