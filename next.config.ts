import type { NextConfig } from "next";

// Content Security Policy — enforced. Originally shipped Report-Only on
// 2026-05-01 (commit 873f006); flipped to enforcing on 2026-05-01 (this
// commit) after a headless-browser audit across 15 public pages found zero
// violations. To roll back if something breaks in production, change the
// header key below from "Content-Security-Policy" back to
// "Content-Security-Policy-Report-Only" — the policy value itself is stable.
//
// 2026-12-10 audit: 'unsafe-eval' is gone from production (a production Next
// build never evals; `next dev` does, so development keeps it), and so are the
// Vercel Analytics / Speed Insights hosts and raw.githubusercontent.com, none
// of which the site uses. 'unsafe-inline' stays until scripts move to nonces.
const isDev = process.env.NODE_ENV !== "production";
// vercel.live is the Vercel toolbar / preview comments: previews and local
// builds only, never the production site (audit round 2, L4).
const vercelLive = process.env.VERCEL_ENV === "production" ? "" : " https://vercel.live";
const csp = [
  "default-src 'self'",
  // challenges.cloudflare.com is Turnstile (script, iframe, verification
  // calls); omit it and the captcha on the contact and help forms silently never renders.
  `script-src 'self' 'unsafe-inline'${isDev ? " 'unsafe-eval'" : ""} https://accounts.google.com${vercelLive} https://challenges.cloudflare.com`,
  "style-src 'self' 'unsafe-inline'",
  // Google / GitHub profile pictures in Admin > Users.
  "img-src 'self' data: blob: https://lh3.googleusercontent.com https://avatars.githubusercontent.com",
  "font-src 'self' data:",
  `connect-src 'self' https://accounts.google.com${vercelLive} https://challenges.cloudflare.com`,
  "media-src 'self'",
  "frame-src 'self' https://accounts.google.com https://challenges.cloudflare.com",
  // The sign-in providers' pages, should a sign-in ever post a form to them.
  "form-action 'self' https://accounts.google.com https://login.microsoftonline.com",
  "object-src 'none'",
  "base-uri 'self'",
  "frame-ancestors 'none'",
  "upgrade-insecure-requests",
].join("; ");

const securityHeaders = [
  { key: "Strict-Transport-Security", value: "max-age=63072000; includeSubDomains; preload" },
  { key: "X-Content-Type-Options", value: "nosniff" },
  // DENY, to agree with frame-ancestors 'none' above (audit round 2, L4).
  { key: "X-Frame-Options", value: "DENY" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  { key: "Permissions-Policy", value: "accelerometer=(), camera=(), geolocation=(), gyroscope=(), magnetometer=(), microphone=(), payment=(), usb=()" },
  { key: "Content-Security-Policy", value: csp },
];

const immutableCache = [
  { key: "Cache-Control", value: "public, max-age=31536000, immutable" },
];

const nextConfig: NextConfig = {
  poweredByHeader: false,
  // When this deployment was built: the sitemap's lastmod and the JSON-LD
  // dateModified use it, instead of a hand-kept date that went stale.
  env: {
    SITE_BUILT_AT: new Date().toISOString(),
  },
  // No next/image anywhere on the site, and no remote image may be proxied:
  // remotePatterns used to let anyone resize raw.githubusercontent.com
  // pictures through /_next/image on our Vercel bill (audit 2026-12-10).
  images: {
    formats: ["image/avif", "image/webp"],
    remotePatterns: [],
  },
  // The Skills Exchange was removed on 2026-08-24. Its URLs were in the sitemap
  // for months, so they are indexed and linked from elsewhere; the embed badge
  // was designed to be pasted onto third-party sites. Letting all of that hard
  // 404 throws away the link equity and dead-ends real visitors, so every old
  // path answers with a permanent redirect home instead.
  //
  // The bare domain redirects to www here rather than in Vercel's domain
  // settings: a domain-level redirect is answered before this config runs, so
  // it went out with Vercel's short default HSTS (no includeSubDomains, no
  // preload). Done here, headers() below applies to the 308 as well. The query
  // string passes through untouched, which the Google OAuth callback on
  // makobot.com/api/auth/callback/google relies on.
  async redirects() {
    return [
      {
        source: "/:path*",
        has: [{ type: "host", value: "makobot.com" }],
        destination: "https://www.makobot.com/:path*",
        permanent: true,
      },
      { source: "/exchange", destination: "/", permanent: true },
      { source: "/exchange/:path*", destination: "/", permanent: true },
    ];
  },
  async headers() {
    return [
      { source: "/:path*", headers: securityHeaders },
      { source: "/videos/:path*", headers: immutableCache },
      { source: "/images/:path*", headers: immutableCache },
    ];
  },
};

export default nextConfig;
