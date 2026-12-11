"use client";

import { signIn, useSession } from "next-auth/react";
import { authJsProviderId } from "../use-microsoft-signin";

/**
 * True when an admin route refused because the sign-in is older than 10
 * minutes (lib/fresh-sign-in.ts REAUTH_BODY). Destructive admin actions
 * need a recent sign-in (audit round 3, Claude M2), like granting admin.
 */
export function needsReauth(status: number, body: unknown): boolean {
  return status === 403 && Boolean(body && typeof body === "object" && (body as { reauth?: unknown }).reauth === true);
}

/** "Sign in again" with the method this session used, then back to `redirectTo`. */
export function ReauthButton({ redirectTo, className }: { redirectTo: string; className?: string }) {
  const { data: session } = useSession();
  return (
    <button
      type="button"
      onClick={() => void signIn(authJsProviderId(session?.user?.signInProvider ?? "google"), { redirectTo })}
      className={className ?? "ml-3 px-3 py-1 rounded-lg border border-[#a8232b]/40 font-semibold hover:bg-white"}
    >
      Sign in again
    </button>
  );
}
