import type { AgentCtx, AgentResult } from "../types";
import { asStr, mdTable } from "../shared";
import { algoChangelog, algoState, refreshAlgoUpdates } from "../../algo";
import { actionsMd, builders, coverage, fitDoc, narrate, opt, narrativeMd, numS, pctS, planOf, short, type Narrative, type Rec } from "../../authority/common";
import { campaignMonths } from "@/lib/seo";

/**
 * Agent 5 — Algorithm intelligence. Official sources first; every system is labelled confirmed (with the
 * engine's own URL) or inferred. The bundled baseline gives the agent substance when the network or the
 * model is unavailable; its date is stated in the output.
 */

type Sys = { name: string; what: string; status: "confirmed" | "inferred"; source: string; agents?: string[] };
type Dir = { text: string; status: "confirmed" | "inferred"; source: string };
type Baseline = { as_of: string; note: string; engines: Record<string, { label: string; covered_by?: string; systems: Sys[] }>; directives: Record<string, Dir[]> };
type Impact = { window_days: number; before_clicks: number | null; after_clicks: number | null; change_pct: number | null; verdict: string; basis: string; source: string; note: string };
type Item = { engine: string; date: string | null; title: string; url: string; kind: string; official: boolean; summary: string | null; brand_impact: Impact | null };

const AGENTS = ["keywords", "content", "technical", "backlinks", "ai", "local", "architecture", "eeat"] as const;
const ALL_ENGINES = ["google", "bing", "yahoo", "yandex", "baidu"] as const;
const LABEL: Record<string, string> = { google: "Google", bing: "Microsoft Bing", yahoo: "Yahoo", yandex: "Yandex", baidu: "Baidu" };
const offline = () => process.env.SCM_PROVIDERS === "off" || process.env.SCM_ALGO_FETCH === "off";

