import type { Assessment } from "../types";
import { Builder, confFromN, minConf, titleCase } from "../helpers";
import { auc, diffMeans, diffProp, pctv, ratio, round } from "../stats";

const BANDS = ["hot", "warm", "cool", "cold"];

export const leadSeriousness: Assessment = {
  key: "lead_seriousness",
  name: "Lead Seriousness",
  question: "Do our lead scores separate serious buyers from the rest — how are they distributed and how does each band convert to sales?",
  category: "Leads & outcomes",
  method: "Score-band distribution from leads, conversion to sale per band from deal_outcomes, AUC (Mann–Whitney) of combined, explicit and implicit scores against actual sales.",
  task: "lead_scoring",
  keywords: ["lead", "score", "scoring", "serious", "quality", "band", "hot", "qualified", "converting less", "dealer", "sales"],
  async compute(q, t, p) {
    const b = new Builder();
    const rows = await q.q<{ id: string; band: string | null; combined: number | null; explicit: number | null; implicit: number | null; won: boolean | null; city: string | null; region: string | null; eng: number | null }>(
      `select l.id, l.score_band band, l.combined_score::float combined, l.explicit_score::float explicit, l.implicit_score::float implicit, o.converted won, l.city, l.region,
              vf.engagement_score::float eng
         from leads l left join deal_outcomes o on o.lead_id = l.id left join visitor_features vf on vf.tenant_id = l.tenant_id and vf.anon_id = l.anon_id
        where l.tenant_id = $1 and l.created_at >= $2 and l.created_at < $3`,
      [t, p.from, p.to],
    );
    const n = rows.length;
    const scored = rows.filter((r) => r.combined != null);
    const useProxy = scored.length < Math.max(10, n * 0.3);
    const fn = b.f("Leads created in period", n, undefined, "leads");
    const withOut = rows.filter((r) => r.won != null);
    const won = withOut.filter((r) => r.won);
    const fo = b.f("Leads with a recorded dealer outcome", withOut.length, undefined, "deal_outcomes");
    const fw = b.f("Overall lead→sale rate", pctv(won.length, withOut.length), "%", "deal_outcomes");
    b.kpi("Leads", fn);
    b.kpi("With outcome", fo);
    b.kpi("Lead→sale", fw);
    if (!n) {
      b.caveats.push("No leads were created in this period.");
      return b.build("low");
    }
    b.say(`${b.c(fn)} leads came in; ${b.c(fo)} have a dealer outcome, of which ${b.c(fw)} bought.`);

    let bandOf: (r: (typeof rows)[number]) => string;
    let order: string[];
    let scoreOf: (r: (typeof rows)[number]) => number | null;
    if (useProxy) {
      // Rank-based quartiles (engagement scores cap at 100, so value cut-points would collapse).
      order = ["Top quartile", "Upper-mid", "Lower-mid", "Bottom quartile"];
      const ranked = [...rows].sort((a, c) => (c.eng ?? 0) - (a.eng ?? 0) || a.id.localeCompare(c.id));
      const qOf = new Map(ranked.map((r, i) => [r.id, order[Math.min(3, Math.floor((4 * i) / ranked.length))]]));
      bandOf = (r) => qOf.get(r.id)!;
      scoreOf = (r) => r.eng;
      b.caveats.push(`Only ${scored.length} of ${n} leads carry a model score, so bands here are a behavioural proxy: quartiles of the visitor's engagement score. Run lead scoring (Leads → Rescore) for the real bands.`);
    } else {
      order = BANDS;
      bandOf = (r) => r.band ?? "unscored";
      scoreOf = (r) => r.combined;
    }
    const table = order.map((band) => {
      const inBand = rows.filter((r) => bandOf(r) === band);
      const out = inBand.filter((r) => r.won != null);
      return { band, n: inBand.length, out: out.length, won: out.filter((r) => r.won).length };
    });
    b.chart({ type: "donut", title: useProxy ? "Leads by engagement quartile (proxy bands)" : "Leads by score band", x: "label", data: table.map((r) => ({ label: titleCase(r.band), value: r.n })), series: [{ key: "value" }] });
    b.chart({ type: "bar", title: "Lead→sale rate by band", subtitle: "Leads with a recorded outcome", unit: "%", x: "label", data: table.map((r) => ({ label: titleCase(r.band), won_rate: pctv(r.won, r.out) })), series: [{ key: "won_rate", label: "Bought %" }] });
    const bandRefs = table.map((r) => ({
      r,
      share: b.f(`${titleCase(r.band)} — share of leads`, pctv(r.n, n), "%", "leads"),
      rate: b.f(`${titleCase(r.band)} — lead→sale rate (${r.out} outcomes)`, pctv(r.won, r.out), "%", "deal_outcomes"),
    }));
    const top = bandRefs[0], bottom = bandRefs[bandRefs.length - 1];
    b.say(`${titleCase(top.r.band)} leads (${b.c(top.share)} of volume) close at ${b.c(top.rate)}, against ${b.c(bottom.rate)} for ${titleCase(bottom.r.band).toLowerCase()} leads.`);
    const rates = table.filter((r) => r.out >= 5).map((r) => ratio(r.won, r.out));
    const monotone = rates.every((x, i) => i === 0 || x <= rates[i - 1] + 0.02);
    const fm = b.f("Band ordering holds (each higher band converts at least as well)", monotone ? "yes" : "no", undefined, "deal_outcomes");
    b.say(monotone ? `The bands rank correctly — each higher band sells at least as well as the one below [${fm.id}].` : `The bands do not rank cleanly [${fm.id}] — a lower band out-sells a higher one, so the scoring weights need retraining.`);

    const pos = withOut.filter((r) => r.won).map(scoreOf).filter((x): x is number => x != null);
    const neg = withOut.filter((r) => !r.won).map(scoreOf).filter((x): x is number => x != null);
    const a = auc(pos, neg);
    if (a != null) {
      const fa = b.f(`AUC of ${useProxy ? "visitor engagement score" : "combined lead score"} vs actual sale (0.5 = coin flip, 1.0 = perfect)`, round(a, 3), undefined, "deal_outcomes");
      b.kpi("Score AUC", fa);
      b.say(`As a ranking of who will buy, the ${useProxy ? "engagement proxy" : "combined score"} has an AUC of ${b.c(fa)} (0.5 = coin flip, 1.0 = perfect).`);
      if (!useProxy) {
        const ae = auc(withOut.filter((r) => r.won && r.explicit != null).map((r) => r.explicit!), withOut.filter((r) => !r.won && r.explicit != null).map((r) => r.explicit!));
        const ai = auc(withOut.filter((r) => r.won && r.implicit != null).map((r) => r.implicit!), withOut.filter((r) => !r.won && r.implicit != null).map((r) => r.implicit!));
        if (ae != null && ai != null) {
          const f1 = b.f("AUC of explicit (stated-intent) score alone", round(ae, 3), undefined, "deal_outcomes");
          const f2 = b.f("AUC of implicit (behavioural) score alone", round(ai, 3), undefined, "deal_outcomes");
          b.say(`Separately, the explicit score reaches ${b.c(f1)} and the behavioural score ${b.c(f2)}.`);
        }
      }
    }
    const focus = p.focus?.city ?? p.focus?.region;
    if (focus) {
      const col = p.focus?.city ? "city" : "region";
      const fr = rows.filter((r) => r[col] === focus);
      const fOut = fr.filter((r) => r.won != null);
      const topShare = b.f(`${focus} — share of leads in the top band`, pctv(fr.filter((r) => bandOf(r) === order[0]).length, fr.length), "%", "leads");
      const allTop = b.f(`All leads — share in the top band`, pctv(rows.filter((r) => bandOf(r) === order[0]).length, n), "%", "leads");
      const fwr = b.f(`${focus} — lead→sale rate`, pctv(fOut.filter((r) => r.won).length, fOut.length), "%", "deal_outcomes");
      b.say(`**${focus}**: ${b.c(topShare)} of its leads sit in the top band vs ${b.c(allTop)} overall, and ${b.c(fwr)} of those with outcomes bought — so ${ratio(fr.filter((r) => bandOf(r) === order[0]).length, fr.length) < ratio(rows.filter((r) => bandOf(r) === order[0]).length, n) ? "lead quality at intake explains part of the gap" : "intake quality alone does not explain a lower close rate; look at dealer follow-up"}.`);
      if (fOut.length < 30) b.caveats.push(`${focus} has only ${fOut.length} leads with outcomes; treat its close rate as indicative.`);
    }
    b.caveats.push("Outcomes arrive 1–3 weeks after a lead, so the most recent leads have no outcome yet and are excluded from close rates.");
    if (withOut.length < 100) b.caveats.push(`Only ${withOut.length} outcomes — band close rates carry margins of ±10 points or more.`);
    b.next.push("Keep dealers recording outcomes (won/lost + reason): every 100 extra outcomes tightens band close rates by several points.");
    return b.build(minConf(confFromN(withOut.length, 100, 400), useProxy ? "medium" : "high"));
  },
};

