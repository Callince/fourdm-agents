import "server-only";
import { tx } from "../db";
import { getCampaign, type Campaign } from "../campaigns";
import { LLMUnavailable, runLLM, type LLMResult, type TaskKey } from "../llm";
import { runPy } from "../py";
import { clip } from "../agents/shared";

/**
 * Audience flow — the website side of the plan, in three documents per campaign:
 *   design  what each audience segment must be able to do on the site, from the page it lands on to the conversion
 *   audit   the real site, mapped by Scrapy and walked in a phone browser by Selenium, checked against that design
 *   live    once sessions arrive: does the majority of each segment follow the designed flow, where does it deviate,
 *           and what should be built on which page now
 * Segments, GA4 matching, every check and every rate are computed in code. Models design the flow (Anthropic),
 * read the pages against it (OpenRouter) and decide what to build (OpenRouter drafts, Anthropic decides).
 * Without a model key each document is still produced from the rules and labelled so.
 */

export type FlowKind = "design" | "audit" | "live";
type Line = { campaign_name: string; platform: string; medium: string; campaign_type: string; funnel_stage: string; audience: string; narrative: string; kpi: string; budget: number; is_retargeting: boolean; funnel_outcome: string };
export type Segment = {
  id: string; name: string; stage: string; retargeting: boolean; family: string; lines: string[]; mediums: string[]; audience: string; narrative: string; budget: number;
  channels: string[]; source_contains: string[]; campaign_contains: string[]; utm: { line: string; utm_source: string; utm_medium: string; utm_campaign: string }[];
};
type Step = { action: string; page: string; must_have: string[]; success_signal: string };
export type SegmentFlow = Segment & { mindset: string; entry_url: string | null; entry_page: string; entry_reason: string; new_page_needed: boolean; steps: Step[]; conversion_action: string; goal_words: string; fallback: string; friction_to_remove: string[]; measurement: string[] };
export type Finding = { source: "code" | "model"; segments: string[]; page: string; kind: "missing" | "correct"; severity: "blocker" | "high" | "medium" | "low"; issue: string; evidence: string; fix: string };

const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
const slug = (s: string) => norm(s).replace(/ /g, "_").slice(0, 60);
const family = (platform: string, medium: string) => {
  const p = norm(platform), m = norm(medium);
  if (/meta|facebook|instagram/.test(p)) return /whatsapp/.test(m) ? "meta_whatsapp" : "meta";
  if (/google|youtube/.test(p) || /search|pmax|performance max|youtube|display|demand gen|maps/.test(m)) return /search|maps|local/.test(m) && !/performance max|pmax/.test(m) ? "google_search" : /youtube|video|demand gen/.test(m) ? "google_video" : /performance max|pmax/.test(m) ? "google_pmax" : "google_display";
  if (/programmatic|dv360|ctv|ott|dooh/.test(`${p} ${m}`)) return "programmatic";
  if (/linkedin/.test(p)) return "linkedin";
  return p.split(" ")[0] || "other";
};
const FAMILY: Record<string, { label: string; channels: string[]; source: string[]; utm_source: string; utm_medium: string }> = {
  meta: { label: "Meta", channels: ["paid social"], source: ["facebook", "instagram", "meta", "fb", "ig"], utm_source: "meta", utm_medium: "paid_social" },
  meta_whatsapp: { label: "Meta click-to-WhatsApp", channels: ["paid social", "paid other"], source: ["facebook", "instagram", "meta", "whatsapp"], utm_source: "meta", utm_medium: "paid_social" },
  google_search: { label: "Google Search", channels: ["paid search"], source: ["google"], utm_source: "google", utm_medium: "cpc" },
  google_pmax: { label: "Google Performance Max", channels: ["cross-network", "paid search", "paid shopping"], source: ["google"], utm_source: "google", utm_medium: "cpc" },
  google_video: { label: "YouTube / Demand Gen", channels: ["paid video", "cross-network", "display"], source: ["google", "youtube"], utm_source: "google", utm_medium: "video" },
  google_display: { label: "Google Display", channels: ["display"], source: ["google"], utm_source: "google", utm_medium: "display" },
  programmatic: { label: "Programmatic / CTV", channels: ["display", "paid video", "paid other"], source: ["dv360", "programmatic", "ctv"], utm_source: "programmatic", utm_medium: "display" },
  linkedin: { label: "LinkedIn", channels: ["paid social"], source: ["linkedin"], utm_source: "linkedin", utm_medium: "paid_social" },
};

/** Audience segments, derived from the plan in code: lines that reach the same kind of person at the same funnel stage through the same door. */
export function segmentsFromPlan(lines: Line[]): Segment[] {
  const groups = new Map<string, Line[]>();
  for (const l of lines) {
    const k = `${l.funnel_stage}|${l.is_retargeting ? "rt" : "new"}|${family(l.platform, l.medium)}`;
    groups.set(k, [...(groups.get(k) ?? []), l]);
  }
  return [...groups.entries()].map(([k, ls], i) => {
    const [stage, rt, fam] = k.split("|");
    const f = FAMILY[fam] ?? { label: ls[0].platform, channels: ["paid other"], source: [norm(ls[0].platform).split(" ")[0]], utm_source: slug(ls[0].platform), utm_medium: "paid" };
    return {
      id: `s${i + 1}`, name: `${f.label} · ${stage}${rt === "rt" ? " · retargeting" : ""}`, stage, retargeting: rt === "rt", family: fam, lines: ls.map((l) => l.campaign_name), mediums: [...new Set(ls.map((l) => l.medium))],
      audience: [...new Set(ls.map((l) => l.audience).filter(Boolean))].slice(0, 3).join(" / ").slice(0, 600), narrative: ls.map((l) => l.narrative).filter(Boolean)[0]?.slice(0, 500) ?? "", budget: ls.reduce((s, l) => s + l.budget, 0),
      channels: f.channels, source_contains: f.source, campaign_contains: ls.map((l) => slug(l.campaign_name)),
      utm: ls.map((l) => ({ line: l.campaign_name, utm_source: f.utm_source, utm_medium: f.utm_medium, utm_campaign: slug(l.campaign_name) })),
    };
  });
}

const sameSite = (u: string, site: string) => {
  try { const a = new URL(u).hostname.replace(/^www\./, ""), b = new URL(site).hostname.replace(/^www\./, ""); return a === b || a.endsWith(`.${b}`) || b.endsWith(`.${a}`); } catch { return false; }
};

