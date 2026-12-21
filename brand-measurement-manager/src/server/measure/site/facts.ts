import "server-only";
import { tx } from "@/server/db";
import { delta, ratio, type Basis, type CouncilFinding, type Delta, type Fact, type FactPack } from "@/lib/measure";
import { fmt, fmtInt, pct, signedPct } from "@/lib/utils";
import type { Scope } from "../period";
import type { Rate, SiteSummary } from "@/components/measure/site/types";
import { INTENT_LABEL, PAGE_TYPE_LABEL, TIER_LABEL } from "@/components/measure/site/types";
import { behaviour, siteFunnel } from "./behaviour";
import { flow } from "./flow";
import { demographics, interests } from "./who";
import { intent } from "./intent";
import { DEMO_ALL_CHANNELS, IN_SIDES, SIDE, monthJoin, sides } from "./common";

type Finding = Omit<CouncilFinding, "agree" | "of">;
const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_|_$/g, "").slice(0, 40) || "none";
const secs = (v: number | null | undefined) => (v == null ? "—" : `${Math.round(v)} s`);
const pts = (v: number | null | undefined) => (v == null ? "—" : `${v > 0 ? "+" : ""}${(v * 100).toFixed(1)} pts`);
const idx = (v: number | null | undefined) => (v == null ? "—" : String(Math.round(v)));
const NOW = "this period", PREV = "comparison period";
const typeLabel = (k: string) => PAGE_TYPE_LABEL[k] ?? k;

/** Collects facts (unique ids, nothing for a figure that could not be measured) and the findings that cite them. */
class Pack {
  facts: Fact[] = []; findings: Finding[] = []; allow = new Set<string>(); gaps: string[] = [];
  private ids = new Map<string, Fact>();
  add(id: string, label: string, display: string | null, value: number | null | undefined, group: string, o: { unit?: string; basis?: Basis; source?: string } = {}) {
    if (display == null || display === "—" || this.ids.has(id)) return;
    if (value !== undefined && (value == null || !isFinite(value))) return;
    const f: Fact = { id, label, display, value: value ?? null, group, basis: o.basis ?? "observed", source: o.source, unit: o.unit };
    this.ids.set(id, f); this.facts.push(f);
  }
  text(id: string, label: string, text: string | null | undefined, group: string) {
    if (!text || this.ids.has(id)) return;
    const f: Fact = { id, label, display: text, value: null, group, basis: "observed" };
    this.ids.set(id, f); this.facts.push(f);
    if (/\d/.test(text)) this.allow.add(text);
  }
  /** now / comparison / change as three facts */
  trio(id: string, label: string, d: Delta, show: (v: number | null) => string, group: string, o: { unit?: string; basis?: Basis; points?: boolean } = {}) {
    this.add(id, `${label}, ${NOW}`, d.now == null ? null : show(d.now), d.now, group, o);
    this.add(`${id}.prev`, `${label}, ${PREV}`, d.before == null ? null : show(d.before), d.before, group, o);
    if (o.points) { if (d.now != null && d.before != null) this.add(`${id}.change`, `${label}, change in percentage points`, pts(d.now - d.before), d.now - d.before, group, { unit: "pts" }); }
    else this.add(`${id}.change`, `${label}, change against the ${PREV}`, d.change == null ? null : signedPct(d.change), d.change, group, { unit: "pct" });
  }
  rate(id: string, label: string, r: Rate | null | undefined, group: string) { if (r?.quoted && r.value != null) this.add(id, label, pct(r.value), r.value, group, { unit: "pct" }); }
  d(id: string) { return this.ids.get(id)?.display ?? ""; }
  has(...ids: string[]) { return ids.every((i) => this.ids.has(i)); }
  find(f: Finding) { if (this.has(...f.evidence)) this.findings.push(f); }
}

const pack = (p: Pack, headline: string): FactPack => ({ facts: p.facts, rules: { headline, findings: p.findings.slice(0, 8) }, allow: [...p.allow], gaps: [...new Set(p.gaps)] });

