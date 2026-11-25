import type { AgentCtx, AgentResult } from "../types";
import { STYLE, asArr, asStr, briefBlock, bullets, clip, obj, strList } from "../shared";

type Platform = {
  platform: string; mediums: string[]; how_it_works: string; optimises_for: string; signals: string[]; learning_phase: string; structure: string;
  audience: string; creative: string; bidding: string; budget_rules: string; measurement: string; pitfalls: string[]; directives: string[];
};

/**
 * House notes used ONLY when no model is available. Deliberately short and general: stable platform
 * mechanics, not current thresholds. They are labelled as such wherever they are shown.
 */
const HOUSE: Record<string, Omit<Platform, "platform" | "mediums">> = {
  meta: {
    how_it_works: "An auction ranks ads by bid × estimated action rate + ad quality; delivery is steered by the optimisation event chosen at ad-set level.",
    optimises_for: "The conversion event selected (lead, purchase, landing-page view). It finds people likely to do exactly that event.",
    signals: ["Pixel + Conversions API events, deduplicated", "Lead-quality signals passed back (CRM stage) for conversion-leads optimisation", "Creative engagement and watch time", "Broad audience size"],
    learning_phase: "Each ad set relearns after significant edits and needs a steady flow of the optimisation event to exit learning; too many small ad sets starve it.",
    structure: "Few, consolidated campaigns and ad sets; let placements run automatically unless there is a measured reason not to.",
    audience: "Broad or Advantage+ audiences with strong creative usually beat narrow interest stacks; keep retargeting pools separate and excluded from prospecting.",
    creative: "Creative is the main targeting lever: several distinct concepts per ad set, vertical video for Reels/Stories, refresh when frequency climbs and CTR falls.",
    bidding: "Start on highest volume; move to cost-per-result goals only once volume is stable.",
    budget_rules: "Change budgets gradually; large jumps reset learning.",
    measurement: "Platform-attributed results differ from GA4; compare both and judge lead quality downstream.",
    pitfalls: ["Optimising for cheap leads rather than qualified ones", "Audience overlap between ad sets", "Editing during the learning phase"],
    directives: ["Consolidate ad sets so each gets enough conversions to learn", "Send qualified-lead events back to Meta", "Exclude existing leads/customers from prospecting", "Plan a creative refresh cadence in the budget"],
  },
  google_search: {
    how_it_works: "Ad Rank = bid × quality (expected CTR, ad relevance, landing-page experience) × asset impact, evaluated per query.",
    optimises_for: "With Smart Bidding, the conversion action(s) set as primary at account or campaign level.",
    signals: ["Query intent and match type", "Conversion tracking accuracy (enhanced conversions, offline import)", "Landing-page relevance and speed", "Audience lists as observation signals"],
    learning_phase: "Bid strategies recalibrate after strategy, budget or conversion-setting changes; judge after a full conversion cycle.",
    structure: "Separate brand, generic and competitor intent; tightly themed ad groups; responsive search ads with pinned essentials.",
    audience: "Intent comes from the keyword; layer audiences for bid signals and remarketing lists for search ads.",
    creative: "Headlines that mirror the query, full asset coverage (sitelinks, callouts, lead forms, location, call).",
    bidding: "Maximise conversions to gather data, then target CPA/ROAS once volume supports it.",
    budget_rules: "Budget-limited campaigns lose the cheapest clicks first — fund brand and high-intent terms fully before expanding.",
    measurement: "Import qualified/offline conversions so bidding learns quality, not form fills.",
    pitfalls: ["Broad match without negatives or conversion data", "Brand and generic in one campaign", "Counting micro-conversions as primary"],
    directives: ["Fund brand search first and report it separately", "Build a negative-keyword list before launch", "Use only the true conversion as the primary action"],
  },
  google_pmax: {
    how_it_works: "One goal-based campaign that allocates across Search, Shopping, YouTube, Display, Discover, Gmail and Maps using the conversion goal and asset groups.",
    optimises_for: "The campaign's conversion goals and values; it takes the cheapest conversions it can find, including brand demand unless excluded.",
    signals: ["Conversion goals/values", "Audience signals (first-party lists, custom segments)", "Asset variety and quality", "Feed quality where a catalogue exists"],
    learning_phase: "Needs several weeks and stable settings; frequent edits prolong learning.",
    structure: "Few campaigns split only by materially different goals/margins; asset groups by theme.",
    audience: "Audience signals are hints, not targets — supply customer lists and high-intent custom segments.",
    creative: "Supply every asset type including video, otherwise auto-generated video is used.",
    bidding: "Maximise conversions/value, adding a target once stable.",
    budget_rules: "Under-funded PMax retreats to the cheapest inventory; give it enough daily budget for multiple conversions a day.",
    measurement: "Limited placement transparency — judge incrementality against brand search and lead quality.",
    pitfalls: ["Cannibalising brand search", "Lead-gen PMax optimising to junk leads without offline conversion import"],
    directives: ["Add brand exclusions", "Feed qualified-lead conversions back", "Do not run it without video assets"],
  },
  youtube: {
    how_it_works: "Video auctions on views, reach or conversions depending on campaign subtype; Demand Gen spans YouTube, Shorts, Discover and Gmail.",
    optimises_for: "The chosen goal — reach/frequency, views, or conversions.",
    signals: ["Watch behaviour and creative hold rate", "Audience lists and lookalike segments", "Conversion tracking for Demand Gen"],
    learning_phase: "Conversion-optimised video needs steady conversion volume; reach campaigns deliver immediately.",
    structure: "Separate reach (upper funnel) from Demand Gen (mid/lower funnel).",
    audience: "Custom segments from search terms and competitor URLs; remarket viewers into conversion campaigns.",
    creative: "Hook in the first seconds, brand early, vertical cuts for Shorts.",
    bidding: "Target CPM/CPV for reach and views; maximise conversions for Demand Gen.",
    budget_rules: "Cap frequency on reach buys.",
    measurement: "Judge by lift in branded search and assisted conversions as well as direct response.",
    pitfalls: ["Judging upper-funnel video on last-click CPL"],
    directives: ["Build viewer remarketing lists from day one", "Report video against branded-search lift"],
  },
  display: {
    how_it_works: "Contextual and audience-based banner auctions across the display network.",
    optimises_for: "Clicks, viewable impressions or conversions.",
    signals: ["Audience lists", "Placement quality", "Creative size coverage"],
    learning_phase: "Short for remarketing; longer for conversion-optimised prospecting.",
    structure: "Keep remarketing separate from prospecting.",
    audience: "Remarketing and customer-match lists outperform broad affinity.",
    creative: "Responsive display with all sizes.",
    bidding: "Target CPA on remarketing once volume allows.",
    budget_rules: "Use frequency caps and placement exclusions.",
    measurement: "Discount view-through conversions.",
    pitfalls: ["App and low-quality placements draining budget"],
    directives: ["Exclude mobile-app categories and low-quality placements", "Use display mainly for remarketing"],
  },
  generic: {
    how_it_works: "An auction or reserved buy that trades off bid, predicted response and inventory quality.",
    optimises_for: "The buying goal selected in the platform.",
    signals: ["Accurate conversion tracking", "First-party audience lists", "Creative suited to the placement"],
    learning_phase: "Allow a stable period after launch before judging.",
    structure: "Keep the structure simple enough that each line has enough data.",
    audience: "Start from first-party audiences and expand.",
    creative: "Native to the placement.",
    bidding: "Begin with the platform's volume-seeking option, then constrain cost.",
    budget_rules: "Respect platform minimums; avoid spreading thin.",
    measurement: "Use UTM parameters and reconcile with GA4.",
    pitfalls: ["Too little budget to learn"],
    directives: ["Confirm minimum spends and tracking before committing budget"],
  },
};

