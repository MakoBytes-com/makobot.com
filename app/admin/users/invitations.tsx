"use client";

import { useCallback, useEffect, useState } from "react";
import { needsReauth, ReauthButton, REAUTH_MESSAGE } from "../reauth";
import { outcomeUnknown, unknownOutcomeMessage, readAnswer, answerConfirms, answerError } from "@/lib/admin-outcome";
import { parseMinBuild, MIN_BUILD_ERROR } from "@/lib/min-build";

// MakoBot invitations, shown on the one Users page (2026-12-11: "I don't want
// two separate pages for users; I just want one"). Invited people are rows in
// the Users table (InviteRow); the switches, the invite form and the builds
// sit below it (InviteSections). Refreshes itself every 30 seconds so a
// check-in shows up without a click.

export type Install = { id: number; installId: string; firstSeenAt: string; lastSeenAt: string; build: number | null; checkins: number };
export type Invite = {
  id: number; name: string; email: string | null; note: string | null; key_hint: string;
  status: "active" | "off"; off_reason: string | null; created_at: string; link_opened_at: string | null;
  downloads: number; activated_at: string | null; last_seen_at: string | null; last_build: number | null; installs: Install[];
};
type Approved = { build: number; status: string; approved_at: string; sha256: string; size_bytes: number };
type Uploaded = { build: number; sha256: string; size: number; uploadedAt: string };
type Data = {
  invites: Invite[]; approved: Approved[]; uploaded: Uploaded[]; storageError: string;
  switches: { allOff: boolean; allOffMessage: string; minBuild: number }; maxInstalls: number; graceDays: number;
};

export function ago(iso: string | null): string {
  if (!iso) return "never";
  const s = Math.max(0, (Date.now() - new Date(iso).getTime()) / 1000);
  if (s < 90) return "just now";
  if (s < 5400) return `${Math.round(s / 60)} min ago`;
  if (s < 129600) return `${Math.round(s / 3600)} h ago`;
  return `${Math.round(s / 86400)} days ago`;
}

const btn = "px-3 py-2 rounded-lg text-sm font-semibold transition-colors focus:outline-2 focus:outline-offset-2 focus:outline-[#3a94d6]";
const blue = `${btn} bg-[#0061aa] hover:bg-[#004d88] text-white`;
const plain = `${btn} border border-[#cfd9e5] bg-white hover:bg-[#f1f5f9] text-[#1d3554]`;
const red = `${btn} border border-[#e0343d] bg-white hover:bg-[#fef2f2] text-[#a8232b]`;

