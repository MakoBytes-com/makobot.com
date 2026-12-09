import type { Metadata } from "next";

// By invitation only since 2026-12-09 (lib/offline.ts): this page asks for an
// invitation by email instead of promising a key and a download.
const DESCRIPTION = "Mako Logics offers MakoBot, an invitation-only Windows AI assistant. Email support@makobot.com to request a copy.";

export const metadata: Metadata = {
  title: "MakoBot is by invitation only",
  description: DESCRIPTION,
  alternates: { canonical: "https://www.makobot.com/get-key" },
  openGraph: {
    title: "MakoBot is by invitation only",
    description: DESCRIPTION,
    url: "https://www.makobot.com/get-key",
  },
  twitter: {
    card: "summary_large_image",
    title: "MakoBot is by invitation only",
    description: DESCRIPTION,
  },
};

export default function GetKeyLayout({ children }: { children: React.ReactNode }) {
  return children;
}
