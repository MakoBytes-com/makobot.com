"use client";
import { Avatar } from "../../components";

import { useCallback, useEffect, useState } from "react";
import { needsReauth, ReauthButton, REAUTH_MESSAGE } from "../reauth";
import { outcomeUnknown, unknownOutcomeMessage, readAnswer, answerConfirms, answerError } from "@/lib/admin-outcome";
import { useInvites, InviteRow, InviteNotices, InviteSections, ago } from "./invitations";

// The ONE people page (2026-12-11, owner: "I don't want two separate pages
// for users; I just want one"): website accounts (people who signed in on
// makobot.com) and invited people (who use an invitation key and never sign
// in here) in one table, each marked with which it is. The invite form, the
// everyone switch and the builds sit below it. /admin/invites forwards here.

interface User {
  id: number;
  email: string;
  name: string;
  avatar_url: string;
  is_admin: boolean;
  created_at: string;
  key_count: number;
  download_count: number;
}

/** The account a link asked for (?user=N, or #user-N), if any. */
function wantedUserId(): number | null {
  if (typeof window === "undefined") return null;
  const raw = new URLSearchParams(window.location.search).get("user") ?? window.location.hash.replace(/^#user-/, "");
  return /^[1-9][0-9]{0,9}$/.test(raw) ? Number(raw) : null;
}

export default function AdminUsersPage() {
  const inv = useInvites();
  const [users, setUsers] = useState<User[]>([]);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState("");

  // Delete flow. Deleting a user cannot be undone, so it is a two-step:
  // open the panel, then type the email exactly before the button enables.
  const [confirming, setConfirming] = useState<User | null>(null);
  const [typed, setTyped] = useState("");
  const [deleting, setDeleting] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  // A failed load is said as such, never shown as "No users yet" (ChatGPT round 2, L5).
  const [loadError, setLoadError] = useState("");
  // A 403: the 12-hour admin sign-in has run out (app/admin/reauth.tsx).
  const [needReauth, setNeedReauth] = useState(false);

  // Also run again after a change whose outcome is unknown (round 3m), to show what is really in effect.
  // True only when the list was read from the server just now (round 3n).
  const load = useCallback(async (): Promise<boolean> => {
    try {
      const r = await fetch("/api/admin/users", { cache: "no-store" });
      const data = await r.json().catch(() => ({}));
      if (!r.ok || !Array.isArray(data.users)) {
        throw new Error(
          r.status === 401 || r.status === 403
            ? "Could not load users: you are signed out or no longer an admin. Reload the page and sign in again."
            : data.error || `Could not load users (HTTP ${r.status}).`,
        );
      }
      let list: User[] = data.users;
      // Opened from a link to one account (Admin > Support, round 3n): that account is fetched
      // by id when it is not among the newest loaded, and shown first.
      const wanted = wantedUserId();
      if (wanted && !list.some((u) => u.id === wanted)) {
        // Its own failure never fails the whole list: the list is still current, only that row is missing.
        try {
          const one = await fetch(`/api/admin/users?id=${wanted}`, { cache: "no-store" });
          const d = await one.json().catch(() => ({}));
          if (one.ok && Array.isArray(d.users)) list = [...(d.users as User[]), ...list];
          else if (one.status === 404) setNotice(`User ${wanted} no longer exists.`);
          else setNotice(`User ${wanted} could not be loaded (HTTP ${one.status}); it is not in the list below. Reload the page to try again.`);
        } catch {
          setNotice(`User ${wanted} could not be loaded (the network request failed); it is not in the list below. Reload the page to try again.`);
        }
      }
      setUsers(list);
      setLoadError("");
      return true;
    } catch (e) {
      // What is on screen (if anything) stays, marked out of date by this message.
      setLoadError(`${e instanceof Error ? e.message : "Could not load users."} Reload the page to try again.`);
      return false;
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    const first = setTimeout(() => void load(), 0);
    return () => clearTimeout(first);
  }, [load]);

  // Arriving from Admin > Support with ?user=<id>#user-<id> (rounds 3m, 3n): bring that row into view once the list is in.
  useEffect(() => {
    const wanted = wantedUserId();
    if (!wanted || !users.length) return;
    document.getElementById(`user-${wanted}`)?.scrollIntoView({ block: "center" });
  }, [users]);

  function openDelete(user: User) {
    setConfirming(user);
    setTyped("");
    setError("");
    setNotice("");
  }

  async function confirmDelete() {
    if (!confirming) return;
    setDeleting(true);
    setError("");
    try {
      const res = await fetch("/api/admin/users", {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ userId: confirming.id }),
      });
      const data = await readAnswer(res);
      if (res.ok && answerConfirms(data, ["email"])) {
        setNeedReauth(false);
        setUsers((prev) => prev.filter((u) => u.id !== confirming.id));
        const r = (data?.removed ?? {}) as { keysRevoked?: number; downloadsDetached?: number };
        setNotice(
          `Deleted ${String(data?.email)}. Revoked ${r.keysRevoked ?? 0} licence key(s). ` +
            `${r.downloadsDetached ?? 0} download record(s) kept for stats but no longer linked to anyone.`
        );
        setConfirming(null);
        return;
      }
      // A server error, or a 2xx whose body was lost (rounds 3m, 3n): unknown, reload.
      if (res.ok || outcomeUnknown(res.status)) {
        setConfirming(null);
        const reloaded = await load();
        setError(unknownOutcomeMessage("Deleting the user", answerError(res, data), reloaded));
        return;
      }
      // A 403: the 12-hour admin sign-in has run out (app/admin/reauth.tsx).
      const reauth = needsReauth(res.status);
      setNeedReauth(reauth);
      setError(reauth ? REAUTH_MESSAGE : data && typeof data.error === "string" ? data.error : "Could not delete this user.");
    } catch (e) {
      // No answer: it may have been deleted (round 3m).
      setConfirming(null);
      const reloaded = await load();
      setError(unknownOutcomeMessage("Deleting the user", (e as Error).message || "the network request failed", reloaded));
    } finally {
      setDeleting(false);
    }
  }

  const q = search.toLowerCase();
  const filtered = users.filter(
    (u) =>
      (u.email ?? "").toLowerCase().includes(q) ||
      (u.name ?? "").toLowerCase().includes(q)
  );
  const invites = inv.data?.invites ?? [];
  const filteredInvites = invites.filter(
    (i) => (i.email ?? "").toLowerCase().includes(q) || (i.name ?? "").toLowerCase().includes(q) || (i.note ?? "").toLowerCase().includes(q)
  );

  return (
    <div>
      <div className="flex items-center justify-between mb-6">
        <h1 className="text-2xl font-bold">Users</h1>
        <span className="text-sm text-[#5e5e5e]" aria-live="polite">
          {users.length} website account{users.length === 1 ? "" : "s"} · {inv.data ? invites.length : "…"} invited
          {inv.data && !inv.loadError && <> · updated {ago(new Date(inv.loadedAt).toISOString())}</>}
        </span>
      </div>
      <p className="text-sm text-[#5e5e5e] mb-6 max-w-3xl">
        <strong className="text-[#1d3554]">Website accounts</strong> signed in on makobot.com with Google, GitHub or Microsoft.{" "}
        <strong className="text-[#1d3554]">Invited</strong> people use the MakoBot app with their invitation key and never sign in here.
      </p>

      <InviteNotices inv={inv} />

      {notice && (
        <div className="mb-6 rounded-lg border border-[#10B981]/40 bg-[#10B981]/10 px-4 py-3 text-sm text-[#333333]">
          {notice}
        </div>
      )}

      {/* Search */}
      <div className="mb-6">
        <input
          type="text"
          placeholder="Search by name, email or note..."
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          className="w-full max-w-md bg-[#f8f9fb] border border-[#dbdbdb] rounded-lg px-4 py-3 text-sm text-[#333333] placeholder-[#666666] focus:outline-none focus:border-[#0061aa]"
        />
      </div>

      {error && !confirming && (
        <div role="alert" className="mb-6 rounded-lg border border-[#ffcaca] bg-[#fef2f2] px-4 py-3 text-sm text-[#a8232b]">
          {error}
          {needReauth && <ReauthButton redirectTo="/admin/users" />}
        </div>
      )}

      {loading ? (
        <p className="text-[#5e5e5e]">Loading users...</p>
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
                  <th className="text-left px-4 py-3 font-medium">User</th>
                  <th className="text-left px-4 py-3 font-medium">Email</th>
                  <th className="text-center px-4 py-3 font-medium">Type</th>
                  <th className="text-left px-4 py-3 font-medium">Activity</th>
                  <th className="text-left px-4 py-3 font-medium">Joined</th>
                  <th className="text-center px-4 py-3 font-medium">Actions</th>
                </tr>
              </thead>
              <tbody>
                {filtered.map((user) => (
                  <tr key={user.id} id={`user-${user.id}`} className="border-t border-[#dbdbdb]/50 hover:bg-[#dbdbdb]/20 target:bg-[#fffbeb]">
                    <td className="px-4 py-3">
                      <div className="flex items-center gap-3">
                        <Avatar src={user.avatar_url} name={user.name} size={32} />
                        <span className="text-[#333333] font-medium">{user.name || "—"}</span>
                      </div>
                    </td>
                    <td className="px-4 py-3 text-[#555555]">{user.email}</td>
                    <td className="px-4 py-3 text-center">
                      {/* Read-only (2026-12-11): admin access comes only from the
                          site owner's Microsoft sign-in, never from this page. */}
                      <span
                        className={`inline-block px-3 py-1 rounded-full text-xs font-medium ${
                          user.is_admin ? "bg-[#0061aa]/20 text-[#0061aa]" : "bg-[#e9e9e9] text-[#555555]"
                        }`}
                      >
                        {user.is_admin ? "Admin" : "Website account"}
                      </span>
                    </td>
                    <td className="px-4 py-3 text-xs text-[#3d5273] tabular-nums">
                      <div>{user.key_count} licence key{user.key_count === 1 ? "" : "s"}</div>
                      <div>{user.download_count} download{user.download_count === 1 ? "" : "s"}</div>
                    </td>
                    <td className="px-4 py-3 text-[#666666]">
                      {new Date(user.created_at).toLocaleDateString()}
                    </td>
                    <td className="px-4 py-3 text-center">
                      {user.is_admin ? (
                        <span
                          className="text-xs text-[#666666]"
                          title="The admin account cannot be deleted."
                        >
                          protected
                        </span>
                      ) : (
                        <button
                          onClick={() => openDelete(user)}
                          className="px-3 py-1 rounded-lg text-xs font-semibold text-[#DC2626] border border-[#DC2626]/40 hover:bg-[#DC2626] hover:text-white transition-colors"
                        >
                          Delete
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
                {filteredInvites.map((i) => (
                  <InviteRow key={`invite-${i.id}`} i={i} inv={inv} />
                ))}
                {!inv.data && (
                  <tr>
                    <td colSpan={6} className="px-4 py-3 text-center text-xs text-[#5f6f86]">
                      {inv.loadError ? <span className="text-[#a8232b]">Invited people could not be loaded: {inv.loadError}</span> : "Loading invited people…"}
                    </td>
                  </tr>
                )}
                {filtered.length === 0 && filteredInvites.length === 0 && inv.data && (
                  <tr>
                    <td colSpan={6} className="px-4 py-8 text-center text-[#666666]">
                      {search ? "Nobody matches your search" : "Nobody yet"}
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      <InviteSections inv={inv} />

      {/* Delete confirmation */}
      {confirming && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 px-4">
          <div className="w-full max-w-lg rounded-xl bg-white border border-[#dbdbdb] p-6 shadow-xl">
            <h2 className="text-xl font-bold text-[#333333] mb-2">
              Delete {confirming.name || confirming.email}?
            </h2>
            <p className="text-sm text-[#555555] leading-relaxed mb-4">
              This cannot be undone. Here is exactly what happens:
            </p>

            <ul className="text-sm text-[#555555] space-y-2 mb-5">
              <li>
                <strong className="text-[#333333]">{confirming.key_count} licence key(s)</strong>{" "}
                are deleted — their copy of MakoBot will stop validating.
              </li>
              <li>
                Their{" "}
                <strong className="text-[#333333]">
                  {confirming.download_count} download record(s)
                </strong>{" "}
                are <em>kept</em> so your stats stay accurate, but are no longer
                linked to a person.
              </li>
              <li>The account itself is removed. They can sign up again from scratch.</li>
            </ul>

            <label className="block text-sm text-[#555555] mb-2">
              Type <span className="font-mono text-[#333333]">{confirming.email}</span> to confirm:
            </label>
            <input
              type="text"
              value={typed}
              onChange={(e) => setTyped(e.target.value)}
              autoFocus
              className="w-full bg-[#f8f9fb] border border-[#dbdbdb] rounded-lg px-4 py-3 text-sm text-[#333333] mb-4 focus:outline-none focus:border-[#DC2626]"
            />

            {error && (
              <p role="alert" className="text-sm text-[#DC2626] mb-4 leading-relaxed">
                {error}
                {needReauth && <ReauthButton redirectTo="/admin/users" />}
              </p>
            )}

            <div className="flex gap-3 justify-end">
              <button
                onClick={() => setConfirming(null)}
                disabled={deleting}
                className="px-5 py-2.5 rounded-lg border border-[#dbdbdb] text-[#555555] font-medium hover:border-[#5e5e5e] transition-colors disabled:opacity-50"
              >
                Cancel
              </button>
              <button
                onClick={confirmDelete}
                disabled={deleting || typed.trim() !== confirming.email}
                className="px-5 py-2.5 rounded-lg bg-[#DC2626] text-white font-semibold hover:bg-[#a8232b] transition-colors disabled:opacity-40 disabled:cursor-not-allowed"
              >
                {deleting ? "Deleting…" : "Delete this user"}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
