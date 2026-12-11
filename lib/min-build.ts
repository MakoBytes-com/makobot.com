/**
 * The "oldest build invited copies may run" setting, as typed by an admin
 * (audit round 3p). Client-safe: used by Admin > Invitations before sending
 * and by /api/admin/invites before saving, so both accept the same input.
 *
 * Only a whole number (digits only, like 473) is a build. An empty field or
 * an explicit 0 means "any build" (it clears the setting). Anything else
 * ("47O" with a letter O, "4.5", "-1", "1e3") is refused; it never silently
 * becomes 0, which would clear the setting.
 */

/** Largest build number accepted (nine digits). */
export const MAX_BUILD = 999_999_999;

/** What an admin is told when the input is refused. */
export const MIN_BUILD_ERROR = "The oldest build must be a whole number, like 473. Use 0, or leave it empty, to allow any build.";

/** The build number, 0 for "any build", or null when the input is not a whole number. */
export function parseMinBuild(raw: unknown): number | null {
  if (typeof raw === "number") return Number.isSafeInteger(raw) && raw >= 0 && raw <= MAX_BUILD ? raw : null;
  if (typeof raw !== "string") return null;
  const t = raw.trim();
  if (t === "") return 0;
  if (!/^[0-9]{1,9}$/.test(t)) return null;
  return Number(t);
}
