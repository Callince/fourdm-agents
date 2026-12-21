import "server-only";
import { coreDatabaseUrl, corePool } from "./brand-record";
import { fxRate, fxTable, fixedTable } from "./fx";

/**
 * The model gateway (step 0.7): one gate in front of every model call, one spending record, one monthly limit.
 *
 * Each app still chooses its own model and makes its own call. Before the call it asks `assertModelBudget()`;
 * after the call it reports what was spent with `recordModelUsage()`. Both talk to the factory database, so the
 * limit counts every app together.
 *
 *   - The limit is in rupees per calendar month (India time). Without a stored limit it is DEFAULT_MONTHLY_INR.
 *   - At WARN_SHARE of the limit the apps are told to warn; at the limit, model calls are refused until an admin
 *     raises it or the month ends. Nothing else is stopped: pulls and anything not using a model keep working.
 *   - A call whose provider reports no cost is counted at a cautious standard price and marked `estimated`.
 *   - Two calls that start together can both pass the check, so the month can end slightly over the limit —
 *     by at most the calls already in flight.
 *   - If the factory database cannot be reached the gate lets the call through and says so in the log: a database
 *     outage must not stop the apps. Spend made meanwhile is not recorded.
 *
 *   DWF_MODEL_GATE=off   no check and no record (tests that use stand-in models set this)
 */

export const DEFAULT_MONTHLY_INR = 25_000;
export const WARN_SHARE = 0.8;
/** US dollars per million tokens used when a provider gives no cost: a mid-tier price, so unpriced calls still count. */
export const FALLBACK_PRICE_USD_PER_M = { in: 3, out: 15 };
const MEMORY_MS = 20_000;

export type ModelBudget = {
  /** The month the figures are for, YYYY-MM (India time). */
  month: string;
  limitInr: number;
  spentInr: number;
  /** spent ÷ limit */
  share: number;
  level: "ok" | "warn" | "stopped";
  calls: number;
  /** Part of spentInr that was estimated because the provider reported no cost. */
  estimatedInr: number;
  /** False when the figures could not be read and the gate is letting calls through. */
  known: boolean;
};

export class ModelBudgetReached extends Error {
  budget: ModelBudget;
  constructor(b: ModelBudget) {
    super(`The factory's model spending limit for ${b.month} is reached (${inr(b.spentInr)} of ${inr(b.limitInr)}). Model calls are paused until an agency admin raises the limit or the month ends.`);
    this.name = "ModelBudgetReached";
    this.budget = b;
  }
}

const inr = (n: number) => `₹${Math.round(n).toLocaleString("en-IN")}`;
const gateOff = () => (process.env.DWF_MODEL_GATE ?? "").toLowerCase() === "off";

const SCHEMA = `
create schema if not exists core;
create table if not exists core.model_usage (
  id bigint generated always as identity primary key,
  at timestamptz not null default now(),
  app text not null,
  app_tenant_id text,
  brand_id uuid,
  task text not null,
  provider text not null,
  model text not null,
  tokens_in bigint not null default 0,
  tokens_out bigint not null default 0,
  cost_usd double precision,
  cost_inr double precision not null,
  estimated boolean not null default false,
  ms integer
);
create index if not exists model_usage_at on core.model_usage (at);
create table if not exists core.model_limit (
  scope text primary key,
  monthly_inr double precision not null check (monthly_inr >= 0),
  updated_by text,
  updated_at timestamptz not null default now()
);`;

type State = { ready?: Promise<void>; url?: string; budget?: ModelBudget; loadedAt?: number; warned?: string };
const g = globalThis as unknown as { __dwfGate?: State };
const state = () => (g.__dwfGate ??= {});

async function pool() {
  const p = await corePool(), s = state(), url = coreDatabaseUrl();
  if (!s.ready || s.url !== url) { s.url = url; s.budget = undefined; s.ready = p.query(SCHEMA).then(() => undefined); s.ready.catch(() => { s.ready = undefined; }); }
  await s.ready;
  return p;
}

const MONTH_START = `(date_trunc('month', now() at time zone 'Asia/Kolkata') at time zone 'Asia/Kolkata')`;
const levelOf = (spent: number, limit: number): ModelBudget["level"] => (spent >= limit ? "stopped" : spent >= limit * WARN_SHARE ? "warn" : "ok");