export const channelQuality: Assessment = {
  key: "channel_quality",
  name: "Channel & Campaign Quality",
  question: "Which first-touch sources and campaigns bring visitors who engage, convert and actually buy — not just the last click?",
  category: "Acquisition",
  method: "First-touch source/campaign from visitor_features for visitors first seen in the period: engagement, intent reach, conversion, leads and dealer-confirmed sales per 1,000 visitors; compared with last-touch share of converting sessions.",
  task: "stat_narration",
  keywords: ["channel", "campaign", "source", "utm", "attribution", "first touch", "last click", "paid", "meta", "google", "youtube", "roi", "media"],
  async compute(q, t, p) {
    const b = new Builder();
    const byDim = (dim: "first_source" | "first_campaign") =>
      q.q<{ k: string; n: number; eng: number; intent: number; conv: number; leads: number; outcomes: number; won: number }>(
        `select coalesce(vf.${dim}, '(none)') k, count(*)::int n, avg(vf.engagement_score)::float eng,
                count(*) filter (where vf.funnel_stage in ('intent','converted'))::int intent, count(*) filter (where vf.converted)::int conv,
                count(*) filter (where vf.lead_id is not null)::int leads, count(o.lead_id)::int outcomes, count(*) filter (where o.converted)::int won
           from visitor_features vf left join deal_outcomes o on o.lead_id = vf.lead_id
          where vf.tenant_id = $1 and vf.first_seen >= $2 and vf.first_seen < $3 group by 1 order by 2 desc`,
        [t, p.from, p.to],
      );
    const src = await byDim("first_source");
    const camp = (await byDim("first_campaign")).filter((c) => c.k !== "(none)");
    const n = src.reduce((s, r) => s + r.n, 0);
    const conv = src.reduce((s, r) => s + r.conv, 0);
    const won = src.reduce((s, r) => s + r.won, 0);
    const fn = b.f("New visitors first seen in period", n, undefined, "visitor_features");
    const fc = b.f("New-visitor conversion rate (all sources)", pctv(conv, n), "%", "visitor_features");
    const fw = b.f("Dealer-confirmed sales per 1,000 new visitors (all sources)", round(1000 * ratio(won, n), 1), undefined, "deal_outcomes");
    b.kpi("New visitors", fn);
    b.kpi("Conversion", fc);
    b.kpi("Sales / 1k visitors", fw);
    b.say(`${b.c(fn)} new visitors arrived in the period; ${b.c(fc)} converted and they produced ${b.c(fw)} dealer-confirmed sales per 1,000.`);
    const tbl = (rows: typeof src) => rows.slice(0, 10).map((r) => ({ source: r.k, visitors: r.n, avg_engagement: round(r.eng, 1), reached_intent: `${pctv(r.intent, r.n)}%`, converted: `${pctv(r.conv, r.n)}%`, leads: r.leads, sales_per_1k: round(1000 * ratio(r.won, r.n), 1) }));
    b.chart({ type: "table", title: "First-touch source quality", data: tbl(src) });
    if (camp.length) b.chart({ type: "table", title: "First-touch campaign quality", data: tbl(camp).map(({ source, ...rest }) => ({ campaign: source, ...rest })) });
    const big = src.filter((r) => r.n >= 100);
    b.chart({ type: "bar", title: "Conversion vs intent reach by first-touch source", unit: "%", x: "label", data: big.slice(0, 8).map((r) => ({ label: r.k, converted: pctv(r.conv, r.n), intent: pctv(r.intent, r.n) })), series: [{ key: "converted", label: "Converted %" }, { key: "intent", label: "Reached intent %" }] });
    const q1 = [...big].sort((a, c) => ratio(c.conv, c.n) - ratio(a.conv, a.n));
    if (q1.length >= 2) {
      const hi = q1[0], lo = q1[q1.length - 1];
      const fh = b.f(`Best-converting first-touch source: ${hi.k}`, pctv(hi.conv, hi.n), "%", "visitor_features");
      const fl = b.f(`Weakest-converting first-touch source: ${lo.k}`, pctv(lo.conv, lo.n), "%", "visitor_features");
      b.say(`${hi.k} brings the best-converting first visits (${b.c(fh)}); ${lo.k} the weakest (${b.c(fl)}).`);
    }
    const q2 = big.filter((r) => r.outcomes >= 10).sort((a, c) => ratio(c.won, c.n) - ratio(a.won, a.n));
    if (q2.length) {
      const fs = b.f(`Most sales per 1,000 visitors: ${q2[0].k}`, round(1000 * ratio(q2[0].won, q2[0].n), 1), undefined, "deal_outcomes");
      b.say(`Measured on real sales, ${q2[0].k} leads with ${b.c(fs)} sales per 1,000 new visitors.`);
    }
    for (const c of camp.filter((x) => x.n >= 50).slice(0, 5)) b.f(`Campaign ${c.k} — first-touch conversion rate (${c.n} visitors)`, pctv(c.conv, c.n), "%", "visitor_features");

    const last = await q.q<{ k: string; n: number }>(
      `select coalesce(utm_source, case when referrer is null or referrer = '' then 'direct' else 'referral' end) k, count(*)::int n
         from session_rollup where tenant_id = $1 and started_at >= $2 and started_at < $3 and converted group by 1 order by 2 desc`,
      [t, p.from, p.to],
    );
    const lastTot = last.reduce((s, r) => s + r.n, 0);
    const convTot = src.reduce((s, r) => s + r.conv, 0);
    const cmp = src.slice(0, 8).map((r) => ({ label: r.k, first_touch: pctv(r.conv, convTot), last_touch: pctv(last.find((l) => l.k === r.k)?.n ?? 0, lastTot) }));
    b.chart({ type: "bar", title: "Share of conversions: first touch vs last touch", unit: "%", x: "label", data: cmp, series: [{ key: "first_touch", label: "First touch" }, { key: "last_touch", label: "Last touch" }] });
    const under = [...cmp].sort((a, c) => (c.first_touch - c.last_touch) - (a.first_touch - a.last_touch))[0];
    if (under && under.first_touch > under.last_touch) {
      const f1 = b.f(`${under.label} — share of converters it first introduced`, under.first_touch, "%", "visitor_features");
      const f2 = b.f(`${under.label} — share of converting sessions it gets last-click credit for`, under.last_touch, "%", "session_rollup");
      b.say(`${under.label} is under-credited by last click: it first introduced ${b.c(f1)} of converters but gets ${b.c(f2)} of last-click credit.`);
    }
    // Paid media (only when ad spend has been pulled, e.g. via Windsor.ai): cost per REAL lead and sale.
    const paid = await q.q<{ campaign: string; platform: string; spend: number; clicks: number; conv: number }>(
      `select campaign, platform, sum(spend)::float spend, sum(clicks)::float clicks, sum(conversions)::float conv
         from ad_performance where tenant_id = $1 and date >= $2::date and date < $3::date group by 1, 2 having sum(spend) > 0 order by 3 desc`,
      [t, p.from, p.to],
    );
    if (paid.length) {
      const norm = (s: string | null) => String(s ?? "").toLowerCase().normalize("NFKD").replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "");
      const leadsBy = await q.q<{ k: string; leads: number; won: number }>(
        `select l.utm->>'utm_campaign' k, count(*)::int leads, count(*) filter (where o.converted)::int won
           from leads l left join deal_outcomes o on o.lead_id = l.id
          where l.tenant_id = $1 and l.created_at >= $2 and l.created_at < $3 and l.utm->>'utm_campaign' is not null group by 1`,
        [t, p.from, p.to],
      );
      const lb = new Map(leadsBy.map((r) => [norm(r.k), r]));
      const rows = paid.map((r) => ({ ...r, leads: lb.get(norm(r.campaign))?.leads ?? 0, won: lb.get(norm(r.campaign))?.won ?? 0 }));
      const spend = rows.reduce((s, r) => s + r.spend, 0);
      const leadsN = rows.reduce((s, r) => s + r.leads, 0);
      const wonN = rows.reduce((s, r) => s + r.won, 0);
      const platConv = rows.reduce((s, r) => s + r.conv, 0);
      const fsp = b.f("Paid media spend in period (matched ad accounts)", round(spend, 0), undefined, "ad_performance");
      const fpc = b.f("Platform-reported conversions in period", round(platConv, 0), undefined, "ad_performance");
      const fpl = b.f("Leads captured on site from paid campaigns (utm_campaign match)", leadsN, undefined, "leads");
      b.kpi("Paid spend", fsp);
      if (leadsN) {
        const fcpl = b.f("Cost per real lead (spend ÷ on-site leads)", round(spend / leadsN, 0), undefined, "ad_performance");
        b.kpi("Cost / real lead", fcpl);
        b.say(`Paid campaigns spent ${b.c(fsp)} and platforms reported ${b.c(fpc)} conversions, while ${b.c(fpl)} leads actually reached the site — a cost per real lead of ${b.c(fcpl)}.`);
      } else b.say(`Paid campaigns spent ${b.c(fsp)} (platforms reported ${b.c(fpc)} conversions) but no on-site leads carry a matching utm_campaign yet.`);
      if (wonN) {
        const fcps = b.f("Cost per dealer-confirmed sale from paid campaigns", round(spend / wonN, 0), undefined, "ad_performance");
        b.say(`Measured on dealer-confirmed sales, paid media cost ${b.c(fcps)} per sale.`);
      }
      b.chart({
        type: "table",
        title: "Paid campaigns — platform spend vs real outcomes",
        data: rows.slice(0, 12).map((r) => ({ campaign: r.campaign, platform: r.platform === "google_ads" ? "Google Ads" : "Meta", spend: round(r.spend, 0), clicks: round(r.clicks, 0), platform_conversions: round(r.conv, 0), site_leads: r.leads, sales: r.won, cost_per_lead: r.leads ? round(r.spend / r.leads, 0) : "—", cost_per_sale: r.won ? round(r.spend / r.won, 0) : "—" })),
      });
      const unmatched = rows.filter((r) => !lb.has(norm(r.campaign))).length;
      if (unmatched) b.caveats.push(`${unmatched} paid campaign(s) have no leads with a matching utm_campaign — tag ad URLs with utm_campaign equal to the campaign name to attribute them.`);
      b.caveats.push("Spend comes from the ad platforms via Windsor.ai; leads and sales are Audience+'s own consented first-party records.");
    }
    b.caveats.push("First touch is the first session the cookie saw; visitors who cleared cookies or first came before tracking began are credited to a later source.");
    b.caveats.push("Comparing channels is observational — channels reach different audiences, so quality differences are not the incremental effect of the spend.");
    b.next.push("Run a geo or audience holdout on the top paid channel to measure incremental sales, not just attributed ones.");
    return b.build(confFromN(n, 500, 3000));
  },
};