/** The flow a segment needs when no model designs it: sound, generic, and labelled as the baseline. */
function baselineFlow(s: Segment, c: Campaign): Omit<SegmentFlow, keyof Segment> {
  const lead = /lead|enquir|test|book|sale|purchase|conversion/i.test(c.objective) || s.stage === "Conversion";
  const landing = c.landing_url || c.brand_url;
  const entry = s.stage === "Awareness" ? c.brand_url : landing;
  const steps: Step[] = s.stage === "Awareness"
    ? [{ action: "Understand what the brand offers in the first screen", page: "entry page", must_have: ["one-line proposition", "hero visual or video", "a visible next step"], success_signal: "scroll past the first screen / engaged session" },
       { action: "Explore the product", page: "product page", must_have: ["key benefits", "price or offer", "proof"], success_signal: "product page view" },
       { action: "Leave a signal", page: "any", must_have: ["soft call to action (brochure, dealer locator, WhatsApp)"], success_signal: "click on a call to action" }]
    : s.stage === "Consideration"
      ? [{ action: "Confirm this is the product from the ad", page: "entry page", must_have: ["headline matching the ad", "price / offer", "proof (reviews, warranty)"], success_signal: "engaged session" },
         { action: "Resolve the main objection", page: "entry or product page", must_have: ["comparison or FAQ", "finance / EMI", "nearest outlet"], success_signal: "second page view or FAQ interaction" },
         { action: "Take the next step", page: "lead form", must_have: ["short form", "call and WhatsApp options"], success_signal: "form start" }]
      : [{ action: s.retargeting ? "Recognise the offer they already saw" : "See the offer and the action in the first screen", page: "entry page", must_have: ["headline matching the ad", "the form or its button on the first screen", "the offer"], success_signal: "form start" },
         { action: "Fill the lead form", page: "lead form", must_have: ["five fields or fewer", "consent line", "source captured in hidden fields"], success_signal: "form submit" },
         { action: "Get confirmation", page: "thank-you page", must_have: ["what happens next and when", "conversion event fires"], success_signal: lead ? "lead event recorded" : "conversion recorded" }];
  return {
    mindset: s.retargeting ? "Has seen the brand before; needs a reason to act now." : s.stage === "Awareness" ? "Does not know the brand; giving it a few seconds." : s.stage === "Consideration" ? "Comparing options; looking for reasons to shortlist." : "Ready to act if it is easy and credible.",
    entry_url: entry || null, entry_page: entry || "", entry_reason: "Baseline: the landing page from the brief for conversion traffic, the home page for awareness. (No model designed this flow.)", new_page_needed: false, steps,
    conversion_action: s.stage === "Awareness" ? "engaged visit" : "lead form submitted", goal_words: s.stage === "Awareness" ? "explore|know more|view|find" : "book|test ride|enquir|quote|contact|register|apply|buy",
    fallback: "Add non-converters to the retargeting audience for this stage.", friction_to_remove: [], measurement: ["page_view on the entry page", "form_start", "generate_lead on submit", "click on call / WhatsApp"],
  };
}

const str = (v: unknown, n = 400) => (typeof v === "string" ? v.trim().slice(0, n) : "");
const strs = (v: unknown, n = 8, each = 240) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string" && !!x.trim()).map((x) => x.trim().slice(0, each)).slice(0, n) : []);
const recs = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is Record<string, unknown> => !!x && typeof x === "object") : []);
const pct = (n: unknown) => (typeof n === "number" && isFinite(n) ? `${(n * 100).toFixed(n < 0.1 ? 2 : 0)}%` : "n/a");
const int = (n: unknown) => (typeof n === "number" && isFinite(n) ? Math.round(n).toLocaleString("en-IN") : "n/a");

type Ctx = { tenantId: string; c: Campaign; log: (m: string) => void; llm: (role: string, task: TaskKey, system: string, prompt: string) => Promise<LLMResult | null>; useModel: boolean };
type Doc = { output: Record<string, unknown>; markdown: string; mode: "llm" | "rules" };

const EXPERT = "You are a conversion and user-experience lead for paid-media landing journeys, with deep knowledge of how Meta, Google and programmatic traffic behaves on arrival (intent, attention, device, in-app browsers) and of lead-generation funnels in India. Use only the facts supplied; never invent a page, a figure or a tag. Be specific to this brand and these audiences. British/Indian English.";

async function planLines(tenantId: string, campaignId: string) {
  return tx([tenantId], (q) => q.q<Line>(`select campaign_name, platform, medium, campaign_type, funnel_stage, audience, narrative, kpi, budget, is_retargeting, funnel_outcome from plan_items where campaign_id = $1 and budget > 0 order by sort`, [campaignId]));
}
const loadDoc = (tenantId: string, campaignId: string, kind: FlowKind) =>
  tx([tenantId], (q) => q.one<{ output: Record<string, unknown> | null; status: string }>(`select output, status from flow_docs where campaign_id = $1 and kind = $2`, [campaignId, kind]));

// ───────────────────────── 1. design ─────────────────────────

