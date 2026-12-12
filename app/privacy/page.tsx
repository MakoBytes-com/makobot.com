import Link from "next/link";
import type { Metadata } from "next";
import { Logo } from "../components";
import { PRIVACY_LAST_UPDATED } from "@/lib/version";

export const metadata: Metadata = {
  title: "Privacy Policy",
  description:
    "MakoBot privacy policy. Your files, mailbox passwords and voice recordings stay on your computer; what the assistant reads to answer you goes to Anthropic under your own Anthropic API key. What the app connects to, what the website and the Microsoft Store collect, how long we keep things, and your rights.",
  alternates: { canonical: "https://www.makobot.com/privacy" },
};

function H({ children }: { children: React.ReactNode }) {
  return <h2 className="text-xl font-semibold text-[#333333] mb-3">{children}</h2>;
}

export default function PrivacyPage() {
  return (
    <main id="main" className="min-h-screen px-6 py-20">
      <div className="max-w-3xl mx-auto">
        <div className="mb-12">
          <Logo size={48} />
          <h1 className="text-3xl font-bold mt-6 mb-2">Privacy Policy</h1>
          <p className="text-sm text-[#666666]">Last updated: {PRIVACY_LAST_UPDATED}</p>
        </div>

        <div className="space-y-8 text-[#555555] text-base leading-relaxed">
          <section>
            <H>The short version</H>
            <p>
              MakoBot runs on your computer. Your files, mailbox passwords and voice recordings stay there. Text the assistant reads or writes for
              you (your chats, and any mail, calendar or memory it looks at to answer) is sent to Anthropic, under your own Anthropic API key, so Claude can
              answer. Mako Logics never receives any of it and could not read it if we wanted to. The app sends us no analytics, no crash reports and
              none of your content. What it does send is a check-in every 15 minutes that keeps your invitation working: your invitation key, a random
              ID for the computer, and the version number. The website keeps the details of each invitation we send, page-view counts, the accounts
              and license keys issued before MakoBot became invitation-only, and the support messages you choose to send us. This policy covers the
              app however you obtained it, and it covers the website.
            </p>
          </section>

          <section>
            <H>What the app keeps, and where</H>
            <p>
              Everything MakoBot remembers is stored as plain files under your Windows profile, in its folders inside your Local and Roaming AppData
              folders. You can open, copy, back up or delete them at any time. Mailbox
              passwords and app passwords are encrypted with Windows Data Protection, tied to your Windows account, are never logged or shown, and are
              used only to sign in to your own mail provider. The local access key that lets Claude Code and other tools on this PC read MakoBot&apos;s
              memory is kept as a file only your Windows account can read, and your Claude sign-in is kept by Claude Code itself, in the .claude
              folder in your user folder. It also keeps a copy of the conversations Claude Code saves on this computer, so it remembers your work there too. API keys,
              tokens and similar secrets are scrubbed from memory notes, from those copied transcripts and from its activity log; your own chats with
              MakoBot are kept exactly as you typed them, in the conversations folder, except that any names you list under &ldquo;Names never to
              save&rdquo; in Settings are replaced wherever MakoBot saves text. If a file in a cloud folder MakoBot reads (a sync or sharing folder) is
              online-only, your sync provider downloads it so MakoBot can read it. When it
              looks at your screen (because you asked, or, if you chose &ldquo;Let it work on its own&rdquo;, because it decided to), it saves a
              picture of each monitor in the screen folder inside MakoBot&apos;s Media folder and sends it to Anthropic. Pictures and videos it
              makes, and those screen pictures, are kept in a Media folder inside MakoBot&apos;s Local AppData folder unless you choose another folder
              in Settings; MakoBot never saves them to a personal OneDrive. Speech recognition runs on your machine, so
              audio is never uploaded. Backups go to MakoBot&apos;s own data folder unless you choose another folder in Settings, and older copies are
              kept for up to a year (daily, weekly and monthly); they are plain files unless you set a backup passphrase, and if you choose a
              cloud-synced folder, that provider holds a copy (MakoBot will not use a personal OneDrive). When you add a project, MakoBot adds (or refreshes) a &ldquo;makobot&rdquo; entry in
              that project&apos;s .mcp.json file, and in .cursor/mcp.json where you use Cursor, so those tools can reach its memory; it adds those file
              names to the project&apos;s .gitignore so the local access key is never committed; and it refreshes the key in its own entry in Cursor,
              Gemini CLI or Windsurf settings you already have. MakoBot keeps a count of which of its screens you open, on your computer only, and never
              sends it anywhere. If you press &ldquo;Find it in my projects&rdquo; in Settings, MakoBot looks for a
              picture or video service key in the .env.local file of the projects it watches and copies that key into its own encrypted store; you can remove
              it in Settings. It never looks there unless you ask. Your own Claude Code hooks run only if you switch that on. Removing a conversation
              in the app moves it to a &ldquo;deleted&rdquo; folder inside the data folder, so it can be brought back; delete that file by hand to
              erase it. Uninstalling leaves your data in place so nothing is lost by accident (the downloaded installer offers to delete it). To remove
              everything, delete MakoBot&apos;s folders in your Local and Roaming AppData folders (and the pictures folder, if you chose one in Settings), the &ldquo;makobot&rdquo; entries it
              added to your projects&apos; .mcp.json files, and the entries starting with ms-365-mcp-server in Windows Credential Manager (your Microsoft
              mailbox sign-ins).
            </p>
          </section>

          <section>
            <H>What the app sends, and to whom</H>
            <p className="mb-3">
              The app makes a small number of outbound connections on its own. Apart from the voice, described below, none of them carry your mail,
              memory or conversations.
            </p>
            <ul className="list-disc list-inside space-y-2">
              <li>
                <span className="text-[#333333] font-medium">makobot.com, to check in.</span> An invited copy checks in when you first enter your
                invitation key, a few seconds after it starts, and then every 15 minutes while it runs. Each check-in sends your invitation key, an
                installation ID (a random value the copy creates for itself; it says nothing about your computer), the version&apos;s build number, and a
                one-time random value that stops an old answer being replayed. Like any web request it also reveals your IP address, which we use only
                to limit how often one address can call and do not store with the check-in (our host&apos;s request logs keep it for a short time,
                as described under &ldquo;What the website collects&rdquo;). Our answer is digitally signed and tells the copy whether
                the invitation is active and whether a required update is waiting. What we keep is described under &ldquo;Invitations and check-ins&rdquo;
                below.
              </li>
              <li>
                <span className="text-[#333333] font-medium">makobot.com and Cloudflare, for updates.</span> When a required update is waiting, the copy
                asks makobot.com for a ten-minute download link (sending its invitation key and installation ID) and downloads the installer from our
                file storage at Cloudflare. The file must match the fingerprint in our signed answer and carry Mako Logics LLC&apos;s digital signature
                before it runs.
              </li>
              <li>
                <span className="text-[#333333] font-medium">Copies installed before invitations</span> (the earlier public download) instead
                activate a license key at makobot.com and re-check it about once a day, ask makobot.com about once an hour whether the build they run
                has been paused for a problem (that request carries the build number and your IP address, nothing else), look for newer signed releases
                on GitHub, and some report the version they are updating from and to, as described under &ldquo;What the website collects&rdquo;.
              </li>
              <li>
                <span className="text-[#333333] font-medium">The npm registry</span>, every few hours, to download a newer Claude engine from Anthropic
                so new Claude models appear without waiting for a MakoBot update (not in copies installed from the Microsoft Store). The download is checked against its
                published fingerprint and Anthropic&apos;s signature before it is used, and nothing about you is sent: no account, key or conversation,
                only an ordinary download request.
              </li>
              <li>
                <span className="text-[#333333] font-medium">Microsoft&apos;s speech service</span>, to turn what it says into a spoken voice. The text
                being spoken is sent for that purpose only: anything it reads aloud, which is its replies, spoken routine briefings, and, if you have
                spoken email alerts on, the short summary of each alert (who it is from and why it matters). The voice starts switched off; nothing is
                sent until you turn it on, and nothing once you turn it off again.
              </li>
              <li>
                <span className="text-[#333333] font-medium">Hugging Face</span>, to download the speech-recognition and search models that then run
                entirely on your machine: the search model the first time there is memory to search, the speech model the first time you use the
                microphone. The spell checker&apos;s dictionary for your Windows language is likewise downloaded once, from Google.
              </li>
              <li>
                <span className="text-[#333333] font-medium">Anthropic</span>, which receives the conversations you have with the assistant, including the
                mail, calendar and memory it reads to answer you, under your own Anthropic API key and Anthropic&apos;s privacy policy. MakoBot also runs a few
                jobs on its own over the same connection: a short review after a chat goes quiet, to save what is worth remembering; a daily look back
                over its own notes and activity log (including notes from your other computers if you use a shared memory folder), which you can switch
                off in Settings; and a daily check on itself. If you switch on inbox watching or accept a routine that reads mail, the mail it reads to
                decide what matters goes too. Mako Logics is not in the middle of that connection and does not see it.
              </li>
              <li>
                <span className="text-[#333333] font-medium">Web pages</span>, when the assistant looks something up or you ask it to open a page:
                your computer requests that page, and what it found goes to Anthropic as part of the conversation.
              </li>
              <li>
                <span className="text-[#333333] font-medium">Your own mail, calendar and to-do providers</span>, using credentials you enter, to do what
                you asked. To reach a Microsoft mailbox the app uses an open-source helper that ships inside it.
              </li>
            </ul>
            <p className="mt-3">
              The app also listens on your computer&apos;s own loopback address so other programs on the same PC, such as Claude Code or a browser
              extension you install, can read its memory. That listener is protected by a token and is never reachable from the network. (An
              instant-mail relay for Microsoft 365 exists that only a hand-placed setup file can switch on; it uses Tailscale Funnel to receive
              Microsoft&apos;s new-mail signals at one web address. A normal install never has it.)
            </p>
            <p className="mt-3">
              MakoBot has a companion iPhone app that is private and is not available to the public. If one is paired, the desktop app answers it
              through a connection (an API, not a web page) that runs only on your computer&apos;s own private Tailscale network address, on port
              47777. Nothing listens on a public interface. The connection uses HTTPS with a certificate issued by Tailscale, and asking for that
              certificate makes your computer&apos;s Tailscale name visible in public certificate logs. The iPhone app connects with a pairing key
              kept in the iPhone&apos;s Keychain. Notifications to a paired iPhone go only through Apple&apos;s Push Notification service, sent
              directly from your own PC. MakoBot never sends one while you are looking at
              the iPhone app, and by default it sends one only after your PC has had no keyboard or mouse input for two minutes, unless you choose
              &ldquo;Even when I&apos;m at this computer&rdquo;. By default the lock screen says only what kind of thing is waiting; who it is from
              and what it is about are shown only if you turn that on in Settings, because a lock screen can be read by anyone holding the phone.
              The Apple device token of each iPhone registered for notifications is stored on your PC, in a file called phone-devices.json in
              MakoBot&apos;s Roaming AppData folder, and is sent nowhere except to Apple when a notification goes out.
            </p>
          </section>

          <section>
            <H>Things that only happen when you start them</H>
            <p>
              If you ask a second AI for an opinion, the recent conversation and its answer are sent to that provider with your own key, or, for
              ChatGPT, under your own ChatGPT sign-in, and only after you have ticked a one-time consent. Keys and tokens in the earlier conversation
              are removed first, and if your question or the answer itself contains one, MakoBot refuses to send it. If you choose &ldquo;Continue
              with ChatGPT&rdquo; in Settings, you sign in to OpenAI in your browser and let MakoBot use your ChatGPT Plus or Pro plan for these
              opinions; the sign-in is kept on your computer, encrypted with Windows Data Protection, and Disconnect asks OpenAI to cancel it.
              If you hand a job to ChatGPT, MakoBot runs OpenAI&apos;s Codex, which you install and sign in to yourself with your own ChatGPT
              account. It is given the recent conversation, with keys and tokens removed, and it reads and changes files only inside that
              chat&apos;s project folder; what it reads goes to OpenAI under your ChatGPT plan. It starts only after the same one-time consent, it
              never commits, pushes or sends anything, and every file it changes is shown to you with an Undo. When an audit asks ChatGPT for a
              second opinion, Codex reads the project the same way but cannot change anything. If you
              ask for an image or a video, the prompt goes to fal.ai, the picture and video generation service, under your own fal.ai key, along
              with any picture you give it to work from, and what fal.ai makes is downloaded to your computer. When you save or test a key, MakoBot sends
              that provider a one-word test question (or, for Brave Search, a one-word search) to check the key works; nothing of yours goes with it.
              When you add a mailbox, MakoBot signs in to its sending server to check replies will work, and sends nothing. If you turn on sync between your computers,
              encrypted packets are written to a folder or a database of your own that you choose; the passphrase never leaves your machine, so your
              storage provider sees only scrambled data. If you choose a shared memory folder instead, a plain copy of your memory is written there so your other computers can
              read it, with this computer&apos;s name and a random ID that tells your computers apart, so pick a folder only you can reach. If you install the browser extension, it sends your ChatGPT, Claude.ai and Gemini web
              conversations to the app on the same computer, and nowhere else. If you switch on the site checks, or press Fix in Watchdog, the app uses the GitHub
              and Vercel sign-ins already on your computer to read your own repositories and deployments, and visits your own sites; Fix also
              pushes the repair it makes to your own repository. If you install a
              connector, it is downloaded from the npm registry (or, for GitHub, reached on GitHub&apos;s own server) and talks to the service it is
              for, with the details you give it.
            </p>
          </section>

          <section>
            <H>Microphone and other Windows permissions</H>
            <p>
              The app asks Windows for the microphone only for voice input, and uses it only while you hold the talk button, have the Listen switch
              on, have switched the wake phrase on, or (if you turn on &ldquo;talk over a spoken reply&rdquo;) while a reply is being spoken, just to
              hear that you started talking. It does not record in the background. The Microsoft Store edition declares the microphone, internet, private network,
              full-trust and unvirtualized-file-access capabilities because the app runs helper processes on your PC and keeps its files in the normal
              AppData folders where other programs can read them; that is how Claude Code and other tools reach its memory. It also declares an
              optional start-with-Windows task, which is off until you turn it on in Windows Settings.
            </p>
          </section>

          <section>
            <H>Invitations and check-ins</H>
            <p>
              When we invite you, we record your name, the email address we send the invitation to, and any note we write about why we invited you. We
              never store your invitation key or download link themselves, only one-way fingerprints that let us recognise them, plus the last five
              characters of the key so we can tell keys apart when you write to us. For each invitation we also keep when the download link was first
              opened, how many times the installer was downloaded through it, when a copy first checked in, when the latest check-in arrived, and the
              build number it reported.
            </p>
            <p className="mt-3">
              For each computer using the invitation (up to three), we keep its installation ID, when it first and last checked in, the build number it
              runs, and how many times it has checked in. We do not record the computer&apos;s name, your Windows account, your IP address or anything
              you do in the app.
            </p>
            <p className="mt-3">
              We use this to make the invitation work: to enforce the three-computer limit, to tell a copy whether it is switched on and whether it must
              install an update, and to help you when you write to us. A computer&apos;s record is removed when you ask us to move the invitation to
              another computer, and every computer record is removed when we issue you a new key. The invitation itself is kept while it exists; ask us at
              support@makobot.com and we delete it, with all of its computer records, within 30 days, after which MakoBot stops working on those
              computers.
            </p>
          </section>

          <section>
            <H>The Microsoft Store</H>
            <p>
              MakoBot is no longer listed in the Microsoft Store. If you installed it from there earlier, Microsoft handled the download, installation and
              updates under the Microsoft Privacy Statement. Microsoft shows us aggregate, anonymous numbers about acquisitions, installs, crashes and
              ratings; it does not give us your name, email address or Microsoft account.
            </p>
          </section>

          <section>
            <H>What the website collects</H>
            <p>
              Anyone can sign in at makobot.com with Google, GitHub or a Microsoft account (work, school or personal), and doing so creates a
              website account. A Microsoft address counts as proven only for a member of the Mako Logics organization (not a guest) on a Mako
              Logics domain. Only the site owner&apos;s Mako Logics Microsoft account can open the admin area, and that access ends 12 hours
              after it signs in. For the account we keep the
              ID that Google, GitHub or Microsoft uses for your account there (it does not change, and it is how we recognise you), the email
              address the provider gives us and whether the provider proved that address is yours, your name, the link to your profile picture
              (Google and GitHub only; we take no picture from Microsoft) and, for GitHub, your username. If the
              provider could not prove the address, we keep it only with that sign-in method and do not use it as your account&apos;s email. If you
              link a second sign-in method under &ldquo;Sign-in methods&rdquo;, we keep that provider&apos;s ID for your account, the email address it gives us and whether it proved that address, with when
              it was linked and last used (not its name, picture or username);
              pressing Link also stores a one-time request that expires after 10 minutes. While you are signed in, a cookie holds, in encrypted form,
              your account number, your name and profile picture link, the method you signed in with, when you signed in, the email shown on the page,
              whether you are an administrator, and a counter that we change to sign out every session of an account when one of its sign-in methods
              is unlinked, its administrator rights are taken away, or you press &ldquo;Sign out everywhere&rdquo;. Linking or unlinking a sign-in method
              needs a sign-in from the last 10 minutes. When a sign-in method is linked or unlinked, or the account is
              signed out everywhere, we email the account&apos;s address to say so. We log each of these emails, noting the recipient address,
              subject line, timestamp, and delivery status. This allows us to resend any message that fails to arrive. Each record is erased one year
              after the email is delivered (one that failed is kept until we have dealt with it), and those for emails sent to your own address are removed as soon as your account is deleted. Our server logs note refused sign-ins and changes to sign-in
              methods by account number and the provider&apos;s ID. When an email from the site cannot be delivered, the log records only the part of
              the address after the @, never the whole address.
              Before MakoBot became invitation-only, people signed in to get a free license key; we keep that key with their account until they ask
              us to delete it. We recorded each download with the time, IP address and browser it came from. When an older
              copy checks a license key we record the time, the build number, a shortened form of the key and the IP address. When an older copy
              reports an update it is about to install, we record the version it is updating from and to, the first three parts of its IP address, its
              browser string and a one-way fingerprint of its license key (never the key itself).
            </p>
            <p className="mt-3">
              The site is hosted by Vercel. Like any web host, Vercel records each request to the site (your IP address, the address of the page or
              file requested, your browser string and the time) in request logs that we can see. We use them only to run and secure the site; they are
              kept for a limited time set by Vercel and are not copied into our database.
            </p>
            <p className="mt-3">
              We count page views with our own code, not a third-party analytics service: for each page view we store the page, the referring page, your
              browser string and your IP address in our own database. The site sets no analytics or advertising cookies. The sign-in system sets two
              small cookies on every visit, one that protects sign-in forms against forged requests and one that remembers which page to return to
              after signing in. Signing in briefly uses cookies that protect the sign-in itself and then one that keeps you signed in (described
              above), and pressing Link Google, Link GitHub or Link Microsoft sets one for 10 minutes that only the sign-in step reads. We do not track you across other sites, so we do not respond to Do
              Not Track signals differently. We do not use advertising trackers and we do not sell or share any of this.
            </p>
            <p className="mt-3">
              MakoBot is by invitation only. If you email support@makobot.com to ask for an invitation, we keep your email and our reply so we can
              answer you and, if you are invited, send your personal download link. We use them for nothing else.
            </p>
            <p className="mt-3">
              Earlier, while MakoBot was offline, people could ask to be told when it was back. For anyone who did, we keep the email address they
              gave us, the part of the site they signed up from, the first three parts of their IP address and the time, in our own database. We use
              it only to tell them about MakoBot&apos;s availability. Ask us at support@makobot.com and we will take you off the list.
            </p>
            <p className="mt-3">
              In short, the categories we hold are: identifiers (name, email address, profile picture, license key, invitation details, installation
              ID, IP address), internet activity on this site (downloads, page views, browser), the check-in records described above, and what you
              write to support. They come from you, from us when we invite you, from your sign-in provider, from your browser and from the app&apos;s
              check-ins, and we use them only to run invitations and keys, run and secure the site, and answer you. Account and invitation details are
              kept while the account or invitation exists; download, page-view, key-check and update records are kept for site statistics until you
              ask us to delete yours; a resolved support ticket is deleted two years after it was opened (one still unresolved then, as soon as it
              is resolved).
            </p>
          </section>

          <section>
            <H>Support chat, contact page and tickets</H>
            <p>
              The Help chat in the corner of the site answers from the text on this site. Before your first question it runs the same Cloudflare
              Turnstile check as the forms; passing it gives that browser tab a two-hour pass, tied to a scrambled form of your IP address, so you are
              not asked again. Each question you type, with the last few messages of that chat, is sent to Anthropic, the company that makes the Claude
              model behind it, to produce the answer. Under its commercial terms Anthropic does not train its models on it, and we do not store it. We
              count how many questions the chat answers each day, and nothing more about them. Nothing from the chat is kept until you choose &ldquo;Talk to a
              person&rdquo;. Then your email address, your name (if you give it, or the one on your account if you are signed in), your
              message, the page you wrote from and the chat so far are saved as a support ticket in our database, emailed to us, and answered by a
              person from support@makobot.com. Messages sent through the contact page become tickets the same way. Email you send straight to
              support@makobot.com is not a ticket in this database: it stays in our support mailbox, and we delete it if you ask. We keep the first
              three parts of your IP address with a ticket to tell one visitor from many; never the whole address. A ticket is kept so we can follow
              up on a repeat problem: once it is answered or closed, it is deleted two years after it was opened. A ticket still unresolved at two
              years, including one with a reply to you that has not been delivered yet, is kept only until we resolve it, then deleted. Write to support@makobot.com if you want one deleted sooner. The forms use Cloudflare Turnstile to tell people from bots,
              under Cloudflare&apos;s privacy policy.
            </p>
          </section>

          <section>
            <H>How we protect it</H>
            <p>
              The website runs on Vercel with its database on Supabase, both in the United States, over encrypted connections, with access limited to
              Mako Logics staff. Support email is sent through Cloudflare. The app&apos;s installer and every update are digitally signed by Mako Logics
              LLC, and the app refuses an update signed by anyone else. No system is perfectly secure; if we learn of a breach affecting your information
              we will tell you as the law requires.
            </p>
          </section>

          <section>
            <H>Your choices and rights</H>
            <ul className="list-disc list-inside space-y-2">
              <li>
                Ask us to delete your invitation, your website account, your key, or your support tickets. We remove them within 30 days; deleting
                your account also deletes your tickets and removes your IP address, browser and email address from our download, key-check and update
                records.
              </li>
              <li>Ask us what we hold about you and we will send it to the email address on the account (or, if the account has none, to the address you write from once we have confirmed the account is yours).</li>
              <li>Ask us to correct anything we hold about you that is wrong.</li>
              <li>Uninstall the app and delete what it stored, as listed under &ldquo;What the app keeps, and where&rdquo; above.</li>
              <li>
                Turn off the voice, the second-opinion feature, sync, the iPhone connection, iPhone notifications or any mailbox in Settings, and
                that connection stops. The invitation check-in cannot be turned off, because the app needs it to keep working; uninstalling MakoBot
                stops it.
              </li>
              <li>
                We do not sell personal information and we do not share it for cross-context advertising, so there is nothing to opt out of. Residents
                of California and other states with privacy laws may exercise the rights above by writing to support@makobot.com, or through an
                authorized agent with your written permission. We confirm the request comes from the account&apos;s email address, answer within 45 days,
                and will not treat you differently for asking.
              </li>
            </ul>
          </section>

          <section>
            <H>Children</H>
            <p>
              MakoBot and makobot.com are not directed at children under 13, and the app is intended for adults. We do not knowingly collect information
              from children. If you believe a child has given us information, write to support@makobot.com and we will delete it.
            </p>
          </section>

          <section>
            <H>Changes</H>
            <p>
              We may update this policy. The date at the top changes when we do, and a material change is noted on makobot.com. The current version always
              lives at makobot.com/privacy.
            </p>
          </section>

          <section>
            <H>Contact</H>
            <p>
              Mako Logics LLC, Montgomery, Texas
              <br />
              Support: support@makobot.com, or <Link href="/contact" className="text-[#0061aa] hover:text-[#004d88]">makobot.com/contact</Link>
            </p>
          </section>
        </div>

        <div className="mt-12 pt-6 border-t border-[#dbdbdb]/30">
          <Link href="/" className="text-sm text-[#666666] hover:text-[#5e5e5e]">
            &larr; Back to makobot.com
          </Link>
        </div>
      </div>
    </main>
  );
}
