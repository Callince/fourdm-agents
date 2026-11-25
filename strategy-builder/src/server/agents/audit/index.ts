import "server-only";
import type { Block } from "@/lib/strategy";
import type { AgentCtx, AgentResult } from "../types";
import { asArr, asStr, briefBlock, bullets, clip, mdTable, obj, STYLE } from "../shared";
import { cap, kpi, marketBrief, nf, pc, scanBrief, sList, socialBrief } from "../kit";
import { metricsOf, scoreBlocks, type ScoreOut, type Scored } from "../metrics";
import type { BrandPack } from "../brand";

type Asset = { asset: string; present: boolean; measure: string; reading: string };
export type BrandAudit = {
  name: string; score: Scored | null; assets: Asset[]; consistency: { website_vs_social: number | null; website_vs_ads: number | null; shared_terms: string[]; only_site: string[]; only_social: string[] };
  metrics: Record<string, number | null>;
  verdict: string; findings: { area: string; finding: string; evidence: string; severity: string }[]; communication: { channel: string; message: string; consistent: string; note: string }[];
  strengths: string[]; weaknesses: string[]; risks: string[]; quick_wins: string[];
};

const SYSTEM = `${STYLE}

You are auditing a brand's digital assets and communication. The scores and tables were computed in code from what was read; your job is the judgement: what the numbers mean, where the communication is consistent and where it breaks, and what is at risk.
Every finding must point at a figure or a quoted line from the input. Do not audit an asset that the input says was not read — list it under what could not be audited instead.
Return JSON:
{"verdict": string (90–140 words: the state of the brand's digital presence in plain words, naming the score and what drives it),
 "findings": [{"area": "Website"|"Technical"|"Content"|"Social"|"Paid creatives"|"PR"|"Sales touchpoints"|"Reputation"|"Community", "finding": string, "evidence": string (the figure or quote), "severity": "high"|"medium"|"low"}] (8–14),
 "communication": [{"channel": string, "message": string (what the brand says there, quoted where possible), "consistent": "yes"|"partly"|"no", "note": string}],
 "strengths": [string], "weaknesses": [string], "risks": [string], "quick_wins": [string — a fix a team can make inside 30 days, with the figure it addresses]}`;

/** Share of A's leading terms that also lead in B (0–1); null when either side is empty. */
function overlap(a: string[], b: string[]): number | null {
  if (a.length < 5 || b.length < 5) return null;
  const B = new Set(b);
  return Math.round((a.filter((x) => B.has(x)).length / a.length) * 100) / 100;
}