export async function run(ctx: AgentCtx): Promise<AgentResult> {
  const c = ctx.campaign;
  const cov = coverage();
  const B = builders("AL");
  const base = await ctx.py<Baseline>("algo_baseline", {});
  cov.source(`bundled baseline of documented ranking systems (as of ${base.as_of})`);

  // ── 1. the dated change log (global reference data) ──
  let state = await algoState();
  const ageH = state.last_fetched ? (Date.now() - +new Date(state.last_fetched)) / 36e5 : Infinity;
  let sourceReport = state.sources;
  if (ageH > 20) {
    if (offline()) {
      ctx.log("Network reads are switched off for this run — the official sources were not re-read; using the stored change log.");
      cov.gap("The official update sources were not re-read in this run (network reads switched off); the change log is what was already stored.");
    } else {
      ctx.log("Reading the official sources: Google Search Status Dashboard, Search Central blog and documentation updates, Bing Webmaster blog, Yandex Webmaster blog, Baidu Search Resource Platform…");
      try {
        const r = await refreshAlgoUpdates({ onLog: ctx.log });
        sourceReport = r.sources;
        ctx.log(`${r.added} new item(s) stored; ${r.sources.filter((s) => s.ok).length} of ${r.sources.length} sources read.`);
        for (const s of r.sources) if (!s.ok || s.error) cov.gap(`${s.source} (${s.url}) could not be read: ${s.error ?? "no items"}`);
        state = await algoState();
      } catch (e) {
        ctx.log(`The official sources could not be read: ${(e as Error).message}`);
        cov.gap(`The official update sources could not be read in this run (${(e as Error).message.slice(0, 160)}); the change log is what was already stored.`);
      }
    }
  } else ctx.log(`The official sources were read ${ageH.toFixed(1)}h ago — using the stored change log (${state.items} items).`);
  const stored = await algoChangelog(600);
  if (stored.length) cov.source(`algo_updates: ${stored.length} dated items (${stored.filter((s) => s.official).length} official)`);
  else cov.gap("No dated update items are stored yet, so the change log is empty. The systems below come from the bundled baseline.");

  // ── 2. engines, weighted by the geography ──
  const weights = new Map(ctx.geo.engines.map((e) => [e.engine as string, e.weight]));
  const engines = ALL_ENGINES.map((e) => {
    const b = base.engines[e];
    const inGeo = weights.has(e);
    const depth = inGeo || e === "google" ? "full" : "not researched";
    return {
      engine: e, label: LABEL[e], weight: weights.get(e) ?? 0, basis: "assumed" as const, in_geography: inGeo,
      ...(b?.covered_by ? { covered_by: b.covered_by } : {}),
      depth,
      note: e === "yahoo" ? "Yahoo's organic results are supplied by Bing, so it is covered through Bing." : !inGeo && e !== "google" ? `Outside this campaign's geography (${c.geography || "India"}) — not researched in depth.` : "",
      systems: depth === "full" ? (b?.systems ?? []).map((s) => ({ name: s.name, what: s.what, status: s.status, source: s.source, agents: s.agents ?? [] })) : [],
    };
  }).sort((a, b) => b.weight - a.weight);
  const active = new Set<string>(engines.filter((e) => e.in_geography || e.engine === "google").map((e) => e.engine));
  if (active.has("yahoo")) active.add("bing");

  // ── 3. overlay ranking updates on the brand's Search Console clicks ──
  const sinceIso = new Date(Date.now() - 540 * 864e5).toISOString().slice(0, 10);
  const relevant = stored.filter((s) => active.has(s.engine) && (!s.date || s.date >= sinceIso));
  // only official ranking updates are laid over the traffic; an industry tracker's post about the same update has a different date
  const ranking = relevant.filter((s) => s.date && s.official && (s.kind === "core" || s.kind === "spam" || /status\.search\.google\.com/.test(s.url)));
  const { path, rows } = await ctx.csv(`select to_char(date, 'YYYY-MM-DD') date, sum(clicks)::float8 clicks, sum(impressions)::float8 impressions from gsc_rows where tenant_id = $1 and search_type = 'web' group by 1`, [ctx.tenantId]);
  if (rows) cov.source(`Search Console daily clicks (${rows} days)`);
  else cov.gap("Search Console is not connected (no stored rows), so the effect of each update on the brand cannot be read.");
  const ov = await ctx.py<{ updates: (Rec & { brand_impact: Impact })[]; has_gsc: boolean; range: { from: string; to: string; days: number } | null }>("algo_overlay", { path, updates: ranking.map((r) => ({ key: `${r.engine}|${r.title}|${r.url}`, date: r.date })), window: 14 });
  const impactBy = new Map(ov.updates.map((u) => [asStr(u.key, 900), u.brand_impact]));
  const changelog: Item[] = relevant.slice(0, 140).map((s) => ({ ...s, brand_impact: impactBy.get(`${s.engine}|${s.title}|${s.url}`) ?? null }));
  const measured = changelog.filter((x) => x.brand_impact && x.brand_impact.change_pct != null);
  const lost = measured.filter((x) => x.brand_impact!.verdict === "lost");
  const gained = measured.filter((x) => x.brand_impact!.verdict === "gained");
  cov.gap("Competitor traffic by day is not available from any connected source, so the before/after reading is for the brand only (third-party tools give monthly estimates).");

  // ── 4. directives per agent ──
  const details: Record<string, Dir[]> = {};
  for (const a of AGENTS) details[a] = [...(base.directives[a] ?? [])];
  const recent = (kind: string, days: number) => changelog.find((x) => x.kind === kind && x.official && x.date && (Date.now() - +new Date(x.date)) / 864e5 <= days);
  const core = recent("core", 45), spam = recent("spam", 60);
  if (core) {
    const d: Dir = { text: `${core.title} began on ${core.date}. Until two weeks after the rollout ends, do not read position changes as final and do not rewrite pages that moved; record them and compare with the pages that now rank.`, status: "confirmed", source: core.url };
    details.keywords.unshift(d);
    details.content.unshift(d);
  }
  if (spam) details.backlinks.unshift({ text: `${spam.title} began on ${spam.date}. Pause any link activity that is not clearly earned and check the profile for patterns the spam policies name before building further.`, status: "inferred", source: `Industry practice after a spam update; the update itself is confirmed at ${spam.url}` });
  if (active.has("bing")) details.technical.push({ text: `Bing${active.has("yahoo") ? " (and Yahoo, which it supplies)" : ""} carries an assumed ${pctS((weights.get("bing") ?? 0) + (weights.get("yahoo") ?? 0), 0)} of search in this geography: verify the site in Bing Webmaster Tools and submit the sitemap; it also feeds Copilot answers.`, status: "confirmed", source: "https://www.bing.com/webmasters/help/webmaster-guidelines-30fba23a" });
  for (const e of ["yandex", "baidu"] as const)
    if (weights.has(e)) for (const s of base.engines[e].systems) for (const a of s.agents ?? []) if (a in details) details[a].push({ text: `${LABEL[e]} — ${s.name}: ${s.what}`, status: s.status, source: s.source });

  // ── 5. actions ──
  const eGsc = ov.has_gsc ? B.ev("gsc", "gsc_rows (search_type = web) summed by day", `Daily clicks ${ov.range?.from} to ${ov.range?.to} (${ov.range?.days} days) used for the before/after reading`) : null;
  const eBase = B.ev("doc", "python/scm/algo/baseline.json", `Bundled baseline of documented ranking systems, as of ${base.as_of}; each entry carries the engine's own URL`);
  for (const x of lost.slice(0, 3)) {
    const i = x.brand_impact!;
    const e = B.ev("web", x.url, `${x.title} (${x.date}), ${x.official ? "official" : "unofficial"} source`);
    B.act({
      title: `Review the pages that lost clicks after the ${x.title}`,
      detail: `Search Console clicks were ${numS(i.before_clicks)} in the 14 days before ${x.date} and ${numS(i.after_clicks)} in the 14 days from it (${pctS(i.change_pct, 1)}). This is a before/after reading, not proof that the update caused it.`,
      how_to: [
        `In Search Console → Performance, compare the 14 days from ${x.date} with the 14 days before it; open the Pages tab and sort by click difference.`,
        "List the 20 pages with the largest loss and, for each, the queries that lost position (Queries tab filtered by the page).",
        "For each query, open the live results page and note which pages now rank above: what they answer that this page does not, how recent they are, and who wrote them.",
        "Check each page against Google's people-first content questions (first-hand experience shown? complete answer? clear author and date?) and write the specific gaps into the content brief for that page.",
        "Do not change titles or URLs of the affected pages until two weeks after the rollout is marked finished on the Search Status Dashboard.",
      ],
      workstream: "content", owner: "seo", effort_hours: 6, priority: 1,
      impact: { metric: "organic clicks at stake (14 days)", value: i.before_clicks != null && i.after_clicks != null ? i.before_clicks - i.after_clicks : null, basis: "observed" },
      evidence_ids: [e, ...(eGsc ? [eGsc] : [])],
    });
  }
  if (active.has("bing"))
    B.act({
      title: "Verify the site in Bing Webmaster Tools and switch on IndexNow",
      detail: `Bing${active.has("yahoo") ? " and Yahoo (supplied by Bing)" : ""} carry an assumed ${pctS((weights.get("bing") ?? 0) + (weights.get("yahoo") ?? 0), 0)} of search in ${c.geography || "this geography"}, and Copilot answers are grounded on the Bing index. Whether the site is verified there is not known to the app.`,
      how_to: [
        "Sign in at bing.com/webmasters and add the site (import from Google Search Console is the fastest route).",
        "Submit the XML sitemap and confirm every URL in it carries an accurate <lastmod>.",
        "Generate an IndexNow key in Bing Webmaster Tools, host the key file at the site root, and have the developer call the IndexNow endpoint whenever a page is published, changed or removed.",
        "After a week, open Site Explorer → check indexed pages against the sitemap count and note any blocked or excluded templates.",
      ],
      workstream: "technical", owner: "developer", effort_hours: 3, priority: 3,
      impact: { metric: "share of search covered beyond Google", value: (weights.get("bing") ?? 0) + (weights.get("yahoo") ?? 0), basis: "assumed" },
      evidence_ids: [eBase],
    });
  B.act({
    title: "Adopt the directive list as the rule set for every content, link and technical change",
    detail: `${AGENTS.reduce((s, a) => s + details[a].length, 0)} directives across ${AGENTS.length} workstreams, each labelled confirmed (with the engine's own URL) or inferred. The change log holds ${changelog.length} dated items${state.last_fetched ? `, last read ${state.last_fetched.slice(0, 10)}` : ""}.`,
    how_to: [
      "Share the directive list in this document with the writer, the developer and whoever handles outreach.",
      "Before a brief, a template change or a link placement is approved, check it against the directives for its workstream; anything that breaks a 'confirmed' directive is not done.",
      "Treat 'inferred' directives as working assumptions: follow them unless a test on this site shows otherwise, and record the test.",
      "When the live dashboard raises a new-update alert, re-run this agent and re-read the before/after table before changing the plan.",
    ],
    workstream: "tracking", owner: "seo", effort_hours: 1, priority: 2, impact: null, evidence_ids: [eBase],
  });

  // ── 6. the reading ──
  const top = [...engines].filter((e) => e.weight > 0);
  const rules: Narrative = {
    summary: `${top.map((e) => `${e.label} ${pctS(e.weight, 0)}`).join(", ")} — assumed planning weights for ${c.geography || "India"}, not measured shares. ${top[0]?.label ?? "Google"} therefore sets the rules for this campaign${active.has("yahoo") ? "; Yahoo is covered through Bing, which supplies its results" : ""}. ` +
      `${engines.reduce((s, e) => s + e.systems.filter((x) => x.status === "confirmed").length, 0)} ranking and quality systems are set out as confirmed by the engines' own documentation and ${engines.reduce((s, e) => s + e.systems.filter((x) => x.status === "inferred").length, 0)} as industry inference (baseline dated ${base.as_of}). ` +
      (changelog.length ? `The change log holds ${changelog.length} dated items for these engines, ${changelog.filter((x) => x.official).length} from official sources.` : "No dated update items are stored yet."),
    insights: [
      ...(core ? [`${core.title} began on ${core.date} (${core.url}).${core.brand_impact?.change_pct != null ? ` Brand clicks moved ${pctS(core.brand_impact.change_pct, 1)} across it.` : core.brand_impact?.note ? ` ${core.brand_impact.note}` : ""}`] : []),
      ...(measured.length ? [`${measured.length} ranking update(s) fall inside the stored Search Console data: clicks rose 5% or more across ${gained.length}, fell 5% or more across ${lost.length}, and were flat across ${measured.length - gained.length - lost.length}.`] : [ov.has_gsc ? "No ranking update has a full 14 days of Search Console data on both sides yet, so no before/after reading is shown." : "Search Console is not connected, so no before/after reading can be shown."]),
      ...lost.slice(0, 2).map((x) => `After the ${x.title} (${x.date}) clicks went from ${numS(x.brand_impact!.before_clicks)} to ${numS(x.brand_impact!.after_clicks)} (${pctS(x.brand_impact!.change_pct, 1)}).`),
      "Helpful, people-first content is part of Google's core systems — there is no separate signal to recover; the whole site's content quality counts.",
      "Buying links, link exchanges at scale and private networks are link spam under Google's policies and Bing's guidelines: they are never recommended by this plan.",
      "AI Overviews and AI Mode cite pages that are indexed and snippet-eligible; no special markup or file is needed.",
    ],
    risks: [...(core ? ["A core update is recent: positions may still be moving, so do not judge the first weeks of the campaign on rankings alone."] : []), `The baseline is dated ${base.as_of}; anything an engine changed after that appears only if the change log captured it.`],
    next: B.actions.map((a) => a.title),
  };
  const llm = await narrate(ctx, "You are the algorithm expert on an SEO team. Other agents treat your reading as rules.", {
    engine_weights_assumed: engines.map((e) => ({ engine: e.label, weight: e.weight, covered_by: e.covered_by, in_geography: e.in_geography })),
    systems: engines.filter((e) => e.systems.length).map((e) => ({ engine: e.label, systems: e.systems.map((s) => `${s.name} [${s.status}]`) })),
    baseline_date: base.as_of,
    recent_changes: changelog.slice(0, 30).map((x) => ({ date: x.date, engine: x.engine, title: x.title, kind: x.kind, official: x.official, brand_clicks_change_14d: x.brand_impact?.change_pct ?? "not measured" })),
    search_console_connected: ov.has_gsc,
  });
  const n = llm ?? rules;

  const directives = Object.fromEntries(AGENTS.map((a) => [a, details[a].map((d) => `${d.text} [${d.status}${d.status === "confirmed" ? ` — ${d.source}` : ""}]`)])) as Record<(typeof AGENTS)[number], string[]>;
  const output = {
    engines, directives, directive_details: details, changelog, last_checked: state.last_fetched,
    baseline: { as_of: base.as_of, note: base.note }, sources_read: sourceReport ?? [],
    overlay: { has_gsc: ov.has_gsc, window_days: 14, range: ov.range, measured: measured.length, gained: gained.length, lost: lost.length },
    narrative: n, plan: planOf(B.actions, campaignMonths(c)), actions: B.actions, evidence: B.evidence, coverage: cov.out(),
  };

  // ── 7. the document ──
  const impactCell = (x: Item) => (x.brand_impact?.change_pct != null ? `${pctS(x.brand_impact.change_pct, 1)} (${numS(x.brand_impact.before_clicks)} → ${numS(x.brand_impact.after_clicks)})` : x.brand_impact ? "not measured" : "n/a");
  const isRanking = (x: Item) => x.official && (x.kind === "core" || x.kind === "spam");
  const rankItems = changelog.filter(isRanking).slice(0, 10);
  const other = [...changelog.filter((x) => !x.official).slice(0, 2), ...changelog.filter((x) => x.official && !isRanking(x)).slice(0, 4)];
  const md = fitDoc([
    `# Algorithm intelligence — ${c.brand}`,
    narrativeMd(n),
    `## Engines for ${c.geography || "India"}`,
    mdTable(["Engine", "Weight (assumed)", "How it is covered", "Systems set out"], engines.map((e) => [e.label, e.weight ? pctS(e.weight, 0) : "—", e.covered_by ? `through ${LABEL[e.covered_by]}` : e.depth === "full" ? "in depth" : "not researched — outside the geography", e.systems.length || "—"])),
    "Weights are planning assumptions (order of magnitude of search share), not measurements.",
    ...engines.filter((e) => e.systems.length && e.engine !== "yahoo").map((e, i) => opt(`## ${e.label}: what it rewards\n\n${mdTable(["System", "Status", "What it means", "Source"], e.systems.slice(0, e.engine === "google" ? 9 : 4).map((s) => [short(s.name, 70), s.status, short(s.what, 110), s.status === "confirmed" ? s.source : "industry inference"]))}`, i ? 5 : 2)),
    `## Change log and the effect on ${c.brand}`,
    rankItems.length
      ? mdTable(["Date", "Engine", "Update", "Source", "Brand clicks, 14 days before → after"], rankItems.map((x) => [x.date, LABEL[x.engine] ?? x.engine, x.title, x.official ? "official" : "unofficial", impactCell(x)])) + "\nA before/after reading of Search Console clicks; seasonality and the brand's own changes sit in the same numbers, so it is not proof of cause."
      : "No official core or spam update is stored in the change log for these engines.",
    opt(other.length ? `**Other recent items**\n\n${other.map((x) => `- ${x.date ?? "undated"} · ${LABEL[x.engine] ?? x.engine} · ${x.title} (${x.official ? "official" : "unofficial"}, ${x.kind})`).join("\n")}` : "", 6),
    ...AGENTS.map((a, i) => { const block = `${i ? "" : "## Directives for the other agents\n\n"}**${a[0].toUpperCase()}${a.slice(1)}**\n\n${details[a].slice(0, 2).map((d) => `- ${short(d.text, 170)} *(${d.status})*`).join("\n")}`; return i ? opt(block, 3) : block; }),
    "## What to do",
    actionsMd(B.actions, 90),
    "## What could not be read",
    cov.out().gaps.map((g) => `- ${g}`).join("\n") || "- Nothing: every source was read.",
    `\n*Baseline of documented systems dated ${base.as_of}. Change log last read ${state.last_fetched ? state.last_fetched.slice(0, 16).replace("T", " ") + " UTC" : "never"}.*`,
  ]);
  return { output, markdown: md, mode: llm ? "llm" : "rules" };
}
