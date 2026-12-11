"use client";

import { useCallback, useEffect, useState } from "react";
import { signIn, signOut, useSession } from "next-auth/react";
import { authJsProviderId, useMicrosoftSignIn } from "../use-microsoft-signin";
import { outcomeUnknown, readAnswer, answerConfirms } from "@/lib/admin-outcome";

/**
 * "Sign-in methods" for a signed-in person (audit round 1e): which providers
 * are linked to their account, and Link / Unlink buttons. The server side is
 * app/api/account/sign-in-methods/route.ts; the flow is in lib/account-link.ts.
 *
 * Audit round 2 (M3): linking and unlinking need a sign-in from the last 10
 * minutes. When the server says so ({reauth: true}) the page offers "Sign in
 * again" with the same provider, and the person comes straight back here.
 * "Sign out everywhere" ends every session of the account on every device.
 */

type Provider = "google" | "github" | "microsoft";
interface Method {
  provider: Provider;
  accountId: string;
  email: string | null;
}

const NAMES: Record<Provider, string> = { google: "Google", github: "GitHub", microsoft: "Microsoft" };

// Answers from a finished link (lib/account-link.ts linkResultUrl).
const LINK_MESSAGES: Record<string, string> = {
  linked: "Linked. You can now sign in with it.",
  already: "That account was already linked.",
  taken: "That account is linked to a different MakoBot account, so it wasn't added.",
  expired: "That link request ran out. Try again.",
  failed: "Linking didn't work. Try again, or email support@makobot.com.",
};

// A sign-out with no clear answer (round 3n): it may have worked.
const UNCONFIRMED_SIGN_OUT = "We were unable to verify the sign-out. Please refresh the page. If you are no longer signed in, the process succeeded.";

const BUTTON =
  "px-4 py-2 rounded-lg border border-[#cfd9e5] bg-white text-sm font-semibold text-[#3d5273] hover:bg-[#f1f5f9] disabled:opacity-50 disabled:cursor-not-allowed focus:outline-none focus-visible:ring-2 focus-visible:ring-offset-2 focus-visible:ring-[#0061aa]";

