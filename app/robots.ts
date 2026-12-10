import type { MetadataRoute } from "next";

export default function robots(): MetadataRoute.Robots {
  return {
    rules: [
      {
        userAgent: "*",
        allow: "/",
        disallow: ["/admin/", "/api/", "/invite/"],
      },
      // AI crawlers — explicitly allow public marketing surfaces, block /admin and /api.
      { userAgent: "GPTBot", allow: "/", disallow: ["/admin/", "/api/", "/invite/"] },
      { userAgent: "OAI-SearchBot", allow: "/", disallow: ["/admin/", "/api/", "/invite/"] },
      { userAgent: "ChatGPT-User", allow: "/", disallow: ["/admin/", "/api/", "/invite/"] },
      { userAgent: "ClaudeBot", allow: "/", disallow: ["/admin/", "/api/", "/invite/"] },
      { userAgent: "anthropic-ai", allow: "/", disallow: ["/admin/", "/api/", "/invite/"] },
      { userAgent: "PerplexityBot", allow: "/", disallow: ["/admin/", "/api/", "/invite/"] },
      { userAgent: "Google-Extended", allow: "/", disallow: ["/admin/", "/api/", "/invite/"] },
      { userAgent: "CCBot", allow: "/", disallow: ["/admin/", "/api/", "/invite/"] },
      { userAgent: "FacebookBot", allow: "/", disallow: ["/admin/", "/api/", "/invite/"] },
      { userAgent: "Bytespider", disallow: "/" },
    ],
    sitemap: "https://www.makobot.com/sitemap.xml",
  };
}
