This is a [Next.js](https://nextjs.org) project bootstrapped with [`create-next-app`](https://nextjs.org/docs/app/api-reference/cli/create-next-app).

## Getting Started

First, run the development server:

```bash
npm run dev
# or
yarn dev
# or
pnpm dev
# or
bun dev
```

Open [http://localhost:3000](http://localhost:3000) with your browser to see the result.

You can start editing the page by modifying `app/page.tsx`. The page auto-updates as you edit the file.

This project uses [`next/font`](https://nextjs.org/docs/app/building-your-application/optimizing/fonts) to automatically optimize and load [Geist](https://vercel.com/font), a new font family for Vercel.

## Environment variables

Set these in Vercel (Production). Anything marked **Sensitive** there comes
back as an empty string from `vercel env pull`, so a local `.env.local` will
show e.g. `DATABASE_URL=""` — that is expected, not corruption.

| Variable | What it does |
| --- | --- |
| `DATABASE_URL` | Supabase Postgres connection string (pooled). |
| `AUTH_SECRET` | NextAuth session encryption key. |
| `NEXTAUTH_URL` / `AUTH_TRUST_HOST` | Canonical site URL for OAuth callbacks. |
| `GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET` | Google sign-in. |
| `GITHUB_CLIENT_ID` / `GITHUB_CLIENT_SECRET` | GitHub sign-in. |
| `AUTH_MICROSOFT_ENTRA_ID_ID` / `_SECRET` / `_ISSUER` | Sign in with Microsoft (Entra app "makobot.com sign-in"; issuer names the Mako Logics tenant). |
| `ADMIN_MICROSOFT_OID` | **The one admin** — see below. |
| `LICENSE_KEY_SECRET` | Signs issued license keys. |
| `SETUP_KEY` | Guards `POST /api/admin/setup` (table creation). |
| `CURRENT_BUILD` / `DOWNLOAD_URL` | Displayed build number and installer link. |

### The admin: one account, one way in

Since 2026-12-11 the admin area opens for exactly one account: the site
owner's Mako Logics Microsoft account, recognised by its Entra object id in
`ADMIN_MICROSOFT_OID`. The check (`lib/microsoft-signin.ts`) reads the
validated Microsoft ID token at sign-in: our tenant, a member (not a guest),
that object id. Google, GitHub, email addresses and the `users.is_admin`
column can never make anyone an admin; `is_admin` is only a mirror that the
admin's sign-in sets on its own account and clears on every other.

Admin rights last **12 hours** after that Microsoft sign-in
(`ADMIN_SESSION_SECONDS`); after that the person stays signed in as an
ordinary user and the admin area offers "Sign in with Microsoft" again.

Customers can sign in with Google, GitHub or any Microsoft account (the Entra
app is `AzureADandPersonalMicrosoftAccount`).

If the admin ever changes account, set `ADMIN_MICROSOFT_OID` to the new
object id and redeploy; existing admin sessions lose admin on their next
request. With it unset, nobody is an admin.

## Learn More

To learn more about Next.js, take a look at the following resources:

- [Next.js Documentation](https://nextjs.org/docs) - learn about Next.js features and API.
- [Learn Next.js](https://nextjs.org/learn) - an interactive Next.js tutorial.

You can check out [the Next.js GitHub repository](https://github.com/vercel/next.js) - your feedback and contributions are welcome!

## Deploy on Vercel

The easiest way to deploy your Next.js app is to use the [Vercel Platform](https://vercel.com/new?utm_medium=default-template&filter=next.js&utm_source=create-next-app&utm_campaign=create-next-app-readme) from the creators of Next.js.

Check out our [Next.js deployment documentation](https://nextjs.org/docs/app/building-your-application/deploying) for more details.
