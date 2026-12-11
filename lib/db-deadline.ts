/**
 * Database work that cannot outlast an absolute deadline (audit rounds 3h, 3i).
 *
 * Postgres's statement_timeout and lock_timeout apply to ONE statement each,
 * and only on the server: they do not cover waiting for a connection, a reply
 * lost on the network, or COMMIT and ROLLBACK themselves. So a deadline here
 * is enforced in three ways at once:
 *   - the limits are set again before EVERY statement, to the time left at
 *     that moment (set_config(..., true): this transaction only);
 *   - on this side, every await of the transaction (getting the connection,
 *     BEGIN, each statement, the caller's own code, COMMIT, ROLLBACK) is
 *     raced against the deadline. At the deadline the caller is answered at
 *     once, and the connection is DESTROYED (never handed back to a pool):
 *     the server rolls back whatever it had not committed;
 *   - the work runs on a connection of its own (dedicatedDb, one per
 *     DeadlineSession), so destroying it never touches the shared pool;
 *   - (round 3k) each transaction RESERVES that connection (postgres.js
 *     sql.reserve()) and sends BEGIN, every statement and COMMIT through the
 *     reservation. A reservation is bound to one connection: if it drops, every
 *     later statement is refused (CONNECTION_CLOSED) and NEVER runs on a
 *     replacement connection outside the transaction. The client alone would
 *     reconnect after a drop and run the rest as separate auto-committed
 *     statements: a stale write after the row lock was lost.
 *
 * Outcomes of DeadlineSession.tx():
 *   - the result: committed.
 *   - OutOfTimeError, or Postgres's 57014 / 55P03 (isOutOfTime): the deadline
 *     came first, before COMMIT was sent: NOT committed (rolled back).
 *   - UncertainCommitError (isUncertain): COMMIT was sent but no answer came
 *     by the deadline, or the connection broke while waiting for it. It may
 *     or may not have been committed. Never report it as done or as failed:
 *     the work must be safe to check and do again next time (every
 *     delivery-check write is: each applies only while the row still shows
 *     the state it changes).
 *   - ConnectionLostError (isConnectionLost): the connection broke before
 *     COMMIT was sent: NOT committed (the server rolled back); try again
 *     next run.
 *   - RowBusyError (isRowBusy, round 3l): with `lockWaitMs`, a row lock was
 *     held by someone else past that cap (well before the deadline): NOT
 *     committed. Only that task is put off; the run goes on with the others.
 *   - any other error: Postgres refused something; rolled back.
 *
 * SERVER ONLY.
 */

import { getDb, dedicatedDb } from "./db";

type Db = ReturnType<typeof getDb>;
type Pending<X> = PromiseLike<X> & { cancel?: () => unknown };

/** The deadline passed before the work was committed: nothing was written; it is left for the next run. */
export class OutOfTimeError extends Error {
  constructor() {
    super("ran out of time");
    this.name = "OutOfTimeError";
  }
}

/** COMMIT was sent but its answer did not come by the deadline: whether it was written is unknown. */
export class UncertainCommitError extends Error {
  constructor(cause?: unknown) {
    super("the commit's outcome is unknown (no answer by the deadline)");
    this.name = "UncertainCommitError";
    if (cause !== undefined) (this as { cause?: unknown }).cause = cause;
  }
}

/** Out of time and NOT committed: our own check, or Postgres stopping a statement (57014) or a lock wait (55P03) at the limit we set. */
export function isOutOfTime(err: unknown): boolean {
  const code = (err as { code?: string })?.code;
  return err instanceof OutOfTimeError || code === "57014" || code === "55P03";
}

export function isUncertain(err: unknown): boolean {
  return err instanceof UncertainCommitError;
}

/** The connection broke before COMMIT was sent (round 3k): nothing was written; it is left for the next run. */
export class ConnectionLostError extends Error {
  constructor(cause?: unknown) {
    super("the database connection was lost before the commit; nothing was written");
    this.name = "ConnectionLostError";
    if (cause !== undefined) (this as { cause?: unknown }).cause = cause;
  }
}

export function isConnectionLost(err: unknown): boolean {
  return err instanceof ConnectionLostError;
}

/**
 * A row this work needed was held by someone else for longer than the work's
 * own lock-wait cap (round 3l, `lockWaitMs`), well before the deadline:
 * NOT committed (rolled back). Only this work is put off; the caller goes on
 * with the next task, and this one is first in line next run.
 */
export class RowBusyError extends Error {
  constructor(cause?: unknown) {
    super("a row it needed was locked by another worker for too long; nothing was written");
    this.name = "RowBusyError";
    if (cause !== undefined) (this as { cause?: unknown }).cause = cause;
  }
}

export function isRowBusy(err: unknown): boolean {
  return err instanceof RowBusyError;
}

