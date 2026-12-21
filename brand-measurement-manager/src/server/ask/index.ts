import "server-only";
import { tx } from "../db";
import { getCampaign } from "../campaigns";
import { LLMUnavailable, runLLM } from "../llm";
import { asStr, obj } from "../agents/shared";
import { ASK_SCHEMA, AskRejected, runSandboxed, validateSql, type AskResult } from "./sandbox";

/**
 * "Ask the data": a question becomes ONE read-only SQL query against the canonical schema, run in the sandbox as the
 * brand. The model (first-party → Anthropic only) sees the schema and the question — never a row. With no key the user
 * writes the SQL. A useful query is saved as a recipe; a reviewed recipe runs as an index in every later audit (S5).
 * SQL only: the pandas sandbox the product document mentions is not part of this build.
 */

export { ASK_SCHEMA, AskRejected, runSandboxed, validateSql } from "./sandbox";
export type { AskResult } from "./sandbox";

const schemaText = () => ASK_SCHEMA.map((t) => `${t.table} (${t.scope === "brand" ? "this brand only" : "shared public data"}) — ${t.what}\n  columns: ${t.columns}`).join("\n");

export type AskAnswer = { ok: true; mode: "model" | "sql"; question: string; sql: string; explanation: string; result: AskResult; model?: string; cost_usd?: number | null }
  | { ok: false; mode: "model" | "sql"; question: string; sql: string | null; explanation: string; error: string; needs_sql?: boolean };

export async function ask(tenantId: string, campaignId: string, input: { question?: string; sql?: string }): Promise<AskAnswer> {
  const question = (input.question ?? "").trim().slice(0, 1000);
  let sql = (input.sql ?? "").trim();
  let explanation = "", model: string | undefined, cost: number | null | undefined;
  const mode: "model" | "sql" = sql ? "sql" : "model";
  if (!sql) {
    if (!question) return { ok: false, mode, question, sql: null, explanation: "", error: "Type a question, or write a query." };
    const c = await getCampaign(tenantId, campaignId);
    try {
      const r = await runLLM({ tenantId, campaignId, task: "ask_data", anthropicOnly: true, json: true,
        system: `You write ONE read-only PostgreSQL query that answers a marketer's question about a brand's measurement data. Return JSON only: {"sql": string, "explanation": string (one or two sentences: what the query measures and any caveat)}.
Rules: a single SELECT or WITH … SELECT; no semicolon, no comments, no writes; only the tables and columns listed; filter per-brief tables with campaign_id = :audit (the only parameter); the measurement window is in_window = true on fact_daily and fact_ga4_daily; a ratio with a zero denominator must be NULL (use nullif); name every output column plainly with AS; order the result and keep it under 200 rows; cast sums with ::float8 and round money to 2 places with round(x::numeric, 2). Functions allowed: aggregates, window functions, maths, text and date functions (date_trunc, to_char, extract). If the question cannot be answered from these tables, return {"sql": "", "explanation": why}.`,
        prompt: JSON.stringify({ question, audit: { brand: c.brand, window: { start: c.start_date, end: c.end_date }, objective_type: c.objective_type, currency: c.budget?.currency ?? "INR", platforms: c.platforms }, schema: schemaText() }) });
      const j = obj(r.json);
      sql = asStr(j.sql, 8000);
      explanation = asStr(j.explanation, 600);
      model = r.model; cost = r.costUsd;
      if (!sql) return { ok: false, mode, question, sql: null, explanation, error: explanation || "The model could not write a query for this question from the canonical tables." };
    } catch (e) {
      if (e instanceof LLMUnavailable) return { ok: false, mode, question, sql: null, explanation: "", needs_sql: true, error: `No model is available to write the query (${e.message}). Write the SQL yourself below — the same sandbox runs it.` };
      return { ok: false, mode, question, sql: null, explanation: "", needs_sql: true, error: `The model call failed (${(e as Error).message}). Write the SQL yourself below.` };
    }
  }
  try {
    const result = await runSandboxed(tenantId, sql, { campaignId });
    return { ok: true, mode, question, sql: result.sql, explanation, result, model, cost_usd: cost };
  } catch (e) {
    if (e instanceof AskRejected) return { ok: false, mode, question, sql, explanation, error: e.message };
    throw e;
  }
}

