import "server-only";
import { tx, type Q } from "./db";
import { bad, notFound, unprocessable } from "./http";
import type { Campaign } from "./campaigns";

/**
 * Budget edits on the media plan. One rule: a line's budget is the only thing a user types; everything
 * that follows from it is recomputed here, in code, from the same benchmarks the architect used —
 *   share            = budget ÷ plan total
 *   monthly phasing  = the line's existing month pattern, rescaled to the new budget (sums exactly)
 *   impressions      = budget ÷ CPM × 1000      clicks = budget ÷ CPC      leads = budget ÷ CPL
 *   plan totals, by funnel stage, by platform, blended CPL, projection vs the objective target
 * and the architect's stored output is updated to match, so the builder view and the .xlsx agree.
 */

export type EditMode = "free" | "keep_total";
type Item = {
  id: string; sort: number; platform: string; funnel_stage: string; budget: number; base_budget: number | null; monthly: { month: string; amount: number }[];
  cpm: number | null; cpc: number | null; cpl: number | null; est_leads: number | null;
};
const STAGES = ["Awareness", "Consideration", "Conversion", "Retention"];

/** Split `total` across weights in steps of `step`, handing the remainder to the largest so it sums EXACTLY. */
export function roundSplit(total: number, weights: number[], step = 100): number[] {
  const sum = weights.reduce((s, w) => s + Math.max(0, w), 0);
  if (!sum || total <= 0) return weights.map(() => 0);
  const raw = weights.map((w) => (Math.max(0, w) / sum) * total);
  const out = raw.map((v) => Math.floor(v / step) * step);
  let left = Math.round(total - out.reduce((s, v) => s + v, 0));
  const order = raw.map((v, i) => [v - out[i], i] as const).filter(([, i]) => weights[i] > 0).sort((a, b) => b[0] - a[0]);
  for (let k = 0; left > 0 && order.length; k = (k + 1) % order.length) {
    const add = Math.min(step, left);
    out[order[k][1]] += add;
    left -= add;
  }
  return out;
}

function phase(budget: number, current: { month: string; amount: number }[], campaignMonths: { month: string; amount: number }[]) {
  const months = current.length ? current : campaignMonths.map((m) => ({ month: m.month, amount: 0 }));
  if (!months.length) return [];
  let w = months.map((m) => m.amount);
  if (!w.some((x) => x > 0)) w = months.map((m) => campaignMonths.find((c) => c.month === m.month)?.amount ?? 0);
  if (!w.some((x) => x > 0)) w = months.map(() => 1);
  const split = roundSplit(budget, w, budget % 100 === 0 ? 100 : 1);
  return months.map((m, i) => ({ month: m.month, amount: split[i] }));
}

/** Everything derived from the line budgets. Used by the plan API after every read and every edit. */
export function summarise(items: { platform: string; funnel_stage: string; budget: number; est_impressions: number | null; est_clicks: number | null; est_leads: number | null }[], target: { value: number | null; name: string | null }, briefTotal: number, conversionPct: number | null = null) {
  const sum = (f: (i: (typeof items)[number]) => number | null) => items.reduce((s, i) => s + (f(i) ?? 0), 0);
  const total = sum((i) => i.budget);
  const leads = sum((i) => i.est_leads) || null;
  const leadSpend = sum((i) => (i.est_leads ? i.budget : 0));
  const platforms = [...new Set(items.map((i) => i.platform))];
  // Overall plan CPL = every rupee in the plan ÷ projected leads. CPA needs the user's lead → sale conversion.
  const conv = conversionPct != null && conversionPct > 0 ? conversionPct : null;
  const sales = leads && conv ? (leads * conv) / 100 : null;
  return {
    totals: {
      budget: total, lines: items.length, est_impressions: sum((i) => i.est_impressions) || null, est_clicks: sum((i) => i.est_clicks) || null, est_leads: leads,
      blended_cpl_on_lead_lines: leads ? leadSpend / leads : null, blended_cpl_all_spend: leads ? total / leads : null,
      target: target.value, target_name: target.name, vs_target: leads && target.value ? leads / target.value : null,
      lines_without_estimate: items.filter((i) => i.est_impressions == null && i.est_clicks == null).length,
      brief_budget: briefTotal || null, vs_brief: briefTotal ? total - briefTotal : null,
      plan_cpl: leads ? total / leads : null, sales_conversion_pct: conv, est_sales: sales, plan_cpa: sales ? total / sales : null,
    },
    by_stage: STAGES.map((s) => ({ stage: s, budget: sum((i) => (i.funnel_stage === s ? i.budget : 0)), lines: items.filter((i) => i.funnel_stage === s).length })).filter((x) => x.lines),
    by_platform: platforms.map((p) => ({ platform: p, budget: sum((i) => (i.platform === p ? i.budget : 0)), lines: items.filter((i) => i.platform === p).length, est_leads: sum((i) => (i.platform === p ? i.est_leads : 0)) || null })).sort((a, b) => b.budget - a.budget),
  };
}

