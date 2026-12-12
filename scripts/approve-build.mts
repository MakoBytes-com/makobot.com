// Approve one uploaded invitation build from the command line, taking its
// checksum and size from the manifest in storage (the same check the admin
// page's Approve button does). Needs .env.local loaded:
//   npx tsx --env-file=.env.local --conditions=react-server scripts/approve-build.mts 460
import { listUploadedBuilds } from "../lib/r2";
import { approveBuild } from "../lib/invites";
import { getDb } from "../lib/db";
import { expireSupersededVersionsSafely } from "../lib/version-expiry";

const n = Number(process.argv[2]);
const b = (await listUploadedBuilds()).find((x) => x.build === n);
if (!b) {
  console.error(`Build ${n} is not in invitation storage.`);
  process.exit(1);
}
await approveBuild({ build: b.build, objectKey: b.objectKey, sha256: b.sha256, size: b.size, by: "command line" });
console.log(`Approved build ${b.build} (${(b.size / 1048576).toFixed(1)} MB, sha256 ${b.sha256.slice(0, 12)}…)`);
// A new release: old builds on the Versions page with two newer releases
// expire (lib/version-expiry.ts). Its alert email is sent by the cron.
const expired = await expireSupersededVersionsSafely(`public build ${b.build} was approved (command line)`);
if (expired.blocked.length) console.log(`Expired on the Versions page: build ${expired.blocked.join(", ")}`);
if (expired.withdrawn.length) console.log(`Withdrawn on the Invitations page: build ${expired.withdrawn.join(", ")}`);
await getDb().end();
