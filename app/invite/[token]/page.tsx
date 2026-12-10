import type { Metadata } from "next";
import { Logo } from "../../components";
import InviteDownload from "./invite-download";

// The private page an invited person opens from their invitation email
// (lib/invites.ts). The token in the address is the only thing that proves the
// invitation; it is checked when they press Download, not on page load, so a
// guessed address shows nothing more than this page does.
export const metadata: Metadata = {
  title: "Your MakoBot invitation",
  robots: { index: false, follow: false, nocache: true },
  referrer: "no-referrer",
};

export default async function InvitePage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  return (
    <main id="main" className="min-h-screen flex flex-col items-center justify-center px-6 py-20">
      <Logo size={80} />
      <h1 className="text-3xl sm:text-4xl font-bold mt-8 mb-4 text-center">Your MakoBot invitation</h1>
      <p className="text-lg text-[#555555] max-w-xl text-center mb-8">
        MakoBot is an assistant you have been invited to test that runs directly on your Windows PC. It stores all the
        information it gathers locally on your own disk.
      </p>

      <ol className="max-w-xl w-full space-y-4 mb-10 text-base text-[#333333] list-decimal pl-6">
        <li>Grab the installer using the button below and run it. Windows will identify Mako Logics LLC as the source of the file.</li>
        <li>Paste the invitation key you received by email when MakoBot opens for the first time.</li>
        <li>MakoBot guides you through the remaining setup steps individually.</li>
      </ol>

      <InviteDownload token={token} />

      <p className="text-sm text-[#555555] max-w-xl text-center mt-10">
        Treat this link as confidential. One invitation key covers up to three personal computers.
      </p>
      <p className="text-sm text-[#555555] mt-3">
        Questions? Email <a className="text-[#0061aa] underline" href="mailto:support@makobot.com">support@makobot.com</a>.
      </p>
    </main>
  );
}