const load = (q: Q, campaignId: string) =>
  q.q<Item>(`select id, sort, platform, funnel_stage, budget, base_budget, monthly, cpm, cpc, cpl, est_leads from plan_items where campaign_id = $1 order by sort`, [campaignId]);

/** Write new budgets for some lines, then recompute every derivative for the whole plan. */
async function apply(q: Q, c: Campaign, items: Item[], next: Map<string, number>, markEdited: boolean) {
  const total = items.reduce((s, i) => s + (next.get(i.id) ?? i.budget), 0);
  for (const i of items) {
    const b = next.get(i.id) ?? i.budget;
    const changed = b !== i.budget;
    const monthly = changed || !i.monthly?.length ? phase(b, i.monthly ?? [], c.budget?.monthly ?? []) : i.monthly;
    // A line keeps its lead estimate only if it had one (awareness lines are not judged on leads).
    const hadLeads = i.est_leads != null && i.cpl != null;
    await q.q(
      `update plan_items set budget = $2, share = $3, monthly = $4, est_impressions = $5, est_clicks = $6, est_leads = $7,
              base_budget = case when $8 then coalesce(base_budget, $9) else base_budget end, edited_at = case when $8 then now() else edited_at end
        where id = $1`,
      [i.id, b, total ? b / total : 0, JSON.stringify(monthly), i.cpm ? Math.round((b / i.cpm) * 1000) : null, i.cpc ? Math.round(b / i.cpc) : null, hadLeads ? Math.round(b / i.cpl!) : null,
        changed && markEdited, i.budget],
    );
  }
  // A line put back to the architect's figure is no longer "edited".
  await q.q(`update plan_items set base_budget = null, edited_at = null where campaign_id = $1 and base_budget is not null and base_budget = budget`, [c.id]);
  await syncArchitectOutput(q, c);
}

/** Keep the architect's stored output (builder view, .xlsx roll-ups) in step with the edited plan. */
async function syncArchitectOutput(q: Q, c: Campaign) {
  const run = await q.one<{ output: Record<string, unknown> | null }>(`select output from agent_runs where campaign_id = $1 and agent = 'architect'`, [c.id]);
  if (!run?.output) return;
  const rows = await q.q<{ sort: number; campaign_name: string; platform: string; funnel_stage: string; budget: number; share: number; monthly: unknown; est_impressions: number | null; est_clicks: number | null; est_leads: number | null }>(
    `select sort, campaign_name, platform, funnel_stage, budget, share, monthly, est_impressions, est_clicks, est_leads from plan_items where campaign_id = $1 order by sort`, [c.id]);
  const o = run.output;
  const t = (o.totals ?? {}) as { target?: number | null; target_name?: string | null };
  const lines = Array.isArray(o.line_items) ? (o.line_items as Record<string, unknown>[]) : [];
  const s = summarise(rows, { value: t.target ?? null, name: t.target_name ?? null }, c.budget?.total ?? 0, c.sales_conversion_pct);
  const edited = (await q.one<{ n: number }>(`select count(*)::int n from plan_items where campaign_id = $1 and base_budget is not null`, [c.id]))!.n;
  const next = {
    ...o, ...s,
    line_items: lines.map((l, i) => (rows[i] && rows[i].campaign_name === l.campaign_name ? { ...l, budget: rows[i].budget, share: rows[i].share, monthly: rows[i].monthly, est_impressions: rows[i].est_impressions, est_clicks: rows[i].est_clicks, est_leads: rows[i].est_leads } : l)),
    budgets_edited_by_user: edited > 0,
  };
  await q.q(`update agent_runs set output = $2 where campaign_id = $1 and agent = 'architect'`, [c.id, JSON.stringify(next)]);
}