// ───────────── movement (web.*) ─────────────
export async function movementFacts(s: Scope): Promise<FactPack> {
  const [b, f, fn] = await Promise.all([behaviour(s), flow(s), siteFunnel(s)]);
  const p = new Pack();
  p.gaps.push(...b.gaps, ...f.gaps, ...fn.gaps, ...fn.paid.gaps);
  const T = b.totals;
  p.trio("web.sessions", "Website sessions", T.sessions, fmtInt, "Traffic", { unit: "count" });
  p.add("web.users", `Users (daily users added up — an upper bound), ${NOW}`, T.users.now == null ? null : fmtInt(T.users.now), T.users.now, "Traffic", { unit: "count", basis: "estimated" });
  p.trio("web.engaged_rate", "Engaged-session rate", T.engaged_rate, (v) => pct(v), "Engagement", { unit: "pct", points: true });
  p.trio("web.engagement_time", "Engagement time per session", T.engagement_time, secs, "Engagement", { unit: "s" });
  p.trio("web.pages_per_session", "Pages per session", T.pages_per_session, (v) => fmt(v, 2), "Engagement", { unit: "ratio" });
  p.trio("web.key_event_rate", "Key events per session", T.key_event_rate, (v) => pct(v, 2), "Key events", { unit: "pct", points: true });
  p.trio("web.key_events", "Key events", T.key_events, fmtInt, "Key events", { unit: "count" });
  p.trio("web.returning_share", "Share of sessions from returning visitors", b.returning_share, (v) => pct(v), "Engagement", { unit: "pct", points: true });

  for (const r of b.by_channel.slice(0, 6)) {
    const k = slug(r.key);
    p.add(`web.channel.${k}.share`, `${r.label}: share of sessions, ${NOW}`, r.share == null ? null : pct(r.share), r.share, "Channels", { unit: "pct" });
    p.rate(`web.channel.${k}.engaged_rate`, `${r.label}: engaged-session rate, ${NOW}`, r.engaged_rate, "Channels");
    p.rate(`web.channel.${k}.key_rate`, `${r.label}: key events per session, ${NOW}`, r.key_event_rate, "Channels");
    if (/\d/.test(r.label)) p.allow.add(r.label);
  }
  for (const r of b.by_device.slice(0, 3)) {
    const k = slug(r.key);
    p.add(`web.device.${k}.share`, `${r.label} devices: share of sessions, ${NOW}`, r.share == null ? null : pct(r.share), r.share, "Devices", { unit: "pct" });
    p.rate(`web.device.${k}.engaged_rate`, `${r.label} devices: engaged-session rate, ${NOW}`, r.engaged_rate, "Devices");
    p.rate(`web.device.${k}.key_rate`, `${r.label} devices: key events per session, ${NOW}`, r.key_event_rate, "Devices");
  }
  for (const r of b.by_landing_type.slice(0, 5)) {
    const k = slug(r.key);
    p.add(`web.landing_type.${k}.share`, `Sessions that land on ${typeLabel(r.key).toLowerCase()} pages: share of sessions, ${NOW}`, r.share == null ? null : pct(r.share), r.share, "Landing pages", { unit: "pct" });
    p.rate(`web.landing_type.${k}.key_rate`, `Sessions that land on ${typeLabel(r.key).toLowerCase()} pages: key events per session, ${NOW}`, r.key_event_rate, "Landing pages");
  }
  // landing pages that convert above / below the site
  const quoted = b.landings.filter((r) => r.key_event_rate.quoted);
  const best = [...quoted].filter((r) => r.key_vs_site.verdict === "above").sort((a, c) => (c.key_event_rate.value ?? 0) - (a.key_event_rate.value ?? 0))[0];
  const worst = [...quoted].filter((r) => r.key_vs_site.verdict === "below").sort((a, c) => c.sessions - a.sessions)[0];
  if (best) { p.text("web.landing.best", "Landing page with the highest key-event rate that is significantly above the site", best.key, "Landing pages"); p.rate("web.landing.best.key_rate", `Key events per session of sessions landing on ${best.key}, ${NOW}`, best.key_event_rate, "Landing pages"); p.add("web.landing.best.share", `Share of sessions landing on ${best.key}, ${NOW}`, pct(best.share), best.share, "Landing pages"); }
  if (worst) { p.text("web.landing.weak", "Busiest landing page whose key-event rate is significantly below the site", worst.key, "Landing pages"); p.rate("web.landing.weak.key_rate", `Key events per session of sessions landing on ${worst.key}, ${NOW}`, worst.key_event_rate, "Landing pages"); p.add("web.landing.weak.share", `Share of sessions landing on ${worst.key}, ${NOW}`, pct(worst.share), worst.share, "Landing pages"); }

  // flow
  const v = f.page;
  if (v) {
    const basis: Basis = f.exact ? "observed" : "estimated";
    p.text("web.flow.source", "How the page-to-page flow was obtained", f.exact ? "exact session paths (GA4 BigQuery export)" : "reconstructed from GA4 aggregates (an approximation)", "Flow");
    p.rate("web.flow.entry_exit_rate", `Sessions that leave from their entry page, ${NOW}`, v.totals.entry_exit_rate, "Flow");
    if (f.compare) p.add("web.flow.entry_exit_rate.prev", `Sessions that leave from their entry page, ${PREV}`, f.compare.entry_exit_rate.before == null ? null : pct(f.compare.entry_exit_rate.before), f.compare.entry_exit_rate.before, "Flow", { basis });
    const e = v.entries[0];
    if (e) {
      p.text("web.entry.top", "Busiest entry page", e.page, "Flow");
      p.add("web.entry.top.share", `Share of entries on ${e.page}, ${NOW}`, e.share == null ? null : pct(e.share), e.share, "Flow", { basis });
      p.rate("web.entry.top.exit_rate", `Sessions entering on ${e.page} that leave without a second page, ${NOW}`, e.exit_rate, "Flow");
      if (e.top_next) { p.text("web.entry.top.next", `Most common second page after ${e.page}`, e.top_next, "Flow"); p.add("web.entry.top.next_share", `Share of ${e.page} entries that go on to ${e.top_next}`, e.top_next_share == null ? null : pct(e.top_next_share), e.top_next_share, "Flow", { basis }); }
    }
    const leak = v.entries.filter((x) => x.exit_vs_site.verdict === "above" && x.exit_rate.quoted).sort((a, c) => c.sessions - a.sessions)[0];
    if (leak) { p.text("web.entry.leak", "Busiest entry page that loses visitors at once significantly more often than the site", leak.page, "Flow"); p.rate("web.entry.leak.exit_rate", `Sessions entering on ${leak.page} that leave without a second page, ${NOW}`, leak.exit_rate, "Flow"); }
    const x = v.exits[0];
    if (x) { p.text("web.exit.top", "Page where most journeys end", x.page, "Flow"); p.add("web.exit.top.share", `Share of all exits that happen on ${x.page}, ${NOW}`, x.share == null ? null : pct(x.share), x.share, "Flow", { basis }); }
    const route = v.before_key_event[0];
    if (route) { p.text("web.route.top", "Most common route that ends in a key event", route.path.join(" → "), "Flow"); p.add("web.route.top.share", `Share of key-event sessions that took the route ${route.path.join(" → ")}`, route.share == null ? null : pct(route.share), route.share, "Flow", { basis }); }
    p.add("web.loops.share", `Share of page-to-page steps that go back to a page already seen, ${NOW}`, v.loops.share == null ? null : pct(v.loops.share), v.loops.share, "Flow", { basis });
    for (const st of v.steps.slice(0, 3)) p.rate(`web.flow.exit_at_${st.depth}`, `Sessions that leave after page ${st.depth} of the visit, of those that reached it, ${NOW}`, st.exit_rate, "Flow");
    const tv = f.type;
    const te = tv?.entries[0];
    if (te) { p.text("web.entry_type.top", "Page type most journeys start on", typeLabel(te.page), "Flow"); p.add("web.entry_type.top.share", `Share of entries on ${typeLabel(te.page).toLowerCase()} pages, ${NOW}`, te.share == null ? null : pct(te.share), te.share, "Flow", { basis }); }
    for (const pg of [e?.page, e?.top_next, x?.page, leak?.page, ...(route?.path ?? [])]) if (pg && /\d/.test(pg)) p.allow.add(pg);
  }

  // funnel
  for (const st of fn.steps) {
    p.add(`web.funnel.${st.key}`, `Site funnel — ${st.label.toLowerCase()}, ${NOW}`, st.now == null ? null : fmtInt(st.now), st.now, "Site funnel", { unit: "count", basis: st.basis });
    if (st.key !== "sessions") p.add(`web.funnel.${st.key}.of_sessions`, `Site funnel — ${st.label.toLowerCase()} as a share of sessions, ${NOW}`, st.of_sessions == null ? null : pct(st.of_sessions, st.of_sessions < 0.1 ? 2 : 1), st.of_sessions, "Site funnel", { unit: "pct", basis: st.basis });
    if (st.key !== "sessions") p.add(`web.funnel.${st.key}.change`, `Site funnel — ${st.label.toLowerCase()}, change against the ${PREV}`, st.change == null ? null : signedPct(st.change), st.change, "Site funnel", { unit: "pct", basis: st.basis });
  }
  // paid against organic
  for (const g of fn.paid.groups) {
    const k = slug(g.key);
    p.add(`web.${k}.share`, `${g.label}: share of sessions, ${NOW}`, g.share == null ? null : pct(g.share), g.share, "Paid against organic", { unit: "pct" });
    p.rate(`web.${k}.engaged_rate`, `${g.label}: engaged-session rate, ${NOW}`, g.engaged_rate, "Paid against organic");
    p.rate(`web.${k}.key_rate`, `${g.label}: key events per session, ${NOW}`, g.key_event_rate, "Paid against organic");
    p.add(`web.${k}.engagement_time`, `${g.label}: engagement time per session, ${NOW}`, g.engagement_time == null ? null : secs(g.engagement_time), g.engagement_time, "Paid against organic", { unit: "s" });
  }
  const c = fn.paid.contrasts.find((x) => x.against === "organic_search");
  if (c && c.engaged_rate.verdict !== "thin") p.add("web.paid_vs_organic.engaged_gap", `Paid minus organic search: engaged-session rate, in percentage points (${c.engaged_rate.significant ? "significant" : "not significant"})`, pts(c.engaged_rate.delta), c.engaged_rate.delta, "Paid against organic", { unit: "pts" });
  if (c && c.key_event_rate.verdict !== "thin") p.add("web.paid_vs_organic.key_gap", `Paid minus organic search: key events per session, in percentage points (${c.key_event_rate.significant ? "significant" : "not significant"})`, pts(c.key_event_rate.delta), c.key_event_rate.delta, "Paid against organic", { unit: "pts" });
  const camps = fn.paid.campaigns.filter((r) => r.engaged_rate.quoted);
  const topCamp = [...camps].sort((a, d2) => (d2.engaged_rate.value ?? 0) - (a.engaged_rate.value ?? 0))[0];
  const lowCamp = [...camps].sort((a, d2) => (a.engaged_rate.value ?? 0) - (d2.engaged_rate.value ?? 0))[0];
  if (topCamp) { p.text("web.campaign.best", "Paid campaign whose visitors engage most on the site", topCamp.campaign, "Paid against organic"); p.rate("web.campaign.best.engaged_rate", `Engaged-session rate of visitors from ${topCamp.campaign}, ${NOW}`, topCamp.engaged_rate, "Paid against organic"); p.allow.add(topCamp.campaign); }
  if (lowCamp && lowCamp !== topCamp) { p.text("web.campaign.weak", "Paid campaign whose visitors engage least on the site", lowCamp.campaign, "Paid against organic"); p.rate("web.campaign.weak.engaged_rate", `Engaged-session rate of visitors from ${lowCamp.campaign}, ${NOW}`, lowCamp.engaged_rate, "Paid against organic"); p.add("web.campaign.weak.share", `Share of site sessions from ${lowCamp.campaign}, ${NOW}`, lowCamp.share == null ? null : pct(lowCamp.share), lowCamp.share, "Paid against organic"); p.allow.add(lowCamp.campaign); }

  // ── what the numbers alone say
  const up = (T.sessions.change ?? 0) >= 0;
  p.find({ title: up ? "Traffic grew against the comparison period" : "Traffic fell against the comparison period",
    body: `The site had ${p.d("web.sessions")} sessions, ${p.d("web.sessions.change")} against the comparison period (${p.d("web.sessions.prev")}).`,
    evidence: ["web.sessions", "web.sessions.prev", "web.sessions.change"], kind: up ? "win" : "risk", confidence: "high",
    action: up ? "Check which channels brought the extra sessions before crediting a campaign." : "Find the channel that lost sessions and check its spend and tracking first.", horizon: "now" });
  const eUp = (T.engaged_rate.now ?? 0) >= (T.engaged_rate.before ?? 0);
  p.find({ title: eUp ? "Visitors engage at least as much as before" : "Visitors engage less than before",
    body: `${p.d("web.engaged_rate")} of sessions were engaged, ${p.d("web.engaged_rate.change")} against the comparison period, with ${p.d("web.pages_per_session")} pages per session.`,
    evidence: ["web.engaged_rate", "web.engaged_rate.change", "web.pages_per_session"], kind: eUp ? "win" : "risk", confidence: "high",
    action: eUp ? "Keep the landing pages that carry this engagement in the next flight." : "Review the landing pages of the channels that grew: more sessions with less engagement usually means a weaker match.", horizon: "next" });
  if (c?.engaged_rate.significant) {
    const below = (c.engaged_rate.delta ?? 0) < 0;
    p.find({ title: below ? "Paid visitors engage less than organic search visitors" : "Paid visitors engage more than organic search visitors",
      body: `Paid campaigns bring ${p.d("web.paid.share")} of sessions and ${p.d("web.paid.engaged_rate")} of them are engaged, against ${p.d("web.organic_search.engaged_rate")} for organic search: a gap of ${p.d("web.paid_vs_organic.engaged_gap")}, which is significant.`,
      evidence: ["web.paid.share", "web.paid.engaged_rate", "web.organic_search.engaged_rate", "web.paid_vs_organic.engaged_gap"], kind: below ? "risk" : "win", confidence: "high",
      action: below ? "Move paid traffic to the landing pages that organic visitors engage with, and trim the campaigns at the bottom of the per-campaign table." : "Scale the paid campaigns at the top of the per-campaign table.", horizon: "now" });
  }
  p.find({ title: "One campaign sends visitors who do not engage",
    body: `Visitors from ${p.d("web.campaign.weak")} are engaged in ${p.d("web.campaign.weak.engaged_rate")} of sessions, against ${p.d("web.campaign.best.engaged_rate")} for ${p.d("web.campaign.best")}.`,
    evidence: ["web.campaign.weak", "web.campaign.weak.engaged_rate", "web.campaign.best", "web.campaign.best.engaged_rate"], kind: "opportunity", confidence: "medium",
    action: "Check the weak campaign's audience and landing page; if its job is reach, judge it on reach and not on site engagement.", horizon: "next" });
  p.find({ title: "An entry page loses visitors at once",
    body: `${p.d("web.entry.leak")} loses ${p.d("web.entry.leak.exit_rate")} of the sessions that start there before a second page — significantly more than the rest of the site.`,
    evidence: ["web.entry.leak", "web.entry.leak.exit_rate"], kind: "risk", confidence: f.exact ? "high" : "medium",
    action: "Give this page a clear next step above the fold and check that the ads pointing at it promise what the page shows.", horizon: "now" });
  p.find({ title: "One landing page converts above the site",
    body: `Sessions that land on ${p.d("web.landing.best")} produce key events at ${p.d("web.landing.best.key_rate")} per session, against ${p.d("web.key_event_rate")} for the whole site; it takes ${p.d("web.landing.best.share")} of sessions.`,
    evidence: ["web.landing.best", "web.landing.best.key_rate", "web.key_event_rate", "web.landing.best.share"], kind: "opportunity", confidence: "high",
    action: "Send more qualified traffic to this page and copy its structure to the weaker landing pages.", horizon: "next" });
  p.find({ title: "Where the site funnel narrows",
    body: `Of ${p.d("web.funnel.sessions")} sessions, ${p.d("web.funnel.engaged.of_sessions")} were engaged, at least ${p.d("web.funnel.reached.of_sessions")} reached a product or pricing page and key events came to ${p.d("web.funnel.key_event.of_sessions")} of sessions.`,
    evidence: ["web.funnel.sessions", "web.funnel.engaged.of_sessions", "web.funnel.reached.of_sessions", "web.funnel.key_event.of_sessions"], kind: "learning", confidence: "medium",
    action: "Work on the step with the largest loss first; the product and pricing step is a floor, so read it as “at least”.", horizon: "next" });
  if (v && !f.exact) p.find({ title: "The flow is an approximation",
    body: `Page-to-page movement is ${p.d("web.flow.source")}. Entry pages, exit pages and the funnel totals are sound; single links between pages are estimates.`,
    evidence: ["web.flow.source"], kind: "learning", confidence: "low", action: "Link GA4 to BigQuery to read exact session paths from the next refresh.", horizon: "later" });

  return pack(p, !T.sessions.now ? "There is no website data for this period." : up ? "The site drew more visits than in the comparison period; how well they engage decides what that is worth." : "The site drew fewer visits than in the comparison period; engagement shows whether the loss was the valuable part.");
}

