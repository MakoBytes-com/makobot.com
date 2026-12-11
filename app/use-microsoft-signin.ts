"use client";

import { useEffect, useState } from "react";
import { getProviders } from "next-auth/react";

/** Auth.js's id for Sign in with Microsoft (lib/microsoft-signin.ts). */
export const MICROSOFT_PROVIDER_ID = "microsoft-entra-id";

/** Our provider name to the one Auth.js's signIn() takes. */
export function authJsProviderId(p: "google" | "github" | "microsoft"): string {
  return p === "microsoft" ? MICROSOFT_PROVIDER_ID : p;
}

/**
 * Whether this deployment offers Sign in with Microsoft (it is only set up
 * where its Entra app settings exist, audit round 2c). Asked once from
 * /api/auth/providers; false until known.
 */
export function useMicrosoftSignIn(): boolean {
  const [on, setOn] = useState(false);
  useEffect(() => {
    let live = true;
    getProviders()
      .then((p) => {
        if (live) setOn(Boolean(p && MICROSOFT_PROVIDER_ID in p));
      })
      .catch(() => {});
    return () => {
      live = false;
    };
  }, []);
  return on;
}
