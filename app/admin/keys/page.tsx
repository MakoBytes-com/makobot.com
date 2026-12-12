"use client";

import { Fragment, useCallback, useEffect, useState } from "react";
import { needsReauth, ReauthButton, REAUTH_MESSAGE } from "../reauth";
import { outcomeUnknown, unknownOutcomeMessage, readAnswer, answerConfirms, answerError } from "@/lib/admin-outcome";

interface LicenseKey {
  id: number;
  key: string;
  tier: string;
  status: string;
  email: string;
  name: string;
  created_at: string;
  activated_at: string | null;
  last_download_version: string | null;
  last_download_at: string | null;
  running_version: string | null;
  running_version_at: string | null;
  download_count: number | string;
}

interface Download {
  id: number;
  version: string | null;
  ip: string | null;
  user_agent: string | null;
  created_at: string;
}

export default function AdminKeysPage() {
  const [keys, setKeys] = useState<LicenseKey[]>([]);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState("");
  const [filterStatus, setFilterStatus] = useState("all");
  const [filterTier, setFilterTier] = useState("all");
  const [expandedKeyId, setExpandedKeyId] = useState<number | null>(null);
  const [downloadsByKey, setDownloadsByKey] = useState<Record<number, Download[]>>({});
  const [downloadsLoading, setDownloadsLoading] = useState<Record<number, boolean>>({});
  const [error, setError] = useState("");
  // A 403: the 12-hour admin sign-in has run out (app/admin/reauth.tsx).
  const [needReauth, setNeedReauth] = useState(false);

  // A failed load is said as such, never shown as "No keys issued yet" (ChatGPT round 2, L5).
  const [loadError, setLoadError] = useState("");

  // Also run again after a change whose outcome is unknown (round 3m), to show what is really in effect.
  // True only when the list was read from the server just now (round 3n).
  const load = useCallback(async (): Promise<boolean> => {
    try {
      const r = await fetch("/api/admin/keys", { cache: "no-store" });
      const data = await r.json().catch(() => ({}));
      if (!r.ok || !Array.isArray(data.keys)) {
        throw new Error(
          r.status === 401 || r.status === 403
            ? "Could not load keys: you are signed out or no longer an admin. Reload the page and sign in again."
            : data.error || `Could not load keys (HTTP ${r.status}).`,
        );
      }
      setKeys(data.keys);
      setLoadError("");
      return true;
    } catch (e) {
      // What is on screen (if anything) stays, marked out of date by this message.
      setLoadError(`${e instanceof Error ? e.message : "Could not load keys."} Reload the page to try again.`);
      return false;
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    const first = setTimeout(() => void load(), 0);
    return () => clearTimeout(first);
  }, [load]);

  // The row changes only once the server has accepted the change, so a failed
  // revoke can never show a key as revoked while it still works.
  async function updateKey(keyId: number, field: "status" | "tier", value: string) {
    setError("");
    setNeedReauth(false);
    try {
      const res = await fetch("/api/admin/keys", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ keyId, [field]: value }),
      });
      const data = await readAnswer(res);
      if (res.ok && answerConfirms(data)) {
        setNeedReauth(false);
        setKeys((prev) => prev.map((k) => (k.id === keyId ? { ...k, [field]: value } : k)));
        return;
      }
      // A server error, or a 2xx whose body was lost (rounds 3m, 3n): unknown, reload.
      if (res.ok || outcomeUnknown(res.status)) {
        const reloaded = await load();
        setError(unknownOutcomeMessage("Changing the key", answerError(res, data), reloaded));
        return;
      }
      const reauth = needsReauth(res.status);
      setNeedReauth(reauth);
      setError(reauth ? REAUTH_MESSAGE : `Could not change the key (${answerError(res, data)}). Nothing was changed.`);
    } catch (e) {
      // No answer: it may have been applied (round 3m).
      const reloaded = await load();
      setError(unknownOutcomeMessage("Changing the key", (e as Error).message || "the network request failed", reloaded));
    }
  }

  async function toggleExpand(keyId: number) {
    if (expandedKeyId === keyId) {
      setExpandedKeyId(null);
      return;
    }
    setExpandedKeyId(keyId);
    if (!downloadsByKey[keyId]) {
      setDownloadsLoading((prev) => ({ ...prev, [keyId]: true }));
      try {
        const res = await fetch(`/api/admin/keys/${keyId}/downloads`, { cache: "no-store" });
        const data = await res.json().catch(() => ({}));
        if (!res.ok || !Array.isArray(data.downloads)) {
          setNeedReauth(false);
          setError(data.error || `Could not load that key's downloads (HTTP ${res.status}).`);
          return;
        }
        setDownloadsByKey((prev) => ({ ...prev, [keyId]: data.downloads }));
      } catch (e) {
        // A network failure (the fetch itself rejected): say so (ChatGPT round 2b).
        setError(`Could not load that key's downloads: ${e instanceof Error ? e.message : "the network request failed"}.`);
      } finally {
        setDownloadsLoading((prev) => ({ ...prev, [keyId]: false }));
      }
    }
  }

  const filtered = keys.filter((k) => {
    if (filterStatus !== "all" && k.status !== filterStatus) return false;
    if (filterTier !== "all" && k.tier !== filterTier) return false;
    if (search) {
      const s = search.toLowerCase();
      return (
        k.key.toLowerCase().includes(s) ||
        k.email.toLowerCase().includes(s) ||
        k.name.toLowerCase().includes(s)
      );
    }
    return true;
  });

  const statusCounts = {
    all: keys.length,
    active: keys.filter((k) => k.status === "active").length,
    revoked: keys.filter((k) => k.status === "revoked").length,
  };

  return (
    <div>
      <div className="flex items-center justify-between mb-6">
        <h1 className="text-2xl font-bold">License Keys</h1>
        <span className="text-sm text-[#5e5e5e]">{keys.length} total</span>
      </div>

      {error && (
        <div role="alert" className="mb-6 rounded-lg border border-[#ffcaca] bg-[#fef2f2] px-4 py-3 text-sm text-[#a8232b]">
          {error}
          {needReauth && <ReauthButton redirectTo="/admin/keys" />}
        </div>
      )}

      {/* Filters */}
      <div className="flex flex-wrap gap-4 mb-6">
        <input
          type="text"
          placeholder="Search keys, emails, names..."
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          className="flex-1 min-w-[200px] max-w-md bg-[#f8f9fb] border border-[#dbdbdb] rounded-lg px-4 py-3 text-sm text-[#333333] placeholder-[#666666] focus:outline-none focus:border-[#0061aa]"
        />

        <div className="flex gap-2">
          {(["all", "active", "revoked"] as const).map((s) => (
            <button
              key={s}
              onClick={() => setFilterStatus(s)}
              className={`px-4 py-2 rounded-lg text-sm transition-colors ${
                filterStatus === s
                  ? "bg-[#0061aa] text-white"
                  : "bg-[#f8f9fb] border border-[#dbdbdb] text-[#5e5e5e] hover:text-[#333333]"
              }`}
            >
              {s.charAt(0).toUpperCase() + s.slice(1)} ({statusCounts[s]})
            </button>
          ))}
        </div>

        <select
          value={filterTier}
          onChange={(e) => setFilterTier(e.target.value)}
          className="bg-[#f8f9fb] border border-[#dbdbdb] rounded-lg px-4 py-2 text-sm text-[#333333] focus:outline-none focus:border-[#0061aa]"
        >
          <option value="all">All Tiers</option>
          <option value="free">Free</option>
          <option value="pro">Pro</option>
        </select>
      </div>

      {loading ? (
        <p className="text-[#5e5e5e]">Loading keys...</p>
      ) : loadError ? (
        <p role="alert" className="rounded-lg border border-[#ffcaca] bg-[#fef2f2] px-4 py-3 text-sm text-[#a8232b]">
          {loadError}
        </p>
      ) : (
        <div className="bg-[#f8f9fb] rounded-xl border border-[#dbdbdb] overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="bg-[#ffffff] text-[#5e5e5e] text-xs uppercase tracking-wider">
                  <th className="w-8 px-2 py-3"></th>
                  <th className="text-left px-4 py-3 font-medium">Key</th>
                  <th className="text-left px-4 py-3 font-medium">User</th>
                  <th className="text-center px-4 py-3 font-medium">Tier</th>
                  <th className="text-center px-4 py-3 font-medium">Status</th>
                  <th className="text-left px-4 py-3 font-medium">Currently Running</th>
                  <th className="text-left px-4 py-3 font-medium">Last Download</th>
                  <th className="text-left px-4 py-3 font-medium">Created</th>
                  <th className="text-center px-4 py-3 font-medium">Actions</th>
                </tr>
              </thead>
              <tbody>
                {filtered.map((k) => {
                  const isExpanded = expandedKeyId === k.id;
                  const downloads = downloadsByKey[k.id];
                  const loadingRow = downloadsLoading[k.id];
                  const totalDownloads = Number(k.download_count ?? 0);
                  return (
                    <Fragment key={k.id}>
                      <tr
                        className={`border-t border-[#dbdbdb]/50 hover:bg-[#dbdbdb]/20 ${
                          isExpanded ? "bg-[#dbdbdb]/10" : ""
                        }`}
                      >
                        <td className="px-2 py-3 text-center">
                          <button
                            onClick={() => toggleExpand(k.id)}
                            aria-label={isExpanded ? "Collapse downloads" : "Expand downloads"}
                            className="w-6 h-6 inline-flex items-center justify-center rounded text-[#5e5e5e] hover:text-[#0061aa] hover:bg-[#dbdbdb]/50 transition-colors"
                          >
                            <svg
                              className={`w-4 h-4 transition-transform ${isExpanded ? "rotate-90" : ""}`}
                              fill="none"
                              stroke="currentColor"
                              strokeWidth={2.5}
                              viewBox="0 0 24 24"
                            >
                              <polyline points="9 18 15 12 9 6" />
                            </svg>
                          </button>
                        </td>
                        <td className="px-4 py-3">
                          <code className="text-[#0061aa] font-mono text-xs">{k.key}</code>
                        </td>
                        <td className="px-4 py-3">
                          <p className="text-[#333333] text-sm">{k.name || "—"}</p>
                          <p className="text-[#666666] text-xs">{k.email}</p>
                        </td>
                        <td className="px-4 py-3 text-center">
                          <select
                            value={k.tier}
                            onChange={(e) => updateKey(k.id, "tier", e.target.value)}
                            className="bg-[#ffffff] border border-[#dbdbdb] rounded px-2 py-1 text-xs text-[#333333] focus:outline-none"
                          >
                            <option value="free">Free</option>
                            <option value="pro">Pro</option>
                          </select>
                        </td>
                        <td className="px-4 py-3 text-center">
                          <span
                            className={`inline-flex items-center gap-1 px-2 py-1 rounded-full text-xs font-medium ${
                              k.status === "active"
                                ? "bg-[#10B981]/20 text-[#10B981]"
                                : "bg-[#DC2626]/20 text-[#DC2626]"
                            }`}
                          >
                            <span
                              className={`w-1.5 h-1.5 rounded-full ${
                                k.status === "active" ? "bg-[#10B981]" : "bg-[#DC2626]"
                              }`}
                            />
                            {k.status}
                          </span>
                        </td>
                        <td className="px-4 py-3">
                          {k.running_version ? (
                            <div>
                              <p className="text-[#333333] text-xs font-medium">{k.running_version}</p>
                              <p className="text-[#666666] text-xs">
                                {k.running_version_at ? new Date(k.running_version_at).toLocaleString() : ""}
                                <span className="ml-2 text-[#0061aa]">· update ping</span>
                              </p>
                            </div>
                          ) : k.last_download_version ? (
                            <div>
                              <p className="text-[#333333] text-xs font-medium">{k.last_download_version}</p>
                              <p className="text-[#666666] text-xs">
                                {k.last_download_at ? new Date(k.last_download_at).toLocaleString() : ""}
                                <span className="ml-2">· from last download</span>
                              </p>
                            </div>
                          ) : (
                            <span className="text-[#666666] text-xs">Unknown</span>
                          )}
                        </td>
                        <td className="px-4 py-3">
                          {k.last_download_version ? (
                            <div>
                              <p className="text-[#333333] text-xs font-medium">{k.last_download_version}</p>
                              <p className="text-[#666666] text-xs">
                                {k.last_download_at ? new Date(k.last_download_at).toLocaleString() : ""}
                                {totalDownloads > 1 && (
                                  <span className="ml-2 text-[#0061aa]">· {totalDownloads} total</span>
                                )}
                              </p>
                            </div>
                          ) : (
                            <span className="text-[#666666] text-xs">Never</span>
                          )}
                        </td>
                        <td className="px-4 py-3 text-[#666666] text-xs">
                          {new Date(k.created_at).toLocaleDateString()}
                        </td>
                        <td className="px-4 py-3 text-center">
                          {k.status === "active" ? (
                            <button
                              onClick={() => updateKey(k.id, "status", "revoked")}
                              className="px-3 py-1 rounded text-xs bg-[#DC2626]/10 text-[#DC2626] hover:bg-[#DC2626]/20 transition-colors"
                            >
                              Revoke
                            </button>
                          ) : (
                            <button
                              onClick={() => updateKey(k.id, "status", "active")}
                              className="px-3 py-1 rounded text-xs bg-[#10B981]/10 text-[#10B981] hover:bg-[#10B981]/20 transition-colors"
                            >
                              Reactivate
                            </button>
                          )}
                        </td>
                      </tr>
                      {isExpanded && (
                        <tr className="bg-[#ffffff]/60">
                          <td colSpan={9} className="px-4 py-4">
                            <div className="ml-8">
                              <h4 className="text-xs uppercase tracking-wider text-[#5e5e5e] font-medium mb-3">
                                Download History · {k.email}
                              </h4>
                              {loadingRow ? (
                                <p className="text-[#5e5e5e] text-sm">Loading downloads…</p>
                              ) : !downloads || downloads.length === 0 ? (
                                <p className="text-[#666666] text-sm">No downloads yet.</p>
                              ) : (
                                <div className="rounded-lg border border-[#dbdbdb]/70 overflow-hidden">
                                  <table className="w-full text-xs">
                                    <thead>
                                      <tr className="bg-[#f8f9fb] text-[#5e5e5e]">
                                        <th className="text-left px-3 py-2 font-medium">Version</th>
                                        <th className="text-left px-3 py-2 font-medium">Date</th>
                                        <th className="text-left px-3 py-2 font-medium">IP</th>
                                        <th className="text-left px-3 py-2 font-medium">User Agent</th>
                                      </tr>
                                    </thead>
                                    <tbody>
                                      {downloads.map((d) => (
                                        <tr key={d.id} className="border-t border-[#dbdbdb]/50">
                                          <td className="px-3 py-2 text-[#333333] font-medium">
                                            {d.version || "—"}
                                          </td>
                                          <td className="px-3 py-2 text-[#5e5e5e]">
                                            {new Date(d.created_at).toLocaleString()}
                                          </td>
                                          <td className="px-3 py-2 text-[#666666] font-mono">
                                            {d.ip || "—"}
                                          </td>
                                          <td className="px-3 py-2 text-[#666666] max-w-md truncate" title={d.user_agent || ""}>
                                            {d.user_agent || "—"}
                                          </td>
                                        </tr>
                                      ))}
                                    </tbody>
                                  </table>
                                </div>
                              )}
                            </div>
                          </td>
                        </tr>
                      )}
                    </Fragment>
                  );
                })}
                {filtered.length === 0 && (
                  <tr>
                    <td colSpan={9} className="px-4 py-8 text-center text-[#666666]">
                      {search || filterStatus !== "all" ? "No keys match your filters" : "No keys issued yet"}
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
}
