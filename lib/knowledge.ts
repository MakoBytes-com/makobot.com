import { MAKOBOT_BUILD, MAKOBOT_VERSION } from "./version";

/**
 * Everything the site says about MakoBot, in one place. Three readers:
 * /llms.txt, /llms-full.txt, and the support chat, which answers ONLY from
 * this text so it cannot invent a feature, a price, or a promise. Change a
 * fact here and all three move together.
 */

// `build` comes from latestBuild() (lib/build.ts) — the registered release —
// with the version.ts constant only as the no-database fallback.
const versionLineFor = (build: string) =>
  `Last release: version ${MAKOBOT_VERSION.replace(/\.0$/, "")}, build ${build}.`;

// By invitation only since 2026-12-09 (lib/offline.ts). Said up front so neither an AI
// crawler nor the support chat sends anyone looking for a download.
const AVAILABILITY_LINE =
  "Availability: MakoBot operates on an invitation-only basis. You will not find a public download or the app in the Microsoft Store. If you want to request access, send an email to support@makobot.com. Every person who is invited receives a unique link for their own download.";

export function llmsShortText(build: string = MAKOBOT_BUILD): string {
  const versionLine = versionLineFor(build);
  return `# MakoBot — a personal AI assistant that lives on your Windows PC and never forgets

> MakoBot is a free Windows desktop application from Mako Logics LLC. It runs a Claude-powered assistant on the user's own machine. It scans messages in Outlook, Gmail, iCloud and Yahoo to separate real mail from fakes by checking the sender's authentication records. The tool also manages the user's Microsoft calendar and to-do list. Audio stays on the device because it uses a local speech model for listening, and the system replies in a natural voice. It remembers everything: one brain file across all of the user's work, a context file per project, every conversation saved in full, Claude Code sessions saved as transcripts, commits recorded as they happen, and ChatGPT, Claude.ai and Gemini chats captured by a browser extension. Memory is searchable by words or by meaning, entirely on the machine, and backed up nightly. It is the front door for Claude Code: every project the user adds gets its memory tools automatically, and any MCP client can use them. Every send, reply, forward and delete waits for the user's approval, and no setting can turn that off. Mailbox passwords are sealed with Windows data protection, secrets are scrubbed from memory notes, copied transcripts and logs (the user's own chats are kept exactly as typed), and updates run only when signed by Mako Logics LLC. The app never shuts itself down and runs a daily self-check that reports facts. Its brain is Claude, on the user's own Anthropic API key, which Anthropic bills for what it uses. There is no subscription. ${versionLine}

${AVAILABILITY_LINE}

## Key URLs

- Home: https://www.makobot.com
- How it compares: https://www.makobot.com/compare
- Request an invitation: email support@makobot.com (details at https://www.makobot.com/get-key)
- Contact and support: https://www.makobot.com/contact
- Privacy: https://www.makobot.com/privacy
- Terms: https://www.makobot.com/terms

## Detail

- Long-form description and reference: https://www.makobot.com/llms-full.txt
- Sitemap: https://www.makobot.com/sitemap.xml
`;
}

