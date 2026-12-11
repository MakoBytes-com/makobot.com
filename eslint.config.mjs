import { defineConfig, globalIgnores } from "eslint/config";
import nextVitals from "eslint-config-next/core-web-vitals";
import nextTs from "eslint-config-next/typescript";

const eslintConfig = defineConfig([
  ...nextVitals,
  ...nextTs,
  // Audit round 3l: every outgoing email goes through a durable send queue
  // (lib/send-queue.ts: the outbox, ticket alerts, reply retries). Only these
  // files may call sendMail; a direct send anywhere else fails lint, and so
  // CI. tests/mail-allowlist.test.mts checks the exact functions.
  {
    files: ["**/*.{ts,tsx,js,jsx,mjs,mts,cjs,cts}"],
    ignores: ["lib/mail.ts", "lib/outbox.ts", "lib/support.ts"],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          patterns: [
            {
              group: ["**/mail", "@/lib/mail", "**/mail.ts"],
              importNames: ["sendMail"],
              message: "Send email through a send queue (lib/outbox.ts insertNoticeTx / lib/send-queue.ts), never directly: a direct send is lost silently when it fails (audit round 3l).",
            },
          ],
        },
      ],
    },
  },
  // Override default ignores of eslint-config-next.
  globalIgnores([
    // Default ignores of eslint-config-next:
    ".next/**",
    "out/**",
    "build/**",
    "next-env.d.ts",
  ]),
]);

export default eslintConfig;
