import "server-only";
import type { Block, BrandEntry } from "@/lib/strategy";
import { fillSocials, gatherEntity, LEVELS, type Gathered } from "../../gather/entity";
import { rememberHost, slowHosts } from "../../gather/hosts";
import type { AgentCtx, AgentResult } from "../types";
import { asArr, asStr, briefBlock, bullets, clip, mdTable, obj, STYLE } from "../shared";
import { blocksMd, cap, kpi, marketBlocks, marketBrief, nf, pc, scanBrief, sList, slimScan, socialBlocks, socialBrief, socialMd, techBlocks, type MarketOut, type Scan, type SocialOut } from "../kit";

export type Understanding = {
  summary: string; what_it_sells: string[]; who_it_talks_to: string[]; promise_as_communicated: string; tone_of_voice: string;
  narratives_used: { narrative: string; where_seen: string; evidence: string }[];
  channels: { channel: string; what_the_brand_does: string; how_it_lands: string }[];
  sales_touchpoints: { touchpoint: string; state: string }[];
  hits: string[]; misses: string[]; open_questions: string[];
};
export type BrandPack = {
  name: string; url: string; category: string; scan: Scan; social: SocialOut; market: MarketOut;
  pagespeed: Gathered["pagespeed"]; socials_read: Record<string, string>; understanding: Understanding | null; sources: string[]; gaps: string[];
};

const SYSTEM = `${STYLE}

You are a brand planner reading one brand's whole digital footprint before any strategy is written. The input is what was actually read: facts from a crawl of the brand's website, tables computed from its social accounts, its marketplace listings, reviews, paid creatives and community conversations.
Say what the brand IS and DOES today, as the evidence shows it — not what it should do. Where a channel was not read, say it was not read; never describe a channel you were given nothing about.
Return JSON:
{"summary": string (120–180 words: what the brand is, sells, to whom, and how it presents itself online today),
 "what_it_sells": [string], "who_it_talks_to": [string — audiences its copy and content visibly address, with the cue that shows it],
 "promise_as_communicated": string (the promise its own words make, quoting them), "tone_of_voice": string (how it sounds, with two short quoted examples),
 "narratives_used": [{"narrative": string, "where_seen": string, "evidence": string — a quoted line, headline or post}] (4–8),
 "channels": [{"channel": string, "what_the_brand_does": string — with the figures, "how_it_lands": string — with the figures}] (only channels present in the input),
 "sales_touchpoints": [{"touchpoint": string, "state": string — what was found there, with figures}],
 "hits": [string — what is visibly working, each with its figure], "misses": [string — what is visibly not working or absent, each with its evidence],
 "open_questions": [string — what the public data cannot answer and who could]}`;

