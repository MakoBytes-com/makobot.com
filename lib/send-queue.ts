/**
 * ONE way to send queued email (audit round 3l), used by every queue that
 * sends: owner alerts for new tickets (lib/support.ts), the notification
 * outbox (lib/outbox.ts: chat outages, admin actions, account changes) and
 * visitor replies whose email has not gone yet (lib/support.ts).
 *
 * Each queue gives two things:
 *   - claim(tx): take the NEXT due item, one at a time, inside a transaction
 *     bounded by the send cut-off (lib/db-deadline.ts: the wait for a
 *     connection and every statement), or null when nothing is due. A claim
 *     is a lease that runs out by itself, so a worker that dies leaves it to
 *     be taken again (at least once: a rare duplicate email is accepted, a
 *     silent loss never).
 *   - for each claimed item: release(write) (hand it back unsent, its try not
 *     counted) and send(write) (send it and record the result on that item
 *     only). Every database write they make goes through `write` (round 3m):
 *     a transaction on the run's own results connection, with a deadline of
 *     its own (RESULT_WRITE_MS, never past the run's hard stop) and a capped
 *     lock wait, so a lost database answer or a locked row can never stall
 *     the run or the other queues.
 *
 * sendOne() is the shared step: a bounded claim, then the cut-off checked
 * again IMMEDIATELY before the send. A claim that came back too late is
 * handed back unsent, never sent past the cut-off.
 *
 * runSendQueues() is the one scheduler over several queues: round robin, one
 * send per queue per turn, starting each run with a different queue
 * (rotating), so every queue gets at least one send opportunity per run while
 * time allows, and across runs none can be starved by a backlog in another.
 *
 * Round 3m: running out of time (the cut-off) is normal and ends the run
 * quietly, but only when it is reached BEFORE work starts (round 3n: no claim
 * starts with less than CLAIM_MIN_MS left; a claim that was started and then
 * timed out is a database failure). A DATABASE failure (a broken connection, a commit with no answer,
 * a result that could not be written) is not: it is logged, the queue is told
 * (queue.failed), it is listed in `failures`, and the callers report it (the
 * cron answers 503).
 *
 * SERVER ONLY.
 */

import type { getDb } from "./db";
import { DeadlineSession, isOutOfTime, isUncertain, isConnectionLost, isRowBusy } from "./db-deadline";

type Db = ReturnType<typeof getDb>;

/** Runs one short transaction for a send's result or a hand-back, bounded by its own deadline (see above). */
export type Writer = <T>(fn: (tx: Db) => Promise<T>) => Promise<T>;

export interface ClaimedSend {
  /** The cut-off passed after the claim: give it back unsent (its try not counted). */
  release(write: Writer): Promise<void>;
  /** Send it and record the result (on this claimed item only). Throws only when the result could not be recorded. */
  send(write: Writer): Promise<void>;
}

export interface SendQueue {
  /** For logs, e.g. "ticket alerts". */
  name: string;
  /** The most sends this queue may start in one run. */
  max: number;
  /** Take the next due item inside `tx` (bounded by the run's cut-off), or null when nothing is due. */
  claim(tx: Db): Promise<ClaimedSend | null>;
  /** The queue could not be worked (a database failure, or its claim was refused): record why. */
  failed(err: unknown): void;
}

/**
 * No claim STARTS with less than this left before the cut-off (round 3n). A
 * claim is one short statement (milliseconds), so one that was started with
 * at least this long and still got no answer by the cut-off means the
 * database stopped answering: a failure, reported, never a normal stop.
 */
export const CLAIM_MIN_MS = 1_000;

/** How long one result write (or hand-back) may take, its own deadline. */
export const RESULT_WRITE_MS = 4_000;
/** The longest a result write waits for a row someone else holds. */
export const RESULT_LOCK_WAIT_MS = 2_000;

/**
 * What one sendOne() did:
 *   sent      a send was made and its result recorded (or its claim had been lost)
 *   empty     nothing due in this queue
 *   released  claimed, but the cut-off had passed: handed back unsent
 *   stopped   the cut-off reached before a claim was started: the run ends, normally
 *   error     a database failure or a refused claim: the queue is done for this run, the failure reported
 */
export type SendStep = "sent" | "empty" | "released" | "stopped" | "error";

export type SendFailure = { queue: string; reason: string };

/** Why a database step failed, in words for the report. */
function why(err: unknown, what: string): string {
  if (isUncertain(err)) return `${what}: the database did not answer the commit (it may or may not have been saved)`;
  if (isConnectionLost(err)) return `${what}: the database connection broke`;
  if (isRowBusy(err)) return `${what}: a row it needed stayed locked by another worker`;
  if (isOutOfTime(err)) return `${what}: the database did not answer in time`;
  return `${what}: ${err instanceof Error ? err.message : String(err)}`;
}