// ───────────── audience (aud.*) ─────────────
export async function audienceFacts(s: Scope): Promise<FactPack> {
  const [w, it, inn] = await Promise.all([demographics(s), interests(s), intent(s)]);
  const p = new Pack();
  p.gaps.push(...w.gaps, ...it.gaps, ...inn.gaps);
  for (const band of ["18-24", "25-34", "35-44", "45-54", "55-64", "65+"]) p.allow.add(band);

  const age = w.dims.age, gender = w.dims.gender;
  if (age.available) {
    p.add("aud.age.coverage", `Share of sessions for which GA4 reports an age, ${NOW}`, age.coverage == null ? null : pct(age.coverage, 0), age.coverage, "Demographics", { unit: "pct" });
    for (const r of age.rows) {
      const k = slug(r.val);
      p.add(`aud.age.${k}.share`, `Age ${r.val}: share of identified sessions, ${NOW}`, r.share == null ? null : pct(r.share), r.share, "Demographics", { unit: "pct" });
      if (r.engaged_index.quoted) p.add(`aud.age.${k}.engaged_index`, `Age ${r.val}: engaged-rate index against the site (100 = average), ${NOW}`, idx(r.engaged_index.value), r.engaged_index.value, "Demographics", { unit: "index" });
      if (r.key_index.quoted) p.add(`aud.age.${k}.key_index`, `Age ${r.val}: key-event index against the site (100 = average), ${NOW}`, idx(r.key_index.value), r.key_index.value, "Demographics", { unit: "index" });
    }
  }
  if (gender.available) for (const r of gender.rows.slice(0, 2)) {
    p.add(`aud.gender.${slug(r.val)}.share`, `${r.val[0].toUpperCase()}${r.val.slice(1)} visitors: share of identified sessions, ${NOW}`, r.share == null ? null : pct(r.share), r.share, "Demographics", { unit: "pct" });
    if (r.key_index.quoted) p.add(`aud.gender.${slug(r.val)}.key_index`, `${r.val[0].toUpperCase()}${r.val.slice(1)} visitors: key-event index against the site, ${NOW}`, idx(r.key_index.value), r.key_index.value, "Demographics", { unit: "index" });
  }
  const rv = w.reached_vs_visited.age;
  if (rv) for (const r of rv.rows) {
    const k = slug(r.val);
    p.add(`aud.reach.age.${k}.ad_share`, `Age ${r.val}: share of ad impressions, ${NOW}`, r.ad_share == null ? null : pct(r.ad_share), r.ad_share, "Reached against visited", { unit: "pct" });
    p.add(`aud.reach.age.${k}.engaged_share`, `Age ${r.val}: share of engaged visits, ${NOW}`, r.engaged_share == null ? null : pct(r.engaged_share), r.engaged_share, "Reached against visited", { unit: "pct" });
  }
  const over = rv?.rows.filter((r) => r.verdict === "over").sort((a, b2) => (a.gap ?? 0) - (b2.gap ?? 0))[0];
  const under = rv?.rows.filter((r) => r.verdict === "under").sort((a, b2) => (b2.gap ?? 0) - (a.gap ?? 0))[0];
  if (over) p.text("aud.reach.over", "Age band the ads reach far more than it engages on the site", over.val, "Reached against visited");
  if (under) p.text("aud.reach.under", "Age band that engages on the site far more than the ads reach it", under.val, "Reached against visited");

  for (const d of ["city", "region"] as const) {
    const t = inn.geo[d].available ? inn.geo[d] : w.dims[d];
    if (!t.available) continue;
    for (const r of t.rows.slice(0, d === "city" ? 5 : 4)) {
      const k = slug(r.val);
      p.add(`aud.${d}.${k}.share`, `${r.val}: share of sessions with a known ${d}, ${NOW}`, r.share == null ? null : pct(r.share), r.share, "Geography", { unit: "pct" });
      if (r.key_index.quoted) p.add(`aud.${d}.${k}.key_index`, `${r.val}: key-event index against the site (100 = average), ${NOW}`, idx(r.key_index.value), r.key_index.value, "Geography", { unit: "index" });
    }
    const hot = t.rows.filter((r) => r.key_index.quoted && (r.key_index.low ?? 0) > 100).sort((a, b2) => (b2.key_index.value ?? 0) - (a.key_index.value ?? 0))[0];
    if (hot) { p.text(`aud.${d}.hot`, `The ${d} whose visitors are most likely to take a key action (index significantly above 100)`, hot.val, "Geography"); p.add(`aud.${d}.hot.key_index`, `${hot.val}: key-event index against the site`, idx(hot.key_index.value), hot.key_index.value, "Geography", { unit: "index" }); p.add(`aud.${d}.hot.share`, `${hot.val}: share of sessions`, hot.share == null ? null : pct(hot.share), hot.share, "Geography", { unit: "pct" }); }
  }
  const dev = w.dims.device;
  if (dev.available) for (const r of dev.rows.slice(0, 2)) {
    p.add(`aud.device.${slug(r.val)}.share`, `${r.val} visitors: share of sessions, ${NOW}`, r.share == null ? null : pct(r.share), r.share, "Devices", { unit: "pct" });
    if (r.key_index.quoted) p.add(`aud.device.${slug(r.val)}.key_index`, `${r.val} visitors: key-event index against the site, ${NOW}`, idx(r.key_index.value), r.key_index.value, "Devices", { unit: "index" });
  }

  // interests and content
  const ints = it.interests;
  if (ints.available) {
    const byIdx = ints.rows.filter((r) => r.key_index.quoted).sort((a, b2) => (b2.key_index.value ?? 0) - (a.key_index.value ?? 0));
    byIdx.slice(0, 3).forEach((r, i) => {
      p.text(`aud.interest.top${i + 1}`, `Interest category ranked ${i + 1} by key-event index`, r.val, "Interests");
      p.add(`aud.interest.top${i + 1}.key_index`, `${r.val}: key-event index against the site (100 = average), ${NOW}`, idx(r.key_index.value), r.key_index.value, "Interests", { unit: "index" });
      p.add(`aud.interest.top${i + 1}.share`, `${r.val}: share of site sessions (categories overlap), ${NOW}`, r.share == null ? null : pct(r.share), r.share, "Interests", { unit: "pct" });
    });
    const low = byIdx[byIdx.length - 1];
    if (low && byIdx.length > 3) { p.text("aud.interest.low", "Interest category with the lowest key-event index", low.val, "Interests"); p.add("aud.interest.low.key_index", `${low.val}: key-event index against the site, ${NOW}`, idx(low.key_index.value), low.key_index.value, "Interests", { unit: "index" }); p.add("aud.interest.low.share", `${low.val}: share of site sessions, ${NOW}`, low.share == null ? null : pct(low.share), low.share, "Interests", { unit: "pct" }); }
  }
  const af = it.affinity;
  if (af.available) {
    for (const r of af.by_type.slice(0, 5)) {
      p.add(`aud.content.type.${slug(r.key)}.view_share`, `${typeLabel(r.key)} pages: share of page views, ${NOW}`, r.view_share == null ? null : pct(r.view_share), r.view_share, "Content affinity", { unit: "pct" });
      p.add(`aud.content.type.${slug(r.key)}.time_share`, `${typeLabel(r.key)} pages: share of engaged time, ${NOW}`, r.time_share == null ? null : pct(r.time_share), r.time_share, "Content affinity", { unit: "pct" });
    }
    af.by_topic.slice(0, 3).forEach((r, i) => {
      p.text(`aud.content.topic${i + 1}`, `Content topic ranked ${i + 1} by page views`, r.key, "Content affinity");
      p.add(`aud.content.topic${i + 1}.view_share`, `Topic “${r.key}”: share of page views, ${NOW}`, r.view_share == null ? null : pct(r.view_share), r.view_share, "Content affinity", { unit: "pct" });
    });
    for (const r of af.by_intent.slice(0, 5)) p.add(`aud.content.intent.${slug(r.key)}.view_share`, `Pages that serve “${(INTENT_LABEL[r.key] ?? r.key).toLowerCase()}” intent: share of page views, ${NOW}`, r.view_share == null ? null : pct(r.view_share), r.view_share, "Content affinity", { unit: "pct" });
  }

  // intent
  const tn = inn.tiers.now, tb = inn.tiers.before;
  if (tn) for (const k of ["high_intent", "evaluating", "browsing", "bounced"] as const) {
    const basis: Basis = k === "bounced" || k === "high_intent" ? "observed" : "estimated";
    p.add(`aud.intent.${k}`, `${TIER_LABEL[k]} sessions: share of all sessions, ${NOW}`, tn[k] == null ? null : pct(tn[k]), tn[k], "Intent", { unit: "pct", basis });
    if (tb) p.add(`aud.intent.${k}.prev`, `${TIER_LABEL[k]} sessions: share of all sessions, ${PREV}`, tb[k] == null ? null : pct(tb[k]), tb[k], "Intent", { unit: "pct", basis });
    if (tb && tn[k] != null && tb[k] != null) p.add(`aud.intent.${k}.change`, `${TIER_LABEL[k]} sessions: change in percentage points`, pts(tn[k]! - tb[k]!), tn[k]! - tb[k]!, "Intent", { unit: "pts", basis });
  }
  for (const a of inn.actions.slice(0, 5)) {
    const k = slug(a.event);
    p.add(`aud.action.${k}.count`, `Event “${a.event}” (${a.kind_label.toLowerCase()}): count, ${NOW}`, fmtInt(a.count), a.count, "High-intent actions", { unit: "count" });
    p.add(`aud.action.${k}.change`, `Event “${a.event}”: change against the ${PREV}`, a.change == null ? null : signedPct(a.change), a.change, "High-intent actions", { unit: "pct" });
  }
  const se = inn.search;
  if (se.available) {
    p.add("aud.search.clicks", `Search clicks over the stored queries, ${NOW}`, fmtInt(se.total_clicks), se.total_clicks, "Search intent", { unit: "count" });
    for (const x of se.intents) {
      if (x.clicks <= 0 && x.impressions <= 0) continue;
      p.add(`aud.search.${x.key}.clicks`, `${x.label} searches: clicks, ${NOW}`, fmtInt(x.clicks), x.clicks, "Search intent", { unit: "count" });
      p.add(`aud.search.${x.key}.click_share`, `${x.label} searches: share of search clicks, ${NOW}`, x.click_share == null ? null : pct(x.click_share), x.click_share, "Search intent", { unit: "pct" });
      p.add(`aud.search.${x.key}.change`, `${x.label} searches: change in clicks against the ${PREV}`, x.clicks_change == null ? null : signedPct(x.clicks_change), x.clicks_change, "Search intent", { unit: "pct" });
    }
  }

  // ── what the numbers alone say
  if (over) { const k = slug(over.val);
    p.find({ title: "The ads reach one age band far more than it engages",
      body: `Age ${over.val} takes ${p.d(`aud.reach.age.${k}.ad_share`)} of ad impressions but makes up ${p.d(`aud.reach.age.${k}.engaged_share`)} of engaged visits by people whose age GA4 reports.`,
      evidence: [`aud.reach.age.${k}.ad_share`, `aud.reach.age.${k}.engaged_share`, "aud.reach.over"], kind: "risk", confidence: "medium",
      action: "Shift budget in the upper-funnel campaigns towards the age bands that engage, or give this band a message built for it.", horizon: "now" }); }
  if (under) { const k = slug(under.val);
    p.find({ title: "An age band engages well beyond the reach it gets",
      body: `Age ${under.val} makes up ${p.d(`aud.reach.age.${k}.engaged_share`)} of engaged visits against ${p.d(`aud.reach.age.${k}.ad_share`)} of ad impressions.`,
      evidence: [`aud.reach.age.${k}.ad_share`, `aud.reach.age.${k}.engaged_share`, "aud.reach.under"], kind: "opportunity", confidence: "medium",
      action: "Test a higher share of impressions for this band in the next flight.", horizon: "next" }); }
  for (const d of ["city", "region"] as const) if (p.has(`aud.${d}.hot`)) {
    p.find({ title: `One ${d} is well ahead on intent`,
      body: `Visitors from ${p.d(`aud.${d}.hot`)} take key actions at an index of ${p.d(`aud.${d}.hot.key_index`)} against the site average, on ${p.d(`aud.${d}.hot.share`)} of sessions.`,
      evidence: [`aud.${d}.hot`, `aud.${d}.hot.key_index`, `aud.${d}.hot.share`], kind: "opportunity", confidence: "high",
      action: "Check dealer and stock capacity there, then raise its share of conversion budget.", horizon: "next" });
    break;
  }
  p.find({ title: "Interests that mark a ready buyer",
    body: `Visitors in “${p.d("aud.interest.top1")}” convert at an index of ${p.d("aud.interest.top1.key_index")} against the site; “${p.d("aud.interest.low")}” sits at ${p.d("aud.interest.low.key_index")}.`,
    evidence: ["aud.interest.top1", "aud.interest.top1.key_index", "aud.interest.low", "aud.interest.low.key_index"], kind: "opportunity", confidence: "medium",
    action: "Use the high-index categories as targeting signals and exclude or deprioritise the low one in conversion campaigns.", horizon: "next" });
  const topType = af.available ? af.by_type[0] : null;
  if (topType) { const k = slug(topType.key);
    p.find({ title: "What visitors spend their attention on",
      body: `${typeLabel(topType.key)} pages take ${p.d(`aud.content.type.${k}.view_share`)} of page views and ${p.d(`aud.content.type.${k}.time_share`)} of engaged time.`,
      evidence: [`aud.content.type.${k}.view_share`, `aud.content.type.${k}.time_share`], kind: "learning", confidence: "high",
      action: "Make sure these pages carry the next step you want: a price, a booking form or a dealer link.", horizon: "next" }); }
  if (tn && tb) { const upI = (tn.high_intent ?? 0) >= (tb.high_intent ?? 0);
    p.find({ title: upI ? "A larger share of visits shows high intent" : "A smaller share of visits shows high intent",
      body: `${p.d("aud.intent.high_intent")} of sessions were engaged and ended in a key event, ${p.d("aud.intent.high_intent.change")} against the comparison period; ${p.d("aud.intent.bounced")} of sessions did not engage at all.`,
      evidence: ["aud.intent.high_intent", "aud.intent.high_intent.change", "aud.intent.bounced"], kind: upI ? "win" : "risk", confidence: "high",
      action: upI ? "Find the channels behind the rise in the tier table and protect their budget." : "Look at the channels whose bounced share grew and tighten their targeting.", horizon: "now" }); }
  if (se.available) {
    const lead = [...se.intents].sort((a, b2) => b2.clicks - a.clicks)[0];
    const grow = [...se.intents].filter((x) => x.clicks >= 100 && x.clicks_change != null && x.key !== lead?.key).sort((a, b2) => (b2.clicks_change ?? 0) - (a.clicks_change ?? 0))[0];
    if (lead) p.find({ title: `Most search clicks are ${lead.label.toLowerCase()} searches`,
      body: `${lead.label} queries bring ${p.d(`aud.search.${lead.key}.click_share`)} of search clicks (${p.d(`aud.search.${lead.key}.clicks`)}), ${p.d(`aud.search.${lead.key}.change`)} against the comparison period.`,
      evidence: [`aud.search.${lead.key}.click_share`, `aud.search.${lead.key}.clicks`, `aud.search.${lead.key}.change`], kind: "learning", confidence: "high",
      action: lead.key === "brand" ? "Brand demand carries organic search; grow the non-brand intents so search also finds new people." : "Keep the pages that answer these searches fresh and linked to the next step.", horizon: "next" });
    if (grow && (grow.clicks_change ?? 0) > 0) p.find({ title: `${grow.label} searches are growing`,
      body: `${grow.label} queries brought ${p.d(`aud.search.${grow.key}.clicks`)} clicks, ${p.d(`aud.search.${grow.key}.change`)} against the comparison period.`,
      evidence: [`aud.search.${grow.key}.clicks`, `aud.search.${grow.key}.change`], kind: "win", confidence: "medium",
      action: "See which queries grew in the search-intent table and give their landing pages a clear call to action.", horizon: "next" });
  }
  if (age.available && age.coverage != null && age.coverage < 0.95) p.find({ title: "Age and gender describe part of the audience",
    body: `GA4 reports an age for ${p.d("aud.age.coverage")} of sessions; the rest fall under its thresholds. Read the demographic mix as the identified part of the audience.`,
    evidence: ["aud.age.coverage"], kind: "learning", confidence: "high", action: "Keep Google signals on and compare the mix over long periods, where thresholds bite less.", horizon: "later" });

  const any = age.available || ints.available || !!tn || se.available;
  return pack(p, !any ? "There is no audience data for this period." : over ? "The audience the ads reach is not the audience that engages on the site, and intent is concentrated in a few places and interests." : "The engaged audience is concentrated in a few age bands, places and interests; intent tiers show how much of it is ready to act.");
}