export function llmsFullText(build: string = MAKOBOT_BUILD): string {
  const versionLine = versionLineFor(build);
  return `# MakoBot — a personal AI assistant that lives on your Windows PC and never forgets

## What it is

MakoBot is a free Windows desktop application from Mako Logics LLC. It runs a Claude-powered assistant on the user's own computer. It lives in a chat window with tabs, has a face, talks and listens, and remembers. Its brain is Claude through the user's own Anthropic API key. Everything it stores stays on the user's disk. There is no Mako Logics server in the middle of any conversation, no subscription, and the app never shuts itself down.

${versionLine} Windows 10 and 11.

${AVAILABILITY_LINE}

## What it does

- **Email.** Reads mail across Outlook (Microsoft 365), Gmail, iCloud and Yahoo. Watches every added mailbox in the background and raises alerts. Tells genuine mail from forged mail by checking the sender's DMARC, DKIM and SPF records rather than guessing from the wording. Can draft, send, reply and forward, but every send waits for the user's typed approval, and no setting can turn that gate off. Reads only the inbox on its own; it will not open Junk or Deleted Items unless asked.
- **Calendar and to-do.** Shows the user's Microsoft calendar by month or week, creates and edits events, and keeps the Microsoft To Do list with a separate pane for team tasks.
- **Voice.** Listens with a local Whisper model, so the user's voice never leaves the machine. The spoken voice is off until the user switches it on; when on, it speaks with a natural neural voice from Microsoft's online speech service (the words it speaks are sent to Microsoft) and starts after the first sentence rather than waiting for the full reply. An optional "Hey MakoBot" wake phrase.
- **Routines.** A spoken morning briefing on weekdays at 7:45, an end-of-day check at 5:30, and a Friday wrap-up. MakoBot suggests each once; nothing runs until accepted, a dismissed suggestion never returns, and a routine can only look, never act.
- **A second opinion.** Click a single button to bring in another AI that serves as a critic. You can pick from GPT, Gemini, Grok, DeepSeek or a Groq-hosted model using your own key. Alternatively, you can use ChatGPT by connecting to your personal ChatGPT Plus or Pro plan via Sign in with ChatGPT. The critic sees the recent conversation and MakoBot's answer, is told to lead with the most serious problem, has no tools, and cannot send or change anything. Only MakoBot acts, and only with approval. The user ticks a one-time consent before conversation context is shared.
- **Screens and pages.** Can look at a live web page or take a screenshot of the user's monitors on request, and can generate images and video through a gateway with the user's own key.
- **Shipping a site.** Can run build, commit, push, wait for the deploy, and verify the live page as one job that stops at the first failure.

## How it remembers

- One cross-project brain file plus a context file for every project the user adds, in the same plain-text format the earlier engine used.
- Every conversation is saved in full as an append-only transcript. Nothing is trimmed or summarized away.
- Claude Code sessions are saved as readable transcripts. Project folders are watched and each commit is recorded as it happens.
- A small browser extension captures the user's ChatGPT, Claude.ai and Gemini web conversations into memory as they chat.
- A few minutes after a chat goes quiet, a locked-down copy of MakoBot rereads it with memory tools only and saves at most two short notes.
- Roughly once a day it rereads its own notes for contradictions, repeated patterns and unanswered questions, and appends what it noticed.
- Search by words, or by meaning using a small embedding model that runs on the machine.
- A backup every night, and dated archives when a file gets large.

## The front door for Claude Code

- Every project folder the user adds gets MakoBot's memory tools in Claude Code automatically. It keeps the access keys in each project healthy so a session never silently loses its memory.
- Live Claude Code sessions are shown in the app as they start, both the user's own in VS Code and MakoBot's own in the background.
- The memory server runs on the local machine only, gated by a bearer token. Cursor and any other MCP client can search the memory, read the brain, and add a note.
- Every AI vendor's built-in memory is a per-tool silo. MakoBot keeps the full record on the user's disk and briefs every tool from the same place.

## How it protects the user

- Mailbox passwords are encrypted with Windows Data Protection. They are never written in the clear, never logged, and never sent to the screen.
- API keys, tokens and similar secrets are scrubbed from memory notes, from the copies it keeps of Claude Code transcripts, and from its activity log. The user's own chats with MakoBot are kept exactly as typed, in the conversations folder, so a secret pasted into a chat stays in that saved chat; the one exception is that names listed under "Names never to save" in Settings are replaced wherever MakoBot saves text. Before a second AI is asked for an opinion, keys and tokens are removed from the earlier conversation, and if the question or the answer itself contains one, MakoBot refuses to send it.
- The makobot.com site serves as the source for downloads. Before a specific update can execute, its fingerprint needs to align with the one listed in the signed check-in answer. Additionally, it requires a valid Authenticode signature that was issued to Mako Logics LLC.
- It will not fetch addresses inside the user's own network (routers, NAS, private ranges) even if a page or an email tries to steer it there.
- Every send, reply, forward and delete is protected at the code level. Trust modes can auto-approve reads, never those.
- Mako Logics controls the invitations, including the ability to disable them. Every time a new version gets approved, each copy is required to install the update. Each invited copy checks in with makobot.com every 15 minutes. If a copy loses contact with makobot.com, it continues running for up to 14 days. This ensures that brief network issues do not halt operations.

## Built to keep running

- Each day, the system runs through roughly eighteen different checks. These cover issues like an unreachable mailbox, unavailable memory, a failed update check, voice output problems, old backups, and other potential faults. The tool sticks to reporting what actually happened rather than just displaying a generic green status indicator.
- Vitals with numbers: low disk, an oversized memory file, a backup older than three days.
- A stall watchdog that names the exact tool call that froze the app.
- Every file it maintains (settings, routines, logs, memory indexes) detects corruption, sets the damaged copy aside, and rewrites itself fresh.
- A cost meter on every chat showing what it has cost on the user's Anthropic account.
- Rotating logs that detect their own churn.

## Who it is for

- People who direct AI rather than program it, and want one assistant that knows their whole working life.
- Anyone running Claude Code who is tired of re-explaining a project every session.
- Small business owners and consultants who want their mail watched and their calendar kept without handing either to a cloud service.

## Privacy in one paragraph

Files, mailbox passwords and voice recordings stay on the user's computer. Text the assistant reads or writes (chats, and any mail, calendar or memory it looks at to answer) goes to Anthropic under the user's own Anthropic API key, including a few background jobs MakoBot runs itself (a memory review after a chat, a daily look back over its notes that can be switched off, a daily self-check); Mako Logics never receives it. MakoBot reaches out to makobot.com on a 15-minute schedule. During these check-ins, it transmits its invitation key, a random installation ID, and the current build number while pulling down any necessary updates. The app also connects to the npm registry every few hours to fetch a newer signed Claude engine from Anthropic. This process ensures that new Claude models become available even if you have not updated MakoBot itself, and no user data is included in these requests. When the voice feature is active, it interfaces with Microsoft's speech service to generate audio. Finally, it contacts Hugging Face a single time to download the local models used for speech and search. Any extras like a second-opinion AI or image generation wait until the user asks for them, relying on the user's own keys or ChatGPT sign-in once secrets are scrubbed. The makobot.com website maintains its own database containing several types of records. This includes the details for every invitation, check-ins from invited copies, email addresses from users who requested notification when MakoBot returned, and support tickets. You can still log in to makobot.com using your Google or GitHub account to create a profile on the site. Please note that license keys were only distributed prior to MakoBot switching to an invitation-only model. When you view a page, the site logs that specific URL along with the referring page, your browser string, and your full IP address. All of this data is stored in its internal database without the use of any third-party analytics tools. See https://www.makobot.com/privacy.

## Distribution

- Website hosting: Vercel. DNS: Cloudflare.
- Availability: Access is limited to those who receive a direct invite. You will not find the app on the Microsoft Store or available for public download. If you are interested, send an email to support@makobot.com to request an invitation.
- Contact and support: https://www.makobot.com/contact, or support@makobot.com.
- Product line: MakoBot and PixelCopy ship under the MakoBytes brand of Mako Logics LLC.

## What it is not

- Not a cloud service. Not a browser extension on its own. Not a command-line tool.
- Not a replacement for Claude Code, Cursor or the user's other AI tools. It sits above them.
- Not for macOS or Linux. Windows only.

## Source of truth

If anything in this document conflicts with the live site, the live site is authoritative. Sitemap: https://www.makobot.com/sitemap.xml. Robots: https://www.makobot.com/robots.txt.
`;
}