async function design(x: Ctx): Promise<Doc> {
  const { c } = x;
  const lines = await planLines(x.tenantId, c.id);
  if (!lines.length) throw new Error("There is no media plan yet — run the campaign builder first.");
  const segs = segmentsFromPlan(lines);
  x.log(`${segs.length} audience segments derived from ${lines.length} plan lines`);
  x.log(c.is_demo ? "Reading the demo site's pages" : `Mapping ${c.brand_url} with Scrapy`);
  const map = await runPy<{ site: { pages: { url: string; kind: string; title: string; forms: number; h1: string[] }[] }; gaps: string[] }>("flow_site", { brand_url: c.brand_url, landing_url: c.landing_url, demo: c.is_demo, entries: [], map_only: true, budget_s: 90 }, { timeoutMs: 200_000, onLog: x.log })
    .catch((e) => { x.log(`Site map failed: ${(e as Error).message}`); return { site: { pages: [] }, gaps: [`The site could not be mapped: ${(e as Error).message}`] }; });
  const pages = map.site.pages;
  x.log(`${pages.length} pages on the site map`);

  const r = x.useModel ? await x.llm("Flow designer", "flow_design",
    `${EXPERT}\nDesign the on-site journey each audience segment needs, from the page it lands on to the conversion the campaign is judged on. For every segment: think about who they are, what the ad promised them (its narrative), how much intent they arrive with at that funnel stage, and the device they are on. ` +
    "Choose the entry page from site_pages when a suitable one exists (give its exact url). If none fits, set entry_url to null and describe the page that must be built in entry_page. Keep journeys short: every extra step loses people. " +
    'Return JSON: {"segments":[{"id":string (as given),"mindset":string (what this person is thinking on arrival),"entry_url":string|null,"entry_page":string (name or description of the page),"entry_reason":string,' +
    '"steps":[{"action":string (what the visitor does),"page":string,"must_have":string[] (what must be on the page for this step to happen — content, element, reassurance),"success_signal":string (the measurable sign it happened)}] (2-5 steps),' +
    '"conversion_action":string,"goal_words":string (3-8 words or short phrases a call-to-action button for this conversion would carry, separated by |),"fallback":string (what happens to those who do not convert),"friction_to_remove":string[],"measurement":string[] (events / tags needed to see this flow in analytics)}],' +
    '"site_wide":string[] (requirements for the whole site before the campaign starts),"new_pages_needed":string[]}',
    clip({ brand: c.brand, category: c.category, geography: c.geography, objective: c.objective, period: `${c.start_date} to ${c.end_date}`, landing_page_in_brief: c.landing_url, website: c.brand_url,
      segments: segs.map((s) => ({ id: s.id, name: s.name, funnel_stage: s.stage, retargeting: s.retargeting, mediums: s.mediums, audience: s.audience, ad_narrative: s.narrative, budget: s.budget, plan_lines: s.lines })),
      site_pages: pages.slice(0, 50).map((p) => ({ url: p.url, kind: p.kind, title: p.title, h1: p.h1?.[0], has_form: p.forms > 0 })) }, 40000, 60)) : null;
  const j = (r?.json ?? {}) as Record<string, unknown>;
  const by = new Map(recs(j.segments).map((s) => [str(s.id, 10), s]));
  let designed = 0;
  const flows: SegmentFlow[] = segs.map((s) => {
    const base = baselineFlow(s, c), m = by.get(s.id);
    const steps = recs(m?.steps).map((st) => ({ action: str(st.action), page: str(st.page, 200), must_have: strs(st.must_have, 8), success_signal: str(st.success_signal, 200) })).filter((st) => st.action);
    if (!m || steps.length < 2) return { ...s, ...base };
    designed++;
    const url = str(m.entry_url, 500);
    const onSite = !!url && /^https?:\/\//.test(url) && sameSite(url, c.brand_url);
    return {
      ...s, mindset: str(m.mindset, 500) || base.mindset, entry_url: onSite ? url : null, entry_page: str(m.entry_page, 300) || url, entry_reason: str(m.entry_reason, 500), new_page_needed: !onSite, steps: steps.slice(0, 5),
      conversion_action: str(m.conversion_action, 200) || base.conversion_action, goal_words: str(m.goal_words, 200).replace(/[^a-zA-Z0-9| -]/g, "") || base.goal_words, fallback: str(m.fallback, 400) || base.fallback,
      friction_to_remove: strs(m.friction_to_remove, 8), measurement: strs(m.measurement, 10),
    };
  });
  const mode = designed ? "llm" : "rules";
  const output = { segments: flows, site_wide: strs(j.site_wide, 12, 300), new_pages_needed: strs(j.new_pages_needed, 8, 300), site_pages: pages.length, gaps: map.gaps, plan_stamp: `${lines.length}:${lines.reduce((s, l) => s + l.budget, 0)}`,
    utm_plan: flows.flatMap((f) => f.utm.map((u) => ({ segment: f.name, ...u }))) };
  const md = [
    mode === "rules" ? "> **Baseline flow.** No model designed these journeys, so each segment has the standard flow for its funnel stage, entering on the landing page from the brief. Add a model key and run it again for journeys designed around each audience." : "",
    ...flows.map((f) => `## ${f.name}\n**Who:** ${f.audience || "—"}\n\n**Arriving mindset:** ${f.mindset}\n\n**Enters on:** ${f.entry_url ?? `NEW PAGE NEEDED — ${f.entry_page}`}${f.entry_reason ? ` — ${f.entry_reason}` : ""}\n\n${f.steps.map((s, i) => `${i + 1}. **${s.action}** (${s.page}) — needs: ${s.must_have.join("; ")}. Signal: ${s.success_signal}`).join("\n")}\n\n**Conversion:** ${f.conversion_action}. **If they do not convert:** ${f.fallback}${f.friction_to_remove.length ? `\n\n**Friction to remove:** ${f.friction_to_remove.join("; ")}` : ""}`),
    output.site_wide.length ? `## Site-wide requirements\n${output.site_wide.map((s) => `- ${s}`).join("\n")}` : "",
    `## Campaign tagging, so each segment can be seen in analytics\n| Plan line | utm_source | utm_medium | utm_campaign |\n|---|---|---|---|\n${output.utm_plan.map((u) => `| ${u.line} | ${u.utm_source} | ${u.utm_medium} | ${u.utm_campaign} |`).join("\n")}`,
  ].filter(Boolean).join("\n\n");
  return { output, markdown: md, mode };
}

// ───────────────────────── 2. audit ─────────────────────────

type PageFacts = Record<string, unknown> & { url: string; step: number; h1: string[]; cta_above_fold: string[]; sticky_cta: boolean; forms: { fields: { name: string; type: string; required: boolean }[]; submit: string; consent: boolean; hidden_utm: boolean; above: boolean }[]; lead_form: { fields: unknown[]; consent: boolean; hidden_utm: boolean; submit: string } | null; timing: { load_ms: number; dom_ready_ms: number }; tracking_tags: string[]; globals: Record<string, boolean>; viewport_meta: boolean; overflow_x: boolean; small_tap_targets: number; tel_links: number; whatsapp_links: number; has_proof: boolean; has_price: boolean; has_offer: boolean; privacy_link: boolean; console_errors: number | null; screens_long: number; first_screen_text: string };
type Journey = { entry: string; segments: string[]; steps: PageFacts[]; reached_form: boolean; steps_to_form: number | null; notes: string[]; call_or_whatsapp_only: boolean };