async function oneBrand(ctx: AgentCtx, b: BrandEntry): Promise<BrandPack> {
  const c = ctx.campaign;
  const deep = c.depth === "deep";
  const emptyScan = (why: string): Scan => ({ brand: b.name, url: b.url, pages_crawled: 0, coverage: { sources: [], gaps: [`${b.name}: the website was not read — ${why}`], notes: [] } });
  // Each source is isolated: a site scan or an analysis step that fails becomes a stated gap, never a failed agent.
  const scan = await ctx.py<Scan>("sb_brand_scan", { brand: b.name, url: b.url, max_pages: deep ? 80 : 40, budget_s: deep ? 420 : 240, slow_hosts: await slowHosts([b.url]) }, deep ? 600_000 : 400_000)
    .catch((e) => { if (ctx.signal?.aborted) throw e; ctx.log(`${b.name}: the site scan failed (${(e as Error).message.slice(0, 200)}) — carrying on with the other sources`); return emptyScan((e as Error).message.slice(0, 200)); });
  await rememberHost(scan.learnt);
  const socials = fillSocials(b.socials, scan.site?.social);
  const found = Object.keys(socials).filter((k) => !(b.socials as Record<string, string>)[k]);
  if (found.length) ctx.log(`${b.name}: profiles not given in the brief, taken from links on its own site — ${found.join(", ")}`);
  const g = await gatherEntity(ctx.tenantId, { name: b.name, url: b.url, socials, marketplaces: b.marketplaces, is_brand: true, category: b.category || c.category }, LEVELS[deep ? "brand_deep" : "brand_standard"], ctx.geo.primary.code, ctx.log);
  const analysisGaps: string[] = [];
  const [social, market] = await Promise.all([
    ctx.py<SocialOut>("sb_social_analyse", { accounts: g.accounts }, 120_000).catch((e) => { if (ctx.signal?.aborted) throw e; analysisGaps.push(`${b.name}: the social figures could not be computed — ${(e as Error).message.slice(0, 160)}`); return { accounts: [], league: [], brands: [], platforms: [] } as SocialOut; }),
    ctx.py<MarketOut>("sb_market_analyse", { listings: g.listings, reviews: g.reviews, ads: g.ads, mentions: g.mentions }, 120_000).catch((e) => { if (ctx.signal?.aborted) throw e; analysisGaps.push(`${b.name}: the marketplace, review and ad figures could not be computed — ${(e as Error).message.slice(0, 160)}`); return { listings: [], reviews: [], ads: [], mentions: [] } as MarketOut; }),
  ]);
  const pack: BrandPack = { name: b.name, url: b.url, category: b.category || c.category, scan: slimScan(scan), social, market, pagespeed: g.pagespeed, socials_read: socials as Record<string, string>, understanding: null,
    sources: [...(scan.coverage?.sources ?? []), ...g.sources], gaps: [...(scan.coverage?.gaps ?? []), ...g.gaps, ...analysisGaps] };
  const r = await ctx.llm({
    system: SYSTEM, json: true,
    prompt: clip({ brief: briefBlock(c), brand: b.name, notes_from_brief: b.notes || undefined, uploaded_documents: ctx.documents.map((d) => ({ file: d.filename, summary: obj(d.analysis).summary })).filter((d) => d.summary).slice(0, 4),
      website: scan.pages_crawled ? scanBrief(scan, 5000) : "the website was not read", page_speed_mobile: g.pagespeed?.mobile ?? "not measured",
      social_accounts: social.accounts.length ? social.accounts.map(socialBrief) : "no social account was read", sales_and_reputation: marketBrief(market), not_read: pack.gaps.slice(0, 12) }, 60_000, 40),
  });
  const j = obj(r?.json);
  if (r && asStr(j.summary, 3000)) {
    pack.understanding = {
      summary: asStr(j.summary, 2400), what_it_sells: sList(j.what_it_sells, 12, 200), who_it_talks_to: sList(j.who_it_talks_to, 8, 300), promise_as_communicated: asStr(j.promise_as_communicated, 800), tone_of_voice: asStr(j.tone_of_voice, 800),
      narratives_used: asArr(j.narratives_used).map((x) => ({ narrative: asStr(obj(x).narrative, 240), where_seen: asStr(obj(x).where_seen, 200), evidence: asStr(obj(x).evidence, 400) })).filter((x) => x.narrative).slice(0, 8),
      channels: asArr(j.channels).map((x) => ({ channel: asStr(obj(x).channel, 80), what_the_brand_does: asStr(obj(x).what_the_brand_does, 600), how_it_lands: asStr(obj(x).how_it_lands, 600) })).filter((x) => x.channel).slice(0, 12),
      sales_touchpoints: asArr(j.sales_touchpoints).map((x) => ({ touchpoint: asStr(obj(x).touchpoint, 120), state: asStr(obj(x).state, 500) })).filter((x) => x.touchpoint).slice(0, 10),
      hits: sList(j.hits, 8), misses: sList(j.misses, 8), open_questions: sList(j.open_questions, 6),
    };
  }
  return pack;
}

