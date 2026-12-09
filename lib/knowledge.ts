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

> MakoBot is a free Windows desktop application from Mako Logics LLC. It runs a Claude-powered assistant on the user's own machine. It scans messages in Outlook, Gmail, iCloud and Yahoo to separate real mail from fakes by checking the sender's authentication records. The tool also manages the user's Microsoft calendar and to-do list. Audio stays on the device because it uses a local speech model for listening, and the system replies in a natural voice. It remembers everything: one brain file across all of the user's work, a context file per project, every conversation saved in full, Claude Code sessions saved as transcripts, commits recorded as they happen, and ChatGPT, Claude.ai and Gemini chats captured by a browser extension. Memory is searchable by words or by meaning, entirely on the machine, backed up nightly, and can be synced encrypted across the user's own computers. It is the front door for Claude Code: every project the user adds gets its memory tools automatically, and any MCP client can use them. Every send, reply, forward and delete waits for the user's approval, and no setting can turn that off. Mailbox passwords are sealed with Windows data protection, secrets are scrubbed before anything is written, and updates run only when signed by Mako Logics LLC. The app never shuts itself down and runs a daily self-check that reports facts. Its brain is Claude, on the user's own Anthropic API key, which Anthropic bills for what it uses. There is no subscription. ${versionLine}

${AVAILABILITY_LINE}

## Key URLs

- Home: https://makobot.com
- How it compares: https://makobot.com/compare
- Get notified when it is back: https://makobot.com/get-key
- Contact and support: https://makobot.com/contact
- Privacy: https://makobot.com/privacy
- Terms: https://makobot.com/terms

## Detail

- Long-form description and reference: https://makobot.com/llms-full.txt
- Sitemap: https://makobot.com/sitemap.xml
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
- A backup every night, dated archives when a file gets large, and an optional encrypted sync of the memory tree across the user's own computers through a folder they already sync. Sync can only add, so a new machine can never wipe an established memory.

## The front door for Claude Code

- Every project folder the user adds gets MakoBot's memory tools in Claude Code automatically. It keeps the access keys in each project healthy so a session never silently loses its memory.
- Live Claude Code sessions are shown in the app as they start, both the user's own in VS Code and MakoBot's own in the background.
- The memory server runs on the local machine only, gated by a bearer token. Cursor and any other MCP client can search the memory, read the brain, and add a note.
- Every AI vendor's built-in memory is a per-tool silo. MakoBot keeps the full record on the user's disk and briefs every tool from the same place.

## How it protects the user

- Mailbox passwords are encrypted with Windows Data Protection. They are never written in the clear, never logged, and never sent to the screen.
- API keys, tokens, connection strings and similar secrets are scrubbed before anything is written to memory, saved to a transcript, or shown to a second AI.
- Updates are downloaded, then checked for a valid Authenticode signature issued to Mako Logics LLC, then run. An unsigned file or one signed by anyone else is refused.
- It will not fetch addresses inside the user's own network (routers, NAS, private ranges) even if a page or an email tries to steer it there.
- Every send, reply, forward and delete is protected at the code level. Trust modes can auto-approve reads, never those.
- A remote off switch lets Mako Logics pause unattended work on a specific build if it ever misbehaves. It fails open, so a network outage never stops the app.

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

Files, mailbox passwords and voice recordings stay on the user's computer. Text the assistant reads or writes (chats, and any mail, calendar or memory it looks at to answer) goes to Anthropic under the user's own Anthropic API key, including a few background jobs MakoBot runs itself (a memory review after a chat, a daily look back over its notes that can be switched off, a daily self-check); Mako Logics never receives it. The app contacts makobot.com to activate a license key and to check service status, GitHub to look for signed updates (direct download only), the npm registry every few hours to download a newer signed Claude engine from Anthropic so new Claude models arrive without a MakoBot update (direct download only, nothing about the user is sent), Microsoft's speech service to produce its voice when the voice is switched on, and Hugging Face once to download the local speech and search models. Any extras like a second-opinion AI or image generation wait until the user asks for them, relying on the user's own keys or ChatGPT sign-in once secrets are scrubbed. The website keeps the email address of anyone who asks to be told when MakoBot is back, the accounts and license keys issued before it went offline, and basic page-view counts, all in its own database. See https://makobot.com/privacy.

## Distribution

