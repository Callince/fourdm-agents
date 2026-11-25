import { WORKSTREAMS, type Workstream } from "@/lib/seo";
import type { GAction } from "./actions";

/**
 * The work-plan arithmetic. Pure code — no model touches the sequencing, the sums or the capacity maths.
 *
 *  1. dedupe the upstream actions;
 *  2. order them: fixes that unblock everything → quick wins → long-lead items (started early) → the rest;
 *  3. place each in the campaign months without exceeding the brief's capacity
 *     (writer pieces per month, developer hours per month). What does not fit inside the period is kept as
 *     "the objective needs this too" (`fits_capacity = false`) rather than silently dropped.
 */
export type Ranked = { agent: string; action_id: string; score: number | null; effort_hours: number; effort_basis?: string; impact: GAction["impact"]; impact_basis?: string; impact_per_hour?: number | null };
export type PlanItem = {
  sort: number; workstream: Workstream; agent: string; action_id: string; title: string; detail: string; how_to: string; cluster: string; keywords: string[]; page: string; owner: string;
  effort_hours: number; effort_basis: string; impact: GAction["impact"]; priority: number; start_month: string; end_month: string; depends_on: string; journey_stage: string; kpi: string; kpi_target: string;
  fits_capacity: boolean; evidence: unknown[]; phase: "unblock" | "quick win" | "long lead" | "build"; score: number | null; why_not_fit?: string;
};
export type Capacity = { content_per_month: number | null; dev_hours_per_month: number | null };

export const WS_LABEL: Record<Workstream, string> = { technical: "Technical", content: "On-page & content", architecture: "Architecture & internal links", authority: "Backlinks & authority", ai: "AI visibility", local: "Location", conversion: "Conversion", tracking: "Tracking" };
export const WS_KPI: Record<Workstream, string> = {
  technical: "Technical health score; indexable priority pages", content: "Non-brand clicks and positions of the target keywords", architecture: "Internal links to target pages; cannibalised keywords resolved",
  authority: "Referring domains gained (dofollow)", ai: "AI mention and citation rate (with sample size)", local: "Local pack presence and average rank", conversion: "Organic key-event rate", tracking: "Data freshness; forecast vs actual",
};
/** Months after a workstream's first item starts before its metric should move (assumed lags — stated as such). */
export const WS_LAG: Record<Workstream, number> = { technical: 1, content: 2, architecture: 1, authority: 3, ai: 2, local: 1, conversion: 1, tracking: 0 };
const EFFORT_DEFAULT: Record<Workstream, number> = { technical: 4, content: 6, architecture: 3, authority: 5, ai: 4, local: 3, conversion: 4, tracking: 2 };
const WS_STAGE: Record<Workstream, string> = { technical: "consideration", content: "consideration", architecture: "consideration", authority: "awareness", ai: "awareness", local: "local action", conversion: "decision", tracking: "retention" };
const INTENT_STAGE: Record<string, string> = { informational: "awareness", commercial: "consideration", transactional: "decision", navigational: "retention", local: "local action" };

