import "server-only";
import type { Block, Tier } from "@/lib/strategy";
import { TIERS } from "@/lib/strategy";
import { tx } from "../../db";
import { getCampaign, hostOf, type Competitor } from "../../campaigns";
import { fillSocials, gatherEntity, LEVELS, type Gathered } from "../../gather/entity";
import { rememberHost, slowHosts } from "../../gather/hosts";
import type { AgentCtx, AgentResult } from "../types";
import { asArr, asStr, briefBlock, bullets, clip, mdTable, obj, STYLE } from "../shared";
import { cap, kpi, nf, pc, scanBrief, sList, slimScan, socialBlocks, socialBrief, type MarketOut, type Scan, type SocialAccount, type SocialOut } from "../kit";
import { metricsOf, type ScoreOut, type Scored } from "../metrics";
import type { BrandPack } from "../brand";

export type Rival = {
  name: string; tier: Tier; basis: "listed" | "found"; for_brand: string; url: string; why: string; scan: Scan | null; accounts: SocialAccount[]; market: MarketOut | null; pagespeed: Gathered["pagespeed"];
  score: Scored | null; distinct_terms: string[]; reading: { positioning: string; narrative: string; strengths: string[]; gaps: string[]; learn: string } | null;
};

const FIND = `You know brands and their markets. For the brand(s), category and geography given, name the competitors that are missing from each tier so that every tier reaches the size asked for.
Tiers: "national" = the top brands in the same category that compete directly across the country; "local" = competitors specific to the cities / regions named in the geography (regional players, not national ones);
"global" = globally renowned brands in the category, to be used as the reference standard (they need not sell in this country).
Rules: only real, currently operating brands you are confident exist; never repeat a name already listed; never name a marketplace, retailer or publisher as a competitor unless the brand itself is one;
give the brand's OWN official website domain when you are reasonably sure of it, else an empty string — every domain will be opened and checked, so do not guess.
Return JSON: {"competitors":[{"name": string, "tier": "national"|"local"|"global", "for_brand": string (the brief's brand it competes with), "domain": string, "why": string (≤20 words: why it is the right comparison)}]}`;

const SYSTEM = `${STYLE}

You are a competitive strategist. You are given each competitor's measured footprint — its website facts, the words it uses that nobody else does, its social numbers, its score against the set — for three tiers: national competitors, local / regional competitors and global reference brands.
Read what each one stands for and how it communicates, then compare the brand(s) of the brief with them. Global brands are the reference standard: say what they do that the national set does not.
Return JSON:
{"overview": string (120–180 words: the shape of the competition and where the brief's brand(s) sit in it, with figures),
 "competitors": [{"name": string, "positioning": string (what it claims to be, quoting its own words), "narrative": string (the story it tells and the tone), "strengths": [string with figure], "gaps": [string with evidence], "learn": string (the one thing worth learning from it)}],
 "tier_reading": [{"tier": "national"|"local"|"global", "reading": string (60–100 words)}],
 "benchmarks_to_beat": [{"metric": string, "brand_value": string, "best_in_set": string, "who": string}],
 "white_space": [string — a position, audience, format or narrative no competitor in the set occupies, with why the evidence says so],
 "threats": [string], "learnings": [string — what the brand should take from the global reference brands]}`;

