import "server-only";
import { coreDatabaseUrl, corePool } from "./brand-record";

/**
 * The evidence register (step 0.8): every number an app reports, written once, by code — never by a model.
 *
 * A row says what the number is (key, label), what it is worth (value, unit, currency, and `display`: exactly how it
 * is printed), how far to trust it (basis, and a low–high range when it is not observed), and where it came from
 * (source, kind, ref, the date the data is for). Documents, tables and charts read the row; they do not recompute.
 *
 * In Phase 0 the apps keep their own stores and copy what they register into this one, so a number can be found by
 * brand across every app. A row belongs to (app, the app's brand id, scope, key); writing the same key again replaces it.
 *   scope  the piece of work inside the app the number belongs to — a campaign, a brief, an audit
 *   stage  the step that produced it; a step that runs again clears its own rows first (`clearEvidence`)
 *
 * Writing never throws: if the factory database cannot be reached the app carries on with its own store and the
 * failure is logged. DWF_EVIDENCE=off switches the copy off (tests set this).
 */

export const EVIDENCE_BASES = ["observed", "estimated", "modelled", "assumed"] as const;
export type EvidenceBasis = (typeof EVIDENCE_BASES)[number];
export const EVIDENCE_BASIS_MEANING: Record<EvidenceBasis, string> = {
  observed: "measured or read directly from a source",
  estimated: "worked out from observed figures with a stated method",
  modelled: "the output of a statistical model; carries a range",
  assumed: "a stated assumption, not a measurement",
};

export type EvidenceRow = {
  key: string;
  label?: string;
  group?: string;
  stage?: string;
  value?: number | null;
  /** Quoted wording, for an entry that is text and not a number. */
  text?: string | null;
  unit?: string;
  currency?: string | null;
  /** Exactly as printed. */
  display?: string;
  basis?: string;
  low?: number | null;
  high?: number | null;
  /** The table, vendor or document the number came from. */
  source?: string;
  /** The type of source: ga4, gsc, ads, crawl, computed, brief… */
  kind?: string;
  /** The row, query or URL inside the source. */
  ref?: string;
  /** The day the data is for or was pulled, YYYY-MM-DD. */
  asOf?: string | null;
  periodFrom?: string | null;
  periodTo?: string | null;
  detail?: Record<string, unknown> | null;
};
export type EvidenceScope = { app: string; appTenantId: string; scope: string };

const SCHEMA = `
create schema if not exists core;
create table if not exists core.evidence (
  id bigint generated always as identity primary key,
  app text not null,
  app_tenant_id text not null,
  brand_id uuid,
  scope text not null,
  key text not null,
  stage text not null default '',
  label text not null default '',
  grp text not null default '',
  value double precision,
  text_value text,
  unit text not null default '',
  currency text,
  display text not null default '',
  basis text not null default 'observed' check (basis in ('observed','estimated','modelled','assumed')),
  low double precision,
  high double precision,
  source text not null default '',
  kind text not null default '',
  ref text not null default '',
  as_of date,
  period_from date,
  period_to date,
  detail jsonb,
  written_at timestamptz not null default now(),
  unique (app, app_tenant_id, scope, key)
);
create index if not exists evidence_brand on core.evidence (brand_id);
create index if not exists evidence_stage on core.evidence (app, app_tenant_id, scope, stage);`;

type State = { ready?: Promise<void>; url?: string; warned?: boolean };
const g = globalThis as unknown as { __dwfEvidence?: State };
const state = () => (g.__dwfEvidence ??= {});
const off = () => (process.env.DWF_EVIDENCE ?? "").toLowerCase() === "off";

async function pool() {
  const p = await corePool(), s = state(), url = coreDatabaseUrl();
  if (!s.ready || s.url !== url) { s.url = url; s.ready = p.query(SCHEMA).then(() => undefined); s.ready.catch(() => { s.ready = undefined; }); }
  await s.ready;
  return p;
}
function failed(what: string, e: unknown) {
  const s = state();
  if (!s.warned) { s.warned = true; console.log(`[evidence] ${what}: ${(e as Error).message.slice(0, 120)} — the app's own store is unaffected`); }
}

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const day = (d: string | null | undefined) => (d && DATE.test(d.slice(0, 10)) ? d.slice(0, 10) : null);
const num = (v: number | null | undefined) => (typeof v === "number" && Number.isFinite(v) ? v : null);
/** A basis outside the four is not guessed at: it is stored as "assumed", the weakest, and the original kept in detail. */
export function cleanBasis(b: string | null | undefined): { basis: EvidenceBasis; original?: string } {
  const v = (b ?? "observed").trim().toLowerCase() || "observed";
  return (EVIDENCE_BASES as readonly string[]).includes(v) ? { basis: v as EvidenceBasis } : { basis: "assumed", original: v };
}

/** What will be stored for a row — exported so a test can see it without a database. */
export function cleanRow(r: EvidenceRow) {
  const b = cleanBasis(r.basis);
  let low = num(r.low), high = num(r.high);
  if (low != null && high != null && low > high) [low, high] = [high, low];
  const detail = b.original ? { ...(r.detail ?? {}), basis_given: b.original } : r.detail ?? null;
  return {
    key: r.key.trim().slice(0, 300), stage: (r.stage ?? "").slice(0, 120), label: (r.label ?? "").slice(0, 300), grp: (r.group ?? "").slice(0, 120),
    value: num(r.value), text_value: r.text ?? null, unit: (r.unit ?? "").slice(0, 60), currency: r.currency ? r.currency.trim().toUpperCase().slice(0, 3) : null,
    display: (r.display ?? "").slice(0, 300), basis: b.basis, low, high, source: (r.source ?? "").slice(0, 300), kind: (r.kind ?? "").slice(0, 60), ref: (r.ref ?? "").slice(0, 600),
    as_of: day(r.asOf), period_from: day(r.periodFrom), period_to: day(r.periodTo), detail,
  };
}

