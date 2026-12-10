// Switch one invitation on or off from the command line (same as the
// buttons on /admin/invites):
//   npx tsx --env-file=.env.local --conditions=react-server scripts/set-invite-status.mts <id> off "Reason shown to them"
//   npx tsx --env-file=.env.local --conditions=react-server scripts/set-invite-status.mts <id> active
import { setInviteStatus } from "../lib/invites";
import { getDb } from "../lib/db";
const [id, st, ...why] = process.argv.slice(2);
await setInviteStatus(Number(id), st as "active" | "off", why.join(" ") || null);
console.log("invite", id, st);
await getDb().end();