/** Re-derive the architect's stored roll-ups (after the sales conversion % changes, say). */
export const resyncPlan = (tenantId: string, c: Campaign) => tx([tenantId], (q) => syncArchitectOutput(q, c));

/** Change one line's budget. "keep_total" rebalances the other lines so the plan still sums to its current total. */
export async function setLineBudget(tenantId: string, c: Campaign, itemId: string, budget: number, mode: EditMode) {
  if (!isFinite(budget) || budget < 0) throw bad("Enter a budget of zero or more");
  const b = Math.round(budget);
  return tx([tenantId], async (q) => {
    const items = await load(q, c.id);
    const line = items.find((i) => i.id === itemId);
    if (!line) throw notFound("Plan line");
    const next = new Map<string, number>([[itemId, b]]);
    if (mode === "keep_total") {
      const total = items.reduce((s, i) => s + i.budget, 0);
      const others = items.filter((i) => i.id !== itemId);
      const pool = total - b;
      if (pool < 0) throw unprocessable(`That is more than the whole plan`, `The plan totals ${Math.round(total).toLocaleString("en-IN")}. Lower the figure, or switch off "Keep the plan total fixed" to let the total grow.`);
      if (!others.length) throw unprocessable("There is no other line to rebalance against", `Switch off "Keep the plan total fixed" to change this line on its own.`);
      const w = others.map((i) => i.budget);
      const split = roundSplit(pool, w.some((x) => x > 0) ? w : others.map(() => 1), pool % 100 === 0 ? 100 : 1);
      others.forEach((i, k) => next.set(i.id, split[k]));
    }
    await apply(q, c, items, next, true);
    return { ok: true };
  });
}

/** What the plan is measured against: the brief's budget, or the architect's own total when the brief has none. */
export function planReference(items: { budget: number; base_budget: number | null }[], briefTotal: number) {
  return briefTotal > 0 ? briefTotal : items.reduce((s, i) => s + (i.base_budget ?? i.budget), 0);
}

/**
 * Move money the way the user says: from one line to another, off a line into the unallocated holder
 * (from = line, to = null), or out of the holder onto a line (from = null). Nothing else moves — where
 * freed money goes is the user's decision, never an automatic spread.
 */
export async function moveBudget(tenantId: string, c: Campaign, fromId: string | null, toId: string | null, amount: number) {
  if (!isFinite(amount) || amount <= 0) throw bad("Enter an amount above zero to move");
  if (fromId === toId) throw bad("Choose two different places to move between");
  const amt = Math.round(amount);
  const inr = (n: number) => Math.round(n).toLocaleString("en-IN");
  return tx([tenantId], async (q) => {
    const items = await load(q, c.id);
    const from = fromId ? items.find((i) => i.id === fromId) : null;
    const to = toId ? items.find((i) => i.id === toId) : null;
    if ((fromId && !from) || (toId && !to)) throw notFound("Plan line");
    const next = new Map<string, number>();
    if (from) {
      if (amt > Math.round(from.budget)) throw unprocessable("That line does not have that much", `It holds ${inr(from.budget)}. Move ${inr(from.budget)} or less.`);
      next.set(from.id, Math.round(from.budget) - amt);
    } else {
      const held = planReference(items, c.budget?.total ?? 0) - items.reduce((s, i) => s + i.budget, 0);
      if (amt > Math.round(held)) throw unprocessable("There is not that much unallocated", held >= 1 ? `${inr(held)} is waiting to be placed.` : "Nothing is unallocated. Take money off a line first, or move it from another line.");
    }
    if (to) next.set(to.id, Math.round(to.budget) + amt);
    await apply(q, c, items, next, true);
    return { ok: true, moved: amt };
  });
}

/** Put one line, or every line, back to the architect's budget. */
export async function resetBudgets(tenantId: string, c: Campaign, itemId?: string) {
  return tx([tenantId], async (q) => {
    const items = await load(q, c.id);
    const next = new Map<string, number>();
    for (const i of items) if (i.base_budget != null && (!itemId || i.id === itemId)) next.set(i.id, i.base_budget);
    if (itemId && !items.some((i) => i.id === itemId)) throw notFound("Plan line");
    await apply(q, c, items, next, false);
    return { ok: true, reset: next.size };
  });
}