/** A writer on `session` whose every transaction gets its own short deadline, never past `hardStop`. */
export function resultWriter(session: DeadlineSession, hardStop?: number): Writer {
  return (fn) => {
    const deadline = Math.min(Date.now() + RESULT_WRITE_MS, hardStop ?? Infinity);
    return session.tx((tx) => fn(tx), { deadline, lockWaitMs: RESULT_LOCK_WAIT_MS });
  };
}

/** One bounded claim, the cut-off checked again right before the send, then the send. */
export async function sendOne(
  queue: SendQueue,
  claims: DeadlineSession,
  write: Writer,
  startBy: number,
  failures: SendFailure[] = [],
): Promise<SendStep> {
  const fail = (err: unknown, what: string): SendStep => {
    const reason = why(err, what);
    console.error(`[send] ${queue.name}: ${reason}. Nothing more is sent from it this run; anything claimed is taken again when its claim runs out.`);
    failures.push({ queue: queue.name, reason });
    queue.failed(err);
    return "error";
  };
  // The cut-off reached (or too close to start a claim) BEFORE any work: normal, the run is over.
  if (startBy - Date.now() < CLAIM_MIN_MS) return "stopped";
  let claimed: ClaimedSend | null;
  try {
    claimed = await claims.tx((tx) => queue.claim(tx));
  } catch (err) {
    // Started in time, then no answer by the cut-off (round 3n: a database that
    // stopped answering is not a normal stop), a broken connection, an
    // unanswered commit or a refused claim: a failure, reported, never "ok".
    return fail(err, "claiming the next one");
  }
  if (!claimed) return "empty";
  // The cut-off again, IMMEDIATELY before the send: too late, hand it back unsent.
  if (Date.now() >= startBy) {
    try {
      await claimed.release(write);
    } catch (err) {
      // Not handed back: its lease runs out and it is taken again later.
      fail(err, "handing back a late claim");
    }
    return "released";
  }
  try {
    await claimed.send(write);
  } catch (err) {
    return fail(err, "recording a send's result");
  }
  return "sent";
}

/** Which queue goes first this run: a different one each cron period (every 10 minutes). */
export const ROTATE_EVERY_MS = 10 * 60_000;

export type SchedulerRun = {
  /** Sends started per queue, by name. */
  sends: Record<string, number>;
  /** Claims handed back unsent at the cut-off. */
  released: number;
  /** The run ended at the cut-off with queues still able to send. */
  stoppedEarly: boolean;
  /** The queue that went first. */
  first: string | null;
  /** Database failures (round 3m): each also told to its queue and logged. Empty when none. */
  failures: SendFailure[];
};

/**
 * Work several queues fairly until each is empty or at its `max`, or until
 * `startBy` (no send STARTS at or after it). Round robin, one send per queue
 * per turn; the starting queue rotates (`start`, by default the cron period
 * number), so a queue that missed out at the cut-off goes first another run.
 * Claims share one DeadlineSession bounded by `startBy`; results and
 * hand-backs another (round 3m), each write with its own deadline, never past
 * `hardStop`. A queue with a database failure stops for the run; the others go on.
 */
export async function runSendQueues(queues: SendQueue[], opts: { startBy: number; start?: number; hardStop?: number }): Promise<SchedulerRun> {
  const out: SchedulerRun = { sends: Object.fromEntries(queues.map((q) => [q.name, 0])), released: 0, stoppedEarly: false, first: null, failures: [] };
  if (!queues.length) return out;
  const n = queues.length;
  const start = (((opts.start ?? Math.floor(Date.now() / ROTATE_EVERY_MS)) % n) + n) % n;
  let active = [...queues.slice(start), ...queues.slice(0, start)];
  out.first = active[0].name;
  const claims = new DeadlineSession(opts.startBy);
  const results = new DeadlineSession(opts.hardStop ?? Number.MAX_SAFE_INTEGER);
  const write = resultWriter(results, opts.hardStop);
  try {
    while (active.length) {
      const still: SendQueue[] = [];
      for (const q of active) {
        if (out.sends[q.name] >= q.max) continue;
        const step = await sendOne(q, claims, write, opts.startBy, out.failures);
        if (step === "sent") {
          out.sends[q.name]++;
          if (out.sends[q.name] < q.max) still.push(q);
        } else if (step === "released" || step === "stopped") {
          if (step === "released") out.released++;
          out.stoppedEarly = true;
          return out;
        }
        // "empty" and "error": this queue is done for the run; the others go on.
      }
      active = still;
    }
    return out;
  } finally {
    claims.close();
    results.close();
  }
}
