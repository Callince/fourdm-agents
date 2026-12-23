import fs from "node:fs";
import { sys, tx } from "../../db";
import { parseJson } from "../../llm";
import { displayOf, type Cell } from "../../cells";
import { windowDays } from "@/lib/audit";
import { ADS_SQL, adsParams, capsOf, POSTS_SQL } from "../../market";
import { baselineModel, loadCalibration, type FitResult } from "../../market/calibrate";
import { writeAdTags, writeCommentSentiment } from "../../market/store";
import { categoryKey, entitiesFor, slugOf, type Entity } from "../../market/util";
import { asArr, asStr, briefBlock, bullets, clip, idGen, mdTable, obj, STYLE } from "../shared";
import { AGENT_META, type AgentCtx, type AgentResult, type Action, type Evidence, type Gate } from "../types";

/**
 * S8 · Competitor modelling (SPEC "Competitor modelling and the accuracy framework").
 *
 *  observed, exact   active ads, formats, run days, new creatives per week, posting rate, engagement, themes
 *                    (tagging ladder: rules → local model → a model only for the ~10% the local step is unsure of)
 *  modelled          monthly spend — a low–high RANGE from the spend model, never a point; who outspends whom — a rank,
 *                    shown only when pairwise accuracy on held-out brands is ≥ 90%; organic traffic — a range
 *
 * The display rules are applied mechanically by `pam.spendmodel.display_rules`: below target → "directional"; fewer
 * than 8 calibration brands → "not calibrated" and no spend range at all; drift over 10 points → paused; and when the
 * brief has not agreed to modelled data, modelled figures are computed but not shown, and not registered as cells.
 */
type Tagged = { id: string; kind: string; theme: string | null; offer: string | null; hook: string | null; tone: string | null; sentiment: number | null; method: string; confidence: number; unsure: boolean };
type TagRun = { items: Tagged[]; unsure_ids: string[]; stats: { n: number; by_method: { rules: number; local: number }; unsure: number; unsure_share: number | null }; theme_labels: Record<string, string> };
type Block = { active_ads: number; total_ads: number; new_per_week: number | null; run_days_median: number | null; formats: Record<string, number>; placements?: Record<string, number>; capped: boolean };
type Share = { name: string; ads: number; share: number };
/** What ran in the audit's own period (the brief's dates) — see `period_view` in python/pam/market. */
type Period = {
  start: string; end: string; ads: number; meta_ads: number; google_ads: number; versions: number; new_ads: number; new_per_week: number | null; undated: number;
  weekly: { week: string; new_ads: number; versions: number }[];
  pages: { page: string; ads: number; versions: number; live_now: number; own: boolean; url: string }[]; pages_total?: number;
  campaigns: { landing: string; objective: string; platforms: string[]; ads: number; versions: number; first: string | null; last: string; median_run_days: number | null; live_now: number; top_format: string; theme: string; example: string; pages: number }[]; campaigns_total?: number;
  signals: { objectives: Share[]; languages: Share[]; places: Share[]; placements: Share[] };
  outcomes: { median_run_days: number | null; long_running: number; scaled: number; still_live: number; longest: { headline: string; days: number; versions: number; live_now: boolean; format: string; objective: string }[] };
};
type Profile = {
  period?: Period;
  name: string; key: string; is_brand: boolean; meta: Block; google: Block; organic: { platforms: { platform: string; posts: number; posts_per_week: number; engagement_rate: number | null; followers: number | null; engagements: number }[]; engagements: number };
  themes: { theme: string; share: number; ads: number }[]; offers: { offer: string; ads: number }[]; hooks: { hook: string; share: number }[]; tone: string | null; footprint: { meta: Record<string, unknown>; google: Record<string, unknown> }; pillars_present: number;
};
type Profiles = { profiles: Record<string, Profile>; sov: { ad: { name: string; key: string; is_brand: boolean; value: number; share: number | null }[]; period?: { name: string; key: string; is_brand: boolean; value: number; share: number | null; versions: number; share_versions: number | null }[] }; completeness: number | null; records: number; theme_agreement: number | null; theme_check_items: number; tag_methods: Record<string, number> };
type Traffic = { targets: { key: string; low: number | null; high: number | null; mid: number | null; sources_used: string[]; corrected: boolean }[]; category: { brands: number; bias: number | null; error_pct: number | null; corrected: boolean; note: string } };

const THEME_FALLBACK: Record<string, string> = { other: "Other" };
const pctOf = (v: number | null | undefined) => (v == null ? null : v * 100);
const sig2 = (v: number, round: (x: number) => number) => { if (!(v > 0)) return v; const e = 10 ** (Math.floor(Math.log10(v)) - 1); return round(v / e) * e; };

/**
 * The audit period, brand by brand: how many ads ran and from how many advertiser accounts, the weekly rhythm of new
 * creatives, the campaigns the ads group into, what the ads show about who they were for, and how long they were kept.
 * Counts are observed. "Campaign", "objective" and "outcome" are INFERRED from what an ad itself shows — the libraries
 * publish no campaign structure, targeting or result for commercial ads outside the EU, and the text says so.
 */
