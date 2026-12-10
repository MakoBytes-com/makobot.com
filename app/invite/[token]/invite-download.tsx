"use client";

import { useState } from "react";

// Asks the server for a ten-minute download link, then starts the download.
// States are spelled out so a slow answer never looks like a dead button.
export default function InviteDownload({ token }: { token: string }) {
  const [state, setState] = useState<"idle" | "asking" | "started" | "error">("idle");
  const [error, setError] = useState("");
  const [sizeMb, setSizeMb] = useState(0);

  async function go() {
    setState("asking");
    setError("");
    try {
      const r = await fetch("/api/invite/download", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ token }),
        signal: AbortSignal.timeout(30_000),
      });
      const j = await r.json().catch(() => ({}));
      if (!r.ok || !j.url) {
        setError(j.error || "The download could not start. Try again in a minute.");
        setState("error");
        return;
      }
      setSizeMb(Math.round((Number(j.size) || 0) / 1_048_576));
      window.location.href = j.url;
      setState("started");
    } catch {
      setError("makobot.com did not answer within 30 seconds. Check your connection and try again.");
      setState("error");
    }
  }

  return (
    <div className="flex flex-col items-center gap-3">
      <button
        type="button"
        onClick={go}
        disabled={state === "asking"}
        className="inline-flex items-center justify-center px-8 py-4 rounded-lg bg-[#0061aa] hover:bg-[#004d88] disabled:opacity-60 text-white font-semibold text-lg transition-colors focus:outline-2 focus:outline-offset-2 focus:outline-[#3a94d6]"
      >
        {state === "asking" ? "Getting your download…" : "Download MakoBot for Windows"}
      </button>
      <p role="status" aria-live="polite" className="text-sm text-[#555555] min-h-[1.25rem]">
        {state === "started" && `Your download has started${sizeMb ? ` (${sizeMb} MB)` : ""}. Your browser shows its progress.`}
        {state === "error" && <span className="text-[#a8232b]">{error}</span>}
      </p>
    </div>
  );
}