// ── recipes ──
export type IndexDef = { label: string; unit: "" | "pct" | "currency" | "ratio" | "count" | "index" | "days"; higher_is_better: boolean; level: "account" };
export type Recipe = { id: string; name: string; question: string; sql: string; status: "saved" | "reviewed"; index_def: IndexDef | null; last_run: { at: string; rows: number; value?: number | null; error?: string } | null; created_at: string; updated_at: string };
const COLS = `id, name, question, sql, status, index_def, last_run, created_at, updated_at`;

export const listRecipes = (tenantId: string) => tx([tenantId], (q) => q.q<Recipe>(`select ${COLS} from recipes where tenant_id = $1 order by status desc, updated_at desc limit 200`, [tenantId]));

export async function saveRecipe(tenantId: string, userId: string | null, input: { name: string; question?: string; sql: string }): Promise<Recipe> {
  const { usesAudit } = validateSql(input.sql);
  void usesAudit;
  const r = await tx([tenantId], (q) => q.one<Recipe>(`insert into recipes (tenant_id, name, question, sql, created_by) values ($1,$2,$3,$4,$5) returning ${COLS}`, [tenantId, input.name.trim().slice(0, 120), (input.question ?? "").slice(0, 1000), input.sql.trim().replace(/;\s*$/, ""), userId]));
  return r!;
}

/**
 * Run a recipe for a brief and read its single value: the first row's `value` column (or its only numeric column).
 * Slice B's S5 calls this for every reviewed recipe of the brand.
 */
export async function runRecipe(tenantId: string, campaignId: string, sql: string): Promise<{ value: number | null; rows: number; result: AskResult }> {
  const result = await runSandboxed(tenantId, sql, { campaignId, maxRows: 200 });
  const i = result.columns.indexOf("value");
  const first = result.rows[0] ?? [];
  const numeric = first.map((v, k) => (typeof v === "number" ? k : -1)).filter((k) => k >= 0);
  const at = i >= 0 ? i : numeric.length === 1 ? numeric[0] : -1;
  const v = at >= 0 ? first[at] : null;
  return { value: typeof v === "number" && isFinite(v) ? v : null, rows: result.row_count, result };
}

/** Reviewed recipes of the brand, for S5 (slice B): [{key, label, sql, index_def}]. */
export const reviewedRecipes = (tenantId: string) => tx([tenantId], (q) => q.q<{ id: string; name: string; sql: string; index_def: IndexDef | null }>(`select id, name, sql, index_def from recipes where tenant_id = $1 and status = 'reviewed' order by created_at`, [tenantId]));

export async function reviewRecipe(tenantId: string, campaignId: string, userId: string | null, id: string, def: IndexDef | null): Promise<Recipe> {
  const rec = await tx([tenantId], (q) => q.one<Recipe>(`select ${COLS} from recipes where id = $1`, [id]));
  if (!rec) throw new AskRejected("That recipe no longer exists.");
  if (!def) {
    return (await tx([tenantId], (q) => q.one<Recipe>(`update recipes set status = 'saved', index_def = null, reviewed_by = null, updated_at = now() where id = $1 returning ${COLS}`, [id])))!;
  }
  const run = await runRecipe(tenantId, campaignId, rec.sql);
  if (run.rows !== 1 || run.value == null) throw new AskRejected(`To run as an index the query must return exactly one row with a numeric column named "value". This one returned ${run.rows} row(s)${run.value == null ? " and no single numeric value" : ""}. Aggregate it to one figure for the brief, filtered with campaign_id = :audit.`);
  if (!/:audit\b/.test(rec.sql)) throw new AskRejected("To run in every later audit the query must filter on campaign_id = :audit; otherwise it would mix audits.");
  return (await tx([tenantId], (q) => q.one<Recipe>(`update recipes set status = 'reviewed', index_def = $2::jsonb, reviewed_by = $3, last_run = $4::jsonb, updated_at = now() where id = $1 returning ${COLS}`,
    [id, JSON.stringify(def), userId, JSON.stringify({ at: new Date().toISOString(), rows: run.rows, value: run.value })])))!;
}

export const deleteRecipe = (tenantId: string, id: string) => tx([tenantId], (q) => q.q(`delete from recipes where id = $1`, [id]));