function periodSections(everyone: { name: string; cell: string; is_brand: boolean; period: Period | null }[], tok: (id: string, fb?: string) => string): string[] {
  const withP = everyone.filter((e) => e.period);
  if (!withP.length) return [];
  const p0 = withP[0].period!;
  const pct = (v: number) => `${(v * 100).toFixed(0)}%`;
  const list = (xs: Share[], n = 3) => xs.slice(0, n).map((x) => `${x.name} ${pct(x.share)}`).join(", ") || "—";
  const out: string[] = [];
  out.push(`### The audit period (${p0.start} to ${p0.end}): how much each brand ran (observed)\n${mdTable(["Brand", "Ads live in the period", "Meta", "Google", "Creative versions", "Advertiser pages (Meta)", "Started in the period", "New ads / week", "Share of ads", "Share of versions"],
    withP.map((e) => [`${e.name}${e.is_brand ? " (the brand)" : ""}`, tok(`S8.period.ads.${e.cell}`), tok(`S8.period.meta.${e.cell}`), tok(`S8.period.google.${e.cell}`), tok(`S8.period.versions.${e.cell}`), tok(`S8.period.pages.${e.cell}`), tok(`S8.period.new.${e.cell}`), tok(`S8.period.new_per_week.${e.cell}`), tok(`S8.period.sov.${e.cell}`), tok(`S8.period.sov_versions.${e.cell}`)]))}\n` +
    `An ad counts when it was running on at least one day of the period. A creative version is one of the variants Meta groups under a single library entry. These are counts of advertising seen, not of money: a brand with fewer, heavily funded ads is under-stated by any count.`);
  const pages = withP.filter((e) => e.period!.pages.length);
  if (pages.length) out.push(`### Advertiser accounts on Meta\n${mdTable(["Brand", "Page", "Whose", "Ads in the period", "Creative versions", "Live now"],
    pages.flatMap((e) => e.period!.pages.slice(0, 6).map((g, i) => [i ? "" : e.name, g.page, g.own ? "its own" : "dealer / regional / partner", g.ads, g.versions, g.live_now])))}\n` +
    `Each brand's own Page is read in full, then its busiest dealer or regional pages; smaller pages are counted from the keyword search only.`);
  const wk = [...new Set(withP.flatMap((e) => e.period!.weekly.map((w) => w.week)))].sort();
  if (wk.length) out.push(`### New ads started per week\n${mdTable(["Week starting", ...withP.map((e) => e.name)], wk.map((w) => [w, ...withP.map((e) => e.period!.weekly.find((x) => x.week === w)?.new_ads ?? 0)]))}`);
  const camps = withP.filter((e) => !e.is_brand && e.period!.campaigns.length);
  if (camps.length) out.push(`### Campaigns the ads group into (inferred)\n${mdTable(["Brand", "Destination", "Aim (from the button)", "Ads", "Versions", "First seen", "Last seen", "Median run (days)", "Live now", "Format", "Example"],
    camps.flatMap((e) => e.period!.campaigns.slice(0, 5).map((g, i) => [i ? "" : e.name, g.landing, g.objective, g.ads, g.versions, g.first ?? "—", g.last, g.median_run_days == null ? "—" : Math.round(g.median_run_days), g.live_now, g.top_format || "—", clip(g.example, 70) || "—"])))}\n` +
    `Inferred: ads that send people to the same destination with the same kind of button are treated as one campaign. The libraries do not publish a competitor's real campaigns, ad sets or budgets.`);
  const sig = withP.filter((e) => !e.is_brand && e.period!.ads > 0);
  if (sig.length) out.push(`### Who the ads appear to be for (signals the ads carry)\n${mdTable(["Brand", "Aim (share of ads)", "Language of the copy", "Places named in copy or page", "Where on Meta"],
    sig.map((e) => [e.name, list(e.period!.signals.objectives), list(e.period!.signals.languages), list(e.period!.signals.places, 4), list(e.period!.signals.placements, 4)]))}\n` +
    `These are read off the ads: the button, the script the copy is written in, towns and states named, and the placements Meta lists. Age, gender, interest and custom-audience targeting are not published for commercial ads outside the EU, so they are not shown — an absence of data, not an absence of targeting.`);
  const oc = withP.filter((e) => !e.is_brand && e.period!.ads > 0);
  if (oc.length) out.push(`### What they kept running (outcome proxies)\n${mdTable(["Brand", "Median run (days)", "Ran 30 days or more", "Scaled to 3+ versions", "Still live", "Longest-running ad"],
    oc.map((e) => { const o = e.period!.outcomes, top = o.longest[0]; return [e.name, tok(`S8.period.run.${e.cell}`), o.long_running, o.scaled, o.still_live, top ? `${clip(top.headline, 60) || "(no text)"} — ${top.days} days, ${top.versions} version(s), ${top.objective}` : "—"]; }))}\n` +
    `No library publishes a competitor's leads, sales or cost per result. What can be seen is what an advertiser chose to keep paying for: an ad kept for a month or more, or multiplied into several versions, is the nearest public sign that it worked. It is a proxy, and is labelled as one.`);
  return out;
}