function houseKey(platform: string, sub: string) {
  const s = `${platform} ${sub}`.toLowerCase();
  if (/meta|facebook|instagram|whatsapp|messenger/.test(s)) return "meta";
  if (/performance max|pmax/.test(s)) return "google_pmax";
  if (/youtube|demand gen|video/.test(s)) return "youtube";
  if (/display|gdn|discover|gmail/.test(s)) return "display";
  if (/search|bing|microsoft/.test(s)) return "google_search";
  return "generic";
}

export async function run(ctx: AgentCtx): Promise<AgentResult> {
  const c = ctx.campaign;
  // Group the user's picks into the delivery systems that actually differ.
  const groups = new Map<string, { platform: string; mediums: string[] }>();
  for (const m of c.mediums) {
    const g = groups.get(m.platform) ?? { platform: m.platform, mediums: [] };
    g.mediums.push(m.sub);
    groups.set(m.platform, g);
  }
  const chosen = [...groups.values()];
  ctx.log(`${chosen.length} platform(s), ${c.mediums.length} medium(s) to research`);
  if (!chosen.length) {
    return { output: { platforms: [], cross_platform: [], note: "No mediums were selected in the brief." }, markdown: "No mediums were selected in the brief, so there is no platform to research. Choose mediums in the campaign brief and run this agent again.", mode: "rules" };
  }

  const r = await ctx.llm({
    json: true,
    system:
      `${STYLE}\nYou are the platform-algorithm expert on a paid-media team. Your ONLY job: for every advertising platform and placement the client selected, explain how its delivery/auction/optimisation system actually works and what that means for running this specific campaign efficiently. ` +
      "Other agents (budget, cost benchmarks, campaign architecture) will treat your directives as rules, so each directive must be concrete and actionable for THIS brand, objective, budget and period — not general advice. " +
      "This is the one place you draw on your own platform knowledge rather than supplied data. Be accurate and current to the best of your knowledge; where a threshold or feature changes often or you are unsure, say 'verify in the platform' instead of stating a number. Never invent product names or features. " +
      'Return JSON: {"platforms":[{"platform":string,"mediums":string[],"how_it_works":string,"optimises_for":string,"signals":string[] (what the system needs fed to it),"learning_phase":string,"structure":string (campaign/ad-set structure it rewards),' +
      '"audience":string,"creative":string,"bidding":string,"budget_rules":string (minimums, pacing, consolidation implied by THIS budget),"measurement":string,"pitfalls":string[],"directives":string[] (5-8 rules the other agents must follow)}],' +
      '"cross_platform":string[] (how these platforms should work together: sequencing, audience hand-offs, shared signals, attribution cautions),"verify":string[] (things to confirm in the platforms before launch)}',
    prompt: clip({
      brief: briefBlock(c),
      platforms_selected: chosen,
      objective_assessment: (() => { const o = obj(ctx.prior.objective?.output); return o.restated ? { restated: o.restated, type: o.type, primary_kpi: o.primary_kpi, targets: o.targets, feasibility: o.feasibility } : "not available"; })(),
      tracking_found_on_site: obj(obj(ctx.prior.brand?.output).site).tracking ?? "not available",
      past_platform_results: obj(ctx.prior.past?.output).has_data ? asArr(obj(ctx.prior.past?.output).by_platform).slice(0, 8) : "no past data connected",
    }, 24000),
  });

  const j = obj(r?.json);
  let platforms: Platform[] = asArr(j.platforms).map((x) => obj(x)).map((x) => ({
    platform: asStr(x.platform, 80), mediums: strList(x.mediums, 20, 120), how_it_works: asStr(x.how_it_works, 1200), optimises_for: asStr(x.optimises_for, 600), signals: strList(x.signals, 10),
    learning_phase: asStr(x.learning_phase, 700), structure: asStr(x.structure, 700), audience: asStr(x.audience, 700), creative: asStr(x.creative, 700), bidding: asStr(x.bidding, 700),
    budget_rules: asStr(x.budget_rules, 700), measurement: asStr(x.measurement, 700), pitfalls: strList(x.pitfalls, 8), directives: strList(x.directives, 10),
  })).filter((x) => x.platform && x.how_it_works);
  const usedModel = platforms.length > 0;
  // A platform the model skipped still gets its (labelled) house note — nothing selected is left unexplained.
  const missing = chosen.filter((g) => !platforms.some((p) => p.platform.toLowerCase() === g.platform.toLowerCase()));
  const house = missing.map((g) => ({ platform: g.platform, mediums: g.mediums, ...HOUSE[houseKey(g.platform, g.mediums.join(" "))], source: "house_note" as const }));
  platforms = [...platforms, ...house];
  if (!usedModel) ctx.log("Using house notes for every platform — these are general, not researched for this brief");

  const output = {
    platforms: platforms.map((p) => ({ ...p, medium: p.mediums.join(", "), source: (p as { source?: string }).source ?? "model" })),
    cross_platform: strList(j.cross_platform, 10), verify: strList(j.verify, 12),
    basis: usedModel ? "Model knowledge of the platforms, applied to this brief. Platform mechanics change — the 'verify' list names what to confirm before launch." : "House notes on stable platform mechanics only — no model was available to research these platforms for this brief.",
  };
  const md = [
    `> ${output.basis}`,
    ...output.platforms.map((p) => [
      `## ${p.platform}${p.medium ? ` — ${p.medium}` : ""}${p.source === "house_note" ? " *(house note)*" : ""}`,
      p.how_it_works,
      `**Optimises for.** ${p.optimises_for}`,
      p.signals.length ? `**Signals it needs**\n${bullets(p.signals)}` : "",
      `**Learning phase.** ${p.learning_phase}`,
      `**Structure.** ${p.structure}`,
      `**Audience.** ${p.audience}`,
      `**Creative.** ${p.creative}`,
      `**Bidding.** ${p.bidding}`,
      `**Budget.** ${p.budget_rules}`,
      `**Measurement.** ${p.measurement}`,
      p.pitfalls.length ? `**Pitfalls**\n${bullets(p.pitfalls)}` : "",
      p.directives.length ? `**Directives for the other agents**\n${bullets(p.directives)}` : "",
    ].filter(Boolean).join("\n\n")),
    output.cross_platform.length ? `## How the platforms work together\n${bullets(output.cross_platform)}` : "",
    output.verify.length ? `## Verify in the platforms before launch\n${bullets(output.verify)}` : "",
  ].filter(Boolean).join("\n\n");
  return { output, markdown: md, mode: usedModel ? "llm" : "rules" };
}
