// Diagnostic: lists the invitation builds in private storage (as /admin/invites
// sees them) and proves the newest one's ten-minute download link works.
//   npx tsx --conditions=react-server scripts/check-invite-storage.mts
// Needs R2_* from .env.local.
import { listUploadedBuilds, presignGet } from "../lib/r2";

const builds = await listUploadedBuilds();
console.log(`builds in storage: ${builds.map((b) => b.build).join(", ") || "none"}`);
if (builds[0]) {
  const url = presignGet(builds[0].objectKey, 60, "MakoBot-Setup.exe");
  const r = await fetch(url, { method: "GET", headers: { Range: "bytes=0-1" } });
  console.log(`newest build ${builds[0].build}: signed link answers ${r.status}, size ${builds[0].size} bytes`);
  const unsigned = await fetch(url.split("?")[0], { method: "GET", headers: { Range: "bytes=0-1" } });
  console.log(`same file without a signed link answers ${unsigned.status} (must not be 2xx)`);
}
process.exit(0);
