"use client";

import { signIn } from "next-auth/react";
import { authJsProviderId } from "../use-microsoft-signin";

/**
 * The admin area opens only for the admin's Microsoft sign-in, for 12 hours
 * after it (lib/microsoft-signin.ts ADMIN_SESSION_SECONDS, 2026-12-11). Every
 * admin route answers 403 once that has run out, or when the session is no
 * longer the admin's, and changes nothing. So a 403 here means: sign in with
 * Microsoft again.
 */
export function needsReauth(status: number): boolean {
  return status === 403;
}

/** What a page says when an admin action was refused that way. */
export const REAUTH_MESSAGE =
  "Your admin sign-in has run out (it lasts 12 hours after you sign in with Microsoft). Nothing was changed. Sign in again, then press it again.";

/** "Sign in with Microsoft" again, then back to `redirectTo`. */
export function ReauthButton({ redirectTo, className }: { redirectTo: string; className?: string }) {
  return (
    <button
      type="button"
      onClick={() => void signIn(authJsProviderId("microsoft"), { redirectTo })}
      className={className ?? "ml-3 px-3 py-1 rounded-lg border border-[#a8232b]/40 font-semibold hover:bg-white focus:outline-2 focus:outline-offset-2 focus:outline-[#3a94d6]"}
    >
      Sign in with Microsoft again
    </button>
  );
}