/**
 * Practical answers the support chat needs that the marketing pages do not
 * carry: where things are, what to do when something is stuck. Every line
 * is a fact about the shipping build, checked 2026-09-06 (invitations,
 * check-ins and required updates re-checked 2026-12-10).
 */
export const SUPPORT_FACTS = `
## Getting it and installing it

- Getting the app: MakoBot operates on an invitation-only basis. You will not find it available for download at makobot.com, nor is it listed on the Microsoft Store. If you are interested in gaining access, send an email to support@makobot.com explaining how you plan to use the tool. Upon invitation, we provide a unique download link for each user. There is no public release date; do not promise one.
- When someone is invited, they receive two things: a unique key beginning with MKI- and a private download link. You type the key into the app just once during your very first launch. That single invitation authorizes up to three of the user's own computers. If you try to activate a fourth machine, the system will reject it unless our support team manually shifts the invitation over there. There is no cost to the key and it will not expire, though Mako Logics retains the ability to turn an invitation off.
- Requirements: Windows 10 or 11, 64-bit. An internet connection for Claude. An Anthropic API key with credit on its account, which the user creates at https://console.anthropic.com/settings/keys (credit is added under Billing there). Anthropic bills that account for what MakoBot uses. A Claude Pro or Max plan does not include API use, so it cannot stand in for a key. MakoBot does not sell, resell or include a key.
- Connecting the brain: paste the key on the welcome screen the first time MakoBot opens, or later in Settings, then Brain. MakoBot sends Anthropic a one-word test message with it before saving, and stores it encrypted with Windows data protection. Until a key is added the app opens and shows its screens but cannot answer.
- If you want the second opinion to run on your own ChatGPT Plus or Pro subscription rather than an OpenAI API key, you can use Sign in with ChatGPT. Find the option under Settings, Brain and click Continue with ChatGPT to activate it. Keep in mind that this setup does not swap out your Anthropic API key, which MakoBot still requires to generate its own answers.
- "It says it needs an API key" or "out of credit": the key is missing, was copied incompletely, or its Anthropic account has no credit. Check Billing at console.anthropic.com, then paste the key again in Settings, Brain.
- Updates: When Mako Logics approves a newer build, every invited copy is required to install it. Newer versions handle the download and installation process on their own, while older ones display an Install button. In the meantime, MakoBot will not answer chats and will not perform any background tasks. Before running, every update must be digitally signed by Mako Logics LLC and is verified against the fingerprint found in the signed check-in. You can find the current build number at the bottom of the app's Settings screen.
- Check-ins: Invited copies connect to makobot.com at startup and then again every 15 minutes. If the software fails to reach makobot.com for 14 days, it halts operation until a connection is re-established. Issues involving paused status, invalid keys, or usage on too many devices require human attention rather than chat support.
- Quitting: MakoBot keeps running in the background when its window is closed. To exit fully, right-click its icon in the Windows system tray (bottom right, near the clock) and choose Quit. It never shuts itself down.
- Uninstalling: Windows Settings, Apps, Installed apps, MakoBot, Uninstall. The memory folder is left in place on purpose so nothing is lost; the user can delete it by hand if they want it gone.

## Where things live on the computer

- Memory (the brain file, project context files, transcripts): the MakoBot\\Memory folder inside the user's Local AppData folder (paste %LOCALAPPDATA%\\MakoBot\\Memory into the File Explorer address bar).
- Nightly backups: the MakoBot\\Backups folder inside Local AppData (paste %LOCALAPPDATA%\\MakoBot\\Backups into File Explorer), unless the user chose another folder in Settings. They are plain files unless a backup passphrase is set.
- Settings and the app log: the MakoBot folder inside Roaming AppData (paste %APPDATA%\\MakoBot into File Explorer). The log file is makobot-shell.log. When something goes wrong, the last lines of that file usually say what.
- Mako Logics servers do not keep your chats, mail, or Memory. When you switch to a new computer, you simply transfer the Memory folder over.

## Email accounts

- Outlook and Microsoft 365 connect by signing in to Microsoft inside the app. Gmail, iCloud and Yahoo connect with the address and an app password (a special password those providers issue for third-party apps; a normal account password will not work for Gmail, iCloud or Yahoo). The app password is sealed with Windows Data Protection on that computer.
- Sending, replying, forwarding and deleting always wait for the user's approval in the chat. No setting turns that off.
- MakoBot reads the inbox only. It does not open Junk or Deleted Items on its own.

## Voice, phone and routines

- Voice needs a microphone. Speech recognition runs on the computer with a local Whisper model, downloaded once from Hugging Face on first use, so speech never leaves the machine. The voice that speaks back uses Microsoft's neural voices over the internet.
- There is no public phone app available for MakoBot. Build 424 removed the phone page that older versions could deliver over Tailscale.
- Routines are only ever suggested. Nothing runs until the user accepts it, and a routine can only look, never send or change anything.

## When something is wrong

- A bug, a crash, an update that will not install, a mailbox that stops syncing, a lost key, or anything about the user's own data: hand off to a person. The log file named above and the build number help a lot.
- Support email: support@makobot.com, or the contact page at https://www.makobot.com/contact. A person answers, usually the same day.

## Microsoft Store

- MakoBot has been taken off the Microsoft Store for now. A copy someone installed from the Store earlier keeps working and keeps its files in the same places as the direct download; it gets no new updates from the Store.
`;

/** The block the support chat reads. */
export function supportKnowledge(build: string = MAKOBOT_BUILD): string {
  return `${llmsFullText(build)}\n${SUPPORT_FACTS}`;
}