/** The checks that need no judgement: each is a fact the browser measured, against a requirement of the flow. */
export function codeFindings(journeys: Journey[], flows: SegmentFlow[], site: { has_thank_you_page?: boolean }): Finding[] {
  const out: Finding[] = [];
  const add = (j: Journey, page: string, kind: Finding["kind"], severity: Finding["severity"], issue: string, evidence: string, fix: string) => out.push({ source: "code", segments: j.segments, page, kind, severity, issue, evidence, fix });
  const fams = new Set(flows.map((f) => f.family));
  const needsMeta = [...fams].some((f) => f.startsWith("meta")), needsGoogle = [...fams].some((f) => f.startsWith("google"));
  for (const f of flows.filter((x) => x.new_page_needed))
    out.push({ source: "code", segments: [f.name], page: f.entry_page, kind: "missing", severity: "blocker", issue: "The entry page this segment needs does not exist on the site", evidence: `Designed entry: ${f.entry_page}`, fix: "Build this page before the campaign starts, or approve an existing page as the entry and run the design again." });
  for (const j of journeys) {
    const segs = flows.filter((f) => j.segments.includes(f.name));
    const converting = segs.some((s) => s.stage === "Conversion" || s.retargeting);
    const e = j.steps[0];
    if (!e) { add(j, j.entry, "missing", "blocker", "The entry page could not be opened in a phone browser", j.notes.join(" ") || "no response", "Check the URL is live, public and not blocked to browsers; then run the audit again."); continue; }
    const last = j.steps[j.steps.length - 1], form = last.lead_form;
    if (!j.reached_form) add(j, e.url, "missing", converting ? "blocker" : j.call_or_whatsapp_only || segs.every((q) => q.stage === "Awareness") ? "low" : "high", j.call_or_whatsapp_only ? "No lead form on the journey — only call / WhatsApp links" : "No lead form could be reached from the entry page", `Walked ${j.steps.length} page(s): ${j.steps.map((s) => s.url).join(" → ")}. ${j.notes.join(" ")}`, "Put the lead form (or a button that opens it) on the entry page's first screen, worded as the action the ad promised.");
    else if ((j.steps_to_form ?? 1) > 2) add(j, e.url, "correct", "medium", `The lead form is ${j.steps_to_form! - 1} clicks away from the entry page`, j.steps.map((s) => s.url).join(" → "), "Bring the form onto the entry page or one tap away; each extra page loses a share of paid visitors.");
    if (form) {
      const n = form.fields.length;
      if (n >= 9) add(j, last.url, "correct", "high", `The lead form asks for ${n} fields`, `Fields: ${(form.fields as { name: string }[]).map((f) => f.name).join(", ")}`, "Cut to the 3–5 fields sales needs to make the first call (name, phone, city / pincode); collect the rest later.");
      else if (n > 6) add(j, last.url, "correct", "medium", `The lead form asks for ${n} fields`, `Fields: ${(form.fields as { name: string }[]).map((f) => f.name).join(", ")}`, "Cut to 5 or fewer; make everything beyond name and phone optional or move it to the follow-up call.");
      if (!form.consent) add(j, last.url, "missing", "medium", "The lead form has no consent / privacy line", `Submit button: "${form.submit}"`, "Add a one-line consent with a link to the privacy policy next to the submit button.");
      if (!form.hidden_utm) add(j, last.url, "missing", "medium", "The lead form does not carry the campaign source", "No hidden utm / click-id fields in the form", "Add hidden fields for utm_source, utm_medium, utm_campaign and the click ids so every lead in the CRM can be tied to its plan line.");
    }
    if (!e.cta_above_fold.length && !(e.forms.some((f) => f.above))) add(j, e.url, "missing", "high", "No call to action on the first screen of the entry page", `First screen reads: ${e.first_screen_text.slice(0, 200)}`, "Place the primary button (or the form) inside the first screen on a phone.");
    if (!e.sticky_cta && e.screens_long >= 3 && !e.forms.some((f) => f.above)) add(j, e.url, "missing", "low", "No call to action stays on screen while scrolling", `The page is ${e.screens_long} phone screens long`, "Add a sticky bottom bar with the primary action (and call / WhatsApp).");
    if (!e.viewport_meta) add(j, e.url, "correct", "high", "The page is not set up for phones (no viewport tag)", "meta viewport is missing", "Add the viewport meta tag and check the layout at 360–412 px wide.");
    if (e.overflow_x) add(j, e.url, "correct", "medium", "The page scrolls sideways on a phone", "Content is wider than the screen", "Fix the element that overflows (usually a table, image or fixed-width block).");
    if (e.small_tap_targets > 2) add(j, e.url, "correct", "low", `${e.small_tap_targets} call-to-action targets are smaller than a finger`, "Under 36 px in one dimension", "Make buttons at least 44 px tall with clear spacing.");
    const slow = Math.max(...j.steps.map((s) => s.timing?.load_ms ?? 0));
    if (slow > 6000) add(j, e.url, "correct", "high", `A page on this journey took ${(slow / 1000).toFixed(1)} s to load`, "Measured in a phone-sized browser from this machine on its own connection — indicative, not a field measurement", "Compress and lazy-load images, defer third-party scripts, and re-test with PageSpeed Insights on a 4G profile.");
    else if (slow > 3500) add(j, e.url, "correct", "medium", `A page on this journey took ${(slow / 1000).toFixed(1)} s to load`, "Measured in a phone-sized browser from this machine — indicative", "Aim for under 3 s on mobile: image weight and render-blocking scripts are the usual causes.");
    const tags = new Set(j.steps.flatMap((s) => [...(s.tracking_tags ?? []), ...Object.entries(s.globals ?? {}).filter(([, v]) => v).map(([k]) => k)]));
    const has = (...k: string[]) => k.some((x) => tags.has(x));
    if (needsMeta && !has("meta_pixel")) add(j, e.url, "missing", "blocker", "No Meta pixel on the journey", `Tags seen: ${[...tags].join(", ") || "none"}`, "Install the Meta pixel (and Conversions API if possible) with the Lead event on form submit — without it Meta cannot optimise or retarget.");
    if (needsGoogle && !has("google_ads", "gtm", "gtm_datalayer", "ga4", "ga4_gtag")) add(j, e.url, "missing", "blocker", "No Google tag on the journey", `Tags seen: ${[...tags].join(", ") || "none"}`, "Install the Google tag / Tag Manager with the Ads conversion on form submit.");
    if (!has("ga4", "ga4_gtag", "gtm", "gtm_datalayer")) add(j, e.url, "missing", "high", "No Google Analytics 4 on the journey", `Tags seen: ${[...tags].join(", ") || "none"}`, "Install GA4 with generate_lead as a key event — the live intelligence on this page depends on it.");
    if (!e.privacy_link) add(j, e.url, "missing", "medium", "No privacy policy link on the entry page", "No link containing “privacy” found", "Link the privacy policy in the footer and beside the form (also required by the ad platforms for lead ads).");
    if (!e.tel_links && !e.whatsapp_links) add(j, e.url, "missing", "low", "No tap-to-call or WhatsApp option", "No tel: or WhatsApp link on the entry page", "Add both for visitors who will not fill a form.");
    if (converting && !e.has_proof) add(j, e.url, "missing", "low", "No proof on the entry page", "No reviews, ratings, warranty or awards wording found", "Add ratings, customer quotes or warranty near the form.");
    if ((e.console_errors ?? 0) > 0) add(j, e.url, "correct", "low", `${e.console_errors} script error(s) in the browser console`, "Severe console messages on load", "Have the developer clear these — a broken script can stop the form or the tags.");
  }
  if (journeys.length && site.has_thank_you_page === false && flows.some((f) => f.stage === "Conversion" || f.retargeting))
    out.push({ source: "code", segments: flows.filter((f) => f.stage === "Conversion" || f.retargeting).map((f) => f.name), page: "site", kind: "missing", severity: "medium", issue: "No thank-you / confirmation page was found on the site map", evidence: "No page address containing thank, success or confirm", fix: "Send people to a thank-you page after the form (what happens next, when), and fire the conversion there — or confirm the conversion fires on an on-page success message." });
  // The same fact found on several journeys is one finding.
  const seen = new Map<string, Finding>();
  for (const f of out) {
    const k = `${f.issue}|${f.page}`;
    const p = seen.get(k);
    if (p) p.segments = [...new Set([...p.segments, ...f.segments])]; else seen.set(k, f);
  }
  const rank = { blocker: 0, high: 1, medium: 2, low: 3 };
  return [...seen.values()].sort((a, b) => rank[a.severity] - rank[b.severity]);
}

