import { INVITE_MAILTO, INVITE_EMAIL } from "@/lib/offline";

/**
 * The "ask for an invitation" button (2026-12-09): MakoBot is by invitation
 * only, so every place that used to offer a download opens an email to us.
 * The address is shown too, for people whose computer has no mail app set up.
 */
export default function RequestInvite({ size = "md" }: { size?: "md" | "lg" }) {
  const pad = size === "lg" ? "px-8 py-4 text-lg" : "px-6 py-3 text-base";
  return (
    <div className="flex flex-col items-center gap-3">
      <a
        href={INVITE_MAILTO}
        className={`inline-flex items-center justify-center whitespace-nowrap rounded-lg bg-[#0061aa] hover:bg-[#004d88] text-white font-semibold transition-colors ${pad}`}
      >
        Email us for an invitation
      </a>
      <p className="text-sm text-[#555555]">
        or write to <a href={INVITE_MAILTO} className="underline text-[#0061aa] hover:text-[#004d88]">{INVITE_EMAIL}</a>
      </p>
    </div>
  );
}
