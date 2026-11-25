import type { Action, AgentCtx, AgentResult } from "../types";
import { KW_STATUS, WINDOWS } from "@/lib/seo";
import { bullets, idGen, mdTable } from "../shared";
import { askJson, evidenceBook, factSet, grounded, int, num, pathOf, pc, pos, rec, recs, str, fitBytes, fitWords } from "../../keywords/agentkit";
import { classifyKeywords, type BoardKeyword, type W } from "../../keywords/board";
import { clearBoardCache } from "../../keywords";

/**
 * Agent 7 — Keyword analyser.
 *
 * Every owned keyword is classed in code (python/scm/analyser) for BOTH comparison windows — 30 and 60 days, the last N
 * days against the N days before, on the clicks-weighted average position, tolerance one position — into Winning
 * (position 1, top 3, or a sustained move up), Lost or Retention, with the AI flag and sub-tags. The reason for a
 * change is checked in code in the brief's order; `reason_basis` is "evidence" only when a check fired on stored rows.
 * The model words the reason, action and strategy for the rows that matter most; it never changes a status or a figure.
 */

const CHECK_LABEL: Record<string, string> = {
  competitor: "A competitor moved", content: "Content outdated", intent: "Intent of the results shifted", algorithm: "Algorithm update", technical: "Technical cause", links: "Links lost",
  cannibalisation: "Cannibalisation", serp_feature: "SERP feature / AI overview took the clicks", seasonality: "Seasonality", unknown: "Cause not established", held: "Held", new: "New keyword",
};
const WS: Record<string, Action["workstream"]> = { competitor: "content", content: "content", intent: "content", algorithm: "content", technical: "technical", links: "authority", cannibalisation: "architecture", serp_feature: "content", seasonality: "content", unknown: "content" };
const OWNER: Record<string, Action["owner"]> = { technical: "developer", links: "pr", cannibalisation: "seo", content: "writer", intent: "writer" };