export function useInvites() {
  const [data, setData] = useState<Data | null>(null);
  const [loadError, setLoadError] = useState("");
  const [busy, setBusy] = useState("");
  const [made, setMade] = useState<{ name: string; email: string | null; key: string; link: string } | null>(null);
  const [form, setForm] = useState({ name: "", email: "", note: "" });
  const [loadedAt, setLoadedAt] = useState<number>(0);
  // A 403: the 12-hour admin sign-in has run out (app/admin/reauth.tsx).
  const [reauthFor, setReauthFor] = useState("");

  // True only when the data was read from the server just now (round 3n).
  const load = useCallback(async (): Promise<boolean> => {
    try {
      const r = await fetch("/api/admin/invites", { cache: "no-store" });
      const j = await r.json();
      if (!r.ok) throw new Error(j.error || `HTTP ${r.status}`);
      if (!Array.isArray(j?.invites)) throw new Error("the answer could not be read");
      setData(j);
      setLoadError("");
      setLoadedAt(Date.now());
      return true;
    } catch (e) {
      setLoadError((e as Error).message);
      return false;
    }
  }, []);

  useEffect(() => {
    const first = setTimeout(load, 0);
    const t = setInterval(load, 30_000);
    return () => {
      clearTimeout(first);
      clearInterval(t);
    };
  }, [load]);

  async function act(label: string, body: Record<string, unknown>) {
    setBusy(label);
    try {
      const r = await fetch("/api/admin/invites", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
      const j = await readAnswer(r);
      if (needsReauth(r.status)) {
        setReauthFor(label);
        return null;
      }
      // Success only with an answer that says so; a new key and link must be in it (round 3n).
      const needs = body.action === "create" || body.action === "reissue" ? ["key", "link"] : [];
      if (r.ok && answerConfirms(j, needs)) {
        setReauthFor("");
        await load();
        return j as { key?: string; link?: string };
      }
      // A server error, or a 2xx whose body was lost (rounds 3m, 3n): unknown, reload.
      if (r.ok || outcomeUnknown(r.status)) {
        const reloaded = await load();
        alert(unknownOutcomeMessage(label, answerError(r, j), reloaded));
        return null;
      }
      alert(`${label} failed: ${answerError(r, j)}. Nothing was changed.`);
      return null;
    } catch (e) {
      // No answer: it may have been applied (round 3m).
      const reloaded = await load();
      alert(unknownOutcomeMessage(label, (e as Error).message || "the network request failed", reloaded));
      return null;
    } finally {
      setBusy("");
    }
  }

  async function create(e: React.FormEvent) {
    e.preventDefault();
    const j = await act("Create invitation", { action: "create", ...form });
    if (j?.key && j.link) {
      setMade({ name: form.name, email: form.email || null, key: j.key, link: j.link });
      setForm({ name: "", email: "", note: "" });
    }
  }

  async function reissue(i: Invite) {
    if (!confirm(`Give ${i.name} a new key and link?\n\nTheir old key and link stop working at once, and their computers must enter the new key.`)) return;
    const j = await act("New key", { action: "reissue", id: i.id });
    if (j?.key && j.link) setMade({ name: i.name, email: i.email, key: j.key, link: j.link });
  }

  async function switchOff(i: Invite) {
    const reason = prompt(`Switch off ${i.name}'s MakoBot?\n\nEvery copy locks at its next check-in (within 15 minutes when online). Optional message they will see:`, "");
    if (reason === null) return;
    await act("Switch off", { action: "off", id: i.id, reason });
  }

  async function allOff(on: boolean) {
    if (on) {
      const message = prompt("Turn MakoBot OFF for EVERY invited person?\n\nAll copies lock at their next check-in. Message they will see:", "MakoBot is paused for a short while. It will start working again on its own.");
      if (message === null) return;
      await act("Everyone off", { action: "allOff", on: true, message });
    } else {
      if (!confirm("Turn MakoBot back ON for everyone?")) return;
      await act("Everyone on", { action: "allOff", on: false, message: "" });
    }
  }

  return { data, loadError, busy, made, setMade, form, setForm, loadedAt, reauthFor, act, create, reissue, switchOff, allOff };
}

export type Invites = ReturnType<typeof useInvites>;

/** One invited person as a row of the Users table (same seven columns as an account row). */
export function InviteRow({ i, inv }: { i: Invite; inv: Invites }) {
  const { busy, act, data } = inv;
  return (
    <tr id={`invite-${i.id}`} className="border-t border-[#dbdbdb]/50 hover:bg-[#dbdbdb]/20 align-top">
      <td className="px-4 py-3">
        <div className="flex items-center gap-3">
          <span aria-hidden className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-[#e6f0f9] text-[#004d88] font-semibold">
            {(i.name || "?").trim().charAt(0).toUpperCase()}
          </span>
          <div>
            <div className="text-[#333333] font-medium">{i.name}</div>
            {i.note && <div className="text-xs text-[#5f6f86] italic">{i.note}</div>}
          </div>
        </div>
      </td>
      <td className="px-4 py-3 text-[#555555]">
        {i.email || "no email"}
        <div className="text-xs text-[#5f6f86]">key …{i.key_hint}</div>
      </td>
      <td className="px-4 py-3 text-center">
        <span className="inline-block px-3 py-1 rounded-full text-xs font-medium bg-[#fffbeb] text-[#8a4b00]">Invited</span>
        <div className="mt-1 text-xs">
          {i.status === "active"
            ? <span className="text-[#007956] font-semibold">On</span>
            : <span className="text-[#a8232b] font-semibold" title={i.off_reason || ""}>Off</span>}
        </div>
      </td>
      <td className="px-4 py-3 text-xs text-[#3d5273] tabular-nums">
        <div>Last check-in: {ago(i.last_seen_at)} · build {i.last_build ?? "–"}</div>
        <div>Downloaded: {i.downloads ? `${i.downloads}× (${ago(i.link_opened_at)})` : "not yet"}</div>
        <div>Computers: {i.installs.length} of {data?.maxInstalls ?? "?"}</div>
        {i.installs.map((x) => (
          <div key={x.id} className="text-[#5f6f86]">
            PC {x.installId} · {ago(x.lastSeenAt)} · b{x.build ?? "?"}{" "}
            <button className="underline text-[#a8232b]" disabled={!!busy} onClick={() => confirm("Forget this computer? It must check in again to use a slot.") && act("Forget computer", { action: "removeInstall", id: i.id, installRowId: x.id })}>forget</button>
          </div>
        ))}
      </td>
      <td className="px-4 py-3 text-[#666666]">{new Date(i.created_at).toLocaleDateString()}</td>
      <td className="px-4 py-3">
        <div className="flex flex-wrap justify-center gap-2">
          {i.status === "active"
            ? <button className={red} disabled={!!busy} onClick={() => inv.switchOff(i)}>Switch off</button>
            : <button className={plain} disabled={!!busy} onClick={() => act("Switch on", { action: "on", id: i.id })}>Switch on</button>}
          <button className={plain} disabled={!!busy} onClick={() => inv.reissue(i)}>New key + link</button>
          {i.status !== "active" && (
            <button
              className={red}
              disabled={!!busy}
              onClick={() =>
                prompt(`Delete ${i.name}'s invitation for good?\n\nIts name, email, note and every computer record are erased (the privacy policy promises this on request). This cannot be undone. Type DELETE to confirm.`) === "DELETE" &&
                act("Delete", { action: "delete", id: i.id })
              }
            >
              Delete
            </button>
          )}
        </div>
      </td>
    </tr>
  );
}

/** What is not a person: the sign-in-again notice, the new key panel, the everyone switch, the invite form and the builds. */
export function InviteNotices({ inv }: { inv: Invites }) {
  const { made, setMade, reauthFor } = inv;
  const emailText = made
    ? `Hi ${made.name.split(" ")[0]},\n\nHere is your invitation to MakoBot.\n\n1. Download it from your private link: ${made.link}\n2. Run the installer.\n3. When MakoBot opens, paste this invitation key: ${made.key}\n\nThe link and key are just for you. If anything goes wrong, reply to this email.\n`
    : "";
  return (
    <>
      {reauthFor && (
        <p role="alert" className="mb-6 rounded-lg border border-[#ffcaca] bg-[#fef2f2] px-4 py-3 text-sm text-[#a8232b]">
          &quot;{reauthFor}&quot; was not done. {REAUTH_MESSAGE}
          <ReauthButton redirectTo="/admin/users" />
        </p>
      )}
      {made && (
        <div className="mb-6 rounded-lg border border-[#00bb7f] bg-[#ecfdf5] p-4">
          <p className="font-semibold text-[#007956]">Invitation for {made.name} — copy these now. They are shown only once.</p>
          <p className="text-sm mt-2 text-[#1d3554]">Key: <code className="font-mono text-base select-all">{made.key}</code></p>
          <p className="text-sm mt-1 text-[#1d3554] break-all">Link: <code className="font-mono select-all">{made.link}</code></p>
          <label className="block text-sm text-[#3d5273] mt-3">Email to send{made.email ? ` to ${made.email}` : ""}
            <textarea readOnly value={emailText} rows={9} className="mt-1 w-full border border-[#cfd9e5] rounded-lg px-3 py-2 font-mono text-sm text-[#1d3554]" />
          </label>
          <div className="flex gap-2 mt-2">
            <button className={plain} onClick={() => navigator.clipboard.writeText(emailText)}>Copy email</button>
            <button className={plain} onClick={() => setMade(null)}>Done, hide it</button>
          </div>
        </div>
      )}
    </>
  );
}

export function InviteSections({ inv }: { inv: Invites }) {
  const { data, loadError, busy, form, setForm, act, create, allOff } = inv;
  if (!data) {
    return (
      <p className="mt-6 text-sm text-[#555555]">
        {loadError ? <span className="text-[#a8232b]">Invitations could not be loaded: {loadError}</span> : "Loading invitations…"}
      </p>
    );
  }
  const approvedByBuild = new Map(data.approved.map((a) => [a.build, a]));
  return (
    <div className="mt-8 max-w-6xl">
      {/* New invitation */}
      <section className="rounded-xl border border-[#cfd9e5] bg-white p-5 mb-6">
        <h2 className="font-semibold text-[#1d3554] mb-3">Invite someone</h2>
        <form onSubmit={create} className="grid grid-cols-1 md:grid-cols-4 gap-3 items-end">
          <label className="text-sm text-[#3d5273]">Name
            <input required value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} className="mt-1 w-full border border-[#cfd9e5] rounded-lg px-3 py-2 text-[#1d3554]" />
          </label>
          <label className="text-sm text-[#3d5273]">Email
            <input type="email" value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} className="mt-1 w-full border border-[#cfd9e5] rounded-lg px-3 py-2 text-[#1d3554]" />
          </label>
          <label className="text-sm text-[#3d5273]">Note (for you)
            <input value={form.note} onChange={(e) => setForm({ ...form, note: e.target.value })} className="mt-1 w-full border border-[#cfd9e5] rounded-lg px-3 py-2 text-[#1d3554]" />
          </label>
          <button type="submit" className={blue} disabled={!!busy}>{busy === "Create invitation" ? "Creating…" : "Create invitation"}</button>
        </form>
      </section>

      {/* Everyone switch */}
      <section className={`rounded-xl border p-5 mb-6 ${data.switches.allOff ? "border-[#e0343d] bg-[#fef2f2]" : "border-[#cfd9e5] bg-white"}`}>
        <div className="flex items-center justify-between gap-4 flex-wrap">
          <div>
            <h2 className="font-semibold text-[#1d3554]">{data.switches.allOff ? "MakoBot is OFF for everyone invited" : "MakoBot is on for everyone invited"}</h2>
            <p className="text-sm text-[#3d5273] mt-1">
              {data.switches.allOff
                ? `Message shown: “${data.switches.allOffMessage}”`
                : `Invited copies check in every 15 minutes. One that cannot reach makobot.com keeps working for ${data.graceDays} days.`}
            </p>
          </div>
          {data.switches.allOff
            ? <button className={blue} disabled={!!busy} onClick={() => allOff(false)}>Turn back on for everyone</button>
            : <button className={red} disabled={!!busy} onClick={() => allOff(true)}>Turn off for everyone</button>}
        </div>
      </section>

      {/* Builds */}
      <section className="rounded-xl border border-[#cfd9e5] bg-white p-5">
        <h2 className="font-semibold text-[#1d3554] mb-1">Builds for invited people</h2>
        <p className="text-sm text-[#3d5273] mb-3">
          A build uploaded by the build machine waits here until you approve it. Invited copies install the newest approved build.
          Withdrawing a build makes copies running it update before they can be used. Older builds are withdrawn on their own once
          two newer ones are out (never the newest approved one).
        </p>
        {data.storageError && <p className="text-sm text-[#a8232b] mb-2">Storage could not be read: {data.storageError}</p>}
        <div className="flex items-center gap-3 mb-4 text-sm text-[#3d5273]">
          <span>Oldest build allowed: <strong className="tabular-nums">{data.switches.minBuild || "any"}</strong></span>
          <button className={plain} disabled={!!busy} onClick={() => {
            const v = prompt("Oldest build invited copies may run (0 = any). Copies older than this must update first:", String(data.switches.minBuild || 0));
            if (v === null) return;
            // Round 3p: "47O" (a letter O) is refused here and on the server, never sent as 0 (which clears the setting).
            const build = parseMinBuild(v);
            if (build === null) {
              alert(`${MIN_BUILD_ERROR} Nothing was changed.`);
              return;
            }
            act("Oldest build", { action: "minBuild", build });
          }}>Change</button>
        </div>
        {data.uploaded.length === 0 ? (
          <p className="text-sm text-[#555555]">No builds uploaded yet.</p>
        ) : (
          <table className="w-full text-sm">
            <thead>
              <tr className="text-left text-xs uppercase tracking-wider text-[#5f6f86]">
                <th className="py-2 pr-3">Build</th><th className="py-2 pr-3">Uploaded</th><th className="py-2 pr-3">Size</th><th className="py-2 pr-3">State</th><th className="py-2">Actions</th>
              </tr>
            </thead>
            <tbody>
              {data.uploaded.map((u) => {
                const a = approvedByBuild.get(u.build);
                const state = !a ? "waiting for you" : a.status === "approved" ? "approved" : "withdrawn";
                return (
                  <tr key={u.build} className="border-t border-[#e4ebf3]">
                    <td className="py-2 pr-3 font-semibold tabular-nums">{u.build}</td>
                    <td className="py-2 pr-3">{ago(u.uploadedAt)}</td>
                    <td className="py-2 pr-3 tabular-nums">{Math.round(u.size / 1_048_576)} MB</td>
                    <td className={`py-2 pr-3 font-semibold ${state === "approved" ? "text-[#007956]" : state === "withdrawn" ? "text-[#a8232b]" : "text-[#8a4b00]"}`}>{state}</td>
                    <td className="py-2 flex gap-2">
                      {state !== "approved" && <button className={blue} disabled={!!busy} onClick={() => confirm(`Approve build ${u.build} for every invited person? Every copy must install it: from Build 473 on they install it by themselves.`) && act("Approve", { action: "approveBuild", build: u.build })}>Approve</button>}
                      {state === "approved" && <button className={red} disabled={!!busy} onClick={() => confirm(`Withdraw build ${u.build}? Copies running it must update before they can be used.`) && act("Withdraw", { action: "withdrawBuild", build: u.build })}>Withdraw</button>}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </section>
    </div>
  );
}
