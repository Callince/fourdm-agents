import "server-only";
import crypto from "node:crypto";
import zlib from "node:zlib";
import { tx } from "../db";

/**
 * Provenance ledger (port of seoaudit-plus lib/store.js): every fresh vendor answer — and every failed one — is
 * recorded with its cleaned request (anything credential-like redacted), a data-quality verdict, its cost, the raw
 * payload (gzip) and one usage row for the tenant. Cached answers are not re-recorded: they were recorded when paid for.
 * Recording never breaks the call it describes: any error here is swallowed.
 */
export type Source = "dataforseo" | "ahrefs" | "apify" | "pagespeed";

// Credential-like key names (api_key, apiKey, access_token, client_secret, password, authorization, login…). SEO++'s
// /key|token|…/ also matched "keyword", so the request's own keyword was redacted; this matches whole name parts only.
const SECRET_PART = /(^|[_\-.])(api_?key|key|token|secret|password|passwd|pwd|authorization|auth|login|credentials?|cookie)$/;
const isSecret = (k: string) => SECRET_PART.test(k.replace(/([a-z0-9])([A-Z])/g, "$1_$2").toLowerCase());

/** The request with anything that looks like a credential replaced by "[redacted]" (capped at 4000 chars). */
export function cleanParams(params: unknown): string {
  const s = JSON.stringify(params ?? {}, (k, v) => (k && isSecret(k) ? "[redacted]" : v));
  return s.length > 4000 ? `${s.slice(0, 4000)}…` : s;
}
export const paramsHash = (cleaned: string) => crypto.createHash("sha1").update(cleaned).digest("hex");

const rec = (v: unknown): Record<string, unknown> => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {});

/** Data-quality checks on a raw vendor answer → the issues found (empty = ok). */
export function quality(source: Source, payload: unknown): string[] {
  const issues: string[] = [];
  if (payload == null || payload === "") return ["empty payload"];
  if (typeof payload !== "object") return issues;
  const p = rec(payload);
  const sc = Number(p.status_code);
  if (p.status_code != null && Number.isFinite(sc) && sc !== 20000) issues.push(`vendor status ${sc}`);
  if (p.error) issues.push("error envelope");
  if (source === "dataforseo" && !Array.isArray(payload)) {
    const tasks = Array.isArray(p.tasks) ? p.tasks : [];
    if (!tasks.length) issues.push("no tasks in response");
    const bad = tasks.filter((t) => rec(t).status_code != null && Number(rec(t).status_code) !== 20000);
    if (bad.length) issues.push(`${bad.length} failed task(s)`);
  }
  if (Array.isArray(payload) && payload.length === 0 && source === "apify") issues.push("actor returned no items");
  const rows = Array.isArray(p.rows) ? p.rows : Array.isArray(p.data) ? p.data : [];
  if (rows.some((r) => Number(rec(r).clicks) < 0 || Number(rec(r).impressions) < 0)) issues.push("negative metric values");
  return issues;
}

function unitsOf(source: Source, payload: unknown): number | null {
  if (Array.isArray(payload)) return payload.length;
  const p = rec(payload);
  if (source === "dataforseo") {
    const t = rec((Array.isArray(p.tasks) ? p.tasks : [])[0]);
    const res = Array.isArray(t.result) ? t.result : [];
    return res.reduce((n: number, r) => n + (Array.isArray(rec(r).items) ? (rec(r).items as unknown[]).length : 1), 0);
  }
  return 1;
}

export type Ingest = { source: Source; endpoint: string; params: unknown; payload: unknown; costUsd?: number | null; ms?: number; failed?: string | null };

/** Record one fresh vendor answer (or failure). Returns the ingestion id, or null when recording failed. */
export async function ingest(tenantId: string, x: Ingest): Promise<{ id: number; status: "ok" | "quarantined"; issues: string[] } | null> {
  try {
    const cleaned = cleanParams(x.params);
    const issues = quality(x.source, x.payload);
    if (x.failed) issues.unshift(`call failed: ${x.failed.slice(0, 200)}`);
    const status = issues.length ? "quarantined" : "ok";
    const body = typeof x.payload === "string" ? x.payload : JSON.stringify(x.payload ?? null);
    const gz = zlib.gzipSync(Buffer.from(body));
    const units = x.failed ? 0 : unitsOf(x.source, x.payload);
    // the DB transaction holds only inserts: nothing awaited inside it touches the network or Python
    return await tx([tenantId], async (q) => {
      const r = await q.one<{ id: number }>(
        `insert into ingestion_runs (tenant_id, source, endpoint, params_hash, params, status, quality, cost_usd, raw_gz, bytes, ms, cached)
         values ($1,$2,$3,$4,$5::jsonb,$6,$7::jsonb,$8,$9,$10,$11,false) returning id`,
        [tenantId, x.source, x.endpoint, paramsHash(cleaned), cleaned.endsWith("…") ? JSON.stringify({ truncated: cleaned }) : cleaned, status,
          JSON.stringify(issues), x.costUsd ?? null, new Uint8Array(gz), Buffer.byteLength(body), x.ms ?? null]);
      const id = Number(r?.id);
      await q.q(`insert into usage_ledger (tenant_id, source, kind, units, cost_usd, ref) values ($1,$2,$3,$4,$5,$6)`, [tenantId, x.source, x.endpoint, units, x.costUsd ?? null, id]);
      return { id, status, issues };
    });
  } catch {
    return null;
  }
}

/** Read a stored raw payload back (the JSON as the vendor sent it). */
export async function readRaw(tenantId: string, id: number): Promise<unknown> {
  const r = await tx([tenantId], (q) => q.one<{ raw_gz: Uint8Array | null }>(`select raw_gz from ingestion_runs where tenant_id = $1 and id = $2`, [tenantId, id]));
  if (!r?.raw_gz) return null;
  const text = zlib.gunzipSync(Buffer.from(r.raw_gz)).toString();
  try { return JSON.parse(text); } catch { return text; }
}

/** Per-source usage and quarantine counts for a tenant over the last `days` days. */
export async function provenanceSummary(tenantId: string, days = 30) {
  return tx([tenantId], async (q) => {
    const usage = await q.q<{ source: string; calls: number; units: number | null; cost_usd: number | null }>(
      `select source, count(*)::int calls, sum(units)::float8 units, sum(cost_usd)::float8 cost_usd from usage_ledger where tenant_id = $1 and at > now() - make_interval(days => $2::int) group by source order by source`, [tenantId, days]);
    const quarantined = await q.q<{ id: number; source: string; endpoint: string; quality: string[]; at: string }>(
      `select id, source, endpoint, quality, at from ingestion_runs where tenant_id = $1 and status = 'quarantined' and at > now() - make_interval(days => $2::int) order by id desc limit 50`, [tenantId, days]);
    return { usage, quarantined };
  });
}
