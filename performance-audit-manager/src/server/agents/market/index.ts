import { procure } from "../../market";
import { KIND_LABEL, entitiesFor, FRESH_DAYS, type PullKind } from "../../market/util";
import type { Cell } from "../../cells";
import { bullets, mdTable } from "../shared";
import { AGENT_META, type AgentCtx, type AgentResult, type Action, type Evidence, type Gate } from "../types";

/**
 * S3 · Market and competitor procurement. Fills the SHARED market stores for this audit's competitors: ad libraries,
 * public posts and search presence. A competitor that any brand pulled in the last 7 days is not pulled again.
 * No model is called. Soft gate: a pull that failed marks the competitor pillar partial; the run goes on.
 */
export async function run(ctx: AgentCtx): Promise<AgentResult> {
  const c = ctx.campaign;
  const { brand, competitors } = entitiesFor(c, ctx.caps.competitors);
  const named = (c.competitors ?? []).filter((x) => x?.name?.trim()).length;
  ctx.log(`${competitors.length} competitor(s) in this ${ctx.caps.depth} run${named > competitors.length ? ` (the brief names ${named}; this depth covers the first ${competitors.length})` : ""}: up to ${ctx.caps.meta_ads_each} Meta and ${ctx.caps.google_ads_each} Google ads each${ctx.caps.fb_posts_each ? `, ${ctx.caps.fb_posts_each} Facebook posts each` : ""}${ctx.caps.comments ? `, ${ctx.caps.comments} comments` : ""}.`);
  const p = await procure({ tenantId: ctx.tenantId, campaign: c, caps: ctx.caps, geo: ctx.geo, log: ctx.log, stopped: ctx.stopped });

  const comp = p.pulls.filter((x) => x.key !== brand.key);
  const failed = comp.filter((x) => !x.ok);
  const ads = comp.filter((x) => x.ok && (x.kind === "meta_ads" || x.kind === "google_ads"));
  const spent = p.pulls.reduce((s, x) => s + (x.cost_usd ?? 0), 0);
  const costKnown = p.pulls.every((x) => x.cached || !x.ok || x.cost_usd != null);
  const sum = (kind: PullKind) => comp.filter((x) => x.kind === kind && x.ok).reduce((s, x) => s + x.items, 0);
  const noAds = competitors.filter((e) => !ads.some((x) => x.key === e.key && x.items > 0));
  if (noAds.length && competitors.length) p.gaps.push(`No ads at all are stored for ${noAds.map((e) => e.name).join(", ")} — either none are running, or the brand advertises under a name the search did not match.`);
  const partial = p.partial || failed.length > 0;

  const cells: Cell[] = [
    { id: "S3.competitors", label: "Competitors covered by this run", value: competitors.length, unit: "count", source: "brief + run depth" },
    { id: "S3.pulls.total", label: "Competitor pulls", value: comp.length, unit: "count", source: "market_pulls" },
    { id: "S3.pulls.cached", label: "Pulls served from the shared 7-day cache", value: comp.filter((x) => x.cached).length, unit: "count", source: "market_pulls" },
    { id: "S3.pulls.failed", label: "Pulls that failed", value: failed.length, unit: "count", source: "market_pulls" },
    { id: "S3.ads.meta", label: "Competitor Meta ads read", value: sum("meta_ads"), unit: "count", source: "market_ads" },
    { id: "S3.ads.google", label: "Competitor Google ads read", value: sum("google_ads"), unit: "count", source: "market_ads" },
    { id: "S3.posts", label: "Competitor public posts read", value: sum("ig_posts") + sum("youtube") + sum("fb_posts"), unit: "count", source: "market_posts" },
    { id: "S3.comments", label: "Comments read", value: sum("fb_comments"), unit: "count", source: "market_comments" },
    { id: "S3.brand.meta", label: "The brand's own Meta ads in the public library", value: p.brand_footprint.meta_ads, unit: "count", source: "market_ads" },
    { id: "S3.brand.google", label: "The brand's own Google ads in the public library", value: p.brand_footprint.google_ads, unit: "count", source: "market_ads" },
    { id: "S3.seo.domains", label: "Domains with search-presence data", value: p.seo.domains, unit: "count", source: "market_seo" },
    { id: "S3.serp.keywords", label: "Search keywords with stored positions", value: p.serp.keywords, unit: "count", source: "market_serp" },
    ...(costKnown ? [{ id: "S3.cost", label: "Paid for this stage's pulls", value: Math.round(spent * 1000) / 1000, display: `$${spent.toFixed(3)}`, source: "provider charges" } as Cell] : []),
    ...comp.filter((x) => x.ok).map((x) => ({ id: `S3.items.${x.kind}.${x.key}`, label: `${KIND_LABEL[x.kind]} — ${x.competitor}`, value: x.items, unit: "count" as const, source: x.source })),
  ];
  await ctx.cells(cells);

  const gate: Gate = {
    name: AGENT_META.market.gate, hard: false, passed: !partial,
    reason: partial ? `The competitor picture is partial: ${failed.length ? `${failed.length} pull(s) failed (${[...new Set(failed.map((x) => `${KIND_LABEL[x.kind]} for ${x.competitor}`))].slice(0, 4).join("; ")})` : p.gaps[0] ?? "a source could not be read"}. The run goes on; the competitor stage will say which figures rest on incomplete data.` : "",
    checks: [
      { check: "Every competitor pull finished", passed: failed.length === 0, value: failed.length, limit: 0, note: failed.slice(0, 3).map((x) => x.note).filter(Boolean).join(" | ").slice(0, 300) },
      { check: "Every competitor has ads stored", passed: noAds.length === 0 || !competitors.length, value: noAds.length, limit: 0, note: noAds.map((e) => e.name).join(", ") },
      { check: "The ad-library canary", passed: p.canary.ok, note: p.canary.note },
      { check: "Search presence is stored for the brand and its competitors", passed: p.seo.domains >= Math.min(1, competitors.length), value: p.seo.domains },
    ],
  };

  const kinds = [...new Set(comp.map((x) => x.kind))];
  const table = competitors.map((e) => [e.name, ...kinds.map((k) => { const x = comp.find((y) => y.key === e.key && y.kind === k); return !x ? "—" : !x.ok ? "failed" : `{{S3.items.${k}.${e.key}}}${x.cached ? " · cached" : ""}`; })]);
  const today = new Date().toISOString().slice(0, 10);
  const evidence: Evidence[] = [...new Map(p.pulls.filter((x) => x.ok).map((x) => [x.source, x])).values()].map((x, i) => ({ id: `E-${String(i + 1).padStart(3, "0")}`, kind: "market" as const, ref: `market_pulls · ${x.source}`, note: `${KIND_LABEL[x.kind]} and other pulls from this source`, pulled: today }));
  const actions: Action[] = [];
  if (competitors.some((e) => !e.domain)) actions.push({ id: "M-001", title: "Add the missing competitor websites to the brief", detail: `${competitors.filter((e) => !e.domain).map((e) => e.name).join(", ")}: without a website the Google ads pull matches by name only and search presence cannot be pulled.`,
    how_to: "Open Audit brief → Competitors, add each website, save, and run the audit again from S3.", kind: "tracking", when: "now", effort: "minutes", impact: null, priority: 3, evidence_ids: [] });

  const markdown = [
    `## What was procured`,
    `This run covers {{S3.competitors}} competitor(s) at the ${ctx.caps.depth} depth. {{S3.pulls.cached}} of {{S3.pulls.total}} competitor pulls were already fresh in the shared store (pulled for any brand within ${FRESH_DAYS} days) and cost nothing; {{S3.pulls.failed}} failed.` +
      (c.is_demo ? " This is the demo brand: no provider was called, and every row here is synthetic and flagged as demo." : costKnown ? " The pulls made in this run cost {{S3.cost}}." : " One or more services did not report what they charged; the run's ledger holds the reserved estimate."),
    competitors.length ? mdTable(["Competitor", ...kinds.map((k) => KIND_LABEL[k])], table) : "The brief names no competitors, so there is nothing to compare the brand with.",
    `In total: {{S3.ads.meta}} Meta ads and {{S3.ads.google}} Google ads from the public libraries, {{S3.posts}} public posts${ctx.caps.comments ? ", {{S3.comments}} comments" : ""}, and search-presence history for {{S3.seo.domains}} domain(s) with positions on {{S3.serp.keywords}} keyword(s)${p.serp.date ? ` as of ${p.serp.date}` : ""}.`,
    `### What each source feeds`,
    bullets([
      "**Ad libraries** (Meta Ad Library, Google Ads Transparency Center): active ads, formats, placements, run dates and the creative copy. These are observed and exact. They feed competitor activity, the theme and offer reading, ad share of voice, and the footprint the spend model reads. Neither library shows spend for commercial ads in India, which is why competitor spend is only ever modelled.",
      "**Public posts** (Instagram Business Discovery, YouTube Data API; Facebook page posts in Deep runs): posting rate and engagement. They feed social share of voice. Saves and shares are not available for other brands' Instagram posts.",
      "**Search presence** (DataForSEO Labs): six months of estimated organic traffic per domain and the keywords each ranks for. These are third-party estimates, so search share of voice and traffic are shown as modelled.",
      `**The shared cache**: every pull is stored by competitor, not by client. A competitor that any brand pulled within ${FRESH_DAYS} days is read from the store; only stale competitors go into the run, all of them in one actor run per job, active ads only, newest first, capped at this depth's allowance.`,
    ]),
    `### The brand's own public footprint`,
    `{{S3.brand.meta}} Meta ads and {{S3.brand.google}} Google ads of ${brand.name} are visible in the public libraries (source: ${p.brand_footprint.source || "not pulled"}). They are read exactly as a competitor's are, so share of voice compares like with like — and so the brand can calibrate the spend model for other audits.`,
    `### How it was procured`,
    bullets(p.sources.length ? p.sources : ["Nothing could be read from any source in this run."]),
    `Ad-library canary: ${p.canary.note || "not needed — nothing was pulled from an ad library in this run."}`,
    ctx.caps.fb_posts_each ? "" : "Facebook page posts and comment text are Deep-run extras and were not pulled at this depth.",
    p.gaps.length ? `### What could not be read\n${bullets(p.gaps)}` : "",
    `## Gate`,
    partial ? gate.reason : "Every competitor pull is complete.",
  ].filter(Boolean).join("\n\n");

  return {
    output: {
      pulls: p.pulls, brand_footprint: p.brand_footprint, cache_hits: p.cache_hits, partial, canary: p.canary, seo: p.seo, serp: p.serp,
      competitors: competitors.map((e) => ({ name: e.name, key: e.key, domain: e.domain })), depth: ctx.caps.depth, caps: { competitors: ctx.caps.competitors, meta_ads_each: ctx.caps.meta_ads_each, google_ads_each: ctx.caps.google_ads_each, fb_posts_each: ctx.caps.fb_posts_each, comments: ctx.caps.comments },
      cost_usd: costKnown ? spent : null, is_demo: !!c.is_demo,
      actions, evidence, coverage: { sources: p.sources, gaps: p.gaps },
    },
    markdown, mode: "rules", gate,
  };
}
