/**
 * What a page may say after a change it sent did not come back clearly OK
 * (audit rounds 3m, 3n). Client-safe: no server imports.
 *
 * A refusal (4xx: not allowed, a fresh sign-in needed, bad input, a conflict)
 * changed nothing. But a server error (5xx), a gateway timeout, no answer at
 * all (the network dropped), or a 2xx whose body cannot be read or does not
 * say what was done (round 3n) can come AFTER the change was saved: the page
 * cannot know. Then it must say the outcome is unknown and reload what the
 * server actually holds, never "nothing was changed", and never call what it
 * shows current unless that reload worked.
 */

/** True when the change may or may not have been applied: no answer, or a server error. */
export function outcomeUnknown(status: number | null | undefined): boolean {
  return status == null || status >= 500;
}

/** The JSON object a response carried, or null when there was none or it could not be read. */
export async function readAnswer(res: Response): Promise<Record<string, unknown> | null> {
  try {
    const j: unknown = await res.json();
    return j && typeof j === "object" && !Array.isArray(j) ? (j as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

/**
 * A success answer the page can act on (round 3n): `ok: true`, and each of
 * `fields` present. A 2xx without that (a lost or cut-off body) is an UNKNOWN
 * outcome, not a success and not a refusal.
 */
export function answerConfirms(body: Record<string, unknown> | null, fields: string[] = []): boolean {
  return !!body && body.ok === true && fields.every((f) => body[f] !== undefined && body[f] !== null);
}

/** The error a refusal or failure carried, else `HTTP <status>`, else what was missing. */
export function answerError(res: Response | null, body: Record<string, unknown> | null): string {
  if (body && typeof body.error === "string" && body.error) return body.error;
  if (res && res.ok) return "the answer could not be read";
  return res ? `HTTP ${res.status}` : "the network request failed";
}

/**
 * The message for an unknown outcome. `what` is the action, e.g. "Blocking
 * build 103"; `reloaded` whether the server's state was read again
 * successfully just now (round 3n: only then is what is shown called
 * current); `shown` what was reloaded ("The list", "The switch").
 */
export function unknownOutcomeMessage(what: string, detail: string | undefined, reloaded: boolean, shown = "The list"): string {
  const head = `${what}: no clear answer came back${detail ? ` (${detail})` : ""}, so it may or may not have been applied.`;
  return reloaded
    ? `${head} ${shown} has been reloaded from the server and shows what is in effect now; check it before trying again.`
    : `${head} Reloading ${shown.toLowerCase()} failed as well, so what is shown may be out of date: reload the page before trying again.`;
}
