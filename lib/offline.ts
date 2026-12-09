/**
 * MakoBot is not a public download. Since 2026-12-09 it is BY INVITATION ONLY
 * (owner decision): people email support@makobot.com, and each invited person
 * gets their own download link and key. Before that (2026-11-01 to 12-09) it
 * was "offline" with a get-notified waitlist; the people who joined that list
 * are still in Admin > Waitlist.
 *
 * While this is true: the Microsoft Store listing is pulled, /api/download
 * refuses regardless of the admin switch, the public GitHub release is a draft,
 * and every download button on the site asks for an invitation by email.
 */
export const MAKOBOT_OFFLINE = true;

export const INVITE_EMAIL = "support@makobot.com";

export const INVITE_MAILTO = `mailto:${INVITE_EMAIL}?subject=${encodeURIComponent("MakoBot invitation request")}`;

export const OFFLINE_BADGE = "By invitation only.";

export const OFFLINE_HEADING = "MakoBot is by invitation only";

export const OFFLINE_BODY =
  "MakoBot is being shared with a small group at a time. To request access, email support@makobot.com and describe how you intend to use it. We will send your personal download link in response.";

export const OFFLINE_MESSAGE =
  "MakoBot is invite-only. Reach out to support@makobot.com and we will send you a personal download link.";
