import "server-only";
import { AsyncLocalStorage } from "node:async_hooks";
import { tx } from "../db";
import { COST_CAP_USD } from "@/lib/audit";

/**
 * The cost governor's ledger. One data refresh may spend at most its cap (never above $2.50) across EVERY paid service:
 * Apify, DataForSEO and model tokens.
 *
 *   before a paid call → its cost is estimated (an upper bound) and RESERVED; a reservation that would pass the cap
 *                        (or the plan's allowance for that line) is refused and nothing is spent;
 *   after the call     → the reservation is replaced by what the service reported charging.
 *
 * Model calls are priced after the fact (`charge`), and refused beforehand when nothing is left (`room`).
 * Cached answers cost nothing and are never counted. Work outside a run draws on a separate daily allowance per brand.
 * When live spend reaches the cap the run is flagged partial (`capReached`) and the remaining paid steps are skipped.
 */
export type SpendProvider = "apify" | "dataforseo" | "anthropic" | "openrouter" | "pagespeed" | "other";
export type RunScope = { tenantId: string; campaignId: string | null; runId: string; agent: string };
export const runScope = new AsyncLocalStorage<RunScope>();

export const DEFAULT_RUN_BUDGET = COST_CAP_USD;
export const MIN_BUDGET = 0.25, MAX_BUDGET = COST_CAP_USD;
export const clampBudget = (v: unknown) => Math.min(MAX_BUDGET, Math.max(MIN_BUDGET, Number(v) || DEFAULT_RUN_BUDGET));

type Ledger = { budget: number; spent: number; byAgent: Map<string, number>; byProvider: Map<string, number>; byLine: Map<string, number>; lineCaps: Record<string, number>; calls: number; refused: number; capReached: boolean };
const g = globalThis as unknown as { __bmmSpend?: Map<string, Ledger> };
const ledgers = (g.__bmmSpend ??= new Map<string, Ledger>());
const fresh = (budget: number, lineCaps: Record<string, number> = {}): Ledger => ({ budget, spent: 0, byAgent: new Map(), byProvider: new Map(), byLine: new Map(), lineCaps, calls: 0, refused: 0, capReached: false });

/**
 * Open the ledger for a run. `lineCaps` are the plan's allowances per line key (e.g. "apify:meta_ads": 0.30) — a line
 * may not pass its own allowance by more than 25% even when the run still has room.
 */
export function openRun(runId: string, budget: number, lineCaps: Record<string, number> | string[] = {}) {
  ledgers.set(runId, fresh(clampBudget(budget), Array.isArray(lineCaps) ? {} : lineCaps));
  if (ledgers.size > 200) for (const k of [...ledgers.keys()].slice(0, ledgers.size - 200)) ledgers.delete(k);
}

function ledgerFor(scope: RunScope | undefined, tenantId: string): { l: Ledger; runId: string; agent: string; campaignId: string | null } {
  if (scope && ledgers.has(scope.runId)) return { l: ledgers.get(scope.runId)!, runId: scope.runId, agent: scope.agent, campaignId: scope.campaignId };
  const runId = `day:${new Date().toISOString().slice(0, 10)}:${tenantId}`;
  if (!ledgers.has(runId)) ledgers.set(runId, fresh(DEFAULT_RUN_BUDGET));
  return { l: ledgers.get(runId)!, runId, agent: scope?.agent ?? "scheduled", campaignId: scope?.campaignId ?? null };
}

/** Upper-bound price of one DataForSEO task (Labs list price: $0.012 per task + $0.00012 per item; other endpoints assumed list prices). */
export function estimateDfs(path: string, payload: Record<string, unknown>): number {
  const n = (v: unknown, d: number) => (typeof v === "number" && v > 0 ? v : d);
  const kws = Array.isArray(payload.keywords) ? payload.keywords.length : 0;
  if (path.includes("/dataforseo_labs/")) return 0.012 + 0.00012 * (path.includes("keyword_overview") || path.includes("bulk_") ? Math.max(kws, 1) : n(payload.limit, 100));
  if (path.includes("/serp/")) return 0.002 * Math.max(1, Math.ceil(n(payload.depth, 10) / 10));
  if (path.includes("/keywords_data/")) return 0.075;
  if (path.includes("/backlinks/")) return 0.02 + 0.00003 * n(payload.limit, 100);
  if (path.includes("/on_page/")) return 0.01;
  return 0.02;
}

export type BudgetRefusal = { agentSpent: number; agentCap: number | null; runSpent: number; budget: number; line?: string };
export type Reservation = { runId: string; agent: string; campaignId: string | null; est: number; provider: SpendProvider; line: string };
const add = (m: Map<string, number>, k: string, v: number) => m.set(k, (m.get(k) ?? 0) + v);

/** Reserve the estimated cost, or say why not. Synchronous on purpose: two stages can never both take the last cent. */
export function reserve(tenantId: string, est: number, provider: SpendProvider = "dataforseo", line?: string): Reservation | BudgetRefusal {
  const { l, runId, agent, campaignId } = ledgerFor(runScope.getStore(), tenantId);
  const key = line ?? provider;
  const lineCap = l.lineCaps[key] != null ? l.lineCaps[key] * 1.25 : null;
  const lineSpent = l.byLine.get(key) ?? 0;
  if (l.spent + est > l.budget + 1e-9 || (lineCap != null && lineSpent + est > lineCap + 1e-9)) {
    l.refused++;
    if (l.spent + est > l.budget + 1e-9) l.capReached = true;
    return { agentSpent: lineSpent, agentCap: lineCap, runSpent: l.spent, budget: l.budget, line: key };
  }
  l.spent += est;
  add(l.byAgent, agent, est); add(l.byProvider, provider, est); add(l.byLine, key, est);
  l.calls++;
  return { runId, agent, campaignId, est, provider, line: key };
}

