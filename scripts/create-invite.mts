// Creates a MakoBot invitation from the command line (same as the Invite
// someone form on /admin/invites) and prints its key and link ONCE as JSON.
//
//   npx tsx --conditions=react-server scripts/create-invite.mts "Name" [email] [note]
//
// Needs DATABASE_URL (from .env.local). Only fingerprints of the key and link
// are stored, so save what this prints.
import { createInvite } from "../lib/invites";

const [name, email, note] = process.argv.slice(2);
if (!name) {
  console.error('usage: scripts/create-invite.mts "Name" [email] [note]');
  process.exit(2);
}
const made = await createInvite({ name, email: email || null, note: note || null, by: "command line" });
console.log(JSON.stringify({ id: made.id, key: made.key, link: `https://www.makobot.com/invite/${made.token}` }));
process.exit(0);