/** Both halves: web.* (movement and behaviour) and aud.* (demographics, interests, intent). */
export async function siteFacts(s: Scope): Promise<FactPack> {
  const [m, a] = await Promise.all([movementFacts(s), audienceFacts(s)]);
  return {
    facts: [...m.facts, ...a.facts],
    rules: { headline: `${m.rules.headline} ${a.rules.headline}`, findings: [...m.rules.findings.slice(0, 4), ...a.rules.findings.slice(0, 4)] },
    allow: [...new Set([...(m.allow ?? []), ...(a.allow ?? [])])], gaps: [...new Set([...m.gaps, ...a.gaps])],
  };
}

/** Headline numbers for the overview: three small SQL reads, no Python, no cache needed. */
export async function summary(s: Scope): Promise<SiteSummary> {
  const r = await tx([s.tenantId], async (q) => ({
    t: await q.q<{ side: string; sessions: number; engaged: number; key_events: number; views: number }>(
      `select ${SIDE} side, coalesce(sum(sessions),0)::float8 sessions, coalesce(sum(engaged_sessions),0)::float8 engaged, coalesce(sum(key_events),0)::float8 key_events, coalesce(sum(views),0)::float8 views
         from ga4_rows where tenant_id = $1 and ${IN_SIDES} group by 1`, sides(s)),
    nr: await q.q<{ side: string; returning: number; total: number }>(
      `select p.side, coalesce(sum(d.sessions * w.w) filter (where lower(d.val) like '%return%' or lower(d.val) = 'established'),0)::float8 "returning", coalesce(sum(d.sessions * w.w),0)::float8 total
         from ga4_demo d ${monthJoin("d")} where d.tenant_id = $1 and d.dim = 'new_returning' and ${DEMO_ALL_CHANNELS} group by 1`, sides(s)),
    top: await q.one<{ page: string; sessions: number }>(
      `select landing_page page, sum(sessions)::float8 sessions from ga4_rows where tenant_id = $1 and date between $2::date and $3::date and landing_page <> '' group by 1 order by 2 desc limit 1`, [s.tenantId, s.period.from, s.period.to]),
  }));
  const side = (k: string) => r.t.find((x) => x.side === k);
  const n = side("now"), b = s.compare ? side("before") : undefined;
  const nr = (k: string) => { const x = r.nr.find((y) => y.side === k); return x ? ratio(x.returning, x.total) : null; };
  const d = (f: (x: NonNullable<typeof n>) => number | null) => delta(n && n.sessions > 0 ? f(n) : null, b && b.sessions > 0 ? f(b) : null);
  return {
    sessions: d((x) => x.sessions), engaged_rate: d((x) => ratio(x.engaged, x.sessions)), key_event_rate: d((x) => ratio(x.key_events, x.sessions)), pages_per_session: d((x) => ratio(x.views, x.sessions)),
    returning_share: delta(nr("now"), s.compare ? nr("before") : null),
    top_entry: r.top && n && n.sessions > 0 ? { page: r.top.page, sessions: r.top.sessions, share: ratio(r.top.sessions, n.sessions) } : null,
  };
}
