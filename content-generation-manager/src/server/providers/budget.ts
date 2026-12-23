import "server-only";
import { AsyncLocalStorage } from "node:async_hooks";
import { tx } from "../db";

/**
 * The DataForSEO spend limit. One builder run may spend at most the campaign's budget (default $2), and each
 * agent at most its share of it, so an early agent can never use up the money a later one needs.
 *
 *   before a call  → the call's cost is estimated (an upper bound from the endpoint and the rows asked for) and
 *                    RESERVED; if the reservation would pass the agent's share or the run's budget the call is
 *                    refused (ProviderUnavailable reason "budget") and nothing is spent;
 *   after the call → the reservation is replaced by what DataForSEO reported charging.
 *
 * Cached answers cost nothing and are never counted. Work outside a builder run (the daily position check of a
 * live campaign) draws on a separate allowance of the same size per brand per day.
 * The limit can be passed only by the amount one call's real price exceeds its estimate.
 */
export type RunScope = { tenantId: string; campaignId: string | null; runId: string; agent: string };
export const runScope = new AsyncLocalStorage<RunScope>();

export const DEFAULT_RUN_BUDGET = Math.max(0.1, Number(process.env.CGM_DFS_RUN_BUDGET ?? 2) || 2);
export const MIN_BUDGET = 0.5, MAX_BUDGET = 25;
export const clampBudget = (v: unknown) => Math.min(MAX_BUDGET, Math.max(MIN_BUDGET, Number(v) || DEFAULT_RUN_BUDGET));

/** Share of a run's budget each DataForSEO-using agent may spend. Sums to 1. */
// Results pages (keywords: the neutral rank check; serp: the portfolio) are what turn a Search Console average into a
// confirmed rank, so they hold the largest combined share. A full first run for a 250-keyword portfolio needs about
// $1.6 of results pages alone — a $5 run covers it; $8–10 also leaves room for 20 AI answers per engine.
export const AGENT_SHARE: Record<string, number> = { competitors: 0.2, keywords: 0.2, serp: 0.24, ai: 0.16, backlinks: 0.08, local: 0.06, brand: 0.04, eeat: 0.02 };

type Ledger = { budget: number; spent: number; byAgent: Map<string, number>; share: Record<string, number>; calls: number; refused: number };
const g = globalThis as unknown as { __cgmSpend?: Map<string, Ledger> };
const ledgers = (g.__cgmSpend ??= new Map<string, Ledger>());

/** Open the ledger for a builder run. `agents` are the agents that will run in it. */
export function openRun(runId: string, budget: number, agents: string[]) {
  const mine = agents.filter((a) => AGENT_SHARE[a] != null);
  const total = mine.reduce((s, a) => s + AGENT_SHARE[a], 0);
  // A full run with some agents out of scope hands their share to the others; a partial re-run keeps the normal shares.
  const scale = agents.length >= 15 && total > 0 ? 1 / total : 1;
  ledgers.set(runId, { budget: clampBudget(budget), spent: 0, byAgent: new Map(), share: Object.fromEntries(mine.map((a) => [a, AGENT_SHARE[a] * scale])), calls: 0, refused: 0 });
  if (ledgers.size > 200) for (const k of [...ledgers.keys()].slice(0, ledgers.size - 200)) ledgers.delete(k);
}

function ledgerFor(scope: RunScope | undefined, tenantId: string): { l: Ledger; runId: string; agent: string; campaignId: string | null } {
  if (scope && ledgers.has(scope.runId)) return { l: ledgers.get(scope.runId)!, runId: scope.runId, agent: scope.agent, campaignId: scope.campaignId };
  const runId = `day:${new Date().toISOString().slice(0, 10)}:${tenantId}`;
  if (!ledgers.has(runId)) ledgers.set(runId, { budget: DEFAULT_RUN_BUDGET, spent: 0, byAgent: new Map(), share: {}, calls: 0, refused: 0 });
  return { l: ledgers.get(runId)!, runId, agent: scope?.agent ?? "scheduled", campaignId: scope?.campaignId ?? null };
}