export default function SignInMethods() {
  const [methods, setMethods] = useState<Method[] | null>(null);
  const [message, setMessage] = useState<string>("");
  const [busy, setBusy] = useState(false);
  const [needReauth, setNeedReauth] = useState(false);
  // The last reload failed: the list shown is the last one read, maybe out of date (round 3n).
  const [stale, setStale] = useState(false);
  const { data: session } = useSession();
  const signInProvider: Provider = session?.user?.signInProvider ?? "google";
  const microsoft = useMicrosoftSignIn();

  // True only when the list was read from the server just now (round 3n).
  const load = useCallback(async (): Promise<boolean> => {
    try {
      const res = await fetch("/api/account/sign-in-methods", { cache: "no-store" });
      const data = await res.json();
      if (!res.ok) throw new Error(data?.error || "Could not load your sign-in methods.");
      if (!Array.isArray(data?.methods)) throw new Error("Could not load your sign-in methods.");
      setMethods(data.methods as Method[]);
      setStale(false);
      return true;
    } catch (e) {
      // A failed reload keeps the list last read, marked out of date; it is never replaced by an empty one.
      setMethods((prev) => prev ?? []);
      setStale(true);
      setMessage(e instanceof Error ? e.message : "Could not load your sign-in methods.");
      return false;
    }
  }, []);

  useEffect(() => {
    const result = new URLSearchParams(window.location.search).get("link");
    // eslint-disable-next-line react-hooks/set-state-in-effect -- read the URL once after mount
    if (result && LINK_MESSAGES[result]) setMessage(LINK_MESSAGES[result]);
    void load();
  }, [load]);

  /** True when the server wants a fresh sign-in first; shows the message and the button. */
  function askedToReauth(res: Response, data: { error?: string; reauth?: boolean }): boolean {
    if (res.status !== 403 || data?.reauth !== true) return false;
    setNeedReauth(true);
    setMessage(data.error || "For safety, sign in again first.");
    return true;
  }

  async function reauth() {
    setBusy(true);
    await signIn(authJsProviderId(signInProvider), { redirectTo: "/get-key#sign-in-methods" });
  }

  async function signOutEverywhere() {
    if (!window.confirm("Sign out of MakoBot on every browser and device, this one included?")) return;
    setBusy(true);
    setMessage("");
    try {
      const res = await fetch("/api/account/sign-out-everywhere", { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" });
      const data = await readAnswer(res);
      if (res.ok && answerConfirms(data)) {
        setMessage("Signed out everywhere. Taking you back to the sign-in page…");
        await signOut({ redirectTo: "/get-key" });
        return;
      }
      // No clear answer (a server error, or a reply that was lost, round 3n): it may have worked.
      if (res.ok || outcomeUnknown(res.status)) throw new Error(UNCONFIRMED_SIGN_OUT);
      throw new Error(typeof data?.error === "string" && data.error ? data.error : "That didn't work. Try again.");
    } catch (e) {
      setMessage(e instanceof TypeError ? UNCONFIRMED_SIGN_OUT : e instanceof Error ? e.message : UNCONFIRMED_SIGN_OUT);
      setBusy(false);
    }
  }

  async function link(provider: Provider) {
    setBusy(true);
    setMessage("");
    try {
      const res = await fetch("/api/account/sign-in-methods", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ provider }),
      });
      const data = await readAnswer(res);
      if (askedToReauth(res, data ?? {})) {
        setBusy(false);
        return;
      }
      // Only a clear yes starts the provider's sign-in (round 3n); anything else is safe to try again.
      if (!res.ok || !answerConfirms(data)) throw new Error((typeof data?.error === "string" && data.error) || "Linking didn't start. Try again.");
      // The provider's own sign-in; it comes back to this page with ?link=…
      await signIn(authJsProviderId(provider), { redirectTo: "/get-key" });
    } catch (e) {
      setMessage(e instanceof Error ? e.message : "Linking didn't start. Try again.");
      setBusy(false);
    }
  }

  async function unlink(m: Method) {
    if (!window.confirm(`Unlink ${NAMES[m.provider]}${m.email ? ` (${m.email})` : ""}? You won't be able to sign in to this account with it until you link it again here, and you'll be signed out everywhere.`)) return;
    setBusy(true);
    setMessage("");
    try {
      const res = await fetch("/api/account/sign-in-methods", {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ provider: m.provider, accountId: m.accountId }),
      });
      const data = await readAnswer(res);
      if (askedToReauth(res, data ?? {})) return;
      if (res.ok && answerConfirms(data)) {
        // Unlinking ends every session of the account, this one included
        // (lib/session-check.ts), so the page reloads to the sign-in buttons.
        setMessage(`${NAMES[m.provider]} unlinked. For safety you've been signed out everywhere; sign in again.`);
        window.setTimeout(() => window.location.reload(), 2500);
        return;
      }
      // A server error, or a reply that was lost (rounds 3m, 3n): it may have been unlinked anyway.
      if (res.ok || outcomeUnknown(res.status)) {
        await unlinkUnconfirmed(m.provider);
        return;
      }
      setMessage((typeof data?.error === "string" && data.error) || "Unlinking didn't work. Try again.");
    } catch {
      // No answer at all: it may have been unlinked anyway.
      await unlinkUnconfirmed(m.provider);
    } finally {
      setBusy(false);
    }
  }

  /**
   * After an Unlink with no clear answer: read the list again, and only call
   * it current when that read worked (round 3n). Otherwise the list stays as
   * it was, marked out of date.
   */
  async function unlinkUnconfirmed(provider: Provider) {
    const reloaded = await load();
    setMessage(
      reloaded
        ? `We could not verify if ${NAMES[provider]} was unlinked. The list above reflects current data. Please sign back in if you had been signed out.`
        : `We could not verify if ${NAMES[provider]} was unlinked, and the list failed to update. Please reload the page to view current connections.`,
    );
  }

  const onlyOne = (methods?.length ?? 0) < 2;

  return (
    <section id="sign-in-methods" aria-labelledby="sign-in-methods-heading" className="mt-8 w-full max-w-lg bg-[#f8f9fb] rounded-xl p-6 border border-[#dbdbdb] text-left">
      <h2 id="sign-in-methods-heading" className="text-lg font-semibold mb-1">
        Sign-in methods
      </h2>
      <p className="text-sm text-[#555555] mb-4">The accounts you can use to sign in to MakoBot.</p>

      {methods === null ? (
        <p className="text-sm text-[#5f6f86]">Loading…</p>
      ) : methods.length > 0 ? (
        <ul className="mb-4 divide-y divide-[#e3e8ef] border border-[#e3e8ef] rounded-lg bg-white">
          {methods.map((m) => (
            <li key={`${m.provider}:${m.accountId}`} className="flex items-center justify-between gap-3 px-4 py-3">
              <span className="text-sm">
                <span className="font-semibold">{NAMES[m.provider]}</span>
                {m.email && <span className="text-[#5f6f86]"> · {m.email}</span>}
              </span>
              <button
                type="button"
                onClick={() => unlink(m)}
                disabled={busy || onlyOne}
                aria-label={`Unlink ${NAMES[m.provider]}${m.email ? ` ${m.email}` : ""}`}
                title={onlyOne ? "You need at least one way to sign in." : undefined}
                className={BUTTON}
              >
                Unlink
              </button>
            </li>
          ))}
        </ul>
      ) : null}
      {stale && methods !== null && (
        <p className="mb-4 text-xs text-[#8a4b00]">The information here might be stale. Refresh the page to see the latest version.</p>
      )}

      <div className="flex flex-wrap gap-3">
        <button type="button" onClick={() => link("google")} disabled={busy} className={BUTTON}>
          Link Google
        </button>
        <button type="button" onClick={() => link("github")} disabled={busy} className={BUTTON}>
          Link GitHub
        </button>
        {microsoft && (
          <button type="button" onClick={() => link("microsoft")} disabled={busy} className={BUTTON}>
            Link Microsoft
          </button>
        )}
      </div>
      {onlyOne && methods !== null && methods.length > 0 && (
        <p className="mt-3 text-xs text-[#5f6f86]">Link a second method before you can unlink this one.</p>
      )}

      <p role="status" aria-live="polite" className="mt-4 text-sm text-[#3d5273] min-h-[1.25rem]">
        {message}
      </p>
      {needReauth && (
        <button type="button" onClick={reauth} disabled={busy} className={`${BUTTON} mt-2`}>
          Sign in again with {NAMES[signInProvider]}
        </button>
      )}

      <div className="mt-6 pt-4 border-t border-[#e3e8ef]">
        <button type="button" onClick={signOutEverywhere} disabled={busy} className={BUTTON}>
          Sign out everywhere
        </button>
        <p className="mt-2 text-xs text-[#5f6f86]">Signs this account out on every browser and device, this one included.</p>
      </div>
    </section>
  );
}
