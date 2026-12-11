import { timingSafeEqual, createHash } from "node:crypto";

const digest = (s: string) => createHash("sha256").update(s, "utf8").digest();

/** "Authorization: Bearer <secret>", compared in constant time (hashing first evens out the lengths). */
export function bearerMatches(request: Request, secret: string | undefined | null): boolean {
  if (!secret) return false;
  const given = request.headers.get("authorization") ?? "";
  return timingSafeEqual(digest(given), digest(`Bearer ${secret}`));
}

/** Two secrets compared in constant time. False when either is missing. */
export function sameSecretValue(given: string | null | undefined, expected: string | null | undefined): boolean {
  if (!given || !expected) return false;
  return timingSafeEqual(digest(given), digest(expected));
}
