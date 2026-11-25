// A full LIVE run for a test brief: real model calls (costs money), real polite crawls, paid data tools only if their
// keys are saved. Prints each agent's model, tokens, cost and time, then writes every download to SB_OUT_DIR.
//   SB_DATA_DIR=<dir> SB_KEEP_DATA=1 SB_ALLOW_LIVE_MODEL=1 SB_ALLOW_LIVE_TOOLS=1 SB_SCHEDULER=off SB_OUT_DIR=<dir> node --conditions=react-server --import tsx scripts/live-run.mts
import fs from "node:fs";
import path from "node:path";
import { fixture } from "./_fixture.mts";
import { tx } from "@/server/db";
import { isBuilding, startBuild } from "@/server/agents/pipeline";
import { AGENT_ORDER } from "@/server/agents/types";
import { getCampaign } from "@/server/campaigns";
import { exportReport, REPORTS, type ReportKey } from "@/server/reports";
import { allLessons } from "@/server/lessons";

const out = process.env.SB_OUT_DIR;
if (!out) throw new Error("Set SB_OUT_DIR to the folder the downloads should be written to.");
fs.mkdirSync(out, { recursive: true });

const { tenantId, campaignId, campaign } = await fixture({
  is_group: true, group_name: "Test Beverages Group (wiring test)", category: "speciality coffee and tea", geography: "India — Bengaluru, Chennai, Mumbai", languages: "English, Hindi",
  brands: [{ name: "Blue Tokai", url: "bluetokaicoffee.com", category: "speciality coffee", products: "roasted coffee, cold brew, cafes" }, { name: "Vahdam", url: "vahdam.in", category: "premium tea", products: "loose leaf tea, tea bags, gift sets" }],
  competitors: [{ name: "Third Wave Coffee", tier: "national", for_brand: "Blue Tokai" }, { name: "Teabox", tier: "national", for_brand: "Vahdam" }],
  objective: "Test run: become the first-choice premium beverage brands for urban households under 40, and grow direct online sales.",
  audience: "Urban professionals, 25–40, who buy premium coffee and tea online.", challenges: "Crowded premium segment; marketplaces discount heavily.", find_competitors: true,
});
console.log(`brief: ${campaign.brand} · ${campaign.brands.map((b) => b.name).join(" + ")} · ${campaign.start_date}..${campaign.end_date}`);
const t1 = Date.now();
console.log(await startBuild(tenantId, campaignId));
let last = "";
while (isBuilding(campaignId)) {
  await new Promise((r) => setTimeout(r, 5000));
  const rows = await tx([tenantId], (q) => q.q<{ agent: string; status: string }>(`select agent, status from agent_runs where campaign_id = $1`, [campaignId]));
  const line = AGENT_ORDER.map((a) => `${a}:${(rows.find((r) => r.agent === a)?.status ?? "-").slice(0, 4)}`).join(" ");
  if (line !== last) { last = line; console.log(`[${Math.round((Date.now() - t1) / 1000)}s] ${line}`); }
}
const runs = await tx([tenantId], (q) => q.q<{ agent: string; status: string; mode: string | null; model: string | null; ms: number | null; error: string | null; tokens_in: number; tokens_out: number; cost_usd: number | null; words: number; missing: number; actions: number; log: { msg: string }[] }>(
  `select agent, status, mode, model, ms, error, tokens_in, tokens_out, cost_usd, log, coalesce(array_length(regexp_split_to_array(coalesce(markdown,''), '\\s+'),1),0) words,
          coalesce(jsonb_array_length(case when jsonb_typeof(output->'missing') = 'array' then output->'missing' else '[]'::jsonb end),0) missing,
          coalesce(jsonb_array_length(case when jsonb_typeof(output->'actions') = 'array' then output->'actions' else '[]'::jsonb end),0) actions
     from agent_runs where campaign_id = $1`, [campaignId]));
let bad = 0, cost = 0;
for (const a of AGENT_ORDER) {
  const r = runs.find((x) => x.agent === a);
  if (!r || r.status !== "done") bad++;
  cost += r?.cost_usd ?? 0;
  console.log(`${a.padEnd(12)} ${(r?.status ?? "missing").padEnd(6)} ${(r?.mode ?? "").padEnd(5)} ${(r?.model ?? "").padEnd(22)} ${String(Math.round((r?.ms ?? 0) / 1000)).padStart(4)}s ${String(r?.tokens_in ?? 0).padStart(7)}→${String(r?.tokens_out ?? 0).padEnd(6)} $${(r?.cost_usd ?? 0).toFixed(3)} ${String(r?.words ?? 0).padStart(6)}w ${String(r?.actions ?? 0).padStart(3)} actions ${r?.missing ? `MISSING ${r.missing} sections ` : ""}${r?.error ? "ERROR: " + r.error.slice(0, 240) : ""}`);
  for (const l of (r?.log ?? []).filter((x) => /fail|could not|not read|stand-in|attempt [2-9]|repaired|missing|trying it once more/i.test(x.msg)).slice(0, 6)) console.log(`             · ${l.msg.slice(0, 230)}`);
}
const c = await getCampaign(tenantId, campaignId);
console.log(`build ${Math.round((Date.now() - t1) / 1000)}s · model cost $${cost.toFixed(2)} · status=${c.status} · competitors on the brief now: ${c.competitors.map((x) => `${x.name}[${x.tier},${x.basis}]`).join(", ")}`);
for (const k of Object.keys(REPORTS) as ReportKey[]) {
  try {
    const f = await exportReport(tenantId, c, k);
    fs.writeFileSync(path.join(out, f.filename), f.bytes);
    console.log(`export ${k.padEnd(18)} ok ${f.filename} ${Math.round(f.bytes.length / 1024)}KB`);
  } catch (e) {
    console.log(`export ${k.padEnd(18)} FAILED: ${(e as Error).message}`);
    bad++;
  }
}
const docs = await tx([tenantId], (q) => q.q<{ agent: string; markdown: string | null }>(`select agent, markdown from agent_runs where campaign_id = $1 and status = 'done'`, [campaignId]));
for (const d of docs) if (d.markdown) fs.writeFileSync(path.join(out, `${d.agent}.md`), d.markdown);
console.log("lessons learnt:", (await allLessons()).map((l) => `${l.key} ${JSON.stringify(l.value)}`).slice(0, 12));
console.log(bad ? `— ${bad} problem(s)` : "— all agents done, exports written");
process.exit(bad ? 1 : 0);