/** This month's limit and spend across every app. Remembered for a few seconds per process. */
export async function modelBudget(opts: { fresh?: boolean } = {}): Promise<ModelBudget> {
  const s = state(), now = Date.now();
  if (!opts.fresh && s.budget && s.loadedAt != null && now - s.loadedAt < MEMORY_MS) return s.budget;
  try {
    const p = await pool();
    const r = (await p.query(
      `select to_char(now() at time zone 'Asia/Kolkata','YYYY-MM') as month,
              (select monthly_inr from core.model_limit where scope = 'factory') as limit_inr,
              coalesce(sum(cost_inr),0) as spent, coalesce(sum(cost_inr) filter (where estimated),0) as est, count(*) as calls
         from core.model_usage where at >= ${MONTH_START}`)).rows[0] as { month: string; limit_inr: number | null; spent: number; est: number; calls: string };
    const limitInr = r.limit_inr == null ? DEFAULT_MONTHLY_INR : Number(r.limit_inr), spentInr = Number(r.spent);
    s.budget = { month: r.month, limitInr, spentInr, share: limitInr > 0 ? spentInr / limitInr : spentInr > 0 ? Infinity : 1, level: levelOf(spentInr, limitInr), calls: Number(r.calls), estimatedInr: Number(r.est), known: true };
  } catch (e) {
    if (s.warned !== "down") { s.warned = "down"; console.log(`[model gate] the factory database cannot be reached (${(e as Error).message.slice(0, 80)}) — model calls are let through and not counted`); }
    s.budget = { month: new Date(now + 5.5 * 36e5).toISOString().slice(0, 7), limitInr: DEFAULT_MONTHLY_INR, spentInr: 0, share: 0, level: "ok", calls: 0, estimatedInr: 0, known: false };
  }
  s.loadedAt = now;
  if (s.budget.known && s.warned === "down") s.warned = undefined;
  return s.budget;
}

/** Call before a model call. Throws ModelBudgetReached at the limit; logs once when the warning share is passed. */
export async function assertModelBudget(app: string): Promise<ModelBudget | null> {
  if (gateOff()) return null;
  const b = await modelBudget(), s = state();
  if (b.level === "stopped") throw new ModelBudgetReached(b);
  if (b.level === "warn" && s.warned !== b.month) {
    s.warned = b.month;
    console.log(`[model gate] ${app}: ${Math.round(b.share * 100)}% of this month's model spending limit is used (${inr(b.spentInr)} of ${inr(b.limitInr)})`);
  }
  return b;
}

export type ModelUsage = {
  app: string; appTenantId?: string | null; task: string; provider: string; model: string;
  tokensIn?: number | null; tokensOut?: number | null; costUsd?: number | null; ms?: number | null;
};

/** What a call cost in rupees, and whether that had to be estimated from its tokens. */
export function priceUsage(u: Pick<ModelUsage, "tokensIn" | "tokensOut" | "costUsd">, inrPerUsd: number): { costUsd: number; costInr: number; estimated: boolean } {
  const known = typeof u.costUsd === "number" && Number.isFinite(u.costUsd) && u.costUsd >= 0;
  const costUsd = known ? (u.costUsd as number) : ((u.tokensIn ?? 0) * FALLBACK_PRICE_USD_PER_M.in + (u.tokensOut ?? 0) * FALLBACK_PRICE_USD_PER_M.out) / 1e6;
  return { costUsd, costInr: costUsd * inrPerUsd, estimated: !known };
}

