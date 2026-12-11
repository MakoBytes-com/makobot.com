"use client";

import { useCallback, useEffect, useState } from "react";
import { signIn } from "next-auth/react";

/**
 * "Sign-in methods" for a signed-in person (audit round 1e): which providers
 * are linked to their account, and Link / Unlink buttons. The server side is
 * app/api/account/sign-in-methods/route.ts; the flow is in lib/account-link.ts.
 */

type Provider = "google" | "github";
interface Method {
  provider: Provider;
  accountId: string;
  email: string | null;
}

const NAMES: Record<Provider, string> = { google: "Google", github: "GitHub" };

// Answers from a finished link (lib/account-link.ts linkResultUrl).
const LINK_MESSAGES: Record<string, string> = {
  linked: "Linked. You can now sign in with it.",
  already: "That account was already linked.",
  taken: "That account is linked to a different MakoBot account, so it wasn't added.",
  expired: "That link request ran out. Try again.",
  failed: "Linking didn't work. Try again, or email support@makobot.com.",
};

const BUTTON =
  "px-4 py-2 rounded-lg border border-[#cfd9e5] bg-white text-sm font-semibold text-[#3d5273] hover:bg-[#f1f5f9] disabled:opacity-50 disabled:cursor-not-allowed focus:outline-none focus-visible:ring-2 focus-visible:ring-offset-2 focus-visible:ring-[#0061aa]";

export default function SignInMethods() {
  const [methods, setMethods] = useState<Method[] | null>(null);
  const [message, setMessage] = useState<string>("");
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      const res = await fetch("/api/account/sign-in-methods", { cache: "no-store" });
      const data = await res.json();
      if (!res.ok) throw new Error(data?.error || "Could not load your sign-in methods.");
      setMethods(data.methods as Method[]);
    } catch (e) {
      setMethods([]);
      setMessage(e instanceof Error ? e.message : "Could not load your sign-in methods.");
    }
  }, []);

  useEffect(() => {
    const result = new URLSearchParams(window.location.search).get("link");
    // eslint-disable-next-line react-hooks/set-state-in-effect -- read the URL once after mount
    if (result && LINK_MESSAGES[result]) setMessage(LINK_MESSAGES[result]);
    void load();
  }, [load]);

  async function link(provider: Provider) {
    setBusy(true);
    setMessage("");
    try {
      const res = await fetch("/api/account/sign-in-methods", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ provider }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data?.error || "Linking didn't start. Try again.");
      // The provider's own sign-in; it comes back to this page with ?link=…
      await signIn(provider, { redirectTo: "/get-key" });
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
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data?.error || "Unlinking didn't work. Try again.");
      // Unlinking ends every session of the account, this one included
      // (lib/session-check.ts), so the page reloads to the sign-in buttons.
      setMessage(`${NAMES[m.provider]} unlinked. For safety you've been signed out everywhere; sign in again.`);
      window.setTimeout(() => window.location.reload(), 2500);
    } catch (e) {
      setMessage(e instanceof Error ? e.message : "Unlinking didn't work. Try again.");
    } finally {
      setBusy(false);
    }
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

      <div className="flex flex-wrap gap-3">
        <button type="button" onClick={() => link("google")} disabled={busy} className={BUTTON}>
          Link Google
        </button>
        <button type="button" onClick={() => link("github")} disabled={busy} className={BUTTON}>
          Link GitHub
        </button>
      </div>
      {onlyOne && methods !== null && methods.length > 0 && (
        <p className="mt-3 text-xs text-[#5f6f86]">Link a second method before you can unlink this one.</p>
      )}

      <p role="status" aria-live="polite" className="mt-4 text-sm text-[#3d5273] min-h-[1.25rem]">
        {message}
      </p>
    </section>
  );
}
