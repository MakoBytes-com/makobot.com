"use client";

import { VERCEL_DASHBOARD_BASE } from "@/lib/vercel-team";

// Kept current by hand (ChatGPT round 2, L8: it still pointed at Neon and
// GitHub Releases). This page ships in the public JavaScript like every
// client page, so it names services and dashboards only, never a key, an
// id or anything about a person.
const services: Array<{ name: string; url: string; description: string; category: string }> = [
  {
    name: "Vercel",
    url: `${VERCEL_DASHBOARD_BASE}/makobot-com`,
    description:
      "Hosting. makobot.com runs here (pages, API routes, the 10-minute support-alerts and support-deliveries crons). A push does NOT publish: each new master commit asks for a release, and it goes live only after a Face ID approval on an approver's phone.",
    category: "Hosting",
  },
  {
    name: "GitHub",
    url: "https://github.com/MakoBytes-com/makobot.com",
    description:
      "Source code, under the MakoBytes-com org. master is locked; the Release request workflow puts each commit on the approvers' phones. Database backups run nightly from the private makobot.com-backups repo.",
    category: "Code",
  },
  {
    name: "Supabase",
    url: "https://supabase.com/dashboard",
    description:
      "PostgreSQL database: schema \"makobot\" in the shared Mako Logics project, used through the transaction pooler. Holds accounts, sign-in methods, invitations and check-ins, support tickets, settings and analytics. Schema changes are the files in db/migrations, applied by hand.",
    category: "Database",
  },
  {
    name: "Cloudflare R2 (invitation downloads)",
    url: "https://dash.cloudflare.com",
    description:
      "The signed invitation installers live in a private R2 bucket. Nothing in it is public: an invited person gets a download link signed for ten minutes. Builds are approved for invitations in Admin > Invitations.",
    category: "Distribution",
  },
  {
    name: "Cloudflare (DNS, email, Turnstile)",
    url: "https://dash.cloudflare.com",
    description:
      "DNS for makobot.com (points to Vercel), the Email Service that sends support replies and owner alerts through the Mako mail gate, and the Turnstile human check on the contact and help forms.",
    category: "Network",
  },
  {
    name: "Google Cloud Console (OAuth)",
    url: "https://console.cloud.google.com/apis/credentials",
    description: "Google sign-in credentials used by Auth.js on /get-key. GitHub sign-in uses a GitHub OAuth app, managed on GitHub.",
    category: "Auth",
  },
  {
    name: "Microsoft Entra (sign-in app)",
    url: "https://entra.microsoft.com/#view/Microsoft_AAD_RegisteredApps/ApplicationsListBlade",
    description:
      "The \"makobot.com sign-in\" app registration behind Sign in with Microsoft: open to every Microsoft account (work, school or personal) for customers; only the owner's Mako Logics account (ADMIN_MICROSOFT_OID) gets into the admin area. Its client secret expires in December 2028; renew it there and replace AUTH_MICROSOFT_ENTRA_ID_SECRET in Vercel.",
    category: "Auth",
  },
  {
    name: "Anthropic Console",
    url: "https://console.anthropic.com",
    description: "The site's own API key for the Help chat. If the chat stops answering, Admin is emailed; billing is the usual cause.",
    category: "AI",
  },
  {
    name: "Azure Portal (Code Signing)",
    url: "https://portal.azure.com/#view/Microsoft_Azure_TrustedSigning",
    description:
      "Azure Trusted Signing for the MakoBot desktop app. Every build's app and installer are signed by Mako Logics LLC; a fresh short-lived certificate is issued per signing, so the intermediate CA name changes from build to build.",
    category: "Security",
  },
  {
    name: "Google Search Console",
    url: "https://search.google.com/search-console",
    description: "Search performance and indexing for makobot.com, and the sitemap.",
    category: "SEO",
  },
];

export default function AdminServicesPage() {
  return (
    <div>
      <h1 className="text-2xl font-bold text-[#333333] mb-2">Services & Vendors</h1>
      <p className="text-[#5e5e5e] mb-8">All third-party services used by makobot.com with direct links to their dashboards.</p>

      <div className="space-y-4">
        {services.map((s) => (
          <a
            key={s.name}
            href={s.url}
            target="_blank"
            rel="noopener noreferrer"
            className="block bg-[#f8f9fb] rounded-xl p-5 border border-[#dbdbdb] hover:border-[#0061aa]/50 transition-colors group"
          >
            <div className="flex items-start justify-between gap-4">
              <div className="flex-1">
                <div className="flex items-center gap-3 mb-2">
                  <h3 className="text-base font-semibold text-[#333333] group-hover:text-[#0061aa] transition-colors">
                    {s.name}
                  </h3>
                  <span className="px-2.5 py-0.5 rounded-full text-xs font-semibold bg-[#0061aa]/10 text-[#0061aa]">
                    {s.category}
                  </span>
                </div>
                <p className="text-sm text-[#5e5e5e] leading-relaxed">
                  {s.description}
                </p>
                <p className="text-xs text-[#666666] mt-2 group-hover:text-[#0061aa] transition-colors">{s.url}</p>
              </div>
              <svg className="w-5 h-5 text-[#666666] group-hover:text-[#0061aa] transition-colors shrink-0 mt-1" fill="none" stroke="currentColor" strokeWidth={2} viewBox="0 0 24 24">
                <path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6" />
                <polyline points="15 3 21 3 21 9" />
                <line x1="10" y1="14" x2="21" y2="3" />
              </svg>
            </div>
          </a>
        ))}
      </div>
    </div>
  );
}