async function findMissing(ctx: AgentCtx): Promise<Competitor[]> {
  const c = ctx.campaign;
  if (!c.find_competitors) return [];
  const per: Record<Tier, number> = c.brands.length > 1 ? { national: 3, local: 2, global: 2 } : { national: 5, local: 4, global: 5 };
  const want: { brand: string; tier: Tier; missing: number }[] = [];
  for (const b of c.brands) for (const t of TIERS) {
    const have = c.competitors.filter((x) => x.tier === t.key && (!x.for_brand || x.for_brand.toLowerCase() === b.name.toLowerCase())).length;
    if (have < per[t.key]) want.push({ brand: b.name, tier: t.key, missing: per[t.key] - have });
  }
  if (!want.length) return [];
  const r = await ctx.llm({ task: "lookup", system: FIND, json: true, prompt: JSON.stringify({ brief: briefBlock(c), already_listed: c.competitors.map((x) => x.name), still_needed: want }) });
  if (!r) { ctx.log("Competitors are not completed automatically without a model — only the ones named in the brief are tracked."); return []; }
  const known = new Set([...c.competitors.map((x) => x.name.toLowerCase()), ...c.brands.map((b) => b.name.toLowerCase())]);
  const cand = asArr(obj(r.json).competitors).map(obj).map((x) => ({ name: asStr(x.name, 120), tier: asStr(x.tier) as Tier, for_brand: asStr(x.for_brand, 120), domain: asStr(x.domain, 120).toLowerCase().replace(/^https?:\/\//, "").replace(/\/.*$/, ""), why: asStr(x.why, 200) }))
    .filter((x) => x.name && TIERS.some((t) => t.key === x.tier) && !known.has(x.name.toLowerCase()));
  const uniq = [...new Map(cand.map((x) => [x.name.toLowerCase(), x])).values()].slice(0, 30);
  if (!uniq.length) return [];
  ctx.log(`Suggested to complete the tiers: ${uniq.map((x) => `${x.name} (${x.tier})`).join(", ")} — opening each one's website to confirm it is real`);
  let sites: { name: string; url: string | null; confidence: "high" | "medium" | "low" | null; why: string }[] = [];
  try {
    sites = (await ctx.py<{ sites: typeof sites }>("resolve_sites", { items: uniq.map((x) => ({ name: x.name, hints: x.domain ? [x.domain] : [] })), category: c.category, country_code: ctx.geo.primary.code }, 300_000)).sites;
  } catch (e) {
    ctx.log(`The websites of the suggested competitors could not be checked (${(e as Error).message}) — none is added.`);
    return [];
  }
  const by = new Map(sites.map((s) => [s.name.trim().toLowerCase(), s]));
  const out: Competitor[] = [];
  for (const x of uniq) {
    const s = by.get(x.name.toLowerCase());
    // A competitor is added only when its own site was opened and shows its name. A name that cannot be verified is dropped.
    if (!s?.url) continue;
    const fb = c.brands.find((b) => b.name.toLowerCase() === x.for_brand.toLowerCase())?.name;
    out.push({ name: x.name, tier: x.tier, basis: "found", url: s.url, url_basis: "found", url_confidence: s.confidence, url_why: s.why, why: x.why, ...(c.brands.length > 1 && fb ? { for_brand: fb } : {}) });
  }
  const dropped = uniq.filter((x) => !out.some((o) => o.name === x.name)).map((x) => x.name);
  if (dropped.length) ctx.log(`Not added — no official website could be verified: ${dropped.join(", ")}`);
  if (out.length) {
    const fresh = await getCampaign(ctx.tenantId, c.id);
    const names = new Set(fresh.competitors.map((x) => x.name.toLowerCase()));
    await tx([ctx.tenantId], (q) => q.q(`update campaigns set competitors = $2::jsonb, updated_at = now() where id = $1`, [c.id, JSON.stringify([...fresh.competitors, ...out.filter((o) => !names.has(o.name.toLowerCase()))])]));
  }
  return out;
}

export async function run(ctx: AgentCtx): Promise<AgentResult> {
  const c = ctx.campaign;
  const packs = asArr(ctx.prior.brand?.output?.brands) as BrandPack[];
  const added = await findMissing(ctx);
  const list: Competitor[] = [...c.competitors, ...added.filter((a) => !c.competitors.some((x) => x.name.toLowerCase() === a.name.toLowerCase()))];
  if (!list.length) {
    return { output: { competitors: [], scores: [], league: [], shared_vocabulary: [], display: [{ type: "note", tone: "warn", text: "No competitor is named in the brief and none could be found and verified, so there is nothing to track. Add competitors to the brief and run this agent again." }], coverage: { sources: [], gaps: ["No competitors to track."] } },
      markdown: `# Competitive track & audit — ${c.brand}\n\nNo competitor is named in the brief and none could be found and verified. Add competitors to the brief and run this agent again.\n`, mode: "rules" };
  }
  const deep = c.depth === "deep";
  ctx.log(`${list.length} competitors: ${TIERS.map((t) => `${list.filter((x) => x.tier === t.key).length} ${t.key}`).join(", ")}`);
  const scans = (await ctx.py<{ sites: Scan[] }>("sb_sites_scan", { sites: list.map((x) => ({ name: x.name, url: x.url ?? "", tier: x.tier })), max_pages: deep ? 20 : 10, budget_s: deep ? 120 : 70, parallel: 4, slow_hosts: await slowHosts(list.map((x) => x.url)) }, 900_000)
    .catch((e) => { if (ctx.signal?.aborted) throw e; ctx.log(`The competitor site scans failed (${(e as Error).message.slice(0, 200)}) — carrying on with platform data only`); return { sites: list.map((x) => ({ brand: x.name, url: x.url ?? "", pages_crawled: 0, tier: x.tier, coverage: { sources: [], gaps: [`${x.name}: the website was not read — the scan failed.`], notes: [] } }) as Scan) }; })).sites;
  for (const s of scans) await rememberHost(s.learnt);
  const scanOf = new Map(scans.map((s) => [s.brand, s]));
  // Platform data: the national set in more depth, the local and global sets lightly (deep: everyone in depth).
  const gathered = new Map<string, Gathered>();
  let i = 0;
  await Promise.all(Array.from({ length: 4 }, async () => {
    for (;;) {
      const x = list[i++];
      if (!x) return;
      const s = scanOf.get(x.name);
      const socials = fillSocials({}, s?.site?.social);
      const level = deep ? LEVELS.rival_deep : x.tier === "national" ? LEVELS.rival_lead : LEVELS.rival_light;
      gathered.set(x.name, await gatherEntity(ctx.tenantId, { name: x.name, url: x.url ?? "", socials, marketplaces: [], is_brand: false, tier: x.tier, category: c.category }, level, ctx.geo.primary.code, ctx.log));
    }
  }));
  const rivalAccounts = list.flatMap((x) => gathered.get(x.name)?.accounts ?? []);
  const brandAccountsRaw = packs.flatMap((p) => p.social.accounts);
  const social = await ctx.py<SocialOut>("sb_social_analyse", { accounts: rivalAccounts }, 180_000).catch((e) => { if (ctx.signal?.aborted) throw e; ctx.log(`Competitor social figures could not be computed (${(e as Error).message.slice(0, 160)})`); return { accounts: [], league: [], brands: [], platforms: [] } as SocialOut; });
  const marketBy = new Map<string, MarketOut>();
  for (const x of list) {
    const g = gathered.get(x.name);
    if (g && (g.ads.length || g.reviews.length)) {
      const m = await ctx.py<MarketOut>("sb_market_analyse", { listings: [], reviews: g.reviews, ads: g.ads, mentions: [] }, 60_000).catch((e) => { if (ctx.signal?.aborted) throw e; return null; });
      if (m) marketBy.set(x.name, m);
    }
  }
  const accOf = (name: string) => social.accounts.filter((a) => a.brand === name);
  const score = await ctx.py<ScoreOut>("sb_score", { entities: [
    ...packs.map((p) => ({ name: p.name, is_brand: true, tier: "brand", metrics: metricsOf({ scan: p.scan, accounts: p.social.accounts, market: p.market, pagespeed: p.pagespeed }) })),
    ...list.map((x) => ({ name: x.name, is_brand: false, tier: x.tier, metrics: metricsOf({ scan: scanOf.get(x.name), accounts: accOf(x.name), market: marketBy.get(x.name), pagespeed: gathered.get(x.name)?.pagespeed }) })),
  ] }, 60_000);
  const corpora: Record<string, string> = {};
  for (const p of packs) if (p.scan.corpus) corpora[p.name] = p.scan.corpus;
  for (const s of scans) if (s.corpus) corpora[s.brand] = s.corpus.slice(0, 20000);
  const noText = { distinctive: {} as Record<string, string[]>, shared: [] as string[], cloud: [] as { text: string; weight: number }[] };
  const text = Object.keys(corpora).length >= 2 ? await ctx.py<typeof noText>("sb_text_compare", { corpora, k: 12, cloud: 70 }, 120_000).catch((e) => { if (ctx.signal?.aborted) throw e; ctx.log(`The vocabulary comparison could not be computed (${(e as Error).message.slice(0, 160)})`); return noText; }) : noText;

  const rivals: Rival[] = list.map((x) => ({ name: x.name, tier: x.tier, basis: x.basis, for_brand: x.for_brand ?? "", url: x.url ?? "", why: x.why ?? "", scan: scanOf.get(x.name) ? slimScan(scanOf.get(x.name)!) : null, accounts: accOf(x.name), market: marketBy.get(x.name) ?? null,
    pagespeed: gathered.get(x.name)?.pagespeed ?? null, score: score.entities.find((e) => e.name === x.name) ?? null, distinct_terms: text.distinctive[x.name] ?? [], reading: null }));
  for (const r of rivals) if (r.scan) { r.scan.corpus = ""; r.scan.text_pack = (r.scan.text_pack ?? "").slice(0, 1200); }

  const r = await ctx.llm({ system: SYSTEM, json: true, prompt: clip({
    brief: briefBlock(c),
    our_brands: packs.map((p) => ({ name: p.name, score: score.entities.find((e) => e.name === p.name), distinct_terms: text.distinctive[p.name] ?? [], website: scanBrief(p.scan, 800), social: p.social.accounts.map((a) => ({ platform: a.platform, followers: a.followers, posts_per_week: a.posts_per_week, engagement_rate: a.engagement_rate, median_interactions: a.median_interactions })) })),
    competitors: rivals.map((x) => ({ name: x.name, tier: x.tier, basis: x.basis, competes_with: x.for_brand || undefined, score: x.score ? { overall: x.score.score, rank: x.score.rank, strongest: x.score.strongest, weakest: x.score.weakest, measured_share: x.score.coverage } : null,
      words_only_it_uses: x.distinct_terms, website: x.scan?.pages_crawled ? { ...scanBrief(x.scan, 900), blog_titles: x.scan.content?.blog_titles?.slice(0, 5), headlines: x.scan.narrative?.headlines?.slice(0, 10), claims_made: x.scan.narrative?.claims?.slice(0, 6), most_used_terms: undefined, technical_failures: undefined } : "website not read",
      social: x.accounts.map((a) => ({ ...socialBrief(a), recent_captions: (a.sample_captions ?? []).slice(0, 2), weakest_posts: undefined, best_days: undefined })), paid_creatives: x.market?.ads?.map((a) => ({ library: a.platform, ads: a.ads_read, themes: a.themes, sample: asArr(a.sample_copies).slice(0, 2) })) })),
    vocabulary_every_brand_shares: text.shared.slice(0, 30), scoring_method: score.method }, 110_000, 40) });
  const j = obj(r?.json);
  const readings = new Map(asArr(j.competitors).map(obj).map((x) => [asStr(x.name).toLowerCase(), x]));
  for (const x of rivals) {
    const y = readings.get(x.name.toLowerCase());
    if (y) x.reading = { positioning: asStr(y.positioning, 600), narrative: asStr(y.narrative, 600), strengths: sList(y.strengths, 5), gaps: sList(y.gaps, 5), learn: asStr(y.learn, 400) };
  }
  const insight = r && asStr(j.overview, 3000) ? {
    overview: asStr(j.overview, 2400), tier_reading: asArr(j.tier_reading).map(obj).map((x) => ({ tier: asStr(x.tier, 20), reading: asStr(x.reading, 1200) })).filter((x) => x.reading),
    benchmarks: asArr(j.benchmarks_to_beat).map(obj).map((x) => ({ metric: asStr(x.metric, 120), brand_value: asStr(x.brand_value, 120), best_in_set: asStr(x.best_in_set, 120), who: asStr(x.who, 120) })).filter((x) => x.metric).slice(0, 12),
    white_space: sList(j.white_space, 8), threats: sList(j.threats, 6), learnings: sList(j.learnings, 8) } : null;

  const ranked = [...score.entities].filter((e) => e.score != null).sort((a, b) => (b.score ?? 0) - (a.score ?? 0));
  const allAcc = [...brandAccountsRaw, ...social.accounts];
  const gaps = [...scans.flatMap((s) => s.coverage?.gaps ?? []), ...[...gathered.values()].flatMap((g) => g.gaps)];
  const display: Block[] = [
    { type: "kpis", items: [kpi("Competitors tracked", String(rivals.length), TIERS.map((t) => `${rivals.filter((x) => x.tier === t.key).length} ${t.key}`).join(" · "), "info"), kpi("Found and verified by the agent", String(rivals.filter((x) => x.basis === "found").length), "the rest are from the brief"),
      kpi("Competitor pages read", nf(scans.reduce((s, x) => s + (x.pages_crawled || 0), 0))), kpi("Competitor social accounts", nf(social.accounts.length), `${nf(social.accounts.reduce((s, a) => s + a.posts_sampled, 0))} posts`),
      ...packs.slice(0, 2).map((p) => { const e = score.entities.find((x) => x.name === p.name); return kpi(`${p.name} — rank in the set`, e?.rank ? `${e.rank} of ${e.of}` : "—", e?.score != null ? `score ${e.score}/100` : undefined, e?.rank && e.of ? (e.rank <= Math.ceil(e.of / 3) ? "good" : e.rank > (2 * e.of) / 3 ? "bad" : "warn") : undefined); }) ] },
    { type: "chart", title: "Brand score — the brand against every competitor", note: score.method, spec: { type: "hbar", data: ranked.map((e) => ({ name: `${e.name}${e.is_brand ? " ★" : ""}`, score: e.score })), x: "name", series: [{ key: "score", label: "Score /100" }] } },
    { type: "table", title: "The competitive set", columns: ["Competitor", "Tier", "Source", "Website", "Pages read", "Score", "Strongest", "Weakest", "Words only it uses"],
      rows: rivals.map((x) => [x.name, cap(x.tier), x.basis === "listed" ? "Brief" : "Found + verified", hostOf(x.url) || "—", x.scan?.pages_crawled ?? 0, x.score?.score ?? "—", x.score?.strongest.join(", ") ?? "", x.score?.weakest.join(", ") ?? "", x.distinct_terms.slice(0, 6).join(", ")]) },
    ...socialBlocks("Social league — the brand and its competitors", allAcc.sort((a, b) => a.platform.localeCompare(b.platform) || (b.followers ?? 0) - (a.followers ?? 0))),
  ];
  if (text.cloud.length) display.push({ type: "cloud", title: "The vocabulary of the category — every site read, together", words: text.cloud.slice(0, 60) });
  if (insight?.benchmarks.length) display.push({ type: "table", title: "Benchmarks to beat", columns: ["Metric", "The brand", "Best in the set", "Held by"], rows: insight.benchmarks.map((b) => [b.metric, b.brand_value, b.best_in_set, b.who]) });
  if (insight?.white_space.length) display.push({ type: "list", title: "White space no competitor occupies", items: insight.white_space, tone: "good" });
  if (insight?.threats.length) display.push({ type: "list", title: "Threats", items: insight.threats, tone: "warn" });
  if (!insight) display.splice(1, 0, { type: "note", tone: "warn", text: "No model was available, so the competitor tables are computed but not interpreted." });

  let md = `# Competitive track & audit — ${c.brand}\n\n${insight ? insight.overview + "\n\n" : ""}`;
  md += `## Score against the set\n\n_${score.method}_\n\n${mdTable(["Rank", "Brand", "Tier", "Score", "Measured share", "Strongest", "Weakest"], ranked.map((e) => [e.rank ?? "", `${e.name}${e.is_brand ? " (the brand)" : ""}`, e.tier ?? "", e.score, pc(e.coverage, 0), e.strongest.join(", "), e.weakest.join(", ")]))}\n`;
  for (const t of TIERS) {
    const set = rivals.filter((x) => x.tier === t.key);
    if (!set.length) continue;
    md += `\n## ${t.label}\n\n${insight?.tier_reading.find((x) => x.tier === t.key)?.reading ?? ""}\n`;
    for (const x of set) {
      md += `\n### ${x.name}${x.basis === "found" ? " _(found and verified by the agent)_" : ""}\n\n`;
      md += `${x.url ? hostOf(x.url) : "no website verified"} · ${x.scan?.pages_crawled ?? 0} pages read · score ${x.score?.score ?? "—"}/100${x.for_brand ? ` · competes with ${x.for_brand}` : ""}${x.why ? ` · ${x.why}` : ""}\n\n`;
      if (x.reading) md += `**Positioning.** ${x.reading.positioning}\n\n**Narrative.** ${x.reading.narrative}\n\n${x.reading.strengths.length ? `**Strengths**\n${bullets(x.reading.strengths)}\n\n` : ""}${x.reading.gaps.length ? `**Gaps**\n${bullets(x.reading.gaps)}\n\n` : ""}${x.reading.learn ? `**Worth learning.** ${x.reading.learn}\n\n` : ""}`;
      if (x.distinct_terms.length) md += `Words only it uses: ${x.distinct_terms.join(", ")}.\n`;
      if (x.accounts.length) md += `\n${mdTable(["Platform", "Followers", "Posts / week", "Engagement rate", "Median interactions"], x.accounts.map((a) => [cap(a.platform), nf(a.followers), a.posts_per_week, pc(a.engagement_rate, 2), nf(a.median_interactions)]))}`;
    }
  }
  if (insight) {
    if (insight.benchmarks.length) md += `\n## Benchmarks to beat\n\n${mdTable(["Metric", "The brand", "Best in the set", "Held by"], insight.benchmarks.map((b) => [b.metric, b.brand_value, b.best_in_set, b.who]))}`;
    for (const [h, l] of [["White space", insight.white_space], ["Threats", insight.threats], ["What to learn from the global reference brands", insight.learnings]] as const) if (l.length) md += `\n## ${h}\n\n${bullets(l)}\n`;
  }
  if (text.shared.length) md += `\n## Vocabulary every brand shares\n\n${text.shared.slice(0, 30).join(", ")}.\n`;
  if (gaps.length) md += `\n## Not read\n\n${bullets(gaps.slice(0, 20))}\n`;
  return { output: { competitors: rivals, scores: score.entities, method: score.method, league: social.league, shared_vocabulary: text.shared, cloud: text.cloud, distinctive: text.distinctive, insight, display,
    coverage: { sources: [...scans.flatMap((s) => s.coverage?.sources ?? []), ...[...gathered.values()].flatMap((g) => g.sources)].slice(0, 80), gaps: gaps.slice(0, 40) } }, markdown: md, mode: insight ? "llm" : "rules" };
}
