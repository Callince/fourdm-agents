// Competitors are exactly the ones the brief names, and a name is enough to find the website.
//   SCM_DATA_DIR=$(mktemp -d) SCM_LLM=off SCM_PROVIDERS=off SCM_AUTO_PULL=off SCM_SCHEDULER=off node --conditions=react-server --import tsx scripts/competitors-test.mts
// Part 2 opens public websites (free); nothing paid is called.
import assert from "node:assert/strict";
import { fixture } from "./_fixture.mts";
import { sys, tx } from "@/server/db";
import { seedDemo } from "@/server/demo";
import { runAgent } from "@/server/agents/pipeline";
import { brandDomain, competitorDomains, getCampaign } from "@/server/campaigns";
import { resolveSites } from "@/server/resolve";
import { saveBrief } from "@/server/brief";

const { agencyId, tenantId, campaignId } = await fixture();
await seedDemo(agencyId);
const c = await getCampaign(tenantId, campaignId);
const allowed = new Set([brandDomain(c), ...competitorDomains(c).map((x) => x.domain)]);

// 1 — the demo world holds two publishers the brief does not list. They must not surface as competitors anywhere.
for (const a of ["brand", "past", "objective", "competitors", "algorithms", "keywords", "backlinks", "ai", "local", "eeat"] as const) assert.ok(await runAgent(tenantId, campaignId, a), `${a} ran`);
const out = async (agent: string) => (await tx([tenantId], (q) => q.one<{ output: Record<string, unknown>; markdown: string }>(`select output, markdown from agent_runs where campaign_id = $1 and agent = $2`, [campaignId, agent])))!;
const comp = await out("competitors");
const compDomains = (comp.output.competitors as { domain: string; kind: string }[]).map((x) => x.domain);
assert.ok(compDomains.length > 0, "competitors were analysed");
for (const d of compDomains) assert.ok(allowed.has(d), `competitors agent lists ${d}, which is not in the brief`);
assert.ok(!(comp.output.competitors as { kind: string }[]).some((x) => x.kind === "discovered"), "nothing is 'discovered'");
const sovDomains = ((comp.output.sov as { overall: { domain: string }[] }).overall ?? []).map((x) => x.domain);
for (const d of sovDomains) assert.ok(allowed.has(d), `share of voice lists ${d}`);
console.log(`  ✓ competitors agent: ${compDomains.length} competitors, all from the brief; share of voice over ${sovDomains.length} domains, all from the brief`);

const brand = await out("brand");
const leaders = (brand.output.leaders as { domain: string; kind: string }[]) ?? [];
for (const l of leaders) assert.ok(allowed.has(l.domain) && l.kind === "competitor", `brand agent ranks ${l.domain} (${l.kind})`);
console.log(`  ✓ brand agent: ${leaders.length} category leaders, all listed competitors`);

for (const agent of ["brand", "competitors", "keywords", "backlinks", "local", "eeat"]) {
  const o = await out(agent);
  const text = JSON.stringify(o.output) + o.markdown;
  for (const stray of ["bikedekho.com", "zigwheels.com"]) assert.ok(!text.includes(stray), `${agent} mentions ${stray}, which is not in the brief`);
}
console.log("  ✓ no agent output or document mentions a site that is not in the brief");
// The AI agent may name other sites only as SOURCES the engines cite (a fact about the engines), never as competitors.
const ai = await out("ai");
const names = new Set([c.brand, ...c.competitors.map((x) => x.name), ...allowed].map((x) => x.toLowerCase()));
for (const pr of (ai.output.prompts as { competitors?: string[] }[]) ?? []) for (const n of pr.competitors ?? []) assert.ok(names.has(String(n).toLowerCase()), `AI agent counts ${n} as a competitor`);
console.log("  ✓ AI visibility: only listed competitors are counted as competitors (other sites appear only as sources the engines cite)");

// 2 — a real brand briefed with names only: the websites are found and verified, and only verified ones are stored.
const t2 = (await sys<{ id: string }>(`insert into tenants (agency_id, name, slug, domain) values ($1,'Resolve Test','resolve-test',null) returning id`, [agencyId]))[0].id;
const saved = await saveBrief(agencyId, null, { brand: "Levista", category: "Instant coffee", brand_url: "", site_scope: "domain", priority_pages: [], geography: "India", languages: "English",
  competitors: [{ name: "Tata Coffee" }, { name: "Continental Coffee" }, { name: "Zzyqx Nonexistent Brand 9931" }, { name: "sunrisecoffee.example.org" }], objective: "", targets: {}, business_value: {}, platform: {},
  seed_keywords: [], brand_terms: [], negative_terms: [], scope: [], depth: "standard" });
void t2;
const r = await resolveSites(saved.tenantId, saved.campaign.id);
const after = await getCampaign(saved.tenantId, saved.campaign.id);
console.log("   resolved:", r.resolved.map((x) => `${x.name} → ${x.domain} (${x.confidence})`).join(" · "), "| brand →", r.brand?.domain, "| not found:", r.not_found.map((x) => x.name).join(", "));
assert.equal(brandDomain(after), "levista.in", "the brand's website was found from its name");
const by = new Map(after.competitors.map((x) => [x.name, x]));
assert.equal(by.get("Tata Coffee")?.url_basis, "found");
assert.ok(/tatacoffee/.test(by.get("Tata Coffee")?.url ?? ""));
assert.equal(by.get("Continental Coffee")?.url_basis, "found");
assert.equal(by.get("Zzyqx Nonexistent Brand 9931")?.url_basis, "not_found", "an unverifiable name gets no website");
assert.ok(!by.get("Zzyqx Nonexistent Brand 9931")?.url);
const typed = after.competitors.find((x) => x.url?.includes("sunrisecoffee.example.org"));
assert.ok(typed && !typed.url_basis, "a website the user typed is kept exactly and never looked up");
// saving the brief again keeps the found websites
const again = await saveBrief(agencyId, saved.tenantId, { ...({ id: saved.campaign.id, brand: "Levista", category: "Instant coffee", brand_url: after.brand_url, site_scope: "domain", priority_pages: [], geography: "India", languages: "English",
  competitors: [{ name: "Tata Coffee" }, { name: "Continental Coffee" }], objective: "", targets: {}, business_value: {}, platform: {}, seed_keywords: [], brand_terms: [], negative_terms: [], scope: [], depth: "standard" } as Parameters<typeof saveBrief>[2]) });
assert.ok(again.campaign.competitors.every((x) => x.url && x.url_basis === "found"), "found websites survive a re-save");
assert.equal(competitorDomains(again.campaign).length, 2);
console.log("  ✓ names resolved to verified websites; an unverifiable name stays without one; typed URLs untouched; re-save keeps them");
console.log("competitors: all checks passed");
process.exit(0);