- Website hosting: Vercel. DNS: Cloudflare.
- Availability: Access is limited to those who receive a direct invite. You will not find the app on the Microsoft Store or available for public download. If you are interested, send an email to support@makobot.com to request an invitation.
- Contact and support: https://makobot.com/contact, or support@makobot.com.
- Product line: MakoBot and PixelCopy ship under the MakoBytes brand of Mako Logics LLC.

## What it is not

- Not a cloud service. Not a browser extension on its own. Not a command-line tool.
- Not a replacement for Claude Code, Cursor or the user's other AI tools. It sits above them.
- Not for macOS or Linux. Windows only.

## Source of truth

If anything in this document conflicts with the live site, the live site is authoritative. Sitemap: https://makobot.com/sitemap.xml. Robots: https://makobot.com/robots.txt.
`;
}

/**
 * Practical answers the support chat needs that the marketing pages do not
 * carry: where things are, what to do when something is stuck. Every line
 * is a fact about the shipping build, checked 2026-09-06.
 */
export const SUPPORT_FACTS = `
## Getting it and installing it

- Getting the app: MakoBot operates on an invitation-only basis. You will not find it available for download at makobot.com, nor is it listed on the Microsoft Store. If you are interested in gaining access, send an email to support@makobot.com explaining how you plan to use the tool. Upon invitation, we provide a unique download link for each user. There is no public release date; do not promise one.
- The license key is free and does not expire. It is entered once, inside the app, when it first asks. The same key works on more than one of the user's own computers.
- Requirements: Windows 10 or 11, 64-bit. An internet connection for Claude. An Anthropic API key with credit on its account, which the user creates at https://console.anthropic.com/settings/keys (credit is added under Billing there). Anthropic bills that account for what MakoBot uses. A Claude Pro or Max plan does not include API use, so it cannot stand in for a key. MakoBot does not sell, resell or include a key.
- Connecting the brain: paste the key on the welcome screen the first time MakoBot opens, or later in Settings, then Brain. MakoBot sends Anthropic a one-word test message with it before saving, and stores it encrypted with Windows data protection. Until a key is added the app opens and shows its screens but cannot answer.
- If you want the second opinion to run on your own ChatGPT Plus or Pro subscription rather than an OpenAI API key, you can use Sign in with ChatGPT. Find the option under Settings, Brain and click Continue with ChatGPT to activate it. Keep in mind that this setup does not swap out your Anthropic API key, which MakoBot still requires to generate its own answers.
- "It says it needs an API key" or "out of credit": the key is missing, was copied incompletely, or its Anthropic account has no credit. Check Billing at console.anthropic.com, then paste the key again in Settings, Brain.
- Updates: no public updates are being published right now, so a copy that is already installed stays on the build it has. When updates resume, the app downloads each one, checks its digital signature (it must be signed by Mako Logics LLC), and only then runs it. The build number is shown at the bottom of the app's Settings.
- Quitting: MakoBot keeps running in the background when its window is closed. To exit fully, right-click its icon in the Windows system tray (bottom right, near the clock) and choose Quit. It never shuts itself down.
- Uninstalling: Windows Settings, Apps, Installed apps, MakoBot, Uninstall. The memory folder is left in place on purpose so nothing is lost; the user can delete it by hand if they want it gone.

## Where things live on the computer

- Memory (the brain file, project context files, transcripts): the MakoBot\\Memory folder inside the user's Local AppData folder (paste %LOCALAPPDATA%\\MakoBot\\Memory into the File Explorer address bar).
- Nightly backups: the MakoBot\\Backups folder inside Local AppData (paste %LOCALAPPDATA%\\MakoBot\\Backups into File Explorer), unless the user chose another folder in Settings. They are plain files unless a backup passphrase is set.
- Settings and the app log: the MakoBot folder inside Roaming AppData (paste %APPDATA%\\MakoBot into File Explorer). The log file is makobot-shell.log. When something goes wrong, the last lines of that file usually say what.
- Nothing is stored on a Mako Logics server. If the user moves to a new computer they copy the Memory folder, or turn on sync between the two machines.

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
- Support email: support@makobot.com, or the contact page at https://makobot.com/contact. A person answers, usually the same day.

## Microsoft Store

- MakoBot has been taken off the Microsoft Store for now. A copy someone installed from the Store earlier keeps working and keeps its files in the same places as the direct download; it gets no new updates from the Store.
`;

/** The block the support chat reads. */
export function supportKnowledge(build: string = MAKOBOT_BUILD): string {
  return `${llmsFullText(build)}\n${SUPPORT_FACTS}`;
}
