// Read-only live check: do Facebook Page / Instagram ids come back with names? No database, nothing stored.
//   node --conditions=react-server --import tsx scripts/names-live.mts
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { isNameless, windsorAccounts } from "@/server/connect/windsor";

const key = String(JSON.parse(fs.readFileSync(path.join(os.homedir(), ".config/fourdm/connectors.json"), "utf8")).windsor_api_key ?? "").trim();
for (const c of ["facebook_organic", "instagram"]) {
  const t0 = Date.now();
  const l = await windsorAccounts(key, c);
  console.log(`\n${c}: ${l.accounts.length} accounts, ${l.accounts.filter(isNameless).length} still without a name, ${((Date.now() - t0) / 1000).toFixed(1)}s`);
  for (const a of l.accounts) console.log("  ", a.id, "→", isNameless(a) ? "(no name available)" : a.name);
}
process.exit(0);