export const readiness = (f: Finding[]) => {
  const n = (s: Finding["severity"]) => f.filter((x) => x.severity === s).length;
  const score = Math.max(0, 100 - n("blocker") * 25 - n("high") * 10 - n("medium") * 4 - n("low"));
  return { score, blockers: n("blocker"), high: n("high"), medium: n("medium"), low: n("low"), verdict: n("blocker") ? "Not ready — fix the blockers before the campaign starts" : n("high") ? "Can start, but the high-priority fixes will cost leads until they are done" : "Ready to start" };
};

async function audit(x: Ctx): Promise<Doc> {
  const { c } = x;
  const d = await loadDoc(x.tenantId, c.id, "design");
  const flows = (d?.output?.segments ?? []) as SegmentFlow[];
  if (!flows.length) throw new Error("Design the audience flow first — the audit checks the site against it.");
  const fallbackEntry = c.landing_url || c.brand_url;
  const entries = new Map<string, { url: string; segments: string[]; goal: string }>();
  for (const f of flows) {
    const url = f.entry_url ?? fallbackEntry;
    if (!url) continue;
    const e = entries.get(url) ?? { url, segments: [], goal: "" };
    e.segments.push(f.name);
    e.goal = [e.goal, f.goal_words].filter(Boolean).join("|");
    entries.set(url, e);
  }
  x.log(`Walking ${entries.size} entry page(s) in a phone browser (Selenium), after mapping the site (Scrapy). Forms are never submitted.`);
  const site = await runPy<{ site: { pages: unknown[]; has_thank_you_page: boolean; method: string }; journeys: Journey[]; browser: { ok: boolean; error: string | null }; gaps: string[]; notes: string[]; device: string; read_at: string }>(
    "flow_site", { brand_url: c.brand_url, landing_url: c.landing_url, demo: c.is_demo, entries: [...entries.values()], budget_s: 300 }, { timeoutMs: 480_000, onLog: x.log });
  x.log(`${site.journeys.length} journey(s) walked; ${site.journeys.filter((j) => j.reached_form).length} reach a lead form`);
  const code = codeFindings(site.journeys, flows, site.site);

  // The model reads each page against what its segments need. It adds judgement; it cannot remove a measured finding.
  const slim = site.journeys.map((j) => ({ entry: j.entry, segments: j.segments, reached_form: j.reached_form, steps_to_form: j.steps_to_form, pages: j.steps.map((s) => ({ url: s.url, title: s.title, h1: s.h1, first_screen: s.first_screen_text, calls_to_action_first_screen: s.cta_above_fold, forms: s.forms.map((f) => ({ fields: f.fields.map((q) => q.name || q.type), submit: f.submit })), has_price: s.has_price, has_offer: s.has_offer, has_proof: s.has_proof, has_faq: s.has_faq, videos: s.videos, screens_long: s.screens_long, words: s.words, call: s.tel_links, whatsapp: s.whatsapp_links })) }));
  const r = x.useModel && site.journeys.length ? await x.llm("Page reviewer", "flow_audit",
    `${EXPERT}\nYou are auditing a live website against the journey each audience segment needs. For each segment compare what its steps say the page must have with what the browser actually found on the pages walked. Report only gaps you can point to in the supplied page facts. Do not repeat the measured findings already listed in measured_findings. ` +
    'Return JSON: {"findings":[{"segments":string[] (segment names),"page":string (url),"kind":"missing"|"correct","severity":"blocker"|"high"|"medium"|"low","issue":string,"evidence":string (what on the page shows it),"fix":string (exactly what to build or change)}] (at most 14),' +
    '"segment_readiness":[{"segment":string,"ready":"yes"|"partly"|"no","why":string}],"summary":string (80-140 words)}',
    clip({ brand: c.brand, objective: c.objective, segments: flows.map((f) => ({ name: f.name, audience: f.audience, ad_narrative: f.narrative, mindset: f.mindset, entry: f.entry_url ?? f.entry_page, steps: f.steps, conversion: f.conversion_action, friction_to_remove: f.friction_to_remove })), pages_walked: slim, measured_findings: code.map((f) => f.issue) }, 60000, 40)) : null;
  const j = (r?.json ?? {}) as Record<string, unknown>;
  const names = new Set(flows.map((f) => f.name));
  const model: Finding[] = recs(j.findings).map((f) => ({ source: "model" as const, segments: strs(f.segments, 10).filter((s) => names.has(s)), page: str(f.page, 300), kind: (str(f.kind) === "correct" ? "correct" : "missing") as Finding["kind"],
    severity: (["blocker", "high", "medium", "low"].includes(str(f.severity)) ? str(f.severity) : "medium") as Finding["severity"], issue: str(f.issue, 300), evidence: str(f.evidence, 400), fix: str(f.fix, 500) })).filter((f) => f.issue && f.fix).slice(0, 14)
    // A model's reading is never a blocker on its own: only measured facts stop a campaign.
    .map((f) => (f.severity === "blocker" ? { ...f, severity: "high" as const } : f));
  const rank = { blocker: 0, high: 1, medium: 2, low: 3 };
  const findings = [...code, ...model].sort((a, b) => rank[a.severity] - rank[b.severity]);
  const ready = readiness(findings);
  const mode = model.length ? "llm" : "rules";
  const output = { readiness: ready, findings, journeys: site.journeys.map((jn) => ({ entry: jn.entry, segments: jn.segments, reached_form: jn.reached_form, steps_to_form: jn.steps_to_form, notes: jn.notes, steps: jn.steps.map((s) => ({ url: s.url, title: s.title, h1: s.h1, first_screen_text: s.first_screen_text, cta_above_fold: s.cta_above_fold, sticky_cta: s.sticky_cta, next_click: s.next_click ?? null, lead_form: s.lead_form, forms: s.forms.length, timing: s.timing, tracking_tags: s.tracking_tags, globals: s.globals, tel_links: s.tel_links, whatsapp_links: s.whatsapp_links, has_price: s.has_price, has_offer: s.has_offer, has_proof: s.has_proof, has_faq: s.has_faq, screens_long: s.screens_long, words: s.words, videos: s.videos })) })),
    segment_readiness: recs(j.segment_readiness).map((s) => ({ segment: str(s.segment, 120), ready: str(s.ready, 10), why: str(s.why, 400) })).filter((s) => names.has(s.segment)), summary: str(j.summary, 1200),
    site: { pages: site.site.pages.length, method: site.site.method, has_thank_you_page: site.site.has_thank_you_page, page_list: (site.site.pages as Record<string, unknown>[]).slice(0, 60) }, browser: site.browser, device: site.device, read_at: site.read_at, gaps: site.gaps, notes: site.notes };
  const sev = (s: string) => ({ blocker: "Blocker", high: "High", medium: "Medium", low: "Low" } as Record<string, string>)[s];
  const md = [
    `## Readiness: ${ready.score}/100 — ${ready.verdict}\n${ready.blockers} blocker(s), ${ready.high} high, ${ready.medium} medium, ${ready.low} low. Read ${site.read_at} on a ${site.device}.`,
    !site.browser.ok ? `> The journeys could not be walked in a browser: ${site.browser.error}. Only the site map was checked.` : "", mode === "rules" && x.useModel ? "> No model was available: the findings below are the measured checks only." : "", output.summary,
    `## What is missing or must be corrected before the campaign starts\n| Priority | Missing / correct | Page | Issue | Evidence | Fix | Segments |\n|---|---|---|---|---|---|---|\n${findings.map((f) => `| ${sev(f.severity)} | ${f.kind === "missing" ? "Missing" : "Correct"} | ${f.page} | ${f.issue} | ${f.evidence} | ${f.fix} | ${f.segments.join("; ")} |`.replace(/\n/g, " ")).join("\n")}`,
    `## Journeys as walked\n${site.journeys.map((jn) => `**${jn.entry}** (${jn.segments.join("; ")}): ${jn.steps.map((s) => s.url).join(" → ")} — ${jn.reached_form ? `lead form reached at step ${jn.steps_to_form}` : "no lead form reached"}`).join("\n\n")}`,
  ].filter(Boolean).join("\n\n");
  return { output, markdown: md, mode };
}

