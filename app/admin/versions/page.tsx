"use client";

import { useEffect, useState } from "react";
import { needsReauth, ReauthButton, REAUTH_MESSAGE } from "../reauth";
import { outcomeUnknown, unknownOutcomeMessage, readAnswer, answerConfirms, answerError } from "@/lib/admin-outcome";

interface AppVersion {
  version: string;
  build_number: number;
  status: "ok" | "deprecated" | "blocked";
  message: string | null;
  released_at: string;
  updated_at: string;
}

export default function AdminVersionsPage() {
  const [versions, setVersions] = useState<AppVersion[]>([]);
  const [loading, setLoading] = useState(true);
  const [showAdd, setShowAdd] = useState(false);
  const [addVersion, setAddVersion] = useState("");
  const [addBuild, setAddBuild] = useState("");
  // Every action's result is checked and a failure is said plainly (audit
  // round 3): a refused Block must never look as if it worked.
  const [error, setError] = useState("");
  const [loadError, setLoadError] = useState("");
  const [needReauth, setNeedReauth] = useState(false);
  const [busy, setBusy] = useState(false);

  useEffect(() => { void load(); }, []);

  /** True only when the list was read from the server just now (round 3n). */
  async function load(): Promise<boolean> {
    setLoading(true);
    try {
      const res = await fetch("/api/admin/versions", { cache: "no-store" });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !Array.isArray(data.versions)) {
        throw new Error(
          res.status === 401 || res.status === 403
            ? "you are signed out or no longer an admin. Reload the page and sign in again."
            : data.error || `HTTP ${res.status}`,
        );
      }
      setVersions(data.versions);
      setLoadError("");
      return true;
    } catch (e) {
      // What is on screen (if anything) stays, marked out of date by this message.
      setLoadError(`Could not load the versions (${e instanceof Error ? e.message : "the network request failed"}). Reload the page to try again.`);
      return false;
    } finally {
      setLoading(false);
    }
  }

  /**
   * Send one change; true when the server accepted it. A refusal (4xx) changed
   * nothing and says so. A server error or no answer at all may have come
   * AFTER the change was saved (audit round 3m): the outcome is said to be
   * unknown and the list is reloaded from the server, which shows what is
   * actually in effect.
   */
  async function send(method: "PATCH" | "POST", body: Record<string, unknown>, what: string): Promise<boolean> {
    setError("");
    setNeedReauth(false);
    setBusy(true);
    try {
      const res = await fetch("/api/admin/versions", { method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
      const data = await readAnswer(res);
      if (res.ok && answerConfirms(data)) return true;
      // A server error, or a 2xx whose body was lost (round 3n): it may have been applied.
      if (res.ok || outcomeUnknown(res.status)) {
        const reloaded = await load();
        setError(unknownOutcomeMessage(what, answerError(res, data), reloaded));
        return false;
      }
      // A 403: the 12-hour admin sign-in has run out (app/admin/reauth.tsx).
      const reauth = needsReauth(res.status);
      setNeedReauth(reauth);
      setError(reauth ? `${what}: ${REAUTH_MESSAGE}` : `${what} failed: ${answerError(res, data)}. Nothing was changed.`);
      return false;
    } catch (e) {
      // No answer: it may have been applied.
      const reloaded = await load();
      setError(unknownOutcomeMessage(what, e instanceof Error ? e.message : "the network request failed", reloaded));
      return false;
    } finally {
      setBusy(false);
    }
  }

  async function flip(v: AppVersion, newStatus: AppVersion["status"]) {
    let message = v.message;
    if (newStatus !== "ok") {
      const promptText = newStatus === "blocked"
        ? "Block reason (shown to user — be clear about WHY they need to upgrade NOW):"
        : "Deprecation reason (shown as a soft yellow banner to users):";
      const m = window.prompt(promptText, v.message || "");
      if (m === null) return;
      message = m;
    }
    if (newStatus === "blocked") {
      const ok = window.confirm(
        `BLOCK Build ${v.build_number} (${v.version})?\n\n` +
        `This will hard-stop every running instance within ~1 hour. Users will see a modal forcing them to upgrade.\n\n` +
        `Are you sure?`
      );
      if (!ok) return;
    }
    const done = await send("PATCH", { version: v.version, status: newStatus, message }, `Marking build ${v.build_number} ${newStatus}`);
    if (done) await load();
  }

  async function addRow() {
    const buildNum = parseInt(addBuild);
    if (!addVersion || !Number.isFinite(buildNum)) {
      setError("Need both version (e.g. 2.0.0.103) and build number (e.g. 103).");
      return;
    }
    // The form keeps what was typed, and stays open, unless the server accepted it.
    const done = await send("POST", { version: addVersion.trim(), buildNumber: buildNum, status: "ok" }, `Registering ${addVersion.trim()}`);
    if (!done) return;
    setAddVersion("");
    setAddBuild("");
    setShowAdd(false);
    await load();
  }

  function statusPill(status: string) {
    const map: Record<string, { bg: string; fg: string; label: string }> = {
      ok: { bg: "#10B98120", fg: "#10B981", label: "OK" },
      deprecated: { bg: "#F59E0B20", fg: "#F59E0B", label: "DEPRECATED" },
      blocked: { bg: "#DC262620", fg: "#DC2626", label: "BLOCKED" },
    };
    const s = map[status] || map.ok;
    return (
      <span style={{ background: s.bg, color: s.fg }} className="px-2 py-1 rounded text-xs font-mono font-bold">
        {s.label}
      </span>
    );
  }

  return (
    <div>
      <div className="flex items-center justify-between mb-2">
        <h1 className="text-2xl font-bold">App Versions — Kill Switch</h1>
        <button
          onClick={() => setShowAdd(!showAdd)}
          className="px-4 py-2 rounded-lg bg-[#0061aa] hover:bg-[#004d88] text-white text-sm font-semibold"
        >
          {showAdd ? "Cancel" : "+ Register Version"}
        </button>
      </div>

      <p className="text-sm text-[#5e5e5e] mb-6 max-w-3xl">
        Each row is a published MakoBot build. Flip a row to{" "}
        <span className="text-[#F59E0B] font-mono">DEPRECATED</span> to show a
        soft yellow banner to users on that build (recommend they update). Flip
        to <span className="text-[#DC2626] font-mono">BLOCKED</span> to pause that
        build&rsquo;s background work (memory capture, sync, Dreams) and tell users to
        update; chat and their memory keep working, the app never shuts itself down. The
        desktop client polls this every hour, so changes propagate within ~60 minutes.
        Use BLOCKED only for genuinely dangerous bugs (memory leaks, data corruption,
        security holes).
      </p>
      <p className="text-sm text-[#5e5e5e] -mt-3 mb-6 max-w-3xl">
        <strong className="text-[#1d3554]">Builds expire on their own.</strong> Once two newer
        releases are out (a build added here, or a public build approved on the Invitations
        page), a build is set to <span className="text-[#DC2626] font-mono">BLOCKED</span> with
        the message &ldquo;Expired&rdquo;, and an older public build on the Invitations page is
        withdrawn (never the newest approved one). You get an email each time. Mark OK on an
        expired build holds until the next release.
      </p>

      {error && (
        <div role="alert" className="mb-6 rounded-lg border border-[#ffcaca] bg-[#fef2f2] px-4 py-3 text-sm text-[#a8232b]">
          {error}
          {needReauth && <ReauthButton redirectTo="/admin/versions" />}
        </div>
      )}

      {showAdd && (
        <div className="bg-[#f8f9fb] rounded-xl border border-[#dbdbdb] p-4 mb-6 flex gap-3 items-end">
          <div>
            <label htmlFor="add-version" className="block text-xs text-[#5e5e5e] mb-1">Version</label>
            <input
              id="add-version"
              value={addVersion}
              onChange={(e) => setAddVersion(e.target.value)}
              placeholder="2.0.0.103"
              className="bg-[#ffffff] border border-[#dbdbdb] rounded px-3 py-2 text-sm text-[#333333] font-mono"
            />
          </div>
          <div>
            <label htmlFor="add-build" className="block text-xs text-[#5e5e5e] mb-1">Build #</label>
            <input
              id="add-build"
              inputMode="numeric"
              value={addBuild}
              onChange={(e) => setAddBuild(e.target.value)}
              placeholder="103"
              className="bg-[#ffffff] border border-[#dbdbdb] rounded px-3 py-2 text-sm text-[#333333] font-mono w-24"
            />
          </div>
          <button
            onClick={addRow}
            disabled={busy}
            className="px-4 py-2 rounded-lg bg-[#10B981] hover:bg-[#059669] text-white text-sm font-semibold disabled:opacity-50"
          >
            Register
          </button>
        </div>
      )}

      {loading ? (
        <p className="text-[#5e5e5e]">Loading...</p>
      ) : loadError ? (
        <p role="alert" className="rounded-lg border border-[#ffcaca] bg-[#fef2f2] px-4 py-3 text-sm text-[#a8232b]">
          {loadError}
        </p>
      ) : versions.length === 0 ? (
        <div className="bg-[#f8f9fb] rounded-xl border border-[#dbdbdb] p-8 text-center text-[#5e5e5e]">
          No versions registered yet. Register Build 102 + future builds with{" "}
          <span className="text-[#0061aa] font-mono">+ Register Version</span> above.
        </div>
      ) : (
        <div className="bg-[#f8f9fb] rounded-xl border border-[#dbdbdb] overflow-hidden">
          <table className="w-full text-sm">
            <thead>
              <tr className="bg-[#ffffff] text-[#5e5e5e] text-xs uppercase tracking-wider">
                <th className="text-left px-4 py-3 font-medium">Build</th>
                <th className="text-left px-4 py-3 font-medium">Version</th>
                <th className="text-left px-4 py-3 font-medium">Status</th>
                <th className="text-left px-4 py-3 font-medium">Message</th>
                <th className="text-left px-4 py-3 font-medium">Released</th>
                <th className="text-right px-4 py-3 font-medium">Actions</th>
              </tr>
            </thead>
            <tbody>
              {versions.map((v) => (
                <tr key={v.version} className="border-t border-[#dbdbdb]/50 hover:bg-[#dbdbdb]/20">
                  <td className="px-4 py-3 text-[#0061aa] font-mono font-bold">{v.build_number}</td>
                  <td className="px-4 py-3 text-[#555555] font-mono">{v.version}</td>
                  <td className="px-4 py-3">{statusPill(v.status)}</td>
                  <td className="px-4 py-3 text-[#5e5e5e] text-xs max-w-md truncate">
                    {v.message || <span className="text-[#5e5e5e]">—</span>}
                  </td>
                  <td className="px-4 py-3 text-[#666666] text-xs whitespace-nowrap">
                    {new Date(v.released_at).toLocaleDateString()}
                  </td>
                  <td className="px-4 py-3 text-right">
                    <div className="flex justify-end gap-2">
                      {v.status !== "ok" && (
                        <button
                          onClick={() => flip(v, "ok")}
                          disabled={busy}
                          className="px-2 py-1 text-xs rounded bg-[#10B98120] text-[#10B981] hover:bg-[#10B98140]"
                        >
                          Mark OK
                        </button>
                      )}
                      {v.status !== "deprecated" && (
                        <button
                          onClick={() => flip(v, "deprecated")}
                          disabled={busy}
                          className="px-2 py-1 text-xs rounded bg-[#F59E0B20] text-[#F59E0B] hover:bg-[#F59E0B40]"
                        >
                          Deprecate
                        </button>
                      )}
                      {v.status !== "blocked" && (
                        <button
                          onClick={() => flip(v, "blocked")}
                          disabled={busy}
                          className="px-2 py-1 text-xs rounded bg-[#DC262620] text-[#DC2626] hover:bg-[#DC262640]"
                        >
                          Block
                        </button>
                      )}
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
