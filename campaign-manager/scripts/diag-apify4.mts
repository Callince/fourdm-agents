// After the workspace-key fix: which Apify token does each brand's pipeline get, and does Apify accept it?
// Read-only. Run ONLY while the service is stopped. Never prints a token.
import { sys } from "@/server/db";
import { keyStatus } from "@/server/settings";
import { usableApify } from "@/server/apify";

const tenants = await sys<{ id: string; name: string; is_demo: boolean }>(`select id, name, is_demo from tenants order by created_at`);
for (const t of tenants) {
  console.log(`\n${t.name}${t.is_demo ? " [DEMO — never calls Apify, by design]" : ""}`);
  for (const k of await keyStatus(t.id)) console.log(`  ${k.kind}: ${k.configured ? `${k.source}${k.source === "workspace" ? ` (saved while on ${k.from})` : ""} ${k.hint}` : "NOT CONFIGURED"}`);
  const r = await usableApify(t.id, (m) => console.log(`  pre-flight: ${m}`));
  console.log(`  → pipelines ${r.token ? "WILL use Apify" : `will NOT use Apify: ${r.problem}`}`);
}
process.exit(0);
