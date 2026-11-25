// Run the app's own key checks against every SAVED key. Run only while the service is stopped
// (PGlite is single-process). Prints the check's message only — never a key.
import { sys } from "@/server/db";
import { cleanKey } from "@/server/llm";
import { testKey, type KeyKind } from "@/server/settings";

// cleanKey self-test on synthetic values (no real key involved)
const T: [KeyKind, string, number][] = [
  ["openrouter", "sk-or-v1-" + "a1".repeat(32) + " -", 73],
  ["apify", ' "apify_api_' + "Ab3".repeat(12) + '",', 46],
  ["apify", "https://api.apify.com/v2/acts?token=apify_api_" + "Ab3".repeat(12), 46],
  ["anthropic", "Bearer sk-ant-api03-" + "x".repeat(40) + "\n", 53],
  ["windsor", "  abcdef0123456789abcdef0123456789abcd \n", 36],
  ["windsor", "https://connectors.windsor.ai/all?api_key=abcdef0123&fields=x", 10],
];
for (const [k, v, want] of T) console.log("cleanKey", k, cleanKey(k, v).length === want ? "ok" : `WRONG (${cleanKey(k, v).length}, wanted ${want})`);

const rows = await sys<{ tenant_id: string; name: string }>(`select distinct c.tenant_id, t.name from credentials c join tenants t on t.id = c.tenant_id`);
for (const r of rows) {
  for (const kind of ["openrouter", "anthropic", "windsor", "apify"] as KeyKind[]) {
    const t = await testKey(r.tenant_id, kind);
    console.log(`\n[${r.name}] ${kind}: ${t.ok ? "OK" : "FAILED"} — ${t.message}`);
  }
}
process.exit(0);
