import type { Metadata } from "next";
import { Logo, Nav, Footer, SectionHeading, FeatureCard } from "../components";
import RequestInvite from "../request-invite";

export const metadata: Metadata = {
  title: "How MakoBot Compares — vs. Built-in AI Memory, Cloud Assistants, and Server Agents",
  description:
    "An honest comparison. Every AI now has built-in memory and every one of them is a silo. Cloud assistants keep your mail on their servers. Server agents need a Linux box. MakoBot is one assistant on your own Windows PC that reads your mail, keeps your calendar, talks, listens, and remembers.",
  alternates: { canonical: "https://www.makobot.com/compare" },
};

export default function ComparePage() {
  return (
    <main className="flex flex-col min-h-screen">
      <Nav />

      {/* ─── HERO ─── */}
      <section className="relative flex flex-col items-center justify-center px-6 pt-32 pb-16 overflow-hidden">
        <div className="absolute top-1/4 left-1/2 -translate-x-1/2 w-[600px] h-[600px] rounded-full bg-[#0061aa] opacity-[0.07] blur-[120px] pointer-events-none" />

        <div className="mb-8">
          <Logo size={80} />
        </div>

        <h1 className="text-4xl sm:text-5xl lg:text-6xl font-bold text-center max-w-4xl leading-tight mb-6">
          Honest comparison:{" "}
          <span className="gradient-text">where MakoBot fits</span>
        </h1>

        <p className="text-lg sm:text-xl text-[#555555] text-center max-w-3xl mb-4 leading-relaxed">
          MakoBot is not a chatbot in a browser tab and not an agent on a
          rented server. It is an assistant on your own PC.
        </p>

        <p className="text-base text-[#5e5e5e] text-center max-w-2xl">
          Here is what the alternatives do well, where they overlap with it,
          and where it is genuinely different.
        </p>
      </section>

      {/* ─── THE THREE KINDS ─── */}
      <section className="px-6 py-16 max-w-5xl mx-auto w-full">
        <SectionHeading
          title="Three kinds of AI assistant"
          subtitle="And the one thing each of them asks you to give up."
        />

        <div className="grid grid-cols-1 md:grid-cols-3 gap-6 mt-12">
          <div className="bg-[#f8f9fb] rounded-xl border border-[#dbdbdb] p-6">
            <h3 className="text-lg font-semibold text-[#333333] mb-3">Cloud assistants</h3>
            <p className="text-sm text-[#555555] leading-relaxed mb-3">
              ChatGPT, Gemini, Copilot. Excellent models, always available, and
              each now remembers you a little.
            </p>
            <p className="text-sm text-[#0061aa] font-semibold">
              You give up: your mail and your memory live on their servers, and
              what one remembers never reaches the others.
            </p>
          </div>
          <div className="bg-[#f8f9fb] rounded-xl border border-[#dbdbdb] p-6">
            <h3 className="text-lg font-semibold text-[#333333] mb-3">Server agents</h3>
            <p className="text-sm text-[#555555] leading-relaxed mb-3">
              Open-source agents you run on a Linux box or a rented VPS and
              talk to through Telegram or Discord. Powerful and endlessly
              configurable.
            </p>
            <p className="text-sm text-[#0061aa] font-semibold">
              You give up: a weekend of setup, a server bill, and a chat app
              in the middle that can read the channel.
            </p>
          </div>
          <div className="bg-[#ffffff] rounded-xl border border-[#0061aa]/40 p-6">
            <h3 className="text-lg font-semibold text-[#333333] mb-3">MakoBot</h3>
            <p className="text-sm text-[#555555] leading-relaxed mb-3">
              One signed Windows app. Install it, add a mailbox or a project
              folder, and it is working. Its brain is Claude through your own
              plan. Its memory is files on your disk.
            </p>
            <p className="text-sm text-[#0061aa] font-semibold">
              You give up: Mac and Linux. It is Windows only.
            </p>
          </div>
        </div>
      </section>

      {/* ─── VENDOR MEMORY ─── */}
      <section className="px-6 py-16 bg-[#f8f9fb]">
        <div className="max-w-5xl mx-auto">
          <SectionHeading
            title="Every AI has memory now"
            subtitle="Claude, ChatGPT, Gemini, Copilot, Cursor. All of them remember. Here is the honest difference."
          />

          <div className="bg-[#ffffff] rounded-xl border border-[#dbdbdb] p-6 sm:p-10">
            <p className="text-[#555555] text-base leading-relaxed mb-6">
              If you live in exactly one AI tool, its built-in memory may be
              enough. We will say that out loud. Four things are still true
              about every one of them.
            </p>
            <ul className="space-y-3 text-sm sm:text-base text-[#555555] leading-relaxed mb-6">
              <li>
                <span className="text-[#333333] font-semibold">They are silos.</span>{" "}
                Claude and ChatGPT do not share memory automatically. To transfer
                what Claude remembers, you have to export it and manually paste it
                into ChatGPT. Because of this manual process, the two systems will
                diverge again once you resume your work.
              </li>
              <li>
                <span className="text-[#333333] font-semibold">They summarize.</span>{" "}
                A few dozen bullet points about you. MakoBot keeps every
                conversation, commit and decision in full, and searches all of it.
              </li>
              <li>
                <span className="text-[#333333] font-semibold">They live in a cloud.</span>{" "}
                Your accumulated context sits on the vendor&apos;s servers under
                their retention policy. MakoBot&apos;s memory is files on your disk.
              </li>
              <li>
                {/* Audit round 3: Claude does offer memory export and import (by copy and paste,
                    support.claude.com article 12123587, checked December 2026), so the claim is
                    about automatic sharing, not portability. Text from the local rewriter. */}
                <span className="text-[#333333] font-semibold">They don&apos;t stay in sync.</span>{" "}
                Claude allows you to export your memory so you can paste it into a
                different tool. This creates a one-time snapshot rather than a shared
                record. MakoBot works differently because its memory consists of files
                on your disk that every connected tool can read, whether it is this
                year or next.
              </li>
            </ul>
            <p className="text-[#0061aa] text-base font-semibold">
              Vendor memory is a retention feature for the vendor. MakoBot is a
              memory feature for you.
            </p>
          </div>
        </div>
      </section>

      {/* ─── TABLE ─── */}
      <section className="px-6 py-16 bg-[#f8f9fb]">
        <div className="max-w-6xl mx-auto">
          <SectionHeading
            title="Side by side"
            subtitle="What overlaps, what does not."
          />

          <div className="bg-[#f8f9fb] rounded-xl border border-[#dbdbdb] overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="bg-[#ffffff] text-[#333333]">
                    <th className="text-left py-4 px-4 font-semibold">Capability</th>
                    <th className="text-center py-4 px-3 font-semibold text-[#0061aa]">MakoBot</th>
                    <th className="text-center py-4 px-3 font-semibold">ChatGPT / Gemini<br />desktop</th>
                    <th className="text-center py-4 px-3 font-semibold">Microsoft<br />Copilot</th>
                    <th className="text-center py-4 px-3 font-semibold">Grok Bot<br />(xAI)</th>
                    <th className="text-center py-4 px-3 font-semibold">Server agents<br />(Hermes, OpenClaw)</th>
                    <th className="text-center py-4 px-3 font-semibold">Memory tools<br />(Mem0, Pieces)</th>
                  </tr>
                </thead>
                <tbody>
                  <Row feature="Runs on your own PC, memory stored as files on your disk" cells={[true, false, false, "xAI's cloud", "on your server", "partly"]} />
                  <Row feature="Watches your inbox across Outlook, Gmail, iCloud and Yahoo" cells={[true, "Gmail, via connected apps", "Outlook only", "Gmail, Outlook", "with setup", false]} />
                  <Row feature="Tells forged mail from genuine mail using the sender's own authentication records" cells={[true, false, false, "not stated", false, false]} />
                  <Row feature="Every send, reply, forward and delete waits for your approval, and no setting can turn that off" cells={[true, "n/a", "n/a", "configurable", "configurable", "n/a"]} />
                  <Row feature="Calendar and to-do list inside the app" cells={[true, "Google Calendar, via connected apps", true, "via connectors", "with setup", false]} />
                  <Row feature="Voice that never leaves the machine (local speech recognition)" cells={[true, false, false, "not stated", "with setup", false]} />
                  <Row feature="Captures your ChatGPT, Claude.ai and Gemini web chats into one memory" cells={[true, false, false, false, false, false]} />
                  <Row feature="Briefs Claude Code automatically in every project" cells={[true, false, false, false, false, "with setup"]} />
                  <Row feature="Full conversation history kept, never summarized away" cells={[true, false, false, "memory per Bot", true, "varies"]} />
                  <Row feature="A second AI critiques the answer, with no tools and no ability to act" cells={[true, false, false, "reviews its actions", "multi-agent rooms", false]} />
                  <Row feature="Signed Windows installer with a verified updater" cells={[true, true, true, "desktop app", false, "varies"]} />
                  <Row feature="Setup time" cells={["minutes", "minutes", "minutes", "minutes", "an afternoon", "an hour"]} />
                  <Row feature="Ongoing cost beyond your AI plan" cells={["none", "subscription", "subscription", "$30/mo plan", "server bill", "varies"]} />
                  <Row feature="Mac and Linux" cells={[false, true, true, true, true, true]} />
                </tbody>
              </table>
            </div>
          </div>

          <p className="text-xs text-[#666666] mt-4 text-center">
            Based on each product&apos;s public documentation, September 2026. Grok Bot: xAI&apos;s own pages, December 2026. ChatGPT and Gemini
            mail and calendar: OpenAI&apos;s and Google&apos;s help pages on connected apps, December 2026.
          </p>
        </div>
      </section>

      {/* ─── WHERE EACH WINS ─── */}
      <section className="px-6 py-16 max-w-6xl mx-auto w-full">
        <SectionHeading
          title="Where each one wins"
          subtitle="None of these are bad. They are aimed at different people."
        />

        <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
          <FeatureCard
            icon="globe"
            title="ChatGPT and Gemini desktop apps"
            description="Top-tier options sit in a clean interface and operate on every platform. For users who just want a simple chat window, they are tough to rival. Both tools link up with Gmail and Google Calendar via their connected apps, allowing them to check contents in your mail and work with your calendar. However, neither one carries over what you told a different tool."
          />
          <FeatureCard
            icon="building"
            title="Microsoft Copilot"
            description="If your whole life is in Microsoft 365 and you are happy for it to stay on Microsoft's servers, Copilot is deeply wired in. MakoBot uses the same Outlook, calendar and To Do accounts, but keeps the memory on your machine and also reads your Gmail."
          />
          <FeatureCard
            icon="cpu"
            title="Grok Bot (xAI)"
            description="xAI's named AI agents operate on hardware within xAI's cloud. This setup allows them to continue functioning even when your laptop is powered down. These agents integrate directly into Gmail, Outlook, calendars and other business applications. A distinct review agent monitors the actions they perform. Everything from your mail to your files is kept on that cloud computer. You are the one who decides if a Bot has permission to send mail without checking with you first. Your memory and files stay on your own PC with MakoBot. The software never sends mail until you give the go-ahead."
          />
          <FeatureCard
            icon="cpu"
            title="Other new cloud agents (Claude Cowork, ChatGPT dots, Gemini Spark, Perplexity Computer)"
            description="Most of these agents operate on cloud-based computers rented by their developers. This means a task continues even if you turn your PC off. The desktop program connects to your personal files, but it only has access to the specific folders you choose to link. You choose from three modes in Cowork, with just a single one requiring confirmation prior to each action. MakoBot runs locally on your PC and stores its data there. It holds back every email until you give it the green light to proceed."
          />
          <FeatureCard
            icon="cpu"
            title="Server agents (Hermes Agent, OpenClaw)"
            description="Open source, endlessly extensible, and they run anywhere from a five-dollar VPS to a GPU cluster. Superb for engineers who want to own every piece. They assume a terminal, a server, and a chat app in front. MakoBot borrows several of their best ideas and puts them behind one installer."
          />
          <FeatureCard
            icon="brain"
            title="Memory tools (Mem0, Pieces, Letta)"
            description="Shared memory for your coding tools, some of it local and some cloud-assisted. Good at the one job. MakoBot does that job for Claude Code and any MCP client, and then also answers your mail and talks to you."
          />
        </div>
      </section>

      {/* ─── WHEN ─── */}
      <section className="px-6 py-16 bg-[#f8f9fb]">
        <div className="max-w-5xl mx-auto">
          <SectionHeading
            title="When MakoBot is the right fit"
            subtitle="And when something else might be."
          />

          <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
            <div className="bg-[#f8f9fb] rounded-xl border border-[#0061aa]/40 p-6">
              <div className="text-2xl mb-3">✓</div>
              <h3 className="text-lg font-semibold text-[#333333] mb-3">Pick MakoBot if…</h3>
              <ul className="space-y-3 text-sm text-[#555555] leading-relaxed">
                <li>You want one assistant that knows your mail, your calendar and your projects, and you want all of it on your own machine.</li>
                <li>You run Claude Code and are tired of re-explaining a project every session.</li>
                <li>You would rather talk than type, and you do not want your voice uploaded.</li>
                <li>You want a second AI to check an answer without giving it the keys.</li>
                <li>You are not a terminal person and want a real Windows app with an installer.</li>
              </ul>
            </div>

            <div className="bg-[#f8f9fb] rounded-xl border border-[#dbdbdb] p-6">
              <div className="text-2xl mb-3">→</div>
              <h3 className="text-lg font-semibold text-[#333333] mb-3">Pick something else if…</h3>
              <ul className="space-y-3 text-sm text-[#555555] leading-relaxed">
                <li>You use exactly one AI tool and its built-in memory feels like enough. Come back when you add a second.</li>
                <li>You want an agent on a server you can reach from Telegram or Discord, and you are comfortable running one. <span className="text-[#0061aa]">Hermes Agent</span> is the strongest of those.</li>
                <li>You only need shared memory for coding tools and nothing else. <span className="text-[#0061aa]">Pieces</span> is leaner.</li>
                <li>You are building a product that needs memory as an API. <span className="text-[#0061aa]">Mem0</span> or <span className="text-[#0061aa]">Letta</span>.</li>
                <li>If you are okay with your email and files residing in the cloud, <span className="text-[#0061aa]">Grok Bot</span> offers agents that continue to run there even when your computer is shut down.</li>
                <li>You are on Mac or Linux. MakoBot is Windows for now.</li>
              </ul>
            </div>
          </div>
        </div>
      </section>

      {/* ─── CTA ─── */}
      <section className="px-6 py-20">
        <div className="max-w-3xl mx-auto text-center">
          <h2 className="text-3xl sm:text-4xl font-bold mb-4">
            Want to try MakoBot?
          </h2>
          <p className="text-[#555555] text-base mb-8">
            MakoBot is currently an invite-only service. Send us a quick email describing how you plan to use it, and we will send you a unique download link in response.
          </p>
          <div className="flex justify-center">
            <RequestInvite size="lg" />
          </div>
        </div>
      </section>

      <Footer />
    </main>
  );
}

function Row({
  feature,
  cells,
}: {
  feature: string;
  cells: (boolean | string)[];
}) {
  return (
    <tr className="border-b border-[#dbdbdb]/50 hover:bg-[#ffffff]/40">
      <td className="py-3 px-4 text-sm text-[#555555]">{feature}</td>
      {cells.map((v, i) => (
        <td key={i} className="py-3 px-3 text-center">
          {v === true ? (
            <span className="text-[#007956] font-bold text-lg">✓</span>
          ) : v === false ? (
            <span className="text-[#666666] font-bold text-lg">✗</span>
          ) : (
            <span className="text-xs text-[#5e5e5e] italic">{v}</span>
          )}
        </td>
      ))}
    </tr>
  );
}