export async function run(ctx: AgentCtx): Promise<AgentResult> {
  const c = ctx.campaign;
  ctx.log("Classifying every owned keyword for the 30-day and the 60-day window (clicks-weighted average position, tolerance 1)…");
  const { result, sources, gaps } = await classifyKeywords(ctx.tenantId, c, ctx.prior, { limit: 150, log: ctx.log });
  clearBoardCache(c.id);
  const windows = result.windows as Record<string, W>;
  const w30 = windows["30"], w60 = windows["60"];
  const has = result.has_data && (w30?.keywords_total ?? 0) > 0;
  if (!ctx.prior.keywords) gaps.push("The keyword-selection agent has not finished, so keywords carry no type and the tracked list is empty; every Search Console query is analysed instead.");
  if (!ctx.prior.competitors) gaps.push("The competitive-intelligence agent has not finished.");
  if (!ctx.prior.backlinks) gaps.push("The backlink agent has not run (or is out of scope).");
  if (!ctx.prior.ai) gaps.push("The AI-visibility agent has not run (or is out of scope): the AI flag rests only on AI-overview rows already stored.");

  // ── the model words reason / action / strategy for the highest-priority rows of each window ──
  let mode: "llm" | "rules" = "rules";
  let summaryLLM = "";
  if (has) {
    const pick = (w: W) => w.keywords.filter((k) => k.status === "lost" || k.priority <= 2).slice(0, 18).map((k) => ({ keyword: k.keyword, cluster: k.cluster, status: k.status, pos_prev: k.pos_prev, pos_now: k.pos_now, clicks: k.clicks, clicks_prev: k.clicks_prev, url: pathOf(k.url), sub_tags: k.sub_tags, reason_basis: k.reason_basis, checks_fired: k.checks.map((x) => x.text), code_reason: k.reason }));
    const tables = { tolerance: result.tolerance, "30_days": { ...summaryOf(w30), rows: pick(w30) }, "60_days": { ...summaryOf(w60), rows: pick(w60) }, by_cluster: result.by_cluster.slice(0, 12) };
    const facts = factSet(tables);
    const j = await askJson(ctx, "You are writing the keyword-analyser section of an SEO campaign strategy. Statuses and figures are already computed — do not change them.",
      `Return {"summary": "4-6 sentences on what is being won, lost and held, and the main causes found", "rows": [{"window": "30" or "60", "keyword": "exactly as given", "reason": "one or two sentences built ONLY on checks_fired and the positions; if reason_basis is inferred say the cause is not established and name the most likely one as likely", "action": "one specific instruction for the page", "strategy": "one sentence"}]}. Cover every row given.`, tables);
    if (j) {
      summaryLLM = grounded(str(j.summary, 1400), facts) ? str(j.summary, 1400) : "";
      let n = 0;
      for (const r of recs(j.rows)) {
        const w = windows[str(r.window)];
        const k = w?.keywords.find((x) => x.keyword === str(r.keyword).toLowerCase());
        if (!k) continue;
        const reason = str(r.reason, 500), action = str(r.action, 400), strategy = str(r.strategy, 300);
        if (!reason || !action || !strategy || !grounded(reason, facts) || !grounded(action, facts)) continue;
        // an "inferred" reason must stay worded as not established
        if (k.reason_basis === "inferred" && !/likely|not established|unclear|may|possibly|could/i.test(reason)) continue;
        k.reason = reason; k.action = action; k.strategy = strategy; k.worded_by = "model"; n++;
      }
      if (n || summaryLLM) mode = "llm";
      ctx.log(`The model worded the reason, action and strategy for ${n} keyword rows; the rest keep the code-written text.`);
    }
  }

  // ── actions ──
  const ev = evidenceBook("A");
  const next = idGen("A");
  const actions: Action[] = [];
  const primary = w30;
  if (has) {
    const done = new Set<string>();
    const add = (k: BoardKeyword, window: 30 | 60) => {
      if (done.has(k.keyword) || actions.length >= 14) return;
      done.add(k.keyword);
      const w = windows[String(window)];
      const ids = [ev.add("gsc", `gsc_rows query="${k.keyword}" ${w.prev_from}..${w.to}`, `position ${pos(k.pos_prev)} (${w.prev_from} to ${w.prev_to}) → ${pos(k.pos_now)} (${w.from} to ${w.to}); clicks ${int(k.clicks_prev)} → ${int(k.clicks)}`),
        ...k.checks.slice(0, 3).map((x) => ev.add(x.check === "competitor" ? "keyword" : x.check === "links" ? "backlink" : x.check === "technical" ? "crawl" : x.check === "serp_feature" || x.check === "intent" ? "serp" : x.check === "algorithm" ? "web" : "computed", x.ref || `check=${x.check} keyword="${k.keyword}"`, x.text))];
      const lostClicks = Math.max(0, (k.clicks_prev ?? 0) - (k.clicks ?? 0));
      const page = k.url || undefined;
      const steps = k.status === "lost"
        ? [`Search "${k.keyword}" on a mobile device${ctx.geo.cities[0] ? ` set to ${ctx.geo.cities[0]}` : ""} and note the pages now above ${pathOf(k.url) || "the brand's page"}.`, k.action,
          k.checks.length ? `Evidence to act on: ${k.checks.map((x) => x.text).join("; ")}.` : "No stored evidence explains the drop — record what differs between the page and the results above it before changing it.",
          "After the change, request indexing in Search Console.", `Re-check on the Keyword board (${window}-day tab) in four weeks; the keyword should return to within one place of position ${pos(k.pos_prev)}.`]
        : [k.action, `Put "${k.keyword}" in the title tag and H1 of ${pathOf(k.url) || "the ranking page"} if it is not there, in natural wording.`, "Add two or three internal links to the page from the cluster's best-linked pages, with descriptive anchors.", `Re-check on the Keyword board (${window}-day tab) in four weeks.`];
      actions.push({
        id: next(), title: k.status === "lost" ? `Recover "${k.keyword}" — ${k.pos_now == null ? "out of the results" : `down from ${pos(k.pos_prev)} to ${pos(k.pos_now)}`}` : `Push "${k.keyword}" from ${pos(k.pos_now)} into the top 3`,
        detail: `${KW_STATUS[k.status].label} in the ${window}-day window. ${k.reason} (${k.reason_basis === "evidence" ? "checked against stored data" : "cause inferred — no check fired"}). Clicks ${int(k.clicks_prev)} → ${int(k.clicks)}.`,
        how_to: steps.map((s, i) => `${i + 1}. ${s}`).join("\n"),
        workstream: WS[k.reason_check] ?? "content", owner: OWNER[k.reason_check] ?? "seo", page, cluster: k.cluster, keywords: [k.keyword], effort_hours: k.reason_check === "technical" ? 4 : k.reason_check === "cannibalisation" ? 5 : k.status === "lost" ? 6 : 3,
        impact: k.status === "lost" ? { metric: `organic clicks per ${window} days to win back`, value: lostClicks || null, basis: "observed" } : { metric: "position", value: 3, basis: "assumed" },
        priority: k.priority, journey_stage: "consideration", evidence_ids: ids,
      });
    };
    for (const k of primary.keywords.filter((x) => x.status === "lost").slice(0, 7)) add(k, 30);
    for (const k of w60.keywords.filter((x) => x.status === "lost").slice(0, 3)) add(k, 60);
    for (const k of primary.keywords.filter((x) => x.status !== "lost" && x.sub_tags.includes("striking distance") && x.priority <= 3).slice(0, 4)) add(k, 30);
  }

  // ── document ──
  const tol = rec(result.tolerance);
  const md: string[] = [`# Keyword analyser — ${c.brand}`, ""];
  if (!has) {
    md.push("**No keyword could be classified: there is no ranking history for this brand yet.**", "",
      "## What is missing", bullets(gaps), "",
      "## What this agent needs", bullets([
        "Search Console connected on the Connect page. Daily positions, clicks and impressions by query and page are the base of every status: with at least 60 days stored the 30-day window can be compared, and with 120 days the 60-day window.",
        "Optionally a rank tracker (DataForSEO, once the campaign is live) for keywords Search Console does not report.",
        "The competitive-intelligence, technical, backlink and AI-visibility agents, whose stored findings are what the reason checks test against.",
      ]), "",
      "## How keywords will be classified",
      `Each owned keyword is compared across two windows, offered as tabs: the last 30 days against the 30 days before, and the last 60 days against the 60 before. The position used is the clicks-weighted average position over the window (impressions-weighted when the keyword had no clicks). The tolerance is ${int(num(tol.tolerance_positions) ?? 1)} position.`,
      mdTable(["Status", "Definition"], (Object.keys(KW_STATUS) as (keyof typeof KW_STATUS)[]).map((s) => [KW_STATUS[s].label, KW_STATUS[s].what])),
      "Sub-tags are added where they apply: new keyword, striking distance (positions 4 to 20), volatile, cannibalised, and lost to a SERP feature or an AI overview.", "",
      "## How reasons are established",
      "For every position change the agent checks, in this order and against stored rows only: a competitor page improved or a new competitor entered; the brand's page content became outdated against the results above it; the intent of the results page shifted; an algorithm update on that date; a technical cause; internal links or backlinks lost; another page of the brand cannibalising; a SERP feature or AI overview taking the clicks; seasonality. A reason is marked \"evidence\" only when one of these checks fired; otherwise it is marked \"inferred\" and worded as not established. Nothing is guessed in its place.", "");
  } else {
    const line = (w: W, n: number) => `**${n} days** (${w.from} to ${w.to} against ${w.prev_from} to ${w.prev_to}): ${int(w.counts.winning)} winning, ${int(w.counts.lost)} lost, ${int(w.counts.retention)} holding, ${int(w.counts.ai)} with an AI citation, of ${int(w.keywords_total)} owned keywords. Clicks at stake — winning ${int(w.clicks_at_stake.winning)}, lost ${int(w.clicks_at_stake.lost)} (clicks those keywords brought the period before; ${int(w.clicks_lost ?? null)} actually lost), holding ${int(w.clicks_at_stake.retention)}.`;
    const topReason = Object.entries(primary.reason_counts).sort((x, y) => y[1] - x[1]);
    const summaryRules = `Of ${int(primary.keywords_total)} owned keywords, ${int(primary.counts.winning)} are winning, ${int(primary.counts.lost)} are lost and ${int(primary.counts.retention)} are holding over the last 30 days; over 60 days the split is ${int(w60.counts.winning)} / ${int(w60.counts.lost)} / ${int(w60.counts.retention)}. ${topReason.length ? `Among keywords that moved, the most frequent finding is "${CHECK_LABEL[topReason[0][0]] ?? topReason[0][0]}" (${topReason[0][1]} keywords)${topReason[1] ? `, then "${CHECK_LABEL[topReason[1][0]] ?? topReason[1][0]}" (${topReason[1][1]})` : ""}.` : ""} A reason is marked evidence only where one of the nine checks fired on stored data (${pc(num(primary.evidence_share), 0)} of keywords in the 30-day window, counting keywords that simply held).`;
    md.push(summaryLLM || summaryRules, "",
      `> Classified in code from Search Console daily positions${sources.some((s) => /rank-tracker/.test(s)) ? " and rank-tracker history" : ""}. Position = clicks-weighted average over the window; tolerance ${int(num(tol.tolerance_positions) ?? 1)} position; a rise counts as winning only when sustained through the second half of the window. Both windows are computed; the Keyword board switches between them.`, "",
      "## Status board", line(w30, 30), "", line(w60, 60), "");
    md.push("## By cluster (30 days)", mdTable(["Cluster", "Keywords", "Winning", "Lost", "Holding", "AI", "Clicks now", "Clicks before"], result.by_cluster.slice(0, 10).map((b) => { const x = rec(b["30"]); return [str(b.cluster), int(num(x.keywords)), int(num(x.winning)), int(num(x.lost)), int(num(x.retention)), int(num(x.ai)), int(num(x.clicks)), int(num(x.clicks_prev))]; })));
    const table = (rows: BoardKeyword[]) => mdTable(["Keyword", "Cluster", "Then → now", "URL", "Reason", "Basis", "Action", "P"], rows.map((k) => [k.keyword, k.cluster, `${pos(k.pos_prev)} → ${pos(k.pos_now)}`, pathOf(k.url), k.reason.slice(0, 190), k.reason_basis, k.action.slice(0, 150), k.priority]));
    const lost30 = w30.keywords.filter((k) => k.status === "lost").slice(0, 7), win30 = w30.keywords.filter((k) => k.status === "winning").slice(0, 5), lost60 = w60.keywords.filter((k) => k.status === "lost" && !lost30.some((x) => x.keyword === k.keyword)).slice(0, 4);
    if (lost30.length) md.push("## Lost — 30 days (highest clicks at stake first)", table(lost30));
    if (lost60.length) md.push("## Also lost over 60 days", table(lost60));
    if (win30.length) md.push("## Winning — 30 days", table(win30));
    md.push("## Why positions changed (30 days)", topReason.length ? mdTable(["Finding", "Keywords"], topReason.map(([k, n]) => [CHECK_LABEL[k] ?? k, n])) : "No keyword moved by more than the tolerance.",
      Object.keys(primary.sub_tag_counts).length ? `Sub-tags: ${Object.entries(primary.sub_tag_counts).sort((x, y) => y[1] - x[1]).map(([t, n]) => `${t} ${n}`).join(" · ")}.` : "", "",
      "## Strategy", bullets(strategyLines(w30, w60, c.brand)), "",
      "## What could not be checked", bullets(gaps.length ? gaps : ["Every check had data to test against."]), "");
  }
  const markdown = fitWords(md.join("\n"), ["Winning — 30 days", "Also lost over 60 days", "By cluster"]);

  const output = {
    has_data: has, as_of: result.as_of,
    windows: Object.fromEntries(WINDOWS.map((w) => [String(w), windows[String(w)]])),
    tolerance: result.tolerance, by_cluster: result.by_cluster, check_order: ["competitor", "content", "intent", "algorithm", "technical", "links", "cannibalisation", "serp_feature", "seasonality"], check_labels: CHECK_LABEL,
    summary: summaryLLM || null,
    actions, evidence: ev.list, coverage: { sources, gaps },
  };
  // the full list is always on the Keyword board (recomputed live); the run keeps the rows that matter most
  const cut = (keep: number) => (o: typeof output) => { for (const w of Object.values(o.windows)) if (w?.keywords?.length > keep) w.keywords = w.keywords.slice(0, keep); };
  fitBytes(output, [cut(120), cut(100), cut(80), cut(60), cut(40)]);
  return { output, markdown, mode };
}