const FEATURES: [string, string][] = [
  ["sessions", "Sessions before the lead"],
  ["pv", "Page views before the lead"],
  ["minutes", "Minutes on site before the lead"],
  ["scroll", "Average scroll depth (%)"],
  ["videos", "Videos completed"],
  ["downloads", "Downloads"],
  ["calc", "Price-calculator uses"],
  ["dealer", "Dealer-locator actions"],
  ["whatsapp", "WhatsApp clicks"],
  ["compare", "Comparison actions"],
  ["products", "Distinct products viewed"],
  ["days", "Days from first visit to lead"],
];

export const postConversion: Assessment = {
  key: "post_conversion",
  name: "Post-Conversion Correlation",
  question: "Which on-site behaviours before the enquiry distinguish leads that bought from leads that didn't?",
  category: "Leads & outcomes",
  method: "Pre-lead behaviour per lead from session_rollup (sessions started before the lead), won vs lost from deal_outcomes: mean differences with 95% CIs, Cohen's d, and won-rate splits for yes/no behaviours.",
  task: "lead_scoring",
  keywords: ["sale", "sold", "won", "lost", "buy", "bought", "outcome", "predict", "behaviour", "behavior", "preceded", "real sales", "closed"],
  async compute(q, t, p) {
    const b = new Builder();
    const load = (from: string | null) =>
      q.q<Record<string, number> & { won: boolean }>(
        `select o.converted won, count(s.session_id)::int sessions, coalesce(sum(s.page_views),0)::float pv, coalesce(sum(s.duration_s),0)::float / 60 minutes,
                coalesce(avg(s.max_scroll),0)::float scroll, coalesce(sum(s.video_completes),0)::float videos, coalesce(sum(s.downloads),0)::float downloads,
                coalesce(sum(s.calc_uses),0)::float calc, coalesce(sum(s.dealer_locator),0)::float dealer, coalesce(sum(s.whatsapp),0)::float whatsapp,
                coalesce(sum(s.comparisons),0)::float compare,
                (select count(distinct x) from session_rollup s2, unnest(s2.products) x where s2.tenant_id = l.tenant_id and s2.anon_id = l.anon_id and s2.started_at <= l.created_at)::float products,
                coalesce(extract(epoch from l.created_at - min(s.started_at)) / 86400, 0)::float days
           from leads l join deal_outcomes o on o.lead_id = l.id
           left join session_rollup s on s.tenant_id = l.tenant_id and s.anon_id = l.anon_id and s.started_at <= l.created_at
          where l.tenant_id = $1 and ($2::timestamptz is null or l.created_at >= $2) and l.created_at < $3
          group by l.id, o.converted, l.created_at, l.tenant_id, l.anon_id`,
        [t, from, p.to],
      );
    let rows = await load(p.from);
    let widened = false;
    if (rows.length < 60) {
      rows = await load(null);
      widened = true;
    }
    const w = rows.filter((r) => r.won), l = rows.filter((r) => !r.won);
    const f1 = b.f("Leads with a recorded outcome analysed", rows.length, undefined, "deal_outcomes");
    const f2 = b.f("Won (bought)", w.length, undefined, "deal_outcomes");
    const f3 = b.f("Lost", l.length, undefined, "deal_outcomes");
    b.kpi("Outcomes", f1);
    b.kpi("Won", f2);
    b.kpi("Lost", f3);
    if (widened) b.caveats.push("Fewer than 60 outcomes in the selected period, so all leads with outcomes up to the end date are used.");
    if (w.length < 10 || l.length < 10) {
      b.caveats.push("Need at least 10 won and 10 lost leads to compare behaviours — record more dealer outcomes.");
      return b.build("low");
    }
    b.say(`Comparing ${b.c(f2)} leads that bought with ${b.c(f3)} that did not, using only behaviour from sessions that started before each enquiry.`);
    const effects = FEATURES.map(([k, label]) => ({ k, label, ...diffMeans(w.map((r) => r[k]), l.map((r) => r[k])) })).sort((a, c) => Math.abs(c.cohenD) - Math.abs(a.cohenD));
    b.chart({ type: "hbar", title: "Effect size: won vs lost (Cohen's d)", subtitle: "Positive = higher among buyers", x: "label", data: effects.map((e) => ({ label: e.label, d: round(e.cohenD, 2) })), series: [{ key: "d", label: "Cohen's d" }] });
    b.chart({ type: "table", title: "Pre-lead behaviour — buyers vs non-buyers", data: effects.map((e) => ({ behaviour: e.label, won_mean: round(e.ma, 2), lost_mean: round(e.mb, 2), difference: round(e.diff, 2), ci_95: `${round(e.lo, 2)} to ${round(e.hi, 2)}`, cohens_d: round(e.cohenD, 2) })) });
    effects.slice(0, 4).forEach((e, i) => {
      const fa = b.f(`${e.label} — mean among buyers`, e.ma, undefined, "session_rollup");
      const fb = b.f(`${e.label} — mean among non-buyers`, e.mb, undefined, "session_rollup");
      const fd = b.f(`${e.label} — Cohen's d (won vs lost)`, round(e.cohenD, 2), undefined, "session_rollup");
      const sig = e.lo > 0 || e.hi < 0;
      b.f(`${e.label} — 95% CI of the difference excludes zero`, sig ? "yes" : "no", undefined, "session_rollup");
      if (i === 0) b.say(`The clearest separator is ${e.label.toLowerCase()}: ${b.c(fa)} for buyers vs ${b.c(fb)} for non-buyers (d = ${fd.txt} ${fd.ref}${sig ? ", difference clear of zero" : ", but the interval includes zero"}).`);
      else b.say(`${e.label}: ${b.c(fa)} vs ${b.c(fb)} (d = ${fd.txt} ${fd.ref}).`);
    });
    const binary: [string, string][] = [["calc", "Used the price calculator"], ["dealer", "Used the dealer locator"], ["compare", "Compared products"], ["downloads", "Downloaded a brochure/spec"], ["videos", "Completed a video"], ["whatsapp", "Clicked WhatsApp"]];
    const splits = binary.map(([k, label]) => {
      const yes = rows.filter((r) => r[k] > 0), no = rows.filter((r) => !(r[k] > 0));
      const d = diffProp(yes.filter((r) => r.won).length, yes.length, no.filter((r) => r.won).length, no.length);
      return { k, label, yes: yes.length, no: no.length, ...d };
    }).filter((s) => s.yes >= 10 && s.no >= 10).sort((a, c) => c.diff - a.diff);
    b.chart({ type: "bar", title: "Won rate: did vs didn't", unit: "%", x: "label", data: splits.map((s) => ({ label: s.label, did: round(100 * s.p1, 1), did_not: round(100 * s.p2, 1) })), series: [{ key: "did", label: "Did it" }, { key: "did_not", label: "Didn't" }] });
    for (const s of splits.slice(0, 3)) {
      const fy = b.f(`Won rate — ${s.label.toLowerCase()} (${s.yes} leads)`, round(100 * s.p1, 1), "%", "deal_outcomes");
      const fno = b.f(`Won rate — did not (${s.no} leads)`, round(100 * s.p2, 1), "%", "deal_outcomes");
      const fd = b.f(`${s.label} — difference in won rate, 95% CI`, `${round(100 * s.diff, 1)} pts (${round(100 * s.lo, 1)} to ${round(100 * s.hi, 1)})`, undefined, "deal_outcomes");
      b.say(`Leads who ${s.label.toLowerCase().replace(/^used/, "used").replace(/^clicked/, "clicked")} bought at ${b.c(fy)} vs ${b.c(fno)} for those who didn't [${fd.id}].`);
    }
    b.caveats.push("These are associations: behaviours that precede a sale also mark people who were already closer to buying. They are good scoring signals, not proof that pushing the behaviour creates sales.");
    b.caveats.push("Only behaviour from the same browser (cookie) before the enquiry is counted; cross-device research is invisible.");
    b.next.push("Feed the strongest separators into the implicit lead score and re-check AUC in Lead Seriousness.");
    return b.build(minConf(confFromN(Math.min(w.length, l.length), 40, 150), "high"));
  },
};
