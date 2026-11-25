import type { Assessment, Category, FactSource } from "../types";
import { Builder, minConf } from "../helpers";
import { analyse, attachSamples, loadInputs } from "@/server/sentiment/engine";
import type { MentionSource } from "@/server/sentiment/types";

/**
 * Brand sentiment / mentions → dealer-locator demand, with lag. All statistics come from
 * src/server/sentiment/engine.ts (code-computed); this file turns them into cited facts.
 *
 * Fact sources: demand facts cite event_rollup:geo_action / event_rollup:sessions / leads; mention facts cite
 * 'dataforseo:content_analysis/phrase_trends' when DataForSEO is the source. CSV / Apify / demo mentions have no
 * FactSource label yet — they use 'brand_mentions:<source>' (see MENTION_SOURCE below; needs adding to
 * FactSource in assessments/types.ts and to FactSchema's regex in research/schemas.ts).
 */

const CATEGORY: Category = "Brand & reputation";

function mentionSource(used: MentionSource[]): FactSource {
  if (used.length === 1 && used[0] === "dataforseo_content") return "dataforseo:content_analysis/phrase_trends";
  const s = used.filter((x) => x !== "dataforseo_content")[0] ?? "demo";
  // TODO(lead): add `brand_mentions:${string}` to FactSource, then drop this cast.
  return `brand_mentions:${s}` as FactSource;
}