function brandMd(p: BrandPack): string {
  const s = p.scan, u = p.understanding;
  let md = `## ${p.name}\n\n`;
  if (u) md += `${u.summary}\n\n**Promise as communicated.** ${u.promise_as_communicated}\n\n**Tone of voice.** ${u.tone_of_voice}\n\n`;
  md += `### Website\n\n`;
  if (!s.pages_crawled) md += `The website was not read${p.url ? ` (${p.url})` : " — no address is known"}.\n\n`;
  else {
    md += `${s.pages_crawled} pages read from ${s.url} (${s.method}). ${nf(s.site?.words_total)} words of copy; platform: ${s.site?.cms?.[0]?.name ?? "not identified"}; technical health ${s.tech?.score ?? "—"}/100${p.pagespeed?.mobile?.performance != null ? `; mobile speed score ${p.pagespeed.mobile.performance}/100 (PageSpeed Insights)` : ""}.\n\n`;
    md += mdTable(["Page type", "Pages", "Words", "Avg words"], (s.content?.by_kind ?? []).slice(0, 8).map((k) => [k.kind, k.pages, nf(k.words), k.avg_words]));
    if (s.narrative?.claims?.length) md += `\n**Claims the site makes**\n\n${bullets(s.narrative.claims.slice(0, 8).map((x) => `“${x}”`))}\n`;
    if (s.narrative?.top_terms?.length) md += `\n**Words the site uses most** — ${s.narrative.top_terms.slice(0, 24).map((t) => t.text).join(", ")}.\n`;
    if (s.narrative?.ctas?.length) md += `\n**Calls to action** — ${s.narrative.ctas.slice(0, 8).map((t) => `${t.text} (${t.pages})`).join(", ")}.\n`;
  }
  md += `\n### Social media\n\n${p.social.accounts.length ? socialMd(p.social.accounts) : "No social account was read.\n"}`;
  md += `\n### Sales touchpoints, reputation, paid creatives and community\n${blocksMd(marketBlocks(p.name, p.market)) || "\nNothing was read on marketplaces, review sites, ad libraries or communities.\n"}`;
  if (u) {
    if (u.narratives_used.length) md += `\n### Narratives used so far\n\n${mdTable(["Narrative", "Where it is seen", "Evidence"], u.narratives_used.map((n) => [n.narrative, n.where_seen, n.evidence]))}`;
    if (u.channels.length) md += `\n### Channel by channel\n\n${mdTable(["Channel", "What the brand does", "How it lands"], u.channels.map((n) => [n.channel, n.what_the_brand_does, n.how_it_lands]))}`;
    if (u.hits.length) md += `\n### What is working\n\n${bullets(u.hits)}\n`;
    if (u.misses.length) md += `\n### What is not\n\n${bullets(u.misses)}\n`;
    if (u.open_questions.length) md += `\n### What public data cannot answer\n\n${bullets(u.open_questions)}\n`;
  }
  if (p.gaps.length) md += `\n### Not read\n\n${bullets(p.gaps.slice(0, 14))}\n`;
  return md;
}

