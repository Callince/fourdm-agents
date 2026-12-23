// On a COPY of a live database: what the brief-date trim removes and how long it takes.  PAM_DATA_DIR=<copy> PAM_LLM=off PAM_PROVIDERS=off PAM_AUTO_PULL=off PAM_SCHEDULER=off node --conditions=react-server --import tsx scripts/_trim-copy.mts
import { sys } from "@/server/db";
import { adsSpan } from "@/server/connect/ads";
import { trimToBrief } from "@/server/connect/trim";
if (process.env.PAM_LLM !== "off" || process.env.PAM_PROVIDERS !== "off" || !process.env.PAM_DATA_DIR) throw new Error("copy + PAM_LLM=off + PAM_PROVIDERS=off only");
const c = (await sys<{ tenant_id: string }>(`select tenant_id from campaigns where not is_demo order by created_at desc limit 1`))[0];
const T = ["ga4_rows", "ga4_pages", "ga4_events", "gsc_rows", "ad_rows", "ad_impression_share", "social_rows"];
const show = async () => { for (const t of T) { const r = (await sys<{ n: number; a: string; b: string }>(`select count(*)::int n, to_char(min(date),'YYYY-MM-DD') a, to_char(max(date),'YYYY-MM-DD') b from ${t} where tenant_id = $1`, [c.tenant_id]))[0]; console.log(`  ${t.padEnd(20)} ${String(r.n).padStart(9)}  ${r.a} → ${r.b}`); }
  for (const t of ["ad_search_terms", "ad_keywords", "ad_account_totals"]) { const r = (await sys<{ n: number; a: string; b: string }>(`select count(*)::int n, to_char(min(month),'YYYY-MM-DD') a, to_char(max(month),'YYYY-MM-DD') b from ${t} where tenant_id = $1`, [c.tenant_id]))[0]; console.log(`  ${t.padEnd(20)} ${String(r.n).padStart(9)}  ${r.a} → ${r.b}`); } };
console.log("span", JSON.stringify(await adsSpan(c.tenant_id)));
console.log("before"); await show();
const t0 = Date.now();
const t = await trimToBrief(c.tenant_id, (l) => console.log("  ·", l));
console.log(`trim took ${((Date.now() - t0) / 1000).toFixed(1)}s — ${t.total} rows`);
console.log("after"); await show();
process.exit(0);