export const sentimentDemand: Assessment = {
  key: "sentiment_demand",
  name: "Sentiment → Dealer Demand",
  question: "Do changes in brand sentiment and mentions lead dealer-locator demand — by how many weeks, and how much?",
  category: CATEGORY,
  method:
    "Daily brand mentions (DataForSEO Content Analysis, listening-tool CSV or Apify) vs first-party dealer-locator actions (dealer_locator_used, dealer_selected, get_directions_click) per 1,000 sessions from event_rollup. Week-over-week differences, festival covariate partialled out, lagged cross-correlation for lags 0–8 weeks with a block-permutation null (family-wise p across lags), Granger-style nested OLS F-test, effect size with moving-block bootstrap CI, robust-z spike detection and an event study against a placebo band. Uses up to 400 days of history regardless of the selected period.",
  task: "stat_narration",
  keywords: ["sentiment", "mentions", "reputation", "pr", "news", "reviews", "buzz", "negative", "crisis", "brand health", "dealer locator", "demand", "press", "media coverage"],
  async compute(q, t, p) {
    const b = new Builder();
    const span = Math.round((new Date(p.to).getTime() - new Date(p.from).getTime()) / 864e5);
    const rep = await attachSamples(q, t, await analyse(await loadInputs(q, t, { days: Math.max(400, span) })));
    const ms = mentionSource(rep.sourcesUsed);
    const GA: FactSource = "event_rollup:geo_action";
    b.state.report = rep;

    if (!rep.totals.mentions) {
      b.say("No brand-mention data is connected yet, so sentiment cannot be compared with dealer-locator demand.");
      b.caveats.push("Connect DataForSEO Content Analysis or import a listening-tool CSV in Settings → Data inputs → Mentions.");
      b.next.push("Add brand terms and fetch mentions (52-week backfill on the first run) or import a Brandwatch / Talkwalker / Meltwater export.");
      return b.build("low");
    }

    const fM = b.f("Brand mentions analysed", rep.totals.mentions, undefined, ms);
    const fNet = b.f("Average net sentiment (−100 to +100)", rep.totals.net ?? 0, "pts", ms);
    const fNeg = b.f("Negative share of mentions", rep.totals.negShare ?? 0, "%", ms);
    const fS = b.f("Sessions in the analysis window", rep.totals.sessions, undefined, "event_rollup:sessions");
    const fR = b.f("Dealer-locator actions per 1,000 sessions", rep.totals.rate ?? 0, undefined, GA);
    const fW = b.f("Weeks where mentions and demand overlap (lag tests need 6+; weekly mode 26+)", rep.maturity.overlapWeeks, "weeks", GA);
    const fMed = b.f("Median mentions per week (20+ recommended)", rep.maturity.medianWeeklyMentions, undefined, ms);
    b.kpi("Mentions", fM);
    b.kpi("Net sentiment", fNet);
    b.kpi("Dealer locator / 1k sessions", fR);
    b.say(`Across ${b.c(fM)} brand mentions (average net sentiment ${b.c(fNet)}, ${b.c(fNeg)} negative) and ${b.c(fS)} sessions producing ${b.c(fR)} dealer-locator actions per 1,000 sessions, mentions and first-party demand overlap for ${b.c(fW)}; a typical week carries ${b.c(fMed)} mentions.`);
    if (rep.demo) b.caveats.push("Mentions are synthetic demo data with a planted relationship — they illustrate the method, not the brand's reputation.");

    if (rep.best && rep.headline) {
      const fLag = b.f("Best lag: net sentiment leads dealer-locator demand by (weeks)", rep.best.lag, "weeks", GA);
      const fr = b.f("Correlation of weekly changes at the best lag (r)", rep.best.r ?? 0, undefined, GA);
      const fp = b.f("Permutation p-value at the best lag (family-wise across all lags tested)", rep.best.p ?? 1, undefined, GA);
      b.kpi("Best lag (weeks)", fLag);
      const sig = (rep.best.p ?? 1) < 0.05;
      if (rep.effect && sig && (rep.best.r ?? 0) > 0) {
        const fe = b.f("Change in dealer-locator rate for a 10-point fall in net sentiment", rep.effect.pctPer10Down, "%", GA);
        b.kpi("Effect of −10 pts", fe);
        if (rep.effect.ci) {
          const lo = b.f("Effect — 95% bootstrap CI lower bound", rep.effect.ci[0], "%", GA);
          const hi = b.f("Effect — 95% bootstrap CI upper bound", rep.effect.ci[1], "%", GA);
          b.say(`Changes in net sentiment lead changes in dealer-locator use by ${b.c(fLag)} (r ${b.c(fr)}, permutation p ${b.c(fp)}): a 10-point fall in net sentiment is associated with a ${b.c(fe)} change in the dealer-locator rate (95% CI ${b.c(lo)} to ${b.c(hi)}).`);
        } else b.say(`Changes in net sentiment lead changes in dealer-locator use by ${b.c(fLag)} (r ${b.c(fr)}, permutation p ${b.c(fp)}): a 10-point fall is associated with a ${b.c(fe)} change in the dealer-locator rate.`);
      } else if (sig) {
        b.say(`Net sentiment and dealer-locator use move in opposite directions at ${b.c(fLag)} (r ${b.c(fr)}, permutation p ${b.c(fp)}) — more likely a shared driver such as news volume than sentiment itself.`);
      } else {
        b.say(`No reliable lead yet: the strongest association is at ${b.c(fLag)} (r ${b.c(fr)}), but the family-wise permutation p is ${b.c(fp)}, so it could be chance.`);
      }
      if (rep.granger) {
        const fF = b.f(`Granger-style F statistic (sentiment at ${rep.granger.lag}-week lag added to demand's own lag)`, rep.granger.F, undefined, GA);
        const fFp = b.f("Granger-style F-test permutation p-value", rep.granger.pPerm, undefined, GA);
        b.say(`Adding lagged sentiment to a model of demand's own history gives F ${b.c(fF)} (permutation p ${b.c(fFp)})${rep.granger.pPerm < 0.05 ? " — sentiment adds predictive information beyond demand's own momentum." : " — not enough to say sentiment adds information beyond demand's own momentum."}`);
      }
      const others = rep.drivers.filter((d) => d.key !== "net" && d.r != null);
      for (const d of others) {
        const fd = b.f(`${d.label} — best-lag correlation with dealer-locator changes (lag ${d.bestLag} weeks)`, d.r ?? 0, undefined, GA);
        const fdp = b.f(`${d.label} — permutation p-value`, d.p ?? 1, undefined, GA);
        b.say(`${d.label}: r ${b.c(fd)} (p ${b.c(fdp)}).`);
      }
      if (rep.leads?.r != null) {
        const fl = b.f(`Leads per 1,000 sessions — best-lag correlation with net-sentiment changes (lag ${rep.leads.lag} weeks)`, rep.leads.r, undefined, "leads");
        const flp = b.f("Leads — permutation p-value", rep.leads.p ?? 1, undefined, "leads");
        b.say(`As a secondary outcome, lead volume per 1,000 sessions correlates at r ${b.c(fl)} (p ${b.c(flp)}).`);
      }
    }

    const negSpikes = rep.spikes.filter((s) => s.kind === "negative" && s.minRelPct != null);
    for (const s of negSpikes.slice(0, 2)) {
      const fz = b.f(`Negative-mention spike starting ${s.start} — robust z-score`, s.z, undefined, ms);
      const fd = b.f(`Negative spike ${s.start} — lowest dealer-locator rate vs the 28 days before, weeks 0–6 after`, s.minRelPct as number, "%", GA);
      b.say(`A negative-coverage spike on ${s.start} (z ${b.c(fz)}${s.themes.length ? `; themes: ${s.themes.slice(0, 3).join(", ")}` : ""}) was followed by a dealer-locator rate as much as ${b.c(fd)} against its prior baseline.`);
    }
    const posSpikes = rep.spikes.filter((s) => s.kind === "positive" && s.study);
    for (const s of posSpikes.slice(0, 1)) {
      const best = Math.max(...(s.study ?? []).map((w) => w.relPct ?? -Infinity));
      if (!isFinite(best)) continue;
      const fp2 = b.f(`Positive spike ${s.start} — highest dealer-locator rate vs the 28 days before, weeks 0–6 after`, best, "%", GA);
      b.say(`After the positive-coverage spike on ${s.start}, the dealer-locator rate peaked at ${b.c(fp2)} against its baseline.`);
    }

    const regs = rep.regional.rows.filter((r) => r.r != null).sort((a, z) => (z.r ?? 0) - (a.r ?? 0));
    if (regs.length >= 2) {
      const top = regs[0];
      const ft = b.f(`Most sentiment-sensitive state: ${top.region} (${top.scope} mentions) — correlation at the best lag`, top.r ?? 0, undefined, GA);
      const ftp = b.f(`${top.region} — permutation p-value`, top.p ?? 1, undefined, GA);
      b.say(`${top.region} tracks sentiment most closely (r ${b.c(ft)}, p ${b.c(ftp)}). ${rep.regional.note}`);
    }

    // Charts: overlay, lag bars, spikes, regions.
    if (rep.overlay.length) b.chart({ type: "line", title: `Net sentiment vs dealer-locator rate shifted back ${rep.best?.lag ?? 0} weeks`, subtitle: "Both standardised (z-scores) so they share one axis", x: "label", data: rep.overlay, series: [{ key: "sentiment", label: "Net sentiment" }, { key: "demand", label: `Dealer-locator rate (${rep.best?.lag ?? 0} wk later)` }] });
    if (rep.lags.length) b.chart({ type: "bar", title: "Correlation by lag (weeks)", subtitle: "Bars beyond the 95% permutation band are unlikely to be chance", x: "label", data: rep.lags.map((l) => ({ label: `${l.lag}w`, r: l.r ?? 0, band: l.band ?? 0 })), series: [{ key: "r", label: "r" }, { key: "band", label: "95% band (|r|)" }] });
    if (rep.spikes.length) b.chart({ type: "table", title: "Mention spikes", data: rep.spikes.map((s) => ({ start: s.start, kind: s.kind, z: s.z, mentions: s.mentions, net: s.net ?? "—", "worst demand change": s.minRelPct == null ? "—" : `${s.minRelPct}%` })) });
    if (rep.regional.rows.length) b.chart({ type: "hbar", title: `Sentiment ↔ demand correlation by state (lag ${rep.best?.lag ?? 0} wk)`, x: "label", data: rep.regional.rows.map((r) => ({ label: r.region, value: r.r ?? 0 })), series: [{ key: "value", label: "r" }] });

    for (const c of rep.caveats) if (!b.caveats.includes(c)) b.caveats.push(c);
    b.next.push("Import a listening-tool export with a region column so sentiment can be compared state by state.");
    b.next.push("Keep collecting: 26+ weeks of overlap switches to weekly windows with a parametric Granger test.");
    b.next.push("Log launches, price changes and campaigns as calendar events so they can be separated from sentiment.");
    return b.build(minConf(rep.confidence, rep.maturity.level === "insufficient" || rep.maturity.level === "none" ? "low" : "high"));
  },
};