/** Replace a reservation with the real charge (or release it when the call failed) and record it. */
export function settle(tenantId: string, r: Reservation, endpoint: string, actual: number | null, failed = false) {
  const l = ledgers.get(r.runId);
  const real = failed ? 0 : actual ?? r.est;
  if (l) {
    const d = real - r.est;
    l.spent += d;
    add(l.byAgent, r.agent, d); add(l.byProvider, r.provider ?? "dataforseo", d); add(l.byLine, r.line ?? r.provider ?? "dataforseo", d);
    if (l.spent >= l.budget - 1e-9) l.capReached = true;
  }
  if (failed) return;
  void tx([tenantId], (q) => q.q(`insert into provider_spend (tenant_id, campaign_id, run_id, agent, provider, endpoint, est_usd, cost_usd) values ($1,$2,$3,$4,$5,$6,$7,$8)`,
    [tenantId, r.campaignId, r.runId, r.agent, r.provider ?? "dataforseo", endpoint.slice(0, 300), r.est, actual])).catch(() => {});
}

/** Record a cost that is only known after the call (model tokens). */
export function charge(tenantId: string, provider: SpendProvider, endpoint: string, usd: number | null, line?: string) {
  if (usd == null || !(usd > 0)) return;
  const { l, runId, agent, campaignId } = ledgerFor(runScope.getStore(), tenantId);
  l.spent += usd; l.calls++;
  add(l.byAgent, agent, usd); add(l.byProvider, provider, usd); add(l.byLine, line ?? provider, usd);
  if (l.spent >= l.budget - 1e-9) l.capReached = true;
  void tx([tenantId], (q) => q.q(`insert into provider_spend (tenant_id, campaign_id, run_id, agent, provider, endpoint, est_usd, cost_usd) values ($1,$2,$3,$4,$5,$6,$7,$7)`,
    [tenantId, campaignId, runId, agent, provider, endpoint.slice(0, 300), usd])).catch(() => {});
}

/** Is there room for a call expected to cost about `est`? (No reservation is made.) */
export function room(tenantId: string, est = 0, line?: string): { ok: boolean; left: number; budget: number } {
  const { l } = ledgerFor(runScope.getStore(), tenantId);
  const lineCap = line != null && l.lineCaps[line] != null ? l.lineCaps[line] * 1.25 : null;
  const ok = l.spent + est <= l.budget + 1e-9 && (lineCap == null || (l.byLine.get(line!) ?? 0) + est <= lineCap + 1e-9);
  if (!ok && l.spent + est > l.budget + 1e-9) l.capReached = true;
  return { ok, left: Math.max(0, l.budget - l.spent), budget: l.budget };
}

/** What is left in the run that is executing now (null outside a run). */
export function allowance(line?: string): { left: number; cap: number; budget: number } | null {
  const s = runScope.getStore();
  const l = s ? ledgers.get(s.runId) : undefined;
  if (!s || !l) return null;
  const cap = line != null && l.lineCaps[line] != null ? l.lineCaps[line] * 1.25 : l.budget;
  return { left: Math.max(0, Math.min(cap - (line != null ? l.byLine.get(line) ?? 0 : l.spent), l.budget - l.spent)), cap, budget: l.budget };
}

export const runLedger = (runId: string) => {
  const l = ledgers.get(runId);
  const list = (m: Map<string, number>) => [...m.entries()].map(([k, usd]) => ({ key: k, usd })).sort((a, b) => b.usd - a.usd);
  return l ? { budget: l.budget, spent: l.spent, calls: l.calls, refused: l.refused, cap_reached: l.capReached,
    by_agent: [...l.byAgent.entries()].map(([agent, usd]) => ({ agent, usd, cap: null as number | null })), by_provider: list(l.byProvider), by_line: list(l.byLine) } : null;
};

/** The last run's spend for a brief, from the stored ledger. */
export async function lastRunSpend(tenantId: string, campaignId: string) {
  return tx([tenantId], async (q) => {
    const last = await q.one<{ run_id: string }>(`select run_id from provider_spend where campaign_id = $1 and run_id not like 'day:%' order by at desc limit 1`, [campaignId]);
    if (!last) return null;
    const rows = await q.q<{ agent: string; provider: string; calls: number; usd: number }>(`select agent, provider, count(*)::int calls, coalesce(sum(coalesce(cost_usd, est_usd)),0)::float8 usd from provider_spend where campaign_id = $1 and run_id = $2 group by 1,2 order by 4 desc`, [campaignId, last.run_id]);
    const at = await q.one<{ at: string }>(`select max(at) at from provider_spend where campaign_id = $1 and run_id = $2`, [campaignId, last.run_id]);
    return { run_id: last.run_id, at: at?.at ?? null, total_usd: rows.reduce((s, r) => s + r.usd, 0), by_agent: rows };
  });
}