// ───────────────────────── 3. live ─────────────────────────

async function live(x: Ctx): Promise<Doc> {
  const { c } = x;
  const d = await loadDoc(x.tenantId, c.id, "design");
  const flows = (d?.output?.segments ?? []) as SegmentFlow[];
  if (!flows.length) throw new Error("Design the audience flow first — live intelligence compares real sessions with it.");
  const a = await loadDoc(x.tenantId, c.id, "audit");
  const from = c.start_date ? new Date(+new Date(c.start_date) - 14 * 864e5).toISOString().slice(0, 10) : new Date(Date.now() - 45 * 864e5).toISOString().slice(0, 10);
  const rows = await tx([x.tenantId], (q) => q.q(
    `select to_char(date, 'YYYY-MM-DD') date, channel, source_medium, campaign, landing_page, device, sum(sessions)::float sessions, sum(engaged_sessions)::float engaged_sessions, sum(views)::float views, sum(leads)::float leads, sum(key_events)::float key_events
       from ga4_rows where tenant_id = $1 and date >= $2::date group by 1, 2, 3, 4, 5, 6 order by 1 desc limit 150000`, [x.tenantId, from]));
  x.log(`Comparing ${rows.length.toLocaleString("en-IN")} GA4 rows since ${from} with the designed flow of ${flows.length} segments`);
  const started = !!c.start_date && c.start_date <= new Date().toISOString().slice(0, 10);
  type SegLive = Record<string, unknown> & { id: string; name: string; status: string; reading: string; sessions: number; on_flow_share?: number | null; deviations?: string[]; entry_pages?: Record<string, unknown>[]; matched_by: string | null };
  const lv = await runPy<{ has_data: boolean; note?: string; window?: { from: string; to: string; days: number; basis: string }; segments?: SegLive[]; indistinguishable?: string[][]; site?: Record<string, unknown>; landing_pages?: Record<string, unknown>[]; other_traffic?: Record<string, unknown> }>(
    "flow_live", { rows, start_date: started || c.is_demo ? c.start_date : null, segments: flows.map((f) => ({ id: f.id, name: f.name, channels: f.channels, source_contains: f.source_contains, campaign_contains: f.campaign_contains, entry_paths: [f.entry_url ?? c.landing_url ?? c.brand_url].filter(Boolean) })) }, { timeoutMs: 120_000, onLog: x.log });
  if (!lv.has_data) return { output: { has_data: false, note: lv.note, started }, markdown: `> ${lv.note}`, mode: "rules" };
  const segs = lv.segments ?? [];
  const dev = segs.filter((s) => s.status === "deviating");
  x.log(`${segs.filter((s) => s.status === "on_flow").length} segment(s) on the designed flow, ${dev.length} deviating, ${segs.filter((s) => s.status === "no_traffic").length} with no traffic yet`);

  // Quick builds from the rules — always produced, so the page is useful without a model.
  const pageFacts = (((a?.output?.journeys ?? []) as { entry: string; steps: Record<string, unknown>[] }[]) ?? []).map((jn) => ({ entry: jn.entry, first_page: jn.steps[0] ?? null }));
  const rulesBuilds = dev.flatMap((s) => (s.deviations ?? []).map((t) => ({
    segment: s.name, page: (s.entry_pages?.find((p) => !p.designed)?.path as string) && /NOT entering/.test(t) ? String(s.entry_pages!.find((p) => !p.designed)!.path) : String((s.designed_entry as string[])?.[0] ?? ""),
    build: /NOT entering/.test(t) ? "Either point the ads' destination at the designed entry page, or bring this page up to the designed entry's standard: headline matching the ad, the form on the first screen, the offer and proof."
      : /convert better/.test(t) ? "Copy what the better-converting entry does on its first screen onto the designed entry — or make that page the designed entry."
      : /first screen is losing/.test(t) ? "Rebuild the first screen: one headline that repeats the ad's promise, one visual, one button. Remove carousels and anything that delays the first paint."
      : /not taking the next step/.test(t) ? "Add the next step where they stop: a sticky bottom bar with the primary action, and the form (or its first field) inside the first screen."
      : "Fix the phone experience of the form: fewer fields, numeric keypad for phone, large button, no pop-ups over it.",
    why: t, effort: /Rebuild/.test(t) ? "days" : "hours", priority: "high" })));
  let builds = rulesBuilds as Record<string, unknown>[], headline = "", readings: Record<string, unknown>[] = [], watch: string[] = [], mode: "llm" | "rules" = "rules";
  let adviceAsOf: string | null = null;
  if (!x.useModel) {
    const prev = await tx([x.tenantId], (q) => q.one<{ output: Record<string, unknown> | null; mode: string | null; finished_at: string | null }>(`select output, mode, finished_at from flow_docs where campaign_id = $1 and kind = 'live'`, [c.id]));
    if (prev?.mode === "llm" && prev.output && Array.isArray(prev.output.quick_builds)) {
      builds = prev.output.quick_builds as Record<string, unknown>[];
      readings = (prev.output.readings as Record<string, unknown>[]) ?? [];
      watch = (prev.output.watch_next as string[]) ?? [];
      adviceAsOf = (prev.output.advice_as_of as string) ?? prev.finished_at;
      mode = "llm";
      x.log("Numbers refreshed; the model-written readings and builds are kept from the last model run");
    }
  }
  if (x.useModel) {
    const facts = clip({ brand: c.brand, objective: c.objective, window: lv.window, site: lv.site, segments: segs.map((s) => ({ ...s, on_flow_daily: undefined, design: (() => { const f = flows.find((q) => q.id === s.id); return f ? { audience: f.audience, mindset: f.mindset, steps: f.steps, conversion: f.conversion_action } : null; })() })), other_traffic: lv.other_traffic, landing_pages: lv.landing_pages, indistinguishable_segments: lv.indistinguishable, pages_as_last_audited: pageFacts, open_audit_findings: ((a?.output?.findings ?? []) as Finding[]).slice(0, 20).map((f) => ({ page: f.page, issue: f.issue, severity: f.severity })) }, 50000, 30);
    const ideas = await x.llm("Idea generator", "flow_ideas",
      `${EXPERT}\nReal sessions are being compared with the journey designed for each audience segment. From the measured deviations and what is on the pages, propose things that can be BUILT QUICKLY on a specific page to lift engagement and conversion for a specific segment. Favour builds of hours, not weeks. Each idea must name the page and the measured fact it answers. ` +
      'Return JSON: {"ideas":[{"segment":string,"page":string,"build":string (exactly what to add or change on that page),"why":string (the measured fact),"effort":"hours"|"days","expected_effect":string}] (8-14 ideas)}', facts);
    const fin = await x.llm("Flow strategist", "flow_live",
      `${EXPERT}\nYou decide what the client team does this week. You have: the designed journey per segment, what GA4 shows each segment actually doing, the deviations computed in code, open website-audit findings, and a list of candidate quick builds from an analyst. For each segment say plainly whether the majority follows the designed flow, and where it deviates say the most likely reason from the evidence (label it as a reading, not a fact). ` +
      "Then choose and rank the quick builds worth doing — keep the analyst's good ideas, drop the weak ones, add any that are missing — each tied to a page and a measured fact. Quote the supplied numbers exactly. " +
      'Return JSON: {"headline":string (one sentence: the state of the flow right now),"segments":[{"name":string,"following":"yes"|"mostly"|"no"|"no data","reading":string,"likely_reason":string}],' +
      '"quick_builds":[{"segment":string,"page":string,"build":string,"why":string,"effort":"hours"|"days","expected_effect":string,"priority":"now"|"this week"|"later"}] (5-10),"watch_next":string[] (what to check in the next 3-7 days)}',
      `${facts}\n\nANALYST'S CANDIDATE BUILDS\n${JSON.stringify(recs((ideas?.json as Record<string, unknown> | undefined)?.ideas).slice(0, 14))}`);
    const fj = (fin?.json ?? {}) as Record<string, unknown>;
    const qb = recs(fj.quick_builds).map((b) => ({ segment: str(b.segment, 120), page: str(b.page, 300), build: str(b.build, 600), why: str(b.why, 400), effort: str(b.effort, 10) || "hours", expected_effect: str(b.expected_effect, 300), priority: str(b.priority, 12) || "this week" })).filter((b) => b.build);
    if (qb.length) { builds = qb; mode = "llm"; headline = str(fj.headline, 400); readings = recs(fj.segments).map((s) => ({ name: str(s.name, 120), following: str(s.following, 10), reading: str(s.reading, 500), likely_reason: str(s.likely_reason, 500) })); watch = strs(fj.watch_next, 8, 300); }
  }
  if (!headline) headline = dev.length ? `${dev.length} of ${segs.length} segments are deviating from the designed flow.` : segs.some((s) => s.status === "on_flow") ? "The segments with traffic are following the designed flow." : "No campaign traffic matches the segments yet.";
  const output = { has_data: true, started, advice_as_of: mode === "llm" ? adviceAsOf ?? new Date().toISOString() : null, window: lv.window, headline, segments: segs, readings, quick_builds: builds, watch_next: watch, indistinguishable: lv.indistinguishable ?? [], site: lv.site, landing_pages: lv.landing_pages, other_traffic: lv.other_traffic,
    limits: "GA4 rows stored here carry the landing page, channel, campaign and device of each session — not the page-by-page path. “Following the flow” therefore means entering on the designed page, engaging, and converting; step-level drop-off needs GA4 path or funnel exploration." };
  const md = [
    `## ${headline}\n${lv.window!.from} → ${lv.window!.to} (${lv.window!.basis}).${mode === "rules" && x.useModel ? " No model was available: readings and builds below come from the rules." : ""}`,
    `## Designed flow against what is happening\n| Segment | Sessions | Entering on the designed page | Engagement | Lead rate | Reading |\n|---|---|---|---|---|---|\n${segs.map((s) => `| ${s.name} | ${int(s.sessions)} | ${s.status === "no_traffic" ? "—" : pct(s.on_flow_share)} | ${pct(s.engagement_rate)} | ${pct(s.lead_rate)} | ${s.reading} |`).join("\n")}`,
    dev.length ? `## Deviations\n${dev.map((s) => `**${s.name}**\n${(s.deviations ?? []).map((t) => `- ${t}`).join("\n")}`).join("\n\n")}` : "",
    builds.length ? `## What to build now\n${builds.map((b, i) => `${i + 1}. **${b.page}** (${b.segment}) — ${b.build} *Why:* ${b.why}${b.expected_effect ? ` *Expected:* ${b.expected_effect}` : ""} [${b.effort}]`).join("\n")}` : "",
    (lv.indistinguishable ?? []).length ? `## Segments analytics cannot tell apart yet\n${(lv.indistinguishable ?? []).map((g) => `- ${g.join(", ")}`).join("\n")}\n\nThey resolve to the same sessions because the live campaigns do not carry distinct utm_campaign names. Use the tagging table from the flow design.` : "",
    `> ${output.limits}`,
  ].filter(Boolean).join("\n\n");
  return { output, markdown: md, mode };
}