/** Call after a model call that answered. Never throws: a failure to record must not lose the answer. */
export async function recordModelUsage(u: ModelUsage): Promise<void> {
  if (gateOff()) return;
  try {
    const t = await fxTable().catch(() => fixedTable());
    const priced = priceUsage(u, fxRate(t, "USD", "INR") ?? fixedTable().inrPer.USD);
    const p = await pool();
    await p.query(
      `insert into core.model_usage (app, app_tenant_id, brand_id, task, provider, model, tokens_in, tokens_out, cost_usd, cost_inr, estimated, ms)
       values ($1,$2,(select brand_id from core.brand_links where app = $1 and app_tenant_id::text = $2),$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
      [u.app, u.appTenantId ?? null, u.task, u.provider, u.model, Math.round(u.tokensIn ?? 0), Math.round(u.tokensOut ?? 0), priced.costUsd, priced.costInr, priced.estimated, u.ms == null ? null : Math.round(u.ms)]);
    const s = state();
    if (s.budget?.known) {
      const spentInr = s.budget.spentInr + priced.costInr;
      s.budget = { ...s.budget, spentInr, share: s.budget.limitInr > 0 ? spentInr / s.budget.limitInr : Infinity, level: levelOf(spentInr, s.budget.limitInr), calls: s.budget.calls + 1, estimatedInr: s.budget.estimatedInr + (priced.estimated ? priced.costInr : 0) };
    }
  } catch (e) {
    console.log(`[model gate] a model call could not be recorded: ${(e as Error).message.slice(0, 120)}`);
  }
}

/** Set the factory's monthly limit in rupees. Written to the audit log with who set it and the old value. */
export async function setModelLimit(input: { monthlyInr: number; actor: string; app: string }): Promise<ModelBudget> {
  if (!Number.isFinite(input.monthlyInr) || input.monthlyInr < 0 || input.monthlyInr > 10_000_000) throw new Error("The limit must be between ₹0 and ₹1,00,00,000 a month");
  const p = await pool();
  const before = (await p.query(`select monthly_inr from core.model_limit where scope = 'factory'`)).rows[0]?.monthly_inr ?? null;
  await p.query(
    `insert into core.model_limit (scope, monthly_inr, updated_by) values ('factory',$1,$2)
     on conflict (scope) do update set monthly_inr = excluded.monthly_inr, updated_by = excluded.updated_by, updated_at = now()`, [input.monthlyInr, input.actor]);
  await p.query(`insert into core.audit_log (app, actor, action, detail) values ($1,$2,'model.limit',$3)`, [input.app, input.actor, JSON.stringify({ from: before == null ? null : Number(before), to: input.monthlyInr })]).catch(() => {});
  return modelBudget({ fresh: true });
}

export type ModelSpend = {
  budget: ModelBudget;
  limitSetBy: string | null;
  byApp: { app: string; inr: number; calls: number }[];
  /** This agency's brands only; spend of other agencies' brands is in the totals but not named. */
  byBrand: { brand: string; inr: number; calls: number }[];
  byModel: { model: string; inr: number; calls: number }[];
};

/** This month's spend for the admin screen. */
export async function modelSpend(scope: { app: string; appAgencyId: string }): Promise<ModelSpend> {
  const budget = await modelBudget({ fresh: true });
  if (!budget.known) return { budget, limitSetBy: null, byApp: [], byBrand: [], byModel: [] };
  const p = await pool();
  const num = (rows: { k: string; inr: number; calls: string }[]) => rows.map((r) => ({ k: r.k, inr: Number(r.inr), calls: Number(r.calls) }));
  const byApp = num((await p.query(`select app as k, sum(cost_inr) inr, count(*) calls from core.model_usage where at >= ${MONTH_START} group by 1 order by 2 desc`)).rows);
  const byModel = num((await p.query(`select model as k, sum(cost_inr) inr, count(*) calls from core.model_usage where at >= ${MONTH_START} group by 1 order by 2 desc limit 12`)).rows);
  const byBrand = num((await p.query(
    `select b.name as k, sum(u.cost_inr) inr, count(*) calls
       from core.model_usage u join core.brands b on b.id = u.brand_id
      where u.at >= ${MONTH_START} and b.agency_id = (select agency_id from core.agency_links where app = $1 and app_agency_id::text = $2)
      group by 1 order by 2 desc limit 30`, [scope.app, scope.appAgencyId])).rows);
  const limitSetBy = (await p.query(`select updated_by from core.model_limit where scope = 'factory'`)).rows[0]?.updated_by ?? null;
  return {
    budget, limitSetBy,
    byApp: byApp.map((r) => ({ app: r.k, inr: r.inr, calls: r.calls })),
    byBrand: byBrand.map((r) => ({ brand: r.k, inr: r.inr, calls: r.calls })),
    byModel: byModel.map((r) => ({ model: r.k, inr: r.inr, calls: r.calls })),
  };
}
