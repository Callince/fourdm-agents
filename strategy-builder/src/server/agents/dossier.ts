import type { AgentCtx } from "./types";
import { asArr, asStr, briefBlock, clip, obj } from "./shared";
import { marketBrief, scanBrief, socialBrief } from "./kit";
import type { BrandPack } from "./brand";
import type { BrandAudit } from "./audit";
import type { Rival } from "./competitors";
import type { FirstPartySummary } from "../connect/catalog";

/**
 * The research dossier: everything the research agents measured, plus the brand's own first-party data pulled before
 * the run, in one block every strategy builder reads.
 * It is built only from stored agent outputs (no clock, no random order), so it is byte-identical for every builder
 * of a run — which is what lets the model provider cache it: the first builder pays for it, the rest read it cheaply.
 */
export function buildDossier(ctx: AgentCtx): { text: string; brands: BrandPack[]; audits: BrandAudit[]; rivals: Rival[]; firstParty: FirstPartySummary[]; has: { brand: boolean; audit: boolean; competitors: boolean; category: boolean; firstParty: boolean } } {
  const c = ctx.campaign;
  const fp = ctx.firstParty?.summaries ?? [], fpGaps = ctx.firstParty?.gaps ?? [];
  const brands = asArr(ctx.prior.brand?.output?.brands) as BrandPack[];
  const audits = asArr(ctx.prior.audit?.output?.brands) as BrandAudit[];
  const comp = obj(ctx.prior.competitors?.output);
  const rivals = asArr(comp.competitors) as Rival[];
  const cat = obj(ctx.prior.category?.output);
  const demand = obj(cat.demand), news = obj(cat.news);
  const d = {
    brief: briefBlock(c),
    uploaded_documents: ctx.documents.map((x) => ({ file: x.filename, analysis: x.analysis })).filter((x) => x.analysis).slice(0, 5),
    read_on: asStr(ctx.prior.brand?.output?.read_on) || undefined,
    brands: brands.map((p) => {
      const a = audits.find((x) => x.name === p.name);
      return {
        name: p.name, category: p.category, understanding: p.understanding ?? "not written (no model was available)",
        website: p.scan.pages_crawled ? scanBrief(p.scan, 1500) : "the website was not read", page_speed_mobile: p.pagespeed?.mobile ?? "not measured",
        social_accounts: p.social.accounts.length ? p.social.accounts.map(socialBrief) : "no social account was read", sales_reputation_paid_community: marketBrief(p.market),
        audit: a ? { score: a.score ? { overall: a.score.score, measured_share_of_weight: a.score.coverage, dimensions: a.score.dimensions.map((x) => ({ dimension: x.dimension, score: x.score })) } : null, verdict: a.verdict || undefined,
          asset_inventory: a.assets.map((x) => `${x.asset}: ${x.present ? "present" : "absent"} — ${x.measure}`), message_consistency: a.consistency, findings: a.findings, communication: a.communication, strengths: a.strengths, weaknesses: a.weaknesses, risks: a.risks } : "not audited",
        not_read: p.gaps.slice(0, 10),
      };
    }),
    competitors: rivals.length ? {
      scoring_method: asStr(comp.method, 600), scores: asArr(comp.scores).map(obj).map((s) => ({ name: s.name, tier: s.tier, is_brief_brand: s.is_brand, score: s.score, rank: s.rank, of: s.of, strongest: s.strongest, weakest: s.weakest })),
      set: rivals.map((x) => ({ name: x.name, tier: x.tier, basis: x.basis, competes_with: x.for_brand || undefined, reading: x.reading ?? undefined, words_only_it_uses: x.distinct_terms.slice(0, 8), pages_read: x.scan?.pages_crawled ?? 0,
        technical_score: x.scan?.tech?.score ?? null, site_words: x.scan?.site?.words_total ?? null, blog_pages: x.scan?.content?.blog_pages ?? null, page_speed_mobile: x.pagespeed?.mobile?.performance ?? null, claims: x.scan?.narrative?.claims?.slice(0, 3),
        social: x.accounts.map((a) => ({ platform: a.platform, followers: a.followers, posts_per_week: a.posts_per_week, engagement_rate: a.engagement_rate, median_interactions: a.median_interactions, avg_views: a.avg_views, formats: a.formats.slice(0, 3).map((f) => `${f.format} ${Math.round((f.share ?? 0) * 100)}%`), themes: a.themes.slice(0, 6).map((t) => t.text), best_post: a.top_posts[0] ? `${a.top_posts[0].text.slice(0, 140)} (${a.top_posts[0].interactions} interactions)` : undefined })),
        ads: x.market?.ads?.map((a) => ({ library: a.platform, ads: a.ads_read, themes: asArr(a.themes).slice(0, 6) })) })),
      insight: comp.insight ?? undefined, vocabulary_every_brand_shares: asArr(comp.shared_vocabulary).slice(0, 30),
    } : "no competitor was tracked",
    category: Object.keys(cat).length ? {
      name: cat.category, customer_search_terms: cat.head_terms, insight: cat.insight ?? "not written",
      search_demand: Object.keys(demand).length ? { basis: demand.basis, year_on_year: demand.yoy, two_year_compound: demand.cagr_2y, peak_months: demand.peak_months, low_months: demand.low_months, projection: demand.horizons, by_term: asArr(demand.by_keyword).slice(0, 12) } : "no search-demand history",
      share_of_news_voice: asArr(news.brand_voice).map(obj).map((v) => ({ brand: v.brand, articles_12m: v.articles_12m, share: v.share_of_voice })), recent_headlines: asArr(news.headlines).slice(0, 20).map((h) => `${asStr(obj(h).date)} · ${asStr(obj(h).source)} · ${asStr(obj(h).title, 160)}`),
      word_cloud: asArr(cat.cloud).slice(0, 45).map((w) => asStr(obj(w).text)),
    } : "the category was not tracked",
    // The brand's own accounts, pulled through Windsor.ai before the run: measured, not estimated.
    first_party_data: fp.length ? {
      basis: "Measured by the brand's own connected accounts (read through Windsor.ai). Recent totals cover the last 90 days; months run back about a year, the newest month partial.",
      sources: fp.map((s) => ({ source: s.label, accounts: s.accounts, pulled_on: s.pulled_at.slice(0, 10), recent_period: s.recent_period, recent_totals: s.recent, by_month: s.months, breakdowns: s.tables.map((t) => ({ title: t.title, columns: t.columns, rows: t.rows })), notes: s.notes })),
      not_usable: fpGaps.length ? fpGaps : undefined,
    } : fpGaps.length ? { not_usable: fpGaps } : "no first-party account (GA4, Search Console, ad accounts, social pages) is connected for this brand",
  };
  return { text: `RESEARCH DOSSIER — measured facts and readings from the research agents and the brand's own connected accounts. This is the only source of facts.\n${clip(d, 150_000, 40)}`, brands, audits, rivals, firstParty: fp,
    has: { brand: brands.length > 0, audit: audits.length > 0, competitors: rivals.length > 0, category: Object.keys(cat).length > 0, firstParty: fp.length > 0 } };
}