const STOP = new Set(["the", "a", "an", "to", "of", "for", "on", "in", "and", "with", "at", "by", "from", "all", "your", "our", "page", "pages"]);
const normTitle = (s: string) => s.toLowerCase().replace(/[^a-z0-9 ]+/g, " ").split(/\s+/).filter((w) => w && !STOP.has(w)).slice(0, 8).join(" ");
export const normPage = (s: string | undefined) => {
  if (!s) return "";
  try {
    const u = new URL(/^https?:\/\//i.test(s) ? s : `https://x${s.startsWith("/") ? "" : "/"}${s}`);
    return (u.pathname.replace(/\/+$/, "") || "/").toLowerCase();
  } catch {
    return s.toLowerCase().trim();
  }
};

export function dedupe(actions: GAction[]): { kept: GAction[]; merged: { kept: { agent: string; id: string }; dropped: { agent: string; id: string }; why: string }[] } {
  const by = new Map<string, GAction>();
  const merged: { kept: { agent: string; id: string }; dropped: { agent: string; id: string }; why: string }[] = [];
  for (const a of actions) {
    const key = `${a.workstream}|${normPage(a.page)}|${normTitle(a.title)}`;
    const have = by.get(key);
    if (!have) {
      by.set(key, { ...a, keywords: [...(a.keywords ?? [])], evidence: [...a.evidence] });
      continue;
    }
    // Same change recommended twice: keep the more urgent / better-quantified one and fold the other's keywords and evidence in.
    const better = a.priority < have.priority || (a.priority === have.priority && a.impact?.value != null && have.impact?.value == null);
    const keep = better ? { ...a, keywords: [...(a.keywords ?? [])], evidence: [...a.evidence] } : have;
    const drop = better ? have : a;
    keep.keywords = [...new Set([...(keep.keywords ?? []), ...(drop.keywords ?? [])])].slice(0, 40);
    keep.evidence = [...keep.evidence, ...drop.evidence].slice(0, 20);
    by.set(key, keep);
    merged.push({ kept: { agent: keep.agent, id: keep.id }, dropped: { agent: drop.agent, id: drop.id }, why: `same change on ${normPage(keep.page) || "the same template"}: “${drop.title.slice(0, 90)}”` });
  }
  return { kept: [...by.values()], merged };
}

const addMonths = (months: string[], i: number) => months[Math.max(0, Math.min(months.length - 1, i))];

export function buildPlan(input: {
  actions: GAction[]; ranked: Ranked[]; months: string[]; capacity: Capacity;
  /** keyword (lower-case) → search intent, from the keyword portfolio */
  intents?: Map<string, string>;
}) {
  const { months, capacity } = input;
  const n = months.length;
  const { kept, merged } = dedupe(input.actions);
  const rank = new Map(input.ranked.map((r) => [`${r.agent}|${r.action_id}`, r]));

  type W = GAction & { eff: number; effBasis: string; score: number | null; imp: GAction["impact"]; phase: PlanItem["phase"]; phaseN: number };
  const work: W[] = kept.map((a) => {
    const r = rank.get(`${a.agent}|${a.id}`);
    const eff = a.effort_hours ?? r?.effort_hours ?? EFFORT_DEFAULT[a.workstream];
    const effBasis = a.effort_hours != null ? "from the agent" : "assumed (workstream default — the agent gave no effort)";
    const score = r?.score ?? null;
    const creates = /\b(create|new page|write|publish|launch|build (a|the) (page|hub|guide))\b/i.test(a.title);
    let phase: PlanItem["phase"] = "build";
    if (a.priority === 1 && (a.workstream === "technical" || a.workstream === "tracking" || a.workstream === "architecture")) phase = "unblock";
    else if (eff <= 3 && (a.priority <= 2 || (score ?? 0) >= 60)) phase = "quick win";
    else if (a.workstream === "authority" || a.workstream === "ai" || a.workstream === "local" || (a.workstream === "content" && (creates || eff >= 8))) phase = "long lead";
    return { ...a, eff, effBasis, score, imp: a.impact?.value != null ? a.impact : r?.impact ?? a.impact, phase, phaseN: { unblock: 0, "quick win": 1, "long lead": 2, build: 3 }[phase] };
  });
  work.sort((a, b) => a.phaseN - b.phaseN || a.priority - b.priority || (b.score ?? -1) - (a.score ?? -1) || a.eff - b.eff || a.title.localeCompare(b.title));

  // Dependencies (rules): a page-level change waits for the blocking fix on the same page; a link target must exist first.
  const unblockers = work.filter((w) => w.phase === "unblock");
  const siteWide = unblockers.find((w) => !w.page);
  const depOf = (w: W): W | undefined => {
    if (w.phase === "unblock") return undefined;
    const p = normPage(w.page);
    const samePage = p ? unblockers.find((u) => normPage(u.page) === p) : undefined;
    if (samePage) return samePage;
    if (w.workstream === "authority" && w.cluster) return work.find((x) => x !== w && x.workstream === "content" && x.cluster === w.cluster);
    if (w.workstream === "content" && w.cluster) {
      const arch = work.find((x) => x.workstream === "architecture" && x.cluster === w.cluster && x.priority <= 2);
      if (arch) return arch;
    }
    return w.workstream === "content" || w.workstream === "architecture" ? siteWide : undefined;
  };

  const devCap = capacity.dev_hours_per_month, contentCap = capacity.content_per_month;
  const devLeft = months.map(() => (devCap == null ? Infinity : Math.max(0, devCap)));
  const contentLeft = months.map(() => (contentCap == null ? Infinity : Math.max(0, Math.floor(contentCap))));
  // Owners the brief gives no capacity for are spread evenly instead of piled into month one.
  const softTotal: Record<string, number> = {};
  for (const w of work) if (w.owner !== "developer" && w.owner !== "writer") softTotal[w.owner] = (softTotal[w.owner] ?? 0) + w.eff;
  const softLeft: Record<string, number[]> = Object.fromEntries(Object.entries(softTotal).map(([o, t]) => [o, months.map(() => Math.ceil((t / Math.max(1, n)) * 1.25))]));

  const placed = new Map<W, { s: number; e: number; fits: boolean; why?: string }>();
  for (const w of work) {
    const dep = depOf(w);
    const depAt = dep ? placed.get(dep) : undefined;
    const earliest = Math.min(Math.max(0, n - 1), depAt ? depAt.s : 0);
    let s = earliest, e = earliest, fits = true, why: string | undefined;
    if (n === 0) {
      placed.set(w, { s: 0, e: 0, fits: true });
      continue;
    }
    if (w.owner === "developer") {
      let best: [number, number] | null = null;
      for (let end = earliest; end < n && !best; end++)
        for (let k = 1; k <= end - earliest + 1 && !best; k++) {
          const st = end - k + 1, per = w.eff / k;
          let ok = true;
          for (let m = st; m <= end; m++) if (devLeft[m] + 1e-9 < per) { ok = false; break; }
          if (ok) best = [st, end];
        }
      if (best) {
        [s, e] = best;
        for (let m = s; m <= e; m++) devLeft[m] -= w.eff / (e - s + 1);
      } else {
        fits = false;
        e = Math.min(n - 1, earliest + Math.max(0, Math.ceil(w.eff / Math.max(1, devCap ?? w.eff)) - 1));
        why = `needs ${w.eff} developer hours; the ${devCap ?? 0} h a month in the brief are already committed to higher-ranked work for the rest of the period`;
      }
    } else if (w.owner === "writer") {
      let m = earliest;
      while (m < n && contentLeft[m] < 1) m++;
      if (m < n) {
        s = e = m;
        contentLeft[m] -= 1;
      } else {
        fits = false;
        why = `the ${contentCap ?? 0} content piece(s) a month in the brief are already committed to higher-ranked work for the rest of the period`;
      }
    } else {
      const left = softLeft[w.owner];
      let m = -1;
      for (let i = earliest; i < n; i++) if (left[i] >= w.eff) { m = i; break; }
      if (m < 0) { m = earliest; for (let i = earliest; i < n; i++) if (left[i] > left[m]) m = i; }
      s = e = m;
      left[m] -= w.eff;
    }
    // Long-lead work runs on: link earning to the end of the period, AI and location work over two months.
    if (fits && w.phase === "long lead" && w.owner !== "developer") e = w.workstream === "authority" ? n - 1 : Math.min(n - 1, s + (w.workstream === "content" ? 0 : 1));
    placed.set(w, { s, e, fits, why });
  }

  const stageOf = (w: W) => {
    if (w.journey_stage) return w.journey_stage;
    if (w.workstream === "local") return "local action";
    for (const k of w.keywords ?? []) {
      const st = INTENT_STAGE[input.intents?.get(k.toLowerCase()) ?? ""];
      if (st) return st;
    }
    return WS_STAGE[w.workstream];
  };
  const target = (w: W) => {
    const i = w.imp;
    if (!i || i.value == null) return "not quantified by the source agent";
    const f = (v: number) => (Math.abs(v) >= 100 ? Math.round(v).toLocaleString("en-IN") : String(Math.round(v * 100) / 100));
    return `${i.value >= 0 ? "+" : ""}${f(i.value)} ${i.metric}${i.low != null && i.high != null ? ` (range ${f(i.low)}–${f(i.high)})` : ""} — ${i.basis}`;
  };

  const items: PlanItem[] = work.map((w, idx) => {
    const p = placed.get(w)!;
    const dep = depOf(w);
    return {
      sort: idx + 1, workstream: w.workstream, agent: w.agent, action_id: w.id, title: w.title, detail: w.detail, how_to: w.how_to, cluster: w.cluster ?? "", keywords: w.keywords ?? [], page: w.page ?? "", owner: w.owner,
      effort_hours: Math.round(w.eff * 100) / 100, effort_basis: w.effBasis, impact: w.imp, priority: w.priority, start_month: n ? addMonths(months, p.s) : "", end_month: n ? addMonths(months, p.e) : "",
      depends_on: dep ? `${dep.agent} ${dep.id}` : "", journey_stage: stageOf(w), kpi: w.imp?.metric || WS_KPI[w.workstream], kpi_target: target(w), fits_capacity: p.fits, evidence: w.evidence, phase: w.phase, score: w.score, why_not_fit: p.why,
    };
  });
  return { items, merged, ...rollup(items, months, capacity) };
}

/** Hours an item puts into one month: its effort spread evenly over start..end. */
export function hoursIn(i: { effort_hours: number | null; start_month: string | null; end_month: string | null }, month: string, months: string[]): number {
  const s = months.indexOf(i.start_month ?? ""), e = months.indexOf(i.end_month ?? "");
  const m = months.indexOf(month);
  if (s < 0 || m < s || m > Math.max(s, e)) return 0;
  return (i.effort_hours ?? 0) / (Math.max(s, e) - s + 1);
}

type RollItem = Pick<PlanItem, "workstream" | "owner" | "effort_hours" | "start_month" | "end_month" | "fits_capacity">;
export function rollup(items: RollItem[], months: string[], capacity: Capacity) {
  const r2 = (v: number) => Math.round(v * 100) / 100;
  const fit = items.filter((i) => i.fits_capacity), extra = items.filter((i) => !i.fits_capacity);
  const monthRows = months.map((month) => {
    const active = fit.filter((i) => hoursIn(i, month, months) > 0 || i.start_month === month);
    return {
      month, items: fit.filter((i) => i.start_month === month).length, active_items: active.length,
      effort_hours: r2(fit.reduce((s, i) => s + hoursIn(i, month, months), 0)),
      capacity_hours: capacity.dev_hours_per_month,
      dev_hours: r2(fit.filter((i) => i.owner === "developer").reduce((s, i) => s + hoursIn(i, month, months), 0)),
      content_items: fit.filter((i) => i.owner === "writer" && i.start_month === month).length, content_capacity: capacity.content_per_month,
      by_owner: Object.fromEntries(["developer", "writer", "seo", "pr", "designer"].map((o) => [o, r2(fit.filter((i) => i.owner === o).reduce((s, i) => s + hoursIn(i, month, months), 0))])),
    };
  });
  const workstreams = WORKSTREAMS.map((ws) => {
    const xs = fit.filter((i) => i.workstream === ws);
    return { workstream: ws, label: WS_LABEL[ws], items: xs.length, effort_hours: r2(xs.reduce((s, i) => s + (i.effort_hours ?? 0), 0)), kpi: WS_KPI[ws], extra_items: extra.filter((i) => i.workstream === ws).length };
  }).filter((w) => w.items || w.extra_items);
  const n = Math.max(1, months.length);
  const devAll = items.filter((i) => i.owner === "developer").reduce((s, i) => s + (i.effort_hours ?? 0), 0);
  const pieces = items.filter((i) => i.owner === "writer").length;
  const cap = {
    content_per_month: capacity.content_per_month, dev_hours_per_month: capacity.dev_hours_per_month, fits: extra.length === 0, fit_plan_items: fit.length, objective_plan_items: items.length,
    extra_items: extra.length, extra_dev_hours: r2(extra.filter((i) => i.owner === "developer").reduce((s, i) => s + (i.effort_hours ?? 0), 0)), extra_content_items: extra.filter((i) => i.owner === "writer").length,
    /** Capacity that would let every item start inside the period (total ÷ months, rounded up). */
    would_need: { dev_hours_per_month: Math.ceil(devAll / n), content_per_month: Math.ceil(pieces / n) },
    not_given: [capacity.dev_hours_per_month == null ? "developer hours per month" : "", capacity.content_per_month == null ? "content pieces per month" : ""].filter(Boolean),
  };
  return { months: monthRows, workstreams, capacity: cap };
}
