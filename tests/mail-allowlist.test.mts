// Every outgoing email goes through a durable send queue (audit round 3l).
//
// The site sends mail in exactly three places, each the sender of a queue
// whose items are saved BEFORE the send and kept until the send is recorded
// (lib/send-queue.ts: a claimed item, its lease, a retry on failure):
//   - lib/outbox.ts sendClaimedNotice: the notification outbox (Help chat
//     outage alerts, admin-action notices, account-change notices);
//   - lib/support.ts alertOwnerOfTicket: the owner alert for a new ticket
//     (the ticket row holds alert_state 'pending' until it goes);
//   - lib/support.ts sendReplyEmail: a visitor reply (saved on the ticket as
//     not emailed, with a claim, before it is sent).
// This test fails when sendMail is called anywhere else, when one of those
// senders is called from anywhere but its queue (or the documented direct
// paths below), or when anything but lib/mail.ts and lib/mail-delivery.ts
// talks to the mail gate. eslint.config.mjs enforces the file-level part in
// CI (lint).
//
//   npm run test:mail
//   (node --test tests/mail-allowlist.test.mts)

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(fileURLToPath(new URL(".", import.meta.url)), "..");
const SCAN = ["app", "lib", "scripts", "components", "middleware.ts", "proxy.ts"];
const SKIP_DIRS = new Set(["node_modules", ".next", "out", "build", "tests"]);

function sources(): { file: string; text: string }[] {
  const out: { file: string; text: string }[] = [];
  const walk = (p: string) => {
    let st;
    try {
      st = statSync(p);
    } catch {
      return;
    }
    if (st.isDirectory()) {
      for (const name of readdirSync(p)) if (!SKIP_DIRS.has(name)) walk(join(p, name));
      return;
    }
    if (/\.(ts|tsx|js|jsx|mjs|mts|cjs|cts)$/.test(p)) out.push({ file: relative(ROOT, p).split(sep).join("/"), text: readFileSync(p, "utf8") });
  };
  for (const s of SCAN) walk(join(ROOT, s));
  return out;
}

/** The named function a position sits in: the nearest `function name` before it. */
function enclosing(text: string, at: number): string {
  let name = "(top level)";
  const re = /(?:async\s+)?function\s+([A-Za-z0-9_$]+)\s*[<(]/g;
  for (let m = re.exec(text); m && m.index < at; m = re.exec(text)) name = m[1];
  return name;
}

/** Every call of `fn(` in the sources, as "file#enclosingFunction", leaving out its own definition. */
function callers(files: { file: string; text: string }[], fn: string): string[] {
  const found: string[] = [];
  const call = new RegExp(`(?<![A-Za-z0-9_$.])${fn}\\s*\\(`, "g");
  for (const { file, text } of files) {
    for (let m = call.exec(text); m; m = call.exec(text)) {
      const before = text.slice(Math.max(0, m.index - 40), m.index);
      if (/function\s+$/.test(before)) continue; // its definition
      found.push(`${file}#${enclosing(text, m.index)}`);
    }
  }
  return found;
}

/** Calls of a sender that are not on its allowlist. */
function violations(files: { file: string; text: string }[], allow: Record<string, string[]>): string[] {
  const bad: string[] = [];
  for (const [fn, allowed] of Object.entries(allow)) {
    for (const c of callers(files, fn)) if (!allowed.includes(c)) bad.push(`${fn} called from ${c}`);
  }
  return bad;
}

const ALLOW: Record<string, string[]> = {
  // The one function that sends: only the three queue senders call it.
  sendMail: ["lib/outbox.ts#sendClaimedNotice", "lib/support.ts#alertOwnerOfTicket", "lib/support.ts#sendReplyEmail"],
  // The outbox sender: only from its queue.
  sendClaimedNotice: ["lib/outbox.ts#prepareNoticeQueue"],
  // Ticket alerts: from their queue, and the pre-migration fallback (only
  // while 20261211's alert columns are missing; the ticket itself is saved
  // and listed in Admin > Support either way).
  alertOwnerOfTicket: ["lib/support.ts#prepareTicketAlertQueue", "lib/support.ts#sendLegacyTicketAlert"],
  // Visitor replies: from the retry queue, and an admin's reply, which is
  // SAVED FIRST as not emailed with a claim (so a lost send is retried by the
  // queue), then sent while the admin waits for the answer.
  sendReplyEmail: ["lib/support.ts#prepareReplyRetryQueue", "lib/support.ts#replyTicket"],
};

test("sendMail and the queue senders are called only from their queues", () => {
  const files = sources();
  assert.ok(files.length > 50, `scanned ${files.length} files`);
  assert.deepEqual(violations(files, ALLOW), []);
  // Each allowed path is really there (the allowlist is not stale).
  for (const [fn, allowed] of Object.entries(ALLOW)) {
    const seen = new Set(callers(files, fn));
    for (const a of allowed) assert.ok(seen.has(a), `${fn} is expected in ${a}`);
  }
});

test("the checker catches a new direct send", () => {
  const files = [
    ...sources(),
    { file: "app/api/new-thing/route.ts", text: 'import { sendMail } from "@/lib/mail";\nexport async function POST() {\n  await sendMail({ to: "a@b.example", subject: "s", text: "t" });\n}\n' },
    { file: "lib/support.ts", text: "async function somethingElse() {\n  await sendReplyEmail(t, 'x');\n}\n" },
  ];
  const bad = violations(files, ALLOW);
  assert.ok(bad.includes("sendMail called from app/api/new-thing/route.ts#POST"), bad.join("; "));
  assert.ok(bad.includes("sendReplyEmail called from lib/support.ts#somethingElse"), bad.join("; "));
});

test("only lib/mail.ts and lib/mail-delivery.ts talk to the mail gate; no other mail service", () => {
  const files = sources();
  const gate = files.filter((f) => /MAIL_GATE_URL|mako-mail-gate|\/email\/sending\//.test(f.text)).map((f) => f.file).sort();
  assert.deepEqual(gate, ["lib/mail-delivery.ts", "lib/mail.ts"]);
  const sendsMail = files.filter((f) => /\/email\/sending\/send\b/.test(f.text)).map((f) => f.file);
  assert.deepEqual(sendsMail, ["lib/mail.ts"]);
  const other = files.filter((f) => /from\s+["'](nodemailer|resend|@sendgrid\/[a-z-]+|postmark|mailgun[a-z.-]*|@aws-sdk\/client-sesv?2?)["']/.test(f.text)).map((f) => f.file);
  assert.deepEqual(other, []);
  const pkg = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8"));
  const deps = Object.keys({ ...pkg.dependencies, ...pkg.devDependencies });
  assert.deepEqual(deps.filter((d) => /^(nodemailer|resend|@sendgrid\/|postmark|mailgun|@aws-sdk\/client-ses)/.test(d)), []);
});