/** Options for one transaction. */
export type TxOptions = {
  /**
   * The longest this transaction may wait for any one row lock (ms), however
   * much time the deadline leaves (round 3l): a row held by someone else
   * puts off only this task (RowBusyError), never the whole run.
   */
  lockWaitMs?: number;
  /**
   * This transaction's own absolute deadline (epoch ms) instead of the
   * session's (round 3m): one session can then run writes that each get a
   * short deadline of their own (the results of sends, lib/send-queue.ts).
   */
  deadline?: number;
};

/** A broken or closed connection (postgres.js CONNECTION_* / CONNECT_TIMEOUT, or a socket error), as opposed to an error in the caller's own code. */
function connectionBroke(err: unknown): boolean {
  const code = (err as { code?: unknown })?.code;
  return typeof code === "string" && /^(CONNECTION_|CONNECT_TIMEOUT|ECONNRESET|ECONNREFUSED|EPIPE|ETIMEDOUT|ENOTCONN|EHOSTUNREACH|ENETUNREACH)/.test(code);
}

/** An answer from Postgres itself (a five-character SQLSTATE), as opposed to a broken connection. */
function fromServer(err: unknown): boolean {
  const code = (err as { code?: unknown })?.code;
  return typeof code === "string" && /^[0-9A-Z]{5}$/.test(code);
}

/**
 * The database failed (round 3o): out of time, a commit with no answer, a
 * lost or refused connection, or an error from Postgres itself, as opposed
 * to an error in the caller's own code or another service.
 */
export function isDatabaseError(err: unknown): boolean {
  return isOutOfTime(err) || isUncertain(err) || isConnectionLost(err) || isRowBusy(err) || connectionBroke(err) || fromServer(err);
}

/**
 * Wait for `work`, but no longer than `deadline` (epoch ms): past it, throw
 * OutOfTimeError. For a step that cannot be cancelled (a once-per-instance
 * table check).
 */
export async function withinDeadline<T>(work: Promise<T>, deadline: number | undefined): Promise<T> {
  if (deadline === undefined) return work;
  // Past the deadline already, work that has ALREADY finished (a table check
  // done earlier in this instance) still counts: it settles before the timer
  // below fires (round 3m). Anything still running loses at once.
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new OutOfTimeError()), Math.max(0, deadline - Date.now()));
  });
  try {
    return await Promise.race([work, late]);
  } finally {
    clearTimeout(timer);
    work.catch(() => {});
  }
}

type Ending = { end?: (o: { timeout: number }) => Promise<unknown> } | null;
type Tagged = (s: TemplateStringsArray, ...v: unknown[]) => Pending<unknown>;
type Reserved = Tagged & { release?: () => unknown; json?: unknown };

/**
 * One run's database work under one absolute deadline, on a connection of
 * its own (opened when first needed). close() when the run ends. The
 * connection is destroyed at once if a transaction is cut off; a new one is
 * opened only if there is time left for more work.
 */
export class DeadlineSession {
  private client: Db | null = null;
  readonly deadline: number;
  constructor(deadline: number) {
    this.deadline = deadline;
  }

  left(): number {
    return Math.floor(this.deadline - Date.now());
  }

  private connection(): Db {
    if (!this.client) this.client = dedicatedDb() as unknown as Db;
    return this.client;
  }

  /** Destroy the connection now: never reused, never pooled; the server rolls back anything uncommitted. */
  destroy(): void {
    const c = this.client as unknown as Ending;
    this.client = null;
    if (c?.end) void Promise.resolve(c.end({ timeout: 0 })).catch(() => {});
  }

  /** The run is over: let the connection go without waiting for it. */
  close(): void {
    const c = this.client as unknown as Ending;
    this.client = null;
    if (c?.end) void Promise.resolve(c.end({ timeout: 1 })).catch(() => {});
  }

