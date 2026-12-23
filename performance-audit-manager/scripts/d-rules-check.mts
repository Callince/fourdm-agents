// Dev aid (slice D): re-read every shipped rule's source page with a plain request and report which `confirm` phrases
// are missing. No database, nothing paid. Run it before bumping SHIPPED_AS_OF in src/server/algo/rules.ts:
//   PAM_DATA_DIR=$(mktemp -d) PAM_LLM=off node --conditions=react-server --import tsx scripts/d-rules-check.mts
import { RULES } from "@/server/algo/rules";
import { checkSource, pageText } from "@/server/algo";

const byUrl = new Map<string, typeof RULES>();
for (const r of RULES) byUrl.set(r.source_url, [...(byUrl.get(r.source_url) ?? []), r]);
let bad = 0;
for (const [url, rules] of byUrl) {
  const page = await checkSource(url, []);
  for (const r of rules) {
    const missing = page.text ? r.confirm.filter((p) => !page.text!.includes(pageText(p))) : r.confirm;
    const ok = page.status === "confirmed" && !missing.length;
    if (!ok) bad++;
    console.log(`${ok ? "ok  " : "FAIL"} ${r.rule_key.padEnd(38)} ${page.http ?? "-"} ${ok ? "" : `missing: ${missing.join(" | ") || page.status}`}`);
  }
}
console.log(`${RULES.length} rules, ${byUrl.size} pages, ${bad} not confirmed`);
process.exit(0);
