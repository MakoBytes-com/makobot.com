// Approve one uploaded invitation build from the command line, taking its
// checksum and size from the manifest in storage (the same check the admin
// page's Approve button does). Needs .env.local loaded:
//   npx tsx --env-file=.env.local --conditions=react-server scripts/approve-build.mts 460
import { listUploadedBuilds } from "../lib/r2";
import { approveBuild } from "../lib/invites";
import { getDb } from "../lib/db";

const n = Number(process.argv[2]);
const b = (await listUploadedBuilds()).find((x) => x.build === n);
if (!b) {
  console.error(`Build ${n} is not in invitation storage.`);
  process.exit(1);
}
await approveBuild({ build: b.build, objectKey: b.objectKey, sha256: b.sha256, size: b.size, by: "command line" });
console.log(`Approved build ${b.build} (${(b.size / 1048576).toFixed(1)} MB, sha256 ${b.sha256.slice(0, 12)}…)`);
await getDb().end();