function summaryOf(w: W) {
  return { from: w.from, to: w.to, prev_from: w.prev_from, prev_to: w.prev_to, counts: w.counts, clicks_at_stake: w.clicks_at_stake, clicks_lost: w.clicks_lost, reason_counts: w.reason_counts, sub_tag_counts: w.sub_tag_counts, keywords_total: w.keywords_total };
}

function strategyLines(w30: W, w60: W, brand: string): string[] {
  const out: string[] = [];
  const lost = w30.keywords.filter((k) => k.status === "lost");
  const byCheck = new Map<string, BoardKeyword[]>();
  for (const k of lost) (byCheck.get(k.reason_check) ?? byCheck.set(k.reason_check, []).get(k.reason_check)!).push(k);
  for (const [chk, list] of [...byCheck.entries()].sort((x, y) => y[1].length - x[1].length).slice(0, 3)) {
    const stake = list.reduce((s, k) => s + (k.clicks_prev ?? 0), 0);
    out.push(`${CHECK_LABEL[chk] ?? chk} — ${list.length} lost keyword${list.length === 1 ? "" : "s"} carrying ${int(stake)} clicks the period before (e.g. ${list.slice(0, 3).map((k) => k.keyword).join(", ")}): ${list[0].strategy}`);
  }
  const striking = w30.keywords.filter((k) => k.sub_tags.includes("striking distance") && k.status === "winning");
  if (striking.length) out.push(`${striking.length} keyword${striking.length === 1 ? " is" : "s are"} rising inside positions 4–20 (e.g. ${striking.slice(0, 3).map((k) => `${k.keyword} at ${pos(k.pos_now)}`).join(", ")}) — the cheapest gains for ${brand}: a title, content and internal-link push now.`);
  const both = w60.keywords.filter((k) => k.status === "lost" && w30.keywords.some((x) => x.keyword === k.keyword && x.status === "lost"));
  if (both.length) out.push(`${both.length} keyword${both.length === 1 ? " is" : "s are"} lost in both windows (e.g. ${both.slice(0, 3).map((k) => k.keyword).join(", ")}) — a lasting decline rather than a wobble; fix these first.`);
  const ai = w30.counts.ai;
  out.push(ai ? `${ai} keyword${ai === 1 ? " carries" : "s carry"} an AI citation; protect those pages' answer blocks and sources when editing them.` : "No keyword carries an AI citation in the stored data yet.");
  const top = w30.keywords.filter((k) => k.status === "winning" && k.pos_now != null && k.pos_now <= 3.5).length;
  out.push(`Defend the top-3 positions among the rows shown (${top}); change those pages only to keep them fresh.`);
  return out;
}