/** Register numbers. The same key in the same scope is replaced. Returns how many were written (0 when it could not). */
export async function putEvidence(scope: EvidenceScope, rows: EvidenceRow[]): Promise<number> {
  if (off() || !rows.length) return 0;
  const seen = new Set<string>();
  const clean = rows.filter((r) => r && typeof r.key === "string" && r.key.trim() && !seen.has(r.key.trim()) && seen.add(r.key.trim())).map(cleanRow);
  try {
    const p = await pool();
    for (let i = 0; i < clean.length; i += 1000)
      await p.query(
        `insert into core.evidence (app, app_tenant_id, brand_id, scope, key, stage, label, grp, value, text_value, unit, currency, display, basis, low, high, source, kind, ref, as_of, period_from, period_to, detail, written_at)
         select $1, $2, (select brand_id from core.brand_links where app = $1 and app_tenant_id::text = $2), $3,
                x.key, x.stage, x.label, x.grp, x.value, x.text_value, x.unit, x.currency, x.display, x.basis, x.low, x.high, x.source, x.kind, x.ref, x.as_of::date, x.period_from::date, x.period_to::date, x.detail, now()
           from jsonb_to_recordset($4::jsonb) as x(key text, stage text, label text, grp text, value float8, text_value text, unit text, currency text, display text, basis text, low float8, high float8,
                source text, kind text, ref text, as_of text, period_from text, period_to text, detail jsonb)
         on conflict (app, app_tenant_id, scope, key) do update set brand_id = excluded.brand_id, stage = excluded.stage, label = excluded.label, grp = excluded.grp, value = excluded.value,
           text_value = excluded.text_value, unit = excluded.unit, currency = excluded.currency, display = excluded.display, basis = excluded.basis, low = excluded.low, high = excluded.high,
           source = excluded.source, kind = excluded.kind, ref = excluded.ref, as_of = excluded.as_of, period_from = excluded.period_from, period_to = excluded.period_to, detail = excluded.detail, written_at = now()`,
        [scope.app, scope.appTenantId, scope.scope, JSON.stringify(clean.slice(i, i + 1000))]);
    return clean.length;
  } catch (e) {
    failed("numbers could not be copied to the evidence register", e);
    return 0;
  }
}

/** Remove a scope's rows — one stage of it, or all — before the step that wrote them runs again. */
export async function clearEvidence(scope: EvidenceScope, stage?: string): Promise<number> {
  if (off()) return 0;
  try {
    const p = await pool();
    const r = await p.query(`delete from core.evidence where app = $1 and app_tenant_id = $2 and scope = $3 ${stage == null ? "" : "and stage = $4"}`, stage == null ? [scope.app, scope.appTenantId, scope.scope] : [scope.app, scope.appTenantId, scope.scope, stage]);
    return r.rowCount ?? 0;
  } catch (e) {
    failed("the evidence register could not be cleared", e);
    return 0;
  }
}

export type StoredEvidence = ReturnType<typeof cleanRow> & { app: string; scope: string; written_at: string };
/** Read a scope's rows, optionally one stage or one key. */
export async function getEvidence(scope: EvidenceScope, filter: { stage?: string; key?: string } = {}): Promise<StoredEvidence[]> {
  const p = await pool();
  const where = ["app = $1", "app_tenant_id = $2", "scope = $3"], args: unknown[] = [scope.app, scope.appTenantId, scope.scope];
  if (filter.stage != null) { args.push(filter.stage); where.push(`stage = $${args.length}`); }
  if (filter.key != null) { args.push(filter.key); where.push(`key = $${args.length}`); }
  return (await p.query(
    `select app, scope, key, stage, label, grp, value, text_value, unit, currency, display, basis, low, high, source, kind, ref,
            to_char(as_of,'YYYY-MM-DD') as_of, to_char(period_from,'YYYY-MM-DD') period_from, to_char(period_to,'YYYY-MM-DD') period_to, detail, written_at
       from core.evidence where ${where.join(" and ")} order by stage, key`, args)).rows as StoredEvidence[];
}

export type EvidenceSummary = {
  total: number;
  byBrand: { brand: string; app: string; numbers: number; observed: number; notObserved: number; withRange: number; newest: string | null }[];
};
/** For the admin screen: how many numbers this agency's brands have in the register, by brand and app. */
export async function evidenceSummary(scope: { app: string; appAgencyId: string }): Promise<EvidenceSummary> {
  const p = await pool();
  const rows = (await p.query(
    `select b.name brand, e.app, count(*) numbers, count(*) filter (where e.basis = 'observed') observed, count(*) filter (where e.basis <> 'observed') not_observed,
            count(*) filter (where e.low is not null and e.high is not null) with_range, to_char(max(e.written_at) at time zone 'Asia/Kolkata','YYYY-MM-DD HH24:MI') newest
       from core.evidence e join core.brands b on b.id = e.brand_id
      where b.agency_id = (select agency_id from core.agency_links where app = $1 and app_agency_id::text = $2)
      group by 1, 2 order by 1, 2`, [scope.app, scope.appAgencyId])).rows as { brand: string; app: string; numbers: string; observed: string; not_observed: string; with_range: string; newest: string | null }[];
  const byBrand = rows.map((r) => ({ brand: r.brand, app: r.app, numbers: Number(r.numbers), observed: Number(r.observed), notObserved: Number(r.not_observed), withRange: Number(r.with_range), newest: r.newest }));
  return { total: byBrand.reduce((a, r) => a + r.numbers, 0), byBrand };
}