export async function run(ctx: AgentCtx): Promise<AgentResult> {
  const c = ctx.campaign, cur = ctx.currency, demo = !!c.is_demo;
  const caps = capsOf(c, ctx.caps);
  const { brand, competitors } = entitiesFor(c, ctx.caps.competitors);
  const ents: Entity[] = [brand, ...competitors], keys = ents.map((e) => e.key);
  const cid = (e: { name: string }) => slugOf(e.name);
  const gaps: string[] = [], sources: string[] = [];
  const market = ctx.prior.market?.output as { partial?: boolean; pulls?: { key: string; kind: string; ok: boolean; note: string; items: number }[] } | undefined;
  if (!ctx.prior.market) gaps.push("The market stage (S3) has no finished run — this stage reads whatever the shared store already holds.");
  const aParams = adsParams(keys, demo, brand.key, caps);

  // ───────────── 1 · the tagging ladder (only creatives not tagged before, for any brand) ─────────────
  let themeLabels: Record<string, string> = THEME_FALLBACK;
  let mode: "llm" | "rules" = "rules";
  const tagStats = { new_items: 0, rules: 0, local: 0, model: 0, unsure: 0, unsure_share: null as number | null };
  {
    const { path, rows } = await ctx.csv(`select id::text id, 'ad' kind, headline, body as text from (${ADS_SQL("id, headline, body, theme")}) t where theme is null`, aParams);
    if (!rows) fs.rmSync(path, { force: true });
    else {
      const t = await ctx.py<TagRun>("tagging_run", { path, max_model_share: 0.1 }, 180_000);
      themeLabels = t.theme_labels ?? themeLabels;
      const byId = new Map(t.items.map((x) => [x.id, x]));
      const model = new Map<string, string>();
      const ask = t.unsure_ids.slice(0, 80);
      if (ask.length) {
        const texts = await sys<{ id: string; headline: string; body: string }>(`select id::text id, headline, body from market_ads where id = any($1::bigint[])`, [ask.map(Number)]);
        const r = await ctx.llm({
          task: "tag_public", firstParty: false, json: true,
          system: `You label public advertising copy with ONE theme each. The copy may be English or Hinglish (romanised Hindi). Choose only from these theme keys: ${Object.entries(themeLabels).map(([k, v]) => `${k} (${v})`).join("; ")}. Use "other" when none fits. Reply as JSON: {"tags": [{"id": string, "theme": string}]}.`,
          prompt: `ADS\n${clip(texts.map((x) => ({ id: x.id, text: `${x.headline} — ${x.body}`.slice(0, 400) })), 16000, 90)}`,
        });
        if (r) {
          for (const x of asArr(obj(parseJson(r.text)).tags)) { const id = asStr(obj(x).id, 40), theme = asStr(obj(x).theme, 40); if (byId.has(id) && ask.includes(id) && theme in themeLabels) model.set(id, theme); }
          if (model.size) mode = "llm";
          ctx.log(`Tagging: the model labelled ${model.size} of the ${ask.length} creatives the local step was unsure about.`);
        }
      }
      await writeAdTags(t.items.map((x) => ({ id: Number(x.id), theme: model.get(x.id) ?? x.theme ?? "other", offer: x.offer, hook: x.hook, tone: x.tone, tag_method: model.has(x.id) ? "model" : x.method, tag_confidence: model.has(x.id) ? 0.8 : x.confidence })));
      Object.assign(tagStats, { new_items: t.stats.n, rules: t.stats.by_method.rules, local: t.stats.by_method.local + (t.stats.unsure - model.size), model: model.size, unsure: t.stats.unsure, unsure_share: t.stats.unsure_share });
      if (t.stats.unsure > model.size) gaps.push(`${t.stats.unsure - model.size} creative(s) the local tagger was unsure about were not sent to a model (${ask.length ? "the model step was unavailable or capped" : "cap"}); they keep the local label, at low confidence.`);
    }
  }
  if (caps.comments > 0) {
    const { path, rows } = await ctx.csv(`select id::text id, 'comment' kind, '' headline, text from market_comments where competitor_key = any($1::text[]) and is_demo = $2 and sentiment_method is null`, [keys, demo]);
    if (!rows) fs.rmSync(path, { force: true });
    else {
      const t = await ctx.py<TagRun>("tagging_run", { path, max_model_share: 0.1 }, 120_000);
      const model = new Map<string, number>();
      const ask = t.unsure_ids.slice(0, 40);
      if (ask.length) {
        const texts = await sys<{ id: string; text: string }>(`select id::text id, text from market_comments where id = any($1::bigint[])`, [ask.map(Number)]);
        const r = await ctx.llm({ task: "tag_public", firstParty: false, json: true,
          system: `You label public comments on brand posts as negative (-1), neutral or an enquiry (0), or positive (1). The comments may be English or Hinglish. Reply as JSON: {"tags": [{"id": string, "sentiment": -1 | 0 | 1}]}.`,
          prompt: `COMMENTS\n${clip(texts.map((x) => ({ id: x.id, text: x.text.slice(0, 300) })), 9000, 50)}` });
        if (r) for (const x of asArr(obj(parseJson(r.text)).tags)) { const id = asStr(obj(x).id, 40), s = obj(x).sentiment; if (ask.includes(id) && (s === -1 || s === 0 || s === 1)) model.set(id, s); }
        if (model.size) mode = "llm";
      }
      await writeCommentSentiment(t.items.map((x) => ({ id: Number(x.id), sentiment: model.get(x.id) ?? x.sentiment, sentiment_method: model.has(x.id) ? "model" : x.method })));
    }
  }

  // ───────────── 2 · observed profiles ─────────────
  const asOfRow = await sys<{ d: string | null }>(`select to_char(max(pulled_at),'YYYY-MM-DD') d from market_ads where competitor_key = any($1::text[]) and is_demo = $2`, [keys, demo]);
  const today = new Date().toISOString().slice(0, 10);
  const asOf = demo ? c.end_date ?? today : asOfRow[0]?.d ?? today;
  const adsCsv = await ctx.csv(ADS_SQL(`competitor_key, platform, ad_id, to_char(first_seen,'YYYY-MM-DD') first_seen, to_char(last_seen,'YYYY-MM-DD') last_seen, active, format, placements::text placements, headline, body, coalesce(theme,'') theme, coalesce(offer,'') offer, coalesce(hook,'') hook, coalesce(tone,'') tone, coalesce(tag_method,'') tag_method, tag_confidence, coalesce(raw->>'designed_theme','') designed_theme, cta, landing_url, coalesce(raw->>'page_name','') page_name, coalesce(raw->>'page_url','') page_url, coalesce(raw->>'page_role','') page_role, coalesce(raw->>'collation_count','1') versions, coalesce(raw->>'cta_type','') cta_type`), aParams);
  const postsCsv = await ctx.csv(POSTS_SQL(`competitor_key, platform, post_id, to_char(date,'YYYY-MM-DD') date, post_type, likes, comments, shares, views, followers`), [keys, demo, caps.fb_posts_each > 0]);
  const prof = await ctx.py<Profiles>("market_profile", { ads_path: adsCsv.path, posts_path: postsCsv.path, entities: ents.map((e) => ({ name: e.name, key: e.key, is_brand: e.is_brand })), end: asOf, window: { start: c.start_date, end: c.end_date }, caps: { meta: caps.meta_ads_each, google: caps.google_ads_each } }, 300_000);
  if (adsCsv.rows) sources.push(`Ad libraries in the shared store: ${adsCsv.rows} ads of ${ents.length} brand(s), as of ${asOf}`);
  else gaps.push("The shared store holds no ads for these brands — activity, themes, share of voice and the spend model have nothing to read.");
  if (postsCsv.rows) sources.push(`Public posts in the shared store: ${postsCsv.rows} from the last six months`);

  // ───────────── 3 · the brand's own first-party figures (observed) ─────────────
  const days = windowDays(c) ?? 0, months = days ? days / 30.44 : null;
  const own = await tx([ctx.tenantId], async (q) => ({
    spend: await q.q<{ platform: string; spend: number }>(`select platform, sum(spend)::float8 spend from fact_daily where campaign_id = $1 and in_window group by 1`, [c.id]).catch(() => []),
    posts: await q.q<{ platform: string; posts: number; engagements: number }>(`select platform, count(*)::int posts, sum(coalesce(likes,0) + coalesce(comments,0) + coalesce(shares,0))::float8 engagements from social_posts where tenant_id = $1 and date between $2::date and $3::date group by 1`, [ctx.tenantId, c.start_date, c.end_date]).catch(() => []),
    followers: await q.q<{ platform: string; followers: number | null }>(`select distinct on (platform) platform, followers from social_rows where tenant_id = $1 and followers is not null and date <= $2::date order by platform, date desc`, [ctx.tenantId, c.end_date]).catch(() => []),
    clicks: await q.one<{ clicks: number | null }>(`select sum(clicks)::float8 clicks from gsc_rows where tenant_id = $1 and date between $2::date and $3::date`, [ctx.tenantId, c.start_date, c.end_date]).catch(() => null),
  }));
  const brandSpendMonthly = own.spend.length && months ? own.spend.reduce((s, x) => s + x.spend, 0) / months : null;
  if (brandSpendMonthly == null) gaps.push("The brand's own spend is not in the canonical tables yet (S4 has not run or found no spend) — the brand is left out of the spend ranking.");
  const brandOrganic = own.posts.map((p) => { const f = own.followers.find((x) => x.platform === p.platform)?.followers ?? null; return { platform: p.platform, posts: p.posts, posts_per_week: days ? Math.round((p.posts / (days / 7)) * 100) / 100 : 0, engagement_rate: f && p.posts ? p.engagements / p.posts / f : null, followers: f, engagements: p.engagements }; });
  const brandClicksMonthly = own.clicks?.clicks != null && months ? own.clicks.clicks / months : null;

  // ───────────── 4 · search presence and organic traffic ─────────────
  const seo = await sys<{ competitor_key: string; source: string; est_traffic: number | null; month: string }>(
    `select distinct on (competitor_key, source) competitor_key, replace(source, 'demo:', '') source, est_traffic, to_char(month,'YYYY-MM') as month from market_seo where competitor_key = any($1::text[]) and is_demo = $2 and est_traffic is not null order by competitor_key, source, month desc`, [keys, demo]);
  const catKey = categoryKey(c.category);
  const traffic = await ctx.py<Traffic>("spendmodel_traffic", { targets: ents.map((e) => ({ key: e.key, sources: Object.fromEntries(seo.filter((s) => s.competitor_key === e.key).map((s) => [s.source, s.est_traffic])) })), calibration: await loadCalibration(demo, cur, true), category_key: catKey }, 60_000);
  if (seo.length) sources.push(`Search presence: ${[...new Set(seo.map((s) => s.source))].join(", ")} estimates for ${new Set(seo.map((s) => s.competitor_key)).size} domain(s), month ${seo[0].month}`);
  else gaps.push("No search-presence estimates are stored for these domains — search share of voice and traffic ranges are not available.");
  const rawEst = (key: string) => { const v = seo.filter((s) => s.competitor_key === key).map((s) => s.est_traffic!).filter((x) => x > 0).sort((a, b) => a - b); return v.length ? (v.length % 2 ? v[(v.length - 1) / 2] : (v[v.length / 2 - 1] + v[v.length / 2]) / 2) : null; };

  // ───────────── 5 · the spend model ─────────────
  const [points, base] = await Promise.all([loadCalibration(demo, cur), baselineModel(demo, cur)]);
  const predict = competitors.flatMap((e) => (["meta", "google"] as const).map((p) => ({ key: e.key, platform: p, category_key: catKey, geo: ctx.geo.primary.code, footprint: prof.profiles[e.key]?.footprint?.[p] ?? { active_ads: 0 } })));
  const fit = await ctx.py<FitResult>("spendmodel_fit", { points, predict, baseline: base ? { pairwise_accuracy: base.pairwise_accuracy, band_coverage: base.band_coverage } : null, modelled_ok: c.modelled_ok === true }, 180_000);
  const model = fit.model, disp = fit.display;
  if (demo) ctx.log("Demo brand: the spend model is calibrated on the synthetic panel of client brands (is_demo) — never on real brands, and real brands are never calibrated on it.");
  await tx([ctx.tenantId], async (q) => {
    await q.q(`delete from ml_models where campaign_id = $1 and kind = 'spend_model'`, [c.id]);
    await q.q(`insert into ml_models (tenant_id, campaign_id, kind, status, method, minimum_rule, fallback, metrics, features) values ($1,$2,'spend_model',$3,$4,$5,$6,$7::jsonb,$8::jsonb)`,
      [ctx.tenantId, c.id, model.status === "not_calibrated" ? "below_minimum" : "ready", model.method, `at least ${model.min_brands} calibration brands with a public footprint and true spend`,
        model.status === "not_calibrated" ? "No spend range is shown; activity and share of voice (observed) only" : null,
        JSON.stringify({ status: model.status, n_brands: model.n_brands, n_points: model.n_points, pairwise_accuracy: model.pairwise_accuracy, band_coverage: model.band_coverage, mape: model.mape, paused: model.paused, drift: model.drift, validation: model.validation }),
        JSON.stringify(["active_ads", "run_days", "new_creatives_per_week", "video_share", "carousel_share", "placements", "category", "geography", "platform"])]);
  }).catch((e) => ctx.log(`The model record could not be saved: ${(e as Error).message}`));

  // ───────────── 6 · assemble each brand ─────────────
  const spendOf = (key: string) => {
    const ps = fit.predictions.filter((p) => p.key === key && p.low != null && p.high != null);
    // The platform bands are summed (a deliberately wide band) and rounded outwards to two significant figures: a range must not look more exact than it is.
    return ps.length ? { low: sig2(ps.reduce((s, p) => s + p.low!, 0), Math.floor), high: sig2(ps.reduce((s, p) => s + p.high!, 0), Math.ceil), mid: ps.reduce((s, p) => s + (p.mid ?? 0), 0), platforms: ps.map((p) => p.platform) } : null;
  };
  const ranked = [...competitors.map((e) => ({ key: e.key, v: spendOf(e.key)?.mid ?? null })), { key: brand.key, v: brandSpendMonthly }].filter((x) => x.v != null).sort((a, b) => b.v! - a.v!);
  const rankOf = (key: string) => { const i = ranked.findIndex((x) => x.key === key); return i < 0 ? null : i + 1; };
  const pullsFor = (key: string) => (market?.pulls ?? []).filter((p) => p.key === key);
  const tr = (key: string) => traffic.targets.find((t) => t.key === key);

  const shape = (e: Entity) => {
    const p = prof.profiles[e.key];
    const sp = e.is_brand ? null : spendOf(e.key);
    const noRange = model.status === "not_calibrated";
    const pulls = pullsFor(e.key);
    const t = tr(e.key);
    return {
      name: e.name, key: e.key, domain: e.domain, cell: cid(e), is_brand: e.is_brand,
      period: p?.period ?? null,
      meta: { active_ads: p?.meta.active_ads ?? 0, total_ads: p?.meta.total_ads ?? 0, new_per_week: p?.meta.new_per_week ?? null, run_days_median: p?.meta.run_days_median ?? null, formats: p?.meta.formats ?? {}, placements: p?.meta.placements ?? {}, capped: !!p?.meta.capped },
      google: { active_ads: p?.google.active_ads ?? 0, total_ads: p?.google.total_ads ?? 0, formats: p?.google.formats ?? {}, capped: !!p?.google.capped },
      organic: { platforms: e.is_brand ? brandOrganic : p?.organic.platforms ?? [], basis: e.is_brand ? "first-party accounts" : "public posts" },
      themes: (p?.themes ?? []).map((x) => ({ theme: x.theme, label: themeLabels[x.theme] ?? x.theme.replace(/_/g, " "), share: x.share, ads: x.ads })),
      offers: (p?.offers ?? []).map((x) => x.offer), offer_counts: p?.offers ?? [], hooks: (p?.hooks ?? []).map((x) => x.hook), hook_shares: p?.hooks ?? [], tone: p?.tone ?? null,
      spend: e.is_brand
        ? { low: brandSpendMonthly, high: brandSpendMonthly, basis: "observed" as const, shown: brandSpendMonthly != null, why_not: brandSpendMonthly == null ? "The brand's own spend is not in the canonical tables yet." : "", label: "exact", per: "month" }
        : { low: noRange ? null : sp?.low ?? null, high: noRange ? null : sp?.high ?? null, basis: "modelled" as const, shown: disp.spend.shown && !!sp, why_not: disp.spend.shown ? (sp ? "" : "No active ads were seen for this brand, so there is no footprint to model spend from.") : disp.spend.why_not, label: disp.spend.label, per: "month", platforms: sp?.platforms ?? [] },
      rank: { value: disp.rank.shown || e.is_brand ? rankOf(e.key) : null, shown: disp.rank.shown && rankOf(e.key) != null, why_not: disp.rank.shown ? "" : disp.rank.why_not, of: ranked.length },
      traffic: e.is_brand && brandClicksMonthly != null
        ? { low: brandClicksMonthly, high: brandClicksMonthly, basis: "observed" as const, shown: true, why_not: "", source: "Search Console clicks" }
        : { low: t?.low ?? null, high: t?.high ?? null, basis: "modelled" as const, shown: c.modelled_ok === true && t?.low != null, why_not: t?.low == null ? "No third-party estimate is stored for this domain." : c.modelled_ok === true ? "" : disp.spend.why_not || "Modelled figures are hidden until the brief confirms they may be used.", corrected: !!t?.corrected, sources: t?.sources_used ?? [] },
      completeness: Math.round(((p?.pillars_present ?? 0) / 3) * 100) / 100,
      notes: [...(p?.meta.capped ? [`Meta pull reached its cap of ${caps.meta_ads_each} ads — counts are a floor.`] : []), ...(p?.google.capped ? [`Google pull reached its cap of ${caps.google_ads_each} ads — counts are a floor.`] : []), ...pulls.filter((x) => !x.ok).map((x) => `${x.kind}: ${x.note}`)],
    };
  };
  const comps = competitors.map(shape), brandBlock = shape(brand), everyone = [brandBlock, ...comps];

  // Share of voice — ad: active ads (observed); search: third-party traffic estimates on one basis for all (modelled); social: engagements on posts.
  const share = (rows: { e: (typeof everyone)[number]; v: number | null }[]) => { const tot = rows.reduce((s, r) => s + (r.v ?? 0), 0); return rows.map((r) => ({ name: r.e.name, key: r.e.key, cell: r.e.cell, is_brand: r.e.is_brand, value: r.v, share: tot > 0 && r.v != null ? r.v / tot : null })); };
  const sov = {
    // Share of voice is for the audit's own period: ads that ran in it. (Ads live on the day of the pull, read to a cap,
    // made every large advertiser look the same size.) Without a period on the brief it falls back to ads live now.
    ad: share(everyone.map((e) => ({ e, v: e.period ? e.period.ads : e.meta.active_ads + e.google.active_ads }))),
    period: prof.sov.period ?? [],
    search: share(everyone.map((e) => ({ e, v: rawEst(e.key) }))),
    social: share(everyone.map((e) => ({ e, v: e.organic.platforms.length ? e.organic.platforms.reduce((s, p) => s + (p.engagements ?? 0), 0) : null }))),
    basis: { ad: "observed: ads that ran in the audit period, in the two public libraries (own Pages and dealer pages carrying the name)", search: "modelled: third-party traffic estimates, the same sources for every brand", social: "observed: likes, comments and shares on posts in the last six months (the brand from its own accounts, competitors from public posts)" },
  };

  // ───────────── 7 · accuracy: target vs measured vs label ─────────────
  const accuracy = {
    activity: { target: 0.95, measured: prof.completeness, label: prof.completeness == null ? "not_calibrated" : prof.completeness >= 0.95 ? "exact" : "directional",
      note: `Field completeness of the ${prof.records} ad records read (id, first-seen date, format, copy). The monthly manual sample against the live libraries has not been recorded${everyone.some((e) => e.meta.capped || e.google.capped) ? "; a pull that hit its cap is a floor, not a count" : ""}.` },
    themes: { target: 0.9, measured: demo ? prof.theme_agreement : null, label: demo && prof.theme_agreement != null ? (prof.theme_agreement >= 0.9 ? "validated" : "directional") : "directional",
      note: demo ? `Agreement with the designed labels of ${prof.theme_check_items} synthetic creatives — a check of the ladder on demo copy, not a human-labelled set.` : "No human-labelled check set has been recorded yet, so agreement is not measured: theme shares are directional." },
    pairwise: { ...disp.accuracy.pairwise, note: model.status === "not_calibrated" ? disp.rank.why_not : `Share of held-out brand pairs ranked in the right order (${model.pairs ?? 0} pairs, ${model.n_brands} brands, leave one brand out).` },
    spend_band: { ...disp.accuracy.spend_band, note: model.status === "not_calibrated" ? disp.spend.why_not : `Share of held-out brand-months whose true spend fell inside the stated 80% band (${model.held_out_points ?? 0} brand-months).` },
    traffic: { target: null as number | null, measured: traffic.category.error_pct != null ? traffic.category.error_pct / 100 : null, label: traffic.category.corrected ? "range" : "directional", note: traffic.category.note },
  };

  // ───────────── 8 · the numbers register ─────────────
  const cells: Cell[] = [];
  const asof = asOf;
  for (const e of everyone) {
    const k = e.cell;
    cells.push({ id: `S8.active_ads.${k}.meta`, label: `${e.name}: active Meta ads`, value: e.meta.active_ads, unit: "count", source: "Meta Ad Library", as_of: asof },
      { id: `S8.active_ads.${k}.google`, label: `${e.name}: active Google ads`, value: e.google.active_ads, unit: "count", source: "Google Ads Transparency Center", as_of: asof },
      { id: `S8.active_ads.${k}`, label: `${e.name}: active ads, both libraries`, value: e.meta.active_ads + e.google.active_ads, unit: "count", source: "ad libraries", as_of: asof });
    if (e.period) {
      const per = `${e.period.start} to ${e.period.end}`;
      cells.push({ id: `S8.period.ads.${k}`, label: `${e.name}: ads live in the audit period (${per})`, value: e.period.ads, unit: "count", source: "ad libraries", as_of: asof },
        { id: `S8.period.meta.${k}`, label: `${e.name}: Meta ads live in the audit period`, value: e.period.meta_ads, unit: "count", source: "Meta Ad Library", as_of: asof },
        { id: `S8.period.google.${k}`, label: `${e.name}: Google ads shown in the audit period`, value: e.period.google_ads, unit: "count", source: "Google Ads Transparency Center", as_of: asof },
        { id: `S8.period.versions.${k}`, label: `${e.name}: creative versions live in the audit period`, value: e.period.versions, unit: "count", source: "ad libraries", as_of: asof },
        { id: `S8.period.new.${k}`, label: `${e.name}: ads started in the audit period`, value: e.period.new_ads, unit: "count", source: "ad libraries", as_of: asof },
        { id: `S8.period.pages.${k}`, label: `${e.name}: Meta advertiser pages its ads ran from`, value: e.period.pages_total ?? e.period.pages.length, unit: "count", source: "Meta Ad Library", as_of: asof });
      if (e.period.new_per_week != null) cells.push({ id: `S8.period.new_per_week.${k}`, label: `${e.name}: new ads per week in the audit period`, value: e.period.new_per_week, unit: "", source: "ad libraries", as_of: asof });
      if (e.period.outcomes.median_run_days != null) cells.push({ id: `S8.period.run.${k}`, label: `${e.name}: median run of an ad live in the period`, value: e.period.outcomes.median_run_days, unit: "days", source: "ad libraries", as_of: asof });
      const ps = prof.sov.period?.find((x) => x.key === e.key);
      if (ps?.share != null) cells.push({ id: `S8.period.sov.${k}`, label: `${e.name}: share of ads live in the audit period`, value: ps.share * 100, unit: "pct", source: "ad libraries", as_of: asof });
      if (ps?.share_versions != null) cells.push({ id: `S8.period.sov_versions.${k}`, label: `${e.name}: share of creative versions live in the audit period`, value: ps.share_versions * 100, unit: "pct", source: "ad libraries", as_of: asof });
    }
    if (e.meta.new_per_week != null) cells.push({ id: `S8.new_per_week.${k}`, label: `${e.name}: new Meta creatives per week`, value: e.meta.new_per_week, unit: "", source: "Meta Ad Library", as_of: asof });
    if (e.meta.run_days_median != null) cells.push({ id: `S8.run_days.${k}`, label: `${e.name}: median run of an active Meta ad`, value: e.meta.run_days_median, unit: "days", source: "Meta Ad Library", as_of: asof });
    e.themes.slice(0, 5).forEach((t) => cells.push({ id: `S8.theme.${k}.${t.theme}`, label: `${e.name}: share of ads on “${t.label}”`, value: t.share * 100, unit: "pct", source: "tagging ladder", as_of: asof }));
    for (const o of e.organic.platforms) {
      cells.push({ id: `S8.posts_per_week.${k}.${o.platform}`, label: `${e.name}: ${o.platform} posts per week`, value: o.posts_per_week, unit: "", source: e.organic.basis, as_of: asof });
      if (o.engagement_rate != null) cells.push({ id: `S8.engagement.${k}.${o.platform}`, label: `${e.name}: ${o.platform} engagement per post, of followers`, value: o.engagement_rate * 100, unit: "pct", display: `${(o.engagement_rate * 100).toFixed(2)}%`, source: e.organic.basis, as_of: asof });
    }
    for (const [kind, list] of Object.entries({ ad: sov.ad, search: sov.search, social: sov.social })) {
      const s = list.find((x) => x.key === e.key);
      if (s?.share != null) cells.push({ id: `S8.sov.${kind}.${k}`, label: `${e.name}: ${kind} share of voice`, value: s.share * 100, unit: "pct", basis: kind === "search" ? "modelled" : "observed", source: sov.basis[kind as "ad"], as_of: asof });
    }
    // A modelled figure is registered only when the display rules allow it to be printed.
    if (e.spend.shown && e.spend.low != null && e.spend.high != null) {
      if (e.is_brand) cells.push({ id: `S8.spend.${k}`, label: `${e.name}: average monthly spend in the window`, value: e.spend.low, unit: "currency", basis: "observed", source: "fact_daily" });
      else cells.push({ id: `S8.spend.${k}.low`, label: `${e.name}: modelled monthly spend, low end`, value: e.spend.low, unit: "currency", basis: "modelled", low: e.spend.low, high: e.spend.high, source: "spend model (80% band)", as_of: asof },
        { id: `S8.spend.${k}.high`, label: `${e.name}: modelled monthly spend, high end`, value: e.spend.high, unit: "currency", basis: "modelled", low: e.spend.low, high: e.spend.high, source: "spend model (80% band)", as_of: asof });
    }
    if (e.rank.shown && e.rank.value != null) cells.push({ id: `S8.rank.${k}`, label: `${e.name}: rank by monthly ad spend`, value: e.rank.value, unit: "count", basis: e.is_brand ? "observed" : "modelled", source: "spend model, pairwise ranking" });
    if (e.traffic.shown && e.traffic.low != null && e.traffic.high != null) {
      if (e.traffic.basis === "observed") cells.push({ id: `S8.traffic.${k}`, label: `${e.name}: monthly organic search clicks`, value: e.traffic.low, unit: "count", source: "Search Console" });
      else cells.push({ id: `S8.traffic.${k}.low`, label: `${e.name}: modelled monthly organic visits, low end`, value: e.traffic.low, unit: "count", basis: "modelled", low: e.traffic.low, high: e.traffic.high, source: "third-party estimates" },
        { id: `S8.traffic.${k}.high`, label: `${e.name}: modelled monthly organic visits, high end`, value: e.traffic.high, unit: "count", basis: "modelled", low: e.traffic.low, high: e.traffic.high, source: "third-party estimates" });
    }
  }
  cells.push({ id: "S8.model.brands", label: "Calibration brands behind the spend model", value: model.n_brands, unit: "count", source: "calibration_points" },
    { id: "S8.model.min_brands", label: "Calibration brands the spend model needs", value: model.min_brands, unit: "count", source: "display rule" },
    { id: "S8.target.pairwise", label: "Target: pairwise ranking accuracy", value: 90, unit: "pct", basis: "assumed", source: "product rule" }, { id: "S8.target.band", label: "Target: coverage of the 80% spend band", value: 80, unit: "pct", basis: "assumed", source: "product rule" },
    { id: "S8.target.activity", label: "Target: completeness of observed activity", value: 95, unit: "pct", basis: "assumed", source: "product rule" }, { id: "S8.target.themes", label: "Target: theme agreement with human labels", value: 90, unit: "pct", basis: "assumed", source: "product rule" });
  if (model.pairwise_accuracy != null) cells.push({ id: "S8.model.pairwise", label: "Measured: pairwise ranking accuracy on held-out brands", value: pctOf(model.pairwise_accuracy), unit: "pct", source: "leave-one-brand-out validation" });
  if (model.band_coverage != null) cells.push({ id: "S8.model.coverage", label: "Measured: true spend inside the 80% band, held-out brands", value: pctOf(model.band_coverage), unit: "pct", source: "leave-one-brand-out validation" });
  if (model.mape != null) cells.push({ id: "S8.model.mape", label: "Measured: mean absolute error of the central estimate (never printed as a spend figure)", value: pctOf(model.mape), unit: "pct", source: "leave-one-brand-out validation" });
  if (accuracy.activity.measured != null) cells.push({ id: "S8.accuracy.activity", label: "Measured: field completeness of ad records", value: pctOf(accuracy.activity.measured), unit: "pct", source: "market_ads" });
  if (accuracy.themes.measured != null) cells.push({ id: "S8.accuracy.themes", label: "Measured: theme agreement on the check set", value: pctOf(accuracy.themes.measured), unit: "pct", source: "tagging ladder" });
  if (accuracy.traffic.measured != null) cells.push({ id: "S8.accuracy.traffic", label: "Measured: traffic error in this category, held-out brands", value: pctOf(accuracy.traffic.measured), unit: "pct", source: "client Search Console truth" });
  cells.push({ id: "S8.tagging.new", label: "Creatives tagged in this run", value: tagStats.new_items, unit: "count", source: "tagging ladder" }, { id: "S8.tagging.model", label: "Creatives a model tagged", value: tagStats.model, unit: "count", source: "tagging ladder" });
  await ctx.cells(cells);
  const has = new Set(cells.map((x) => x.id));
  const tok = (id: string, fb = "—") => (has.has(id) ? `{{${id}}}` : fb);
  const cellMap = new Map(cells.map((x) => [x.id, { display: x.display ?? displayOf(x, cur) }]));

  // ───────────── 9 · the reading ─────────────
  const lead = [...comps].sort((a, b) => b.meta.active_ads + b.google.active_ads - (a.meta.active_ads + a.google.active_ads))[0];
  const compThemeAvg = new Map<string, number>();
  for (const e of comps) for (const t of e.themes) compThemeAvg.set(t.theme, (compThemeAvg.get(t.theme) ?? 0) + t.share / Math.max(comps.length, 1));
  const brandThemes = new Map(brandBlock.themes.map((t) => [t.theme, t.share]));
  const whiteSpace = [...compThemeAvg.entries()].filter(([t, s]) => t !== "other" && s >= 0.12 && (brandThemes.get(t) ?? 0) < 0.05).sort((a, b) => b[1] - a[1]).slice(0, 3).map(([t]) => t);
  const brandOnly = [...brandThemes.entries()].filter(([t, s]) => t !== "other" && s >= 0.15 && (compThemeAvg.get(t) ?? 0) < 0.08).map(([t]) => t);
  const tl = (t: string) => themeLabels[t] ?? t.replace(/_/g, " ");
  let reading = !comps.length ? "The brief names no competitors, so there is nothing to compare the brand with."
    : [lead ? `${lead.name} is the heaviest advertiser by what is visible: ${tok(`S8.active_ads.${lead.cell}`)} active ads across the two libraries, against ${tok(`S8.active_ads.${brandBlock.cell}`)} for ${brand.name}.` : "",
      has.has(`S8.sov.ad.${brandBlock.cell}`) ? `${brand.name} holds ${tok(`S8.sov.ad.${brandBlock.cell}`)} of the active ads in this set${has.has(`S8.sov.search.${brandBlock.cell}`) ? `, and ${tok(`S8.sov.search.${brandBlock.cell}`)} of estimated organic search traffic (modelled)` : ""}.` : "",
      whiteSpace.length ? `Competitors lean on ${whiteSpace.map(tl).join(", ")}; ${brand.name} runs little or nothing on ${whiteSpace.length > 1 ? "these" : "this"}.` : "",
      brandOnly.length ? `${brand.name} is nearly alone on ${brandOnly.map(tl).join(", ")}.` : ""].filter(Boolean).join(" ");
  if (comps.length && adsCsv.rows) {
    const table = everyone.map((e) => ({ brand: e.name, is_the_audited_brand: e.is_brand, active_ads: tok(`S8.active_ads.${e.cell}`), ad_share_of_voice: tok(`S8.sov.ad.${e.cell}`), new_creatives_per_week: tok(`S8.new_per_week.${e.cell}`), median_run: tok(`S8.run_days.${e.cell}`),
      themes: e.themes.slice(0, 4).map((t) => `${t.label} ${tok(`S8.theme.${e.cell}.${t.theme}`)}`), offers: e.offers.slice(0, 4), hooks: e.hooks.slice(0, 3), tone: e.tone,
      spend_range_modelled: e.is_brand ? null : has.has(`S8.spend.${e.cell}.low`) ? `${tok(`S8.spend.${e.cell}.low`)} to ${tok(`S8.spend.${e.cell}.high`)} a month` : "not shown" }));
    const r = await ctx.llm({ firstParty: false, system: `${STYLE}\nPublic competitor data only. Write ONE paragraph of 90-140 words reading the competitive picture for the audited brand: who is heaviest, what themes and offers they push, where the brand is absent and where it stands alone. Cite figures only as the {{tokens}} given in the table — copy tokens exactly; write no other digits. A spend range is modelled and must be called modelled. Plain prose, no list, no heading.`,
      prompt: `CATEGORY AND MARKET\n${clip({ category: briefBlock(c).category, geography: briefBlock(c).geography, brand: c.brand }, 600)}\n\nTABLE (figures are tokens)\n${clip(table, 9000, 12)}` });
    if (r) {
      const text = r.text.trim().replace(/^["“]|["”]$/g, "");
      const unknown = [...text.matchAll(/\{\{\s*([^{}]+?)\s*\}\}/g)].map((m) => m[1].trim()).filter((id) => !cellMap.has(id));
      const bare = /\d/.test(text.replace(/\{\{[^{}]*\}\}/g, ""));
      if (text.length > 200 && text.length < 1400 && !unknown.length && !bare) { reading = text; mode = "llm"; }
      else ctx.log(`The model's reading was not used (${unknown.length ? "it cited a figure that is not in the register" : bare ? "it wrote a figure outside the register" : "wrong length"}) — the templated reading stands.`);
    }
  }

  // ───────────── 10 · gate, actions, document ─────────────
  const flags: string[] = [];
  if (model.status === "not_calibrated") flags.push(`the spend model is not calibrated (${model.n_brands} of the ${model.min_brands} client brands it needs), so no spend range is shown`);
  if (model.paused?.length) flags.push(`${model.paused.join(" and ")} drifted more than 10 points since the last calibration and ${model.paused.length > 1 ? "are" : "is"} paused`);
  if (model.status !== "not_calibrated" && accuracy.pairwise.label === "directional" && !model.paused?.includes("pairwise")) flags.push("who-outspends-whom misses its 90% target on held-out brands, so no rank is shown");
  if (model.status !== "not_calibrated" && accuracy.spend_band.label === "directional" && !model.paused?.includes("spend_band")) flags.push("the spend band misses its 80% coverage target on held-out brands, so spend ranges are directional");
  if (accuracy.themes.label === "directional") flags.push("theme agreement with human labels is not measured, so theme shares are directional");
  if (accuracy.activity.label === "directional") flags.push("ad records are less than 95% complete");
  if (c.modelled_ok !== true) flags.push("the brief has not agreed to modelled data, so modelled figures are computed but not shown");
  const partial = !!market?.partial || !ctx.prior.market || comps.some((e) => e.completeness < 1 && e.completeness > 0) || comps.some((e) => e.meta.total_ads + e.google.total_ads === 0);
  const gate: Gate = {
    name: AGENT_META.competitors.gate, hard: false, passed: flags.length === 0, reason: flags.length ? `Shown with care: ${flags.join("; ")}.` : "",
    checks: [
      { check: "Spend model calibrated on at least 8 client brands", passed: model.status !== "not_calibrated", value: model.n_brands, limit: model.min_brands },
      { check: "Pairwise ranking accuracy on held-out brands ≥ 90% (else no rank)", passed: (model.pairwise_accuracy ?? 0) >= 0.9, value: model.pairwise_accuracy != null ? Math.round(model.pairwise_accuracy * 1000) / 10 : null, limit: 90 },
      { check: "80% spend band covers ≥ 80% of true values (else directional)", passed: (model.band_coverage ?? 0) >= 0.8, value: model.band_coverage != null ? Math.round(model.band_coverage * 1000) / 10 : null, limit: 80 },
      { check: "No metric drifted more than 10 points since the last calibration", passed: !model.paused?.length, value: model.paused?.join(", ") || null, note: Object.entries(model.drift ?? {}).map(([k, v]) => `${k} ${(v * 100).toFixed(1)} pts`).join(", ") },
      { check: "Observed activity records ≥ 95% complete", passed: (accuracy.activity.measured ?? 0) >= 0.95, value: accuracy.activity.measured != null ? Math.round(accuracy.activity.measured * 1000) / 10 : null, limit: 95 },
      { check: "Theme agreement measured against a check set ≥ 90%", passed: accuracy.themes.label === "validated", value: accuracy.themes.measured != null ? Math.round(accuracy.themes.measured * 1000) / 10 : null, limit: 90, note: accuracy.themes.note },
      { check: "The brief agrees to modelled data being shown", passed: c.modelled_ok === true, value: c.modelled_ok == null ? "not answered" : String(c.modelled_ok) },
    ],
  };
  const notice = model.status === "not_calibrated" ? `No competitor spend is shown: the spend model needs ${model.min_brands} client brands to calibrate against and has ${model.n_brands}. What competitors visibly do — ads, formats, themes, share of voice — is observed and exact.`
    : c.modelled_ok !== true ? "Modelled competitor figures (spend ranges, traffic ranges, the spend rank) are computed but hidden until someone confirms on the brief that modelled data may be used. Observed figures are shown."
    : `Competitor spend is modelled from public footprints and shown only as a low–high range (${disp.spend.label === "range" ? "the 80% band, validated on held-out brands" : "directional — the band missed its coverage target on held-out brands"}). ${disp.rank.shown ? "The spend rank is shown: pairwise accuracy met its target." : `The spend rank is not shown. ${disp.rank.why_not}`}`;

  const aid = idGen("C"), eid = idGen("E");
  const evidence: Evidence[] = [
    { id: eid(), kind: "market", ref: "market_ads", note: `Public ad-library records of ${ents.length} brand(s) in the shared store${demo ? " (demo rows)" : ""}`, url: demo ? undefined : "https://www.facebook.com/ads/library/", pulled: asOf },
    { id: eid(), kind: "market", ref: "market_posts", note: "Public posts of the competitors, last six months", pulled: asOf },
    { id: eid(), kind: "market", ref: "market_seo", note: "Third-party organic traffic estimates", pulled: asOf },
    { id: eid(), kind: "model", ref: "ml_models · spend_model", note: `${model.method}. Validation: ${model.validation}.` },
  ];
  const actions: Action[] = [];
  for (const t of whiteSpace.slice(0, 2)) {
    const users = comps.filter((e) => e.themes.some((x) => x.theme === t && x.share >= 0.1));
    actions.push({ id: aid(), title: `Test creative on “${tl(t)}” — competitors lean on it and ${brand.name} does not`, kind: "creative", when: "next_campaign", effort: "days", priority: 3, evidence_ids: ["E-001"], impact: null,
      detail: `${users.map((e) => `${e.name} ${tok(`S8.theme.${e.cell}.${t}`, "runs it")}`).join(", ")} of active ads on this theme; ${brand.name} has ${tok(`S8.theme.${brandBlock.cell}.${t}`, "none tagged")}. This is what competitors visibly run, not proof that it works for them.`,
      how_to: `Brief two or three creatives on this theme for the next campaign and run them as a controlled test against the current best creative, with the same audience and budget, before moving budget to them.` });
  }
  const offerers = comps.filter((e) => e.offers.length);
  if (offerers.length >= 2 && !brandBlock.offers.length)
    actions.push({ id: aid(), title: "Decide the brand's answer to the offers competitors are advertising", kind: "creative", when: "next_campaign", effort: "hours", priority: 3, evidence_ids: ["E-001"], impact: null,
      detail: `${offerers.map((e) => `${e.name}: ${e.offers.slice(0, 2).join("; ")}`).join(" · ")}. No offer was found in ${brand.name}'s own public ads.`, how_to: "Agree with the client whether to match, reframe (total cost of ownership, warranty) or ignore these offers, and write that decision into the next campaign's creative brief." });
  if (c.modelled_ok !== true)
    actions.push({ id: aid(), title: "Confirm whether modelled competitor figures may be shown", kind: "tracking", when: "now", effort: "minutes", priority: 2, evidence_ids: ["E-004"], impact: null,
      detail: "Spend ranges, traffic ranges and the spend rank are modelled from public data. They are computed but hidden until this is confirmed.", how_to: "On the Competitors page press “Allow modelled figures” (or tick the box on the brief), then run this stage again." });

  const accRow = (label: string, a: { target: number | null; measured: number | null; label: string }, tcell: string | null, mcell: string) => [label, tcell ? tok(tcell) : "per category", has.has(mcell) ? `{{${mcell}}}` : "not measured", a.label.replace(/_/g, " ")];
  const spendCell = (e: (typeof comps)[number]) => (has.has(`S8.spend.${e.cell}.low`) ? `{{S8.spend.${e.cell}.low}} – {{S8.spend.${e.cell}.high}} · modelled${e.spend.label === "directional" ? ", directional" : ""}` : `not shown`);
  const markdown = [
    `## Competitors: what they visibly do, and what is modelled`,
    reading,
    `> ${notice}`,
    comps.length ? `### Activity (observed, as of ${asOf})\n${mdTable(["Brand", "Active Meta ads", "Active Google ads", "New Meta creatives / week", "Median run", "Top formats"],
      everyone.map((e) => [`${e.name}${e.is_brand ? " (the brand)" : ""}`, `${tok(`S8.active_ads.${e.cell}.meta`)}${e.meta.capped ? " +" : ""}`, `${tok(`S8.active_ads.${e.cell}.google`)}${e.google.capped ? " +" : ""}`, tok(`S8.new_per_week.${e.cell}`), tok(`S8.run_days.${e.cell}`), Object.entries(e.meta.formats).sort((a, b) => b[1] - a[1]).slice(0, 2).map(([f]) => f).join(", ") || "—"]))}${everyone.some((e) => e.meta.capped || e.google.capped) ? "\nA “+” marks a pull that reached this run's cap: the count is a floor." : ""}` : "",
    ...periodSections(everyone, tok),
    comps.length ? `### Themes, offers and hooks (tagging ladder)\n${mdTable(["Brand", "Leading themes (share of active ads)", "Offers seen", "Hooks", "Tone"],
      everyone.map((e) => [e.name, e.themes.slice(0, 3).map((t) => `${t.label} ${tok(`S8.theme.${e.cell}.${t.theme}`)}`).join("; ") || "no ads to tag", e.offers.slice(0, 3).join("; ") || "none found", e.hooks.slice(0, 3).join(", ") || "—", e.tone ?? "—"]))}\n` +
      `{{S8.tagging.new}} creatives were tagged in this run (the rest were tagged before and are reused); {{S8.tagging.model}} went to a model. Rules and a local TF-IDF model tagged the others.` : "",
    comps.length ? `### Share of voice\n${mdTable(["Brand", "Ads (observed)", "Organic search (modelled)", "Social engagement (observed)"], everyone.map((e) => [e.name, tok(`S8.sov.ad.${e.cell}`), tok(`S8.sov.search.${e.cell}`), tok(`S8.sov.social.${e.cell}`)]))}\n` +
      `Ad share is the share of ads that ran in the audit period in the two public libraries — presence, not money. Search share uses third-party traffic estimates on the same basis for every brand, so it is modelled. Social share is engagement on posts; it is empty where no public posts could be read.` : "",
    comps.length ? `### Monthly ad spend (modelled) and organic traffic\n${mdTable(["Brand", "Monthly ad spend", "Rank by spend", "Monthly organic visits"],
      [[`${brand.name} (the brand)`, has.has(`S8.spend.${brandBlock.cell}`) ? `{{S8.spend.${brandBlock.cell}}} · observed` : "not available", tok(`S8.rank.${brandBlock.cell}`, "not shown"), has.has(`S8.traffic.${brandBlock.cell}`) ? `{{S8.traffic.${brandBlock.cell}}} · Search Console` : has.has(`S8.traffic.${brandBlock.cell}.low`) ? `{{S8.traffic.${brandBlock.cell}.low}} – {{S8.traffic.${brandBlock.cell}.high}} · modelled` : "not available"],
        ...comps.map((e) => [e.name, spendCell(e), tok(`S8.rank.${e.cell}`, "not shown"), has.has(`S8.traffic.${e.cell}.low`) ? `{{S8.traffic.${e.cell}.low}} – {{S8.traffic.${e.cell}.high}} · modelled` : "not shown"])])}\n` +
      (model.status === "not_calibrated" ? disp.spend.why_not : `A competitor's spend is never a single figure: the range is the model's 80% band, summed over the platforms where active ads were seen, in ${cur} per month. ${traffic.category.note}`) : "",
    `### Accuracy: target, measured, and how each figure is therefore shown\n${mdTable(["Metric", "Target", "Measured", "Shown as"], [
      accRow("Active ads, formats, run dates, posting rate", accuracy.activity, "S8.target.activity", "S8.accuracy.activity"),
      accRow("Creative themes, hooks, offers, tone", accuracy.themes, "S8.target.themes", "S8.accuracy.themes"),
      accRow("Who outspends whom", accuracy.pairwise, "S8.target.pairwise", "S8.model.pairwise"),
      accRow("Monthly spend (80% band coverage)", accuracy.spend_band, "S8.target.band", "S8.model.coverage"),
      accRow("Organic search traffic (error)", accuracy.traffic, null, "S8.accuracy.traffic"),
    ])}`,
    `**How the spend model works.** ${model.method}. It is validated by leaving one brand out at a time, so a score is never measured on a brand the model trained on. Calibration brands: {{S8.model.brands}} (at least {{S8.model.min_brands}} are needed)${demo ? " — in this demo, a synthetic panel of client brands" : ""}.` +
      (has.has("S8.model.mape") ? ` The central estimate's mean error on held-out brands is {{S8.model.mape}}, which is why only the band is printed.` : ""),
    gaps.length ? `### What this rests on, and what is missing\n${bullets(gaps)}` : "",
    `## Gate`,
    gate.passed ? "Every competitor metric met its accuracy target on held-out brands, and is shown as the product rules allow." : gate.reason,
  ].filter(Boolean).join("\n\n");

  const { cell: _bc, ...brandOut } = brandBlock;
  void _bc;
  return {
    output: {
      competitors: comps, brand: { ...brandOut, cell: brandBlock.cell }, sov, accuracy,
      model: { status: model.status, n_brands: model.n_brands, n_points: model.n_points, min_brands: model.min_brands, method: model.method, validation: "leave-one-brand-out", pairwise_accuracy: model.pairwise_accuracy, band_coverage: model.band_coverage, mape: model.mape, paused: model.paused ?? [], drift: model.drift ?? {}, by_platform: model.by_platform ?? null, basis_points: demo ? "synthetic demo panel" : "client brands" },
      display: disp, partial, notice, reading, white_space: whiteSpace.map((t) => ({ theme: t, label: tl(t) })), brand_only: brandOnly.map((t) => ({ theme: t, label: tl(t) })),
      tagging: tagStats, theme_labels: themeLabels, as_of: asOf, currency: cur, modelled_ok: c.modelled_ok, is_demo: demo, traffic_note: traffic.category.note,
      actions, evidence, coverage: { sources, gaps },
    },
    markdown, mode, gate,
  };
}