// ───────────────────────── runner ─────────────────────────

const g = globalThis as unknown as { __pcmFlow?: Set<string> };
const running = (g.__pcmFlow ??= new Set<string>());
export const isFlowRunning = (campaignId: string, kind: FlowKind) => running.has(`${campaignId}:${kind}`);
const RUNNERS: Record<FlowKind, (x: Ctx) => Promise<Doc>> = { design, audit, live };

/** Run one document to completion and store it. Never throws. */
export async function runFlow(tenantId: string, campaignId: string, kind: FlowKind, opts: { useModel?: boolean } = {}): Promise<boolean> {
  const key = `${campaignId}:${kind}`;
  if (running.has(key)) return false;
  running.add(key);
  const t0 = Date.now();
  const log: { at: string; msg: string }[] = [];
  const usage: (LLMResult & { role: string })[] = [];
  let flushAt = 0;
  const push = (msg: string) => {
    log.push({ at: new Date().toISOString(), msg: msg.slice(0, 400) });
    if (Date.now() - flushAt > 1200) { flushAt = Date.now(); void tx([tenantId], (q) => q.q(`update flow_docs set log = $3::jsonb where campaign_id = $1 and kind = $2`, [campaignId, kind, JSON.stringify(log.slice(-80))])).catch(() => {}); }
  };
  await tx([tenantId], (q) => q.q(
    `insert into flow_docs (tenant_id, campaign_id, kind, status, started_at) values ($1,$2,$3,'running',now())
     on conflict (campaign_id, kind) do update set status = 'running', started_at = now(), finished_at = null, error = null, log = '[]'`, [tenantId, campaignId, kind]));
  try {
    const c = await getCampaign(tenantId, campaignId);
    const x: Ctx = {
      tenantId, c, log: push, useModel: opts.useModel !== false,
      llm: async (role, task, system, prompt) => {
        try {
          const r = await runLLM({ tenantId, campaignId, task, system, prompt, json: true });
          usage.push({ ...r, role });
          push(`${role}: ${r.model}${r.fallback ? ` (through ${r.provider})` : ""} · ${r.tokensIn}→${r.tokensOut} tokens · ${(r.ms / 1000).toFixed(1)}s${r.costUsd != null ? ` · $${r.costUsd.toFixed(4)}` : ""}`);
          return r;
        } catch (e) {
          push(e instanceof LLMUnavailable ? `${role}: ${e.message}` : `${role} failed: ${(e as Error).message}`);
          return null;
        }
      },
    };
    const doc = await RUNNERS[kind](x);
    const cost = usage.some((u) => u.costUsd != null) ? usage.reduce((s, u) => s + (u.costUsd ?? 0), 0) : null;
    push(`Finished in ${((Date.now() - t0) / 1000).toFixed(1)}s`);
    await tx([tenantId], (q) => q.q(
      `update flow_docs set status = 'done', finished_at = now(), output = $3::jsonb, markdown = $4, mode = $5, models = $6::jsonb, cost_usd = $7, ms = $8, log = $9::jsonb where campaign_id = $1 and kind = $2`,
      [campaignId, kind, JSON.stringify(doc.output), doc.markdown, doc.mode, JSON.stringify(usage.map((u) => ({ role: u.role, provider: u.provider, model: u.model, tokens_in: u.tokensIn, tokens_out: u.tokensOut, cost_usd: u.costUsd }))), cost, Date.now() - t0, JSON.stringify(log.slice(-80))]));
    return true;
  } catch (e) {
    console.error(`[flow ${kind}]`, e);
    push(`Failed: ${(e as Error).message}`);
    // A failed refresh must not wipe the last good document: only the status and the error change.
    await tx([tenantId], (q) => q.q(`update flow_docs set status = case when output is null then 'error' else 'done' end, error = $3, finished_at = now(), log = $4::jsonb where campaign_id = $1 and kind = $2`, [campaignId, kind, (e as Error).message.slice(0, 800), JSON.stringify(log.slice(-80))])).catch(() => {});
    return false;
  } finally {
    running.delete(key);
  }
}

/** Scheduler: for every running campaign with a designed flow, refresh the live comparison — computed only, no model call. */
export async function liveTick(tenantId: string) {
  const rows = await tx([tenantId], (q) => q.q<{ id: string }>(
    `select c.id from campaigns c join flow_docs d on d.campaign_id = c.id and d.kind = 'design' and d.output is not null
      where c.tenant_id = $1 and not c.is_demo and c.start_date <= current_date and c.end_date >= current_date`, [tenantId]));
  for (const r of rows) await runFlow(tenantId, r.id, "live", { useModel: false });
  return rows.length;
}