/** Upper-bound price of one DataForSEO task, from its endpoint and how much it asks for (assumed list prices). */
export function estimateDfs(path: string, payload: Record<string, unknown>): number {
  const n = (v: unknown, d: number) => (typeof v === "number" && v > 0 ? v : d);
  const kws = Array.isArray(payload.keywords) ? payload.keywords.length : 0;
  if (path.includes("/ai_optimization/")) return path.includes("llm_responses") ? 0.03 : 0.11;
  if (path.includes("/dataforseo_labs/")) return 0.01 + 0.0001 * (path.includes("keyword_overview") || path.includes("bulk_") ? Math.max(kws, 1) : n(payload.limit, 100));
  if (path.includes("/backlinks/")) return 0.02 + 0.00003 * n(payload.limit, 100);
  if (path.includes("/serp/")) return 0.002 * Math.max(1, Math.ceil(n(payload.depth, 10) / 10));
  if (path.includes("/keywords_data/")) return 0.075;
  if (path.includes("/on_page/")) return 0.01;
  return 0.02;
}

export type BudgetRefusal = { agentSpent: number; agentCap: number | null; runSpent: number; budget: number };
export type Reservation = { runId: string; agent: string; campaignId: string | null; est: number };

/** Reserve the estimated cost, or say why not. Synchronous on purpose: two agents can never both take the last cent. */
export function reserve(tenantId: string, est: number): Reservation | BudgetRefusal {
  const { l, runId, agent, campaignId } = ledgerFor(runScope.getStore(), tenantId);
  const cap = l.share[agent] != null ? l.share[agent] * l.budget : Object.keys(l.share).length ? 0.02 * l.budget : null;
  const mine = l.byAgent.get(agent) ?? 0;
  if (l.spent + est > l.budget + 1e-9 || (cap != null && mine + est > cap + 1e-9)) {
    l.refused++;
    return { agentSpent: mine, agentCap: cap, runSpent: l.spent, budget: l.budget };
  }
  l.spent += est;
  l.byAgent.set(agent, mine + est);
  l.calls++;
  return { runId, agent, campaignId, est };
}

/** Replace a reservation with the real charge (or release it when the call failed) and record it. */
export function settle(tenantId: string, r: Reservation, endpoint: string, actual: number | null, failed = false) {
  const l = ledgers.get(r.runId);
  const real = failed ? 0 : actual ?? r.est;
  if (l) {
    l.spent += real - r.est;
    l.byAgent.set(r.agent, (l.byAgent.get(r.agent) ?? 0) + real - r.est);
  }
  if (failed) return;
  void tx([tenantId], (q) => q.q(`insert into provider_spend (tenant_id, campaign_id, run_id, agent, provider, endpoint, est_usd, cost_usd) values ($1,$2,$3,$4,'dataforseo',$5,$6,$7)`,
    [tenantId, r.campaignId, r.runId, r.agent, endpoint, r.est, actual])).catch(() => {});
}

/** What is left for the agent that is running now (null outside a run or for an agent with no share). */
export function allowance(): { left: number; cap: number; budget: number } | null {
  const s = runScope.getStore();
  const l = s ? ledgers.get(s.runId) : undefined;
  if (!s || !l || l.share[s.agent] == null) return null;
  const cap = l.share[s.agent] * l.budget;
  return { left: Math.max(0, Math.min(cap - (l.byAgent.get(s.agent) ?? 0), l.budget - l.spent)), cap, budget: l.budget };
}

export const runLedger = (runId: string) => {
  const l = ledgers.get(runId);
  return l ? { budget: l.budget, spent: l.spent, calls: l.calls, refused: l.refused, by_agent: [...l.byAgent.entries()].map(([agent, usd]) => ({ agent, usd, cap: l.share[agent] != null ? l.share[agent] * l.budget : null })) } : null;
};

/** The last run's spend for a campaign, from the stored ledger. */
export async function lastRunSpend(tenantId: string, campaignId: string) {
  return tx([tenantId], async (q) => {
    const last = await q.one<{ run_id: string }>(`select run_id from provider_spend where campaign_id = $1 and run_id not like 'day:%' order by at desc limit 1`, [campaignId]);
    if (!last) return null;
    const rows = await q.q<{ agent: string; calls: number; usd: number }>(`select agent, count(*)::int calls, coalesce(sum(coalesce(cost_usd, est_usd)),0)::float8 usd from provider_spend where campaign_id = $1 and run_id = $2 group by 1 order by 3 desc`, [campaignId, last.run_id]);
    const at = await q.one<{ at: string }>(`select max(at) at from provider_spend where campaign_id = $1 and run_id = $2`, [campaignId, last.run_id]);
    return { run_id: last.run_id, at: at?.at ?? null, total_usd: rows.reduce((s, r) => s + r.usd, 0), by_agent: rows };
  });
}