export async function run(ctx: AgentCtx): Promise<AgentResult> {
  const c = ctx.campaign;
  const packs = asArr(ctx.prior.brand?.output?.brands) as BrandPack[];
  if (!packs.length) {
    return { output: { brands: [], display: [{ type: "note", tone: "warn", text: "Brand understanding has not produced a result yet, so there is nothing to audit. Re-run Brand understanding, then this agent." }], coverage: { sources: [], gaps: ["Brand understanding has no result."] } },
      markdown: `# Brand audit — ${c.brand}\n\n_Brand understanding has not produced a result yet, so there is nothing to audit._\n`, mode: "rules" };
  }
  const score = await ctx.py<ScoreOut>("sb_score", { entities: packs.map((p) => ({ name: p.name, is_brand: true, metrics: metricsOf({ scan: p.scan, accounts: p.social.accounts, market: p.market, pagespeed: p.pagespeed }) })) }, 60_000);
  const audits: BrandAudit[] = [];
  for (const p of packs) {
    const m = metricsOf({ scan: p.scan, accounts: p.social.accounts, market: p.market, pagespeed: p.pagespeed });
    const site = (p.scan.narrative?.top_terms ?? []).slice(0, 40).map((t) => t.text);
    const social = [...new Set(p.social.accounts.flatMap((a) => a.themes.slice(0, 20).map((t) => t.text)))].slice(0, 40);
    const ads = [...new Set(asArr(p.market.ads).flatMap((a) => asArr(obj(a).themes).map((t) => asStr(t))))].slice(0, 30);
    const S = new Set(social);
    const A = (asset: string, present: boolean, measure: string, reading = ""): Asset => ({ asset, present, measure, reading });
    const acc = (k: string) => p.social.accounts.find((a) => a.platform === k);
    const assets: Asset[] = [
      A("Website", !!p.scan.pages_crawled, p.scan.pages_crawled ? `${p.scan.pages_crawled} pages, ${nf(p.scan.site?.words_total)} words, technical ${p.scan.tech?.score ?? "—"}/100` : "not read"),
      A("Blog / content pages", (p.scan.content?.blog_pages ?? 0) > 0, `${p.scan.content?.blog_pages ?? 0} article pages found`),
      ...(["instagram", "facebook", "youtube", "linkedin", "x", "tiktok", "pinterest", "threads"] as const).map((k) => {
        const a = acc(k);
        return A(cap(k === "x" ? "X (Twitter)" : k), !!a, a ? `${nf(a.followers)} followers, ${a.posts_per_week ?? "—"} posts/week, engagement ${pc(a.engagement_rate, 2)}` : p.socials_read[k] ? "profile found but not read" : "no profile found");
      }),
      A("Marketplaces", p.market.listings.some((l) => (Number(l.own_listings) || 0) > 0), p.market.listings.length ? p.market.listings.map((l) => `${asStr(l.platform)}: ${nf(l.own_listings)} own listings in ${nf(l.results_read)} results`).join("; ") : "not read"),
      A("Reviews", p.market.reviews.length > 0, p.market.reviews.length ? p.market.reviews.map((r) => `${asStr(r.platform)} ${r.rating_overall == null ? "—" : nf(r.rating_overall, 1)}★ (${nf(r.reviews_total)})`).join("; ") : "none read"),
      A("Paid creatives", p.market.ads.some((a) => (Number(a.ads_read) || 0) > 0), p.market.ads.length ? p.market.ads.map((a) => `${asStr(a.platform)}: ${nf(a.ads_read)} ads`).join("; ") : "none found in the public ad libraries"),
      A("Community conversations", p.market.mentions.some((x) => (Number(x.mentions) || 0) > 0), p.market.mentions.length ? p.market.mentions.map((x) => `${asStr(x.platform)}: ${nf(x.mentions)} posts mention the brand`).join("; ") : "not read"),
      A("Measurement", (p.scan.site?.tracking?.length ?? 0) > 0, p.scan.site?.tracking?.length ? p.scan.site.tracking.slice(0, 6).join(", ") : "no analytics tag seen in the page HTML"),
    ];
    const sc = score.entities.find((e) => e.name === p.name) ?? null;
    const a: BrandAudit = { name: p.name, score: sc, assets, metrics: m,
      consistency: { website_vs_social: overlap(site, social), website_vs_ads: overlap(ads, site), shared_terms: site.filter((x) => S.has(x)).slice(0, 15), only_site: site.filter((x) => !S.has(x)).slice(0, 12), only_social: social.filter((x) => !site.includes(x)).slice(0, 12) },
      verdict: "", findings: [], communication: [], strengths: [], weaknesses: [], risks: [], quick_wins: [] };
    const r = await ctx.llm({ system: SYSTEM, json: true, prompt: clip({ brief: briefBlock(c), brand: p.name,
      score: sc ? { overall: sc.score, measured_share_of_weight: sc.coverage, dimensions: sc.dimensions.map((d) => ({ dimension: d.dimension, score: d.score, metrics: d.metrics.map((x) => ({ metric: x.metric, value: x.value, score: x.score })) })), method: score.method } : null,
      asset_inventory: assets, message_consistency: { ...a.consistency, how_measured: "share of the website's 40 most-used terms that are also among the leading terms of the social captions / of the ad copies" },
      website: p.scan.pages_crawled ? scanBrief(p.scan, 2000) : "not read", page_speed_mobile: p.pagespeed?.mobile ?? "not measured", social_accounts: p.social.accounts.map(socialBrief), sales_reputation_paid_community: marketBrief(p.market),
      already_understood: p.understanding ? { narratives: p.understanding.narratives_used, hits: p.understanding.hits, misses: p.understanding.misses } : undefined, not_read: p.gaps.slice(0, 12) }, 60_000, 40) });
    const j = obj(r?.json);
    if (r && asStr(j.verdict, 3000)) {
      a.verdict = asStr(j.verdict, 2000);
      a.findings = asArr(j.findings).map((x) => ({ area: asStr(obj(x).area, 40), finding: asStr(obj(x).finding, 500), evidence: asStr(obj(x).evidence, 400), severity: ["high", "medium", "low"].includes(asStr(obj(x).severity)) ? asStr(obj(x).severity) : "medium" })).filter((x) => x.finding).slice(0, 16);
      a.communication = asArr(j.communication).map((x) => ({ channel: asStr(obj(x).channel, 60), message: asStr(obj(x).message, 400), consistent: asStr(obj(x).consistent, 10), note: asStr(obj(x).note, 400) })).filter((x) => x.channel).slice(0, 12);
      a.strengths = sList(j.strengths, 8); a.weaknesses = sList(j.weaknesses, 8); a.risks = sList(j.risks, 6); a.quick_wins = sList(j.quick_wins, 8);
    }
    audits.push(a);
  }
  const display: Block[] = [{ type: "kpis", items: audits.flatMap((a) => [kpi(`${a.name} — brand score`, a.score?.score == null ? "—" : `${a.score.score}/100`, a.score ? `measured on ${Math.round(a.score.coverage * 100)}% of the weight` : undefined, a.score?.score == null ? undefined : a.score.score >= 65 ? "good" : a.score.score >= 45 ? "warn" : "bad"),
    kpi(`${a.name} — assets present`, `${a.assets.filter((x) => x.present).length} of ${a.assets.length}`), kpi(`${a.name} — site and social say the same thing`, pc(a.consistency.website_vs_social, 0), "share of leading site terms also leading in captions")]).slice(0, 9) }];
  if (audits.length > 1) display.push({ type: "chart", title: `${c.brand} — brand score by brand`, note: "Scored against fixed reference ranges at this stage; the competitive track re-scores every brand against its competitors.", spec: { type: "hbar", data: audits.map((a) => ({ name: a.name, score: a.score?.score ?? 0 })), x: "name", series: [{ key: "score", label: "Brand score" }], unit: "/100" } });
  for (const a of audits) {
    if (a.score) display.push(...scoreBlocks(`${a.name} — brand score`, a.score, "Scored against fixed reference ranges (the competitors are not in yet)."));
    display.push({ type: "table", title: `${a.name} — asset inventory`, columns: ["Asset", "Present", "What was measured"], rows: a.assets.map((x) => [x.asset, x.present ? "Yes" : "No", x.measure]) });
    if (a.findings.length) display.push({ type: "table", title: `${a.name} — audit findings`, columns: ["Area", "Severity", "Finding", "Evidence"], rows: [...a.findings].sort((x, y) => "hml".indexOf(x.severity[0]) - "hml".indexOf(y.severity[0])).map((f) => [f.area, cap(f.severity), f.finding, f.evidence]) });
    if (a.quick_wins.length) display.push({ type: "list", title: `${a.name} — fixes inside 30 days`, items: a.quick_wins, tone: "good" });
    if (a.risks.length) display.push({ type: "list", title: `${a.name} — risks`, items: a.risks, tone: "warn" });
  }
  const wrote = audits.some((a) => a.verdict);
  if (!wrote) display.splice(1, 0, { type: "note", tone: "warn", text: "No model was available, so the audit holds the computed scores and inventories only — the findings are not written." });
  let md = `# Brand audit — ${c.brand}\n\n_${score.method}_\n\n`;
  if (audits.length > 1) md += `## Group view\n\n${mdTable(["Brand", "Score", "Measured share", "Strongest", "Weakest", "Assets present"], audits.map((a) => [a.name, a.score?.score ?? "—", a.score ? pc(a.score.coverage, 0) : "—", a.score?.strongest.join(", ") ?? "", a.score?.weakest.join(", ") ?? "", `${a.assets.filter((x) => x.present).length}/${a.assets.length}`]))}\n`;
  for (const a of audits) {
    md += `\n## ${a.name}\n\n${a.verdict ? a.verdict + "\n\n" : ""}**Brand score: ${a.score?.score ?? "—"}/100**${a.score ? ` (measured on ${pc(a.score.coverage, 0)} of the weight)` : ""}\n\n`;
    if (a.score) md += mdTable(["Dimension", "Weight", "Score", "Measured"], a.score.dimensions.map((d) => [d.dimension, pc(d.weight, 0), d.score ?? "not measured", d.metrics.map((x) => `${x.metric.replace(/_/g, " ")}: ${nf(x.value, x.value < 1 ? 4 : 2)}`).join("; ")]));
    md += `\n### Asset inventory\n\n${mdTable(["Asset", "Present", "Measured"], a.assets.map((x) => [x.asset, x.present ? "Yes" : "No", x.measure]))}`;
    md += `\n### Is the message the same everywhere?\n\n${a.consistency.website_vs_social == null ? "Not enough text was read on both the site and social to compare." : `${pc(a.consistency.website_vs_social, 0)} of the website's leading terms also lead in the social captions${a.consistency.website_vs_ads != null ? `; ${pc(a.consistency.website_vs_ads, 0)} of the ad-copy themes appear among the site's leading terms` : ""}.`}` +
      `${a.consistency.shared_terms.length ? ` Shared: ${a.consistency.shared_terms.join(", ")}.` : ""}${a.consistency.only_site.length ? ` Only on the site: ${a.consistency.only_site.join(", ")}.` : ""}${a.consistency.only_social.length ? ` Only on social: ${a.consistency.only_social.join(", ")}.` : ""}\n`;
    if (a.communication.length) md += `\n${mdTable(["Channel", "What it says", "Consistent", "Note"], a.communication.map((x) => [x.channel, x.message, x.consistent, x.note]))}`;
    if (a.findings.length) md += `\n### Findings\n\n${mdTable(["Area", "Severity", "Finding", "Evidence"], a.findings.map((f) => [f.area, f.severity, f.finding, f.evidence]))}`;
    for (const [h, l] of [["Strengths", a.strengths], ["Weaknesses", a.weaknesses], ["Risks", a.risks], ["Fixes inside 30 days", a.quick_wins]] as const) if (l.length) md += `\n### ${h}\n\n${bullets(l)}\n`;
  }
  return { output: { brands: audits, method: score.method, display, coverage: { sources: ["Brand understanding (site scan, social, marketplaces, reviews, ads, community)"], gaps: packs.flatMap((p) => p.gaps).slice(0, 30) } }, markdown: md, mode: wrote ? "llm" : "rules" };
}
