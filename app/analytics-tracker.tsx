"use client";

import { useEffect } from "react";
import { usePathname } from "next/navigation";

// An invitation page's address carries its private link code
// (/invite/<code>, lib/invites.ts). It is counted as one page and the code never
// leaves the browser; /api/analytics redacts it again as well.
function privatePath(pathname: string): string {
  return pathname.startsWith("/invite/") ? "/invite/[private]" : pathname;
}

export function AnalyticsTracker() {
  const pathname = usePathname();

  useEffect(() => {
    fetch("/api/analytics", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        path: privatePath(pathname),
        referrer: document.referrer || null,
      }),
    }).catch(() => {});
  }, [pathname]);

  return null;
}