export async function run(ctx: AgentCtx): Promise<AgentResult> {
  const c = ctx.campaign;
  if (!c.brands.length) throw new Error("The brief names no brand.");
  ctx.log(`${c.brands.length} brand${c.brands.length === 1 ? "" : "s"} to read${c.is_group ? ` for the ${c.brand} group — each is read as its own brand` : ""}: ${c.brands.map((b) => b.name).join(", ")}`);
  // Two brands at a time: each brand's site keeps its own polite pace, and the platform crawlers are separate services.
  const packs: BrandPack[] = new Array(c.brands.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(2, c.brands.length) }, async () => {
    for (;;) {
      const i = next++;
      if (i >= c.brands.length) return;
      const b = c.brands[i];
      // One brand that cannot be read never takes the others down with it.
      packs[i] = await oneBrand(ctx, b).catch((e) => {
        if (ctx.signal?.aborted) throw e;
        ctx.log(`${b.name}: could not be read (${(e as Error).message.slice(0, 200)}) — the other brands carry on`);
        return { name: b.name, url: b.url, category: b.category || c.category, scan: { brand: b.name, url: b.url, pages_crawled: 0 }, social: { accounts: [], league: [], brands: [], platforms: [] }, market: { listings: [], reviews: [], ads: [], mentions: [] },
          pagespeed: null, socials_read: {}, understanding: null, sources: [], gaps: [`${b.name}: nothing could be read — ${(e as Error).message.slice(0, 200)}`] } as BrandPack;
      });
    }
  }));
  const display: Block[] = [];
  const pagesTotal = packs.reduce((s, p) => s + (p.scan.pages_crawled || 0), 0), accounts = packs.flatMap((p) => p.social.accounts);
  display.push({ type: "kpis", items: [
    kpi("Brands read", String(packs.length), c.is_group ? `${c.brand} group` : undefined, "info"),
    kpi("Website pages read", nf(pagesTotal)), kpi("Social accounts read", nf(accounts.length), `${nf(accounts.reduce((s, a) => s + a.posts_sampled, 0))} posts`),
    kpi("Followers across platforms", nf(accounts.reduce((s, a) => s + (a.followers ?? 0), 0)) , accounts.some((a) => a.followers == null) ? "some platforms gave no count" : undefined),
    kpi("Paid creatives found", nf(packs.reduce((s, p) => s + p.market.ads.reduce((x, a) => x + (Number(a.ads_read) || 0), 0), 0))),
    kpi("Reviews read", nf(packs.reduce((s, p) => s + p.market.reviews.reduce((x, a) => x + (Number(a.reviews_sampled) || 0), 0), 0))),
  ] });
  if (!packs.some((p) => p.understanding)) display.push({ type: "note", tone: "warn", text: "No model key is configured (or the model call failed), so this document holds the measured facts only — the reading of what they mean is not written." });
  for (const p of packs) {
    if (packs.length > 1) display.push({ type: "note", tone: "info", text: `${p.name} — ${p.url || "no website known"}` });
    if (p.understanding?.hits.length) display.push({ type: "list", title: `${p.name} — what is working`, items: p.understanding.hits, tone: "good" });
    if (p.understanding?.misses.length) display.push({ type: "list", title: `${p.name} — what is not`, items: p.understanding.misses, tone: "bad" });
    display.push(...socialBlocks(`${p.name} — social accounts`, p.social.accounts));
    if (p.scan.narrative?.top_terms?.length) display.push({ type: "cloud", title: `${p.name} — the words its website uses most`, words: p.scan.narrative.top_terms.slice(0, 50).map((t) => ({ text: t.text, weight: t.weight })) });
    if (p.scan.narrative?.tone?.length) display.push({ type: "chart", title: `${p.name} — tone markers in the site copy`, note: "Occurrences per 1,000 words of the site's own copy, by family of words.", spec: { type: "hbar", data: p.scan.narrative.tone.filter((t) => t.hits > 0).slice(0, 8).map((t) => ({ name: cap(t.tone), value: t.per_1000_words })), x: "name", series: [{ key: "value", label: "per 1,000 words" }] } });
    display.push(...marketBlocks(p.name, p.market), ...techBlocks(p.name, p.scan));
  }
  const gaps = packs.flatMap((p) => p.gaps), sources = packs.flatMap((p) => p.sources);
  const markdown = `# Brand understanding — ${c.brand}\n\n${c.is_group ? `${c.brand} is read here as ${packs.length} separate brands: ${packs.map((p) => p.name).join(", ")}. Each section below stands on its own; the group view is built in the audit and the strategy.\n\n` : ""}` +
    `_Everything below was read from public sources on ${new Date().toISOString().slice(0, 10)}: the brand's own website (crawled at visitor pace, robots.txt obeyed), its public social profiles, marketplace search results, review listings, the public ad libraries and community posts. Figures are as the platforms showed them on that date._\n\n` +
    packs.map(brandMd).join("\n---\n\n");
  return { output: { brands: packs, display, coverage: { sources, gaps }, read_on: new Date().toISOString().slice(0, 10) }, markdown, mode: packs.some((p) => p.understanding) ? "llm" : "rules" };
}
export { pc };