  async tx<T>(fn: (tx: Db, beforeWrite: () => Promise<void>) => Promise<T>, opts: TxOptions = {}): Promise<T> {
    // This transaction's own deadline (round 3m), else the session's.
    const deadline = opts.deadline ?? this.deadline;
    const left = () => Math.floor(deadline - Date.now());
    if (left() <= 0) throw new OutOfTimeError();
    const cap = opts.lockWaitMs !== undefined && opts.lockWaitMs > 0 ? Math.floor(opts.lockWaitMs) : null;
    // Whether the lock-wait cap, not the deadline, set the lock limit of the statement now running.
    let capped = false;
    const c = this.connection();
    let fired = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const expired = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        fired = true;
        reject(new OutOfTimeError());
      }, Math.max(0, left()));
    });
    expired.catch(() => {});
    const race = <X>(p: PromiseLike<X>): Promise<X> => {
      const q = Promise.resolve(p);
      q.catch(() => {});
      return Promise.race([q, expired]);
    };
    let inFlight: Pending<unknown> | null = null;
    // Every statement: not sent once the deadline has passed, and raced against it.
    const send = <X>(q: Pending<X>): Promise<X> => {
      if (fired || left() <= 0) return Promise.reject(new OutOfTimeError());
      inFlight = q as Pending<unknown>;
      return race(q).finally(() => {
        if (inFlight === q) inFlight = null;
      });
    };
    // Round 3k: ONE reserved connection for the whole transaction (see above).
    let reserved: Reserved | null = null;
    const raw: Tagged = (strings, ...values) => {
      if (!reserved) throw new OutOfTimeError();
      return reserved(strings, ...values);
    };
    const limit = async () => {
      const ms = left();
      if (ms <= 0) throw new OutOfTimeError();
      // Round 3l: a lock wait is capped separately (opts.lockWaitMs), within the time left.
      const lockMs = cap !== null && cap < ms ? cap : ms;
      capped = lockMs < ms;
      await send(raw`SELECT set_config('statement_timeout', ${String(ms)}, true), set_config('lock_timeout', ${String(lockMs)}, true)`);
    };
    // Every statement first narrows both server-side limits to what is left NOW (round 3h).
    const limited = Object.assign((strings: TemplateStringsArray, ...values: unknown[]) => limit().then(() => send(raw(strings, ...values))), {
      json: (c as unknown as { json: unknown }).json,
    }) as unknown as Db;
    const cutOff = () => {
      // Stop what the server is doing and drop the connection: nothing more is sent on it.
      try {
        const p = inFlight?.cancel?.();
        if (p && typeof (p as Promise<unknown>).catch === "function") (p as Promise<unknown>).catch(() => {});
      } catch {
        /* the connection is being destroyed anyway */
      }
      this.destroy();
    };
    let phase: "begin" | "work" | "commit" = "begin";
    try {
      // Waiting for the connection counts against the deadline too; at the
      // deadline the client is destroyed, which also ends the wait.
      reserved = (await race((c as unknown as { reserve: () => Promise<Reserved> }).reserve())) as Reserved;
      if (fired || left() <= 0) throw new OutOfTimeError();
      await send(raw`BEGIN`);
      phase = "work";
      const result = await race(
        fn(limited, async () => {
          if (fired || left() <= 0) throw new OutOfTimeError();
        }),
      );
      // Finished, but too late: never commit after the deadline.
      if (fired || left() <= 0) throw new OutOfTimeError();
      phase = "commit";
      await send(raw`COMMIT`);
      return result;
    } catch (err) {
      if (phase === "commit") {
        // Postgres answered COMMIT with an error: it rolled back, so nothing was written.
        if (!fired && fromServer(err)) throw err;
        // No answer by the deadline, or the connection broke: unknown.
        cutOff();
        throw new UncertainCommitError(err);
      }
      if (fired || !fromServer(err)) {
        // The deadline, a lost reply, a broken connection, or our own check
        // between statements: COMMIT was never sent. Destroy the connection
        // (the server rolls the transaction back) rather than wait on it.
        cutOff();
        if (fired) throw new OutOfTimeError();
        throw connectionBroke(err) ? new ConnectionLostError(err) : err;
      }
      // Postgres refused a statement (including 57014 / 55P03 at our limits):
      // roll back, also no later than the deadline; if that cannot be done in
      // time, destroy the connection instead.
      try {
        await send(raw`ROLLBACK`);
      } catch {
        cutOff();
      }
      // A lock wait stopped by this task's own cap (not the deadline): only this task is put off (round 3l).
      if ((err as { code?: string })?.code === "55P03" && capped) throw new RowBusyError(err);
      throw err;
    } finally {
      clearTimeout(timer);
      // Hand the connection back (after a cut-off it is already destroyed; releasing it then does nothing).
      try {
        reserved?.release?.();
      } catch {
        /* nothing to hand back */
      }
    }
  }
}

/**
 * Run `fn` in one transaction: with no session a plain transaction on the
 * shared pool; with one, bounded by its absolute deadline as described above.
 * `beforeWrite()` checks the clock (call it before a write that follows a
 * lock, so a write never starts after the deadline).
 */
export async function bounded<T>(
  session: DeadlineSession | undefined,
  fn: (tx: Db, beforeWrite: () => Promise<void>) => Promise<T>,
  opts: TxOptions = {},
): Promise<T> {
  if (session) return session.tx(fn, opts);
  if (!opts.lockWaitMs) return getDb().begin((tx) => fn(tx as unknown as Db, async () => {})) as Promise<T>;
  // No deadline, but a lock-wait cap: the same limit for this transaction's lock waits (round 3l).
  try {
    return (await getDb().begin(async (tx) => {
      await tx`SELECT set_config('lock_timeout', ${String(Math.floor(opts.lockWaitMs as number))}, true)`;
      return fn(tx as unknown as Db, async () => {});
    })) as T;
  } catch (err) {
    if ((err as { code?: string })?.code === "55P03") throw new RowBusyError(err);
    throw err;
  }
}
