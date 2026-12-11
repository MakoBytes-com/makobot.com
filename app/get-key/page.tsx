"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { useSession, signIn } from "next-auth/react";
import { Logo } from "../components";
import RequestInvite from "../request-invite";
import SignInMethods from "./sign-in-methods";
import { authJsProviderId, useMicrosoftSignIn } from "../use-microsoft-signin";
import { OFFLINE_HEADING, OFFLINE_BODY } from "@/lib/offline";

/**
 * MakoBot is by invitation only (lib/offline.ts): no keys are handed out here and
 * nothing downloads, so this page asks for an invitation by email. It must still offer
 * sign-in, because it is NextAuth's sign-in page (lib/auth.ts) and the only
 * way into /admin. The key-and-download flow it used to carry is in git
 * history (before this commit) for the relaunch.
 */
export default function GetKeyPage() {
  const { data: session, status } = useSession();
  // Set by lib/auth.ts when a sign-in was turned away (read once, client side).
  const [signInError, setSignInError] = useState<string | null>(null);
  const [refusedProvider, setRefusedProvider] = useState("Google");
  const microsoft = useMicrosoftSignIn();
  useEffect(() => {
    const q = new URLSearchParams(window.location.search);
    const e = q.get("error");
    // eslint-disable-next-line react-hooks/set-state-in-effect -- read the URL once after mount
    if (e) setSignInError(e);
    if (q.get("provider") === "github") setRefusedProvider("GitHub");
    if (q.get("provider") === "microsoft") setRefusedProvider("Microsoft");
  }, []);

  // NextAuth sends people here with ?callbackUrl=/admin; send them back there.
  function signInWith(provider: "google" | "github" | "microsoft") {
    const cb = new URLSearchParams(window.location.search).get("callbackUrl");
    const safe = cb && cb.startsWith("/") && !cb.startsWith("//") ? cb : "/get-key";
    signIn(authJsProviderId(provider), { redirectTo: safe });
  }

  return (
    <main id="main" className="relative overflow-x-clip min-h-screen flex flex-col items-center justify-center px-6 py-20">
      {/* Decoration: never wider than the screen, and clipped by <main>, so a 320px phone gets no sideways scroll (audit round 3). */}
      <div
        aria-hidden="true"
        className="absolute top-1/3 left-1/2 -translate-x-1/2 w-[min(500px,100%)] aspect-square rounded-full bg-[#0061aa] opacity-[0.05] blur-[120px] pointer-events-none"
      />

      <Logo size={80} />
      <h1 className="text-3xl sm:text-4xl font-bold mt-8 mb-3 text-center">{OFFLINE_HEADING}</h1>
      <p className="text-[#555555] text-center max-w-md mb-10 leading-relaxed">{OFFLINE_BODY}</p>

      <div className="bg-[#f8f9fb] rounded-xl p-8 border border-[#dbdbdb] w-full max-w-lg flex justify-center">
        <RequestInvite />
      </div>

      {signInError && (
        <p role="alert" className="mt-8 max-w-lg text-sm text-[#7a4b00] bg-[#fff8e6] border border-[#f3d48a] rounded-lg px-4 py-3 text-center leading-relaxed">
          {signInError === "link-refused"
            ? `That ${refusedProvider} account isn't linked to your MakoBot account. Sign in the way you did before, then come back to this page and choose Link ${refusedProvider} under Sign-in methods. Or email support@makobot.com and we'll help.`
            : signInError === "try-again"
              ? "We couldn't check that sign-in just now. Wait a minute and try again, or email support@makobot.com."
              : signInError === "Configuration"
                ? // Auth.js's own error page now comes here too (lib/auth.ts pages.error, audit round 3): a server-side sign-in problem.
                  "Sign-in isn't working on our side right now. Wait a few minutes and try again, or email support@makobot.com."
                : "That sign-in didn't go through. Try again, or email support@makobot.com."}
        </p>
      )}

      {status !== "loading" && (
        <div className="mt-8 text-sm text-[#5f6f86] text-center">
          {/* A session with no account id (its check could not run) offers sign-in too. */}
          {session?.user?.id ? (
            session.user.isAdmin ? (
              <Link href="/admin" className="underline hover:no-underline text-[#0061aa]">
                Go to admin
              </Link>
            ) : (
              <span>{session.user.email ? `Signed in as ${session.user.email}` : "Signed in"}</span>
            )
          ) : (
            <span>
              Site admin? Sign in with{" "}
              <button type="button" onClick={() => signInWith("google")} className="underline hover:no-underline">
                Google
              </button>
              {microsoft ? ", " : " or "}
              <button type="button" onClick={() => signInWith("github")} className="underline hover:no-underline">
                GitHub
              </button>
              {microsoft && (
                <>
                  {" "}
                  or{" "}
                  <button type="button" onClick={() => signInWith("microsoft")} className="underline hover:no-underline">
                    Microsoft
                  </button>
                </>
              )}
              .
            </span>
          )}
        </div>
      )}

      {status === "authenticated" && session?.user?.id && <SignInMethods />}

      <Link href="/" className="mt-6 text-sm text-[#666666] hover:text-[#5e5e5e] transition-colors">
        &larr; Back to makobot.com
      </Link>
    </main>
  );
}
