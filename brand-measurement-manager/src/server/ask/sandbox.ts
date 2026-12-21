import "server-only";
import { tx } from "../db";

/**
 * "Ask the data" sandbox. ONE read-only statement, against the documented canonical tables only, as the brand:
 *   - runs inside tx([tenantId]) — role app_user with row-level security, so only this brand's rows exist for it;
 *   - a single SELECT / WITH statement: no `;`, no comments, no dollar quoting, no write or session keywords;
 *   - functions come from an allow-list (so set_config, pg_read_file, dblink, lo_*, query_to_xml … cannot be called),
 *     and nothing named pg_* or information_schema can be referenced;
 *   - the planner's own list of relations (EXPLAIN) must be inside the canonical schema — a view, a quoted name or a
 *     search-path trick cannot reach another table — and its cost estimate must be under a ceiling;
 *   - read-only transaction, statement timeout, row cap.
 */

export type AskTable = { table: string; scope: "brand" | "shared"; what: string; columns: string };
export const ASK_SCHEMA: AskTable[] = [
  { table: "fact_daily", scope: "brand", what: "Daily ad facts per campaign, ad set and ad, in the brief's currency. in_window = inside the measurement window (false = the six months before it).", columns: "campaign_id uuid, date, platform, campaign, adset, ad, in_window bool, spend, impressions, clicks, link_clicks, conversions, leads, purchases, installs, revenue, video_views, thruplays, engagements" },
  { table: "dim_entity", scope: "brand", what: "What each campaign, ad set and ad is: funnel stage, audience, geography, format, theme (parsed from names and settings).", columns: "campaign_id uuid, platform, account_id, campaign, adset, ad, level (campaign|adset|ad), entity_key, campaign_type, objective, funnel_stage (awareness|consideration|conversion|retargeting), audience, audience_type, geo, format, creative_id, theme, parse_method, first_date, last_date" },
  { table: "fact_ga4_daily", scope: "brand", what: "GA4 behaviour matched to a platform campaign and day.", columns: "campaign_id uuid, date, platform, campaign, ga4_campaign, match, in_window bool, sessions, engaged_sessions, users, new_users, views, engagement_seconds, key_events, leads, purchases, revenue" },
  { table: "index_values", scope: "brand", what: "Every measurement index at every level, with both benchmarks.", columns: "campaign_id uuid, index_key, level (account|platform|campaign|adset|creative), entity_key, platform, value, unit, benchmark_own, benchmark_category, score, status (good|watch|poor|na), ci_low, ci_high, significant, basis, reason_na" },
  { table: "cells", scope: "brand", what: "The numbers register: every figure that may be printed, exactly as displayed.", columns: "campaign_id uuid, cell_id, stage, label, value, text_value, unit, display, basis (observed|modelled|assumed), low, high, source, as_of" },
  { table: "segments", scope: "brand", what: "Audience segments to build.", columns: "campaign_id uuid, key, name, definition, size, size_basis, recency_days, destination, use_next" },
  { table: "crm_leads", scope: "brand", what: "Lead sheet / CRM rows.", columns: "campaign_id uuid, lead_date, platform, utm_source, utm_medium, utm_campaign, city, stage, qualified bool, won bool, value" },
  { table: "ad_rows", scope: "brand", what: "Raw platform rows as pulled (account currency), with placement and device.", columns: "date, platform, medium, account_id, campaign, adset, ad, format, placement, device, landing_url, currency, spend, impressions, clicks, link_clicks, conversions, engagements, thruplays, purchases, installs" },
  { table: "ad_search_terms", scope: "brand", what: "Google Ads search terms by month.", columns: "campaign, adgroup, search_term, match_type, month, spend, impressions, clicks, conversions, revenue" },
  { table: "ad_keywords", scope: "brand", what: "Google Ads keywords with Quality Score by month.", columns: "campaign, adgroup, keyword, match_type, month, quality_score, expected_ctr, ad_relevance, landing_page_experience, spend, impressions, clicks, conversions" },
  { table: "ad_impression_share", scope: "brand", what: "Search impression share by campaign and day (fractions).", columns: "campaign, date, impression_share, lost_budget, lost_rank, top_share, abs_top_share, impressions, spend" },
  { table: "ad_reach", scope: "brand", what: "Reach and frequency per entity and period.", columns: "platform, level, campaign, adset, ad, period_start, period_end, reach, frequency, impressions, spend" },
  { table: "ga4_rows", scope: "brand", what: "GA4 sessions by day, channel, source/medium, campaign, landing page, device and city.", columns: "date, channel, source_medium, campaign, landing_page, device, city, sessions, engaged_sessions, users, new_users, key_events, engagement_seconds" },
  { table: "ga4_pages", scope: "brand", what: "GA4 by page.", columns: "date, channel, page_path, views, users, sessions, entrances, engagement_seconds, key_events" },
  { table: "ga4_events", scope: "brand", what: "GA4 events.", columns: "date, channel, source_medium, campaign, event_name, page_path, is_key_event bool, count" },
  { table: "gsc_rows", scope: "brand", what: "Search Console queries and pages.", columns: "date, query, page, country, device, clicks, impressions, position" },
  { table: "social_rows", scope: "brand", what: "The brand's organic social, account-day totals.", columns: "platform, account_name, date, reach, impressions, engagements, followers, new_followers, video_views" },
  { table: "social_posts", scope: "brand", what: "The brand's organic posts.", columns: "platform, post_id, date, post_type, text, url, reach, impressions, likes, comments, shares, saves, video_views" },
  { table: "audit_history", scope: "brand", what: "One row per finished audit of this brand.", columns: "campaign_id uuid, finished_at, window_start, window_end, score, pillars jsonb, lessons jsonb" },
  { table: "campaigns", scope: "brand", what: "The briefs of this brand (the brief). `id` is the brief id used as campaign_id elsewhere.", columns: "id uuid, name, brand, category, start_date, end_date, geography, objective_type, depth, status" },
  { table: "audience_plan", scope: "brand", what: "The planned audience segments of the brief: how many people exist in each and what the plan promised.", columns: "campaign_id uuid, name, funnel_stage, platform, available_size, size_basis (observed|estimated|assumed), size_source, planned_reach, planned_budget" },
  { table: "narrative_map", scope: "brand", what: "The narrative each ad carries (theme, hook, offer, tone), joined to dim_entity by entity_key.", columns: "campaign_id uuid, entity_key, platform, narrative_text, theme, sub_theme, hook, offer, tone, cta, method (rules|cluster|model|manual), confidence" },
  { table: "ad_demo", scope: "brand", what: "Ad delivery by audience breakdown and month. One breakdown per row (dim = age|gender|region|country|device|placement); never sum across dims.", columns: "platform, account_id, campaign, month, dim, val, spend, impressions, reach, clicks, conversions, leads, revenue" },
  { table: "ga4_demo", scope: "brand", what: "Website visitors by audience breakdown and month. One breakdown per row (dim = age|gender|interest|country|region|city|language|new_returning|device|os|browser); channel '' = all channels.", columns: "month, dim, val, channel, sessions, users, new_users, engaged_sessions, engagement_seconds, views, key_events, revenue" },
  { table: "site_pages", scope: "brand", what: "What each page of the brand's site is about.", columns: "campaign_id uuid, page_path, url, title, h1, word_count, page_type, topic, intent (learn|compare|buy|support|brand), has_form bool, has_price bool" },
  { table: "seo_keywords", scope: "brand", what: "The tracked organic keywords.", columns: "campaign_id uuid, keyword, cluster, kw_type, target_url, target_position, volume, cpc, difficulty, origin" },
  { table: "seo_rank_history", scope: "brand", what: "Organic position of each tracked keyword per day (null = not in the top 100).", columns: "campaign_id uuid, keyword, date, position, url, source (gsc|dataforseo|import|demo)" },
  { table: "seo_site_daily", scope: "brand", what: "Search Console site totals per day: the authoritative clicks and impressions (query rows undercount).", columns: "date, segment (total|brand|non_brand), clicks, impressions, position, source" },
  { table: "seo_authority", scope: "brand", what: "Referring domains and backlinks over time.", columns: "campaign_id uuid, domain, is_brand bool, date, ref_domains, backlinks, domain_rank, new_ref_domains, lost_ref_domains, source" },
  { table: "seo_work_log", scope: "brand", what: "SEO work shipped, by date.", columns: "campaign_id uuid, done_on, workstream, title, detail, page, keywords jsonb, status" },
  { table: "brand_scores", scope: "brand", what: "The brand connect score and its pillars per period (pillar '' = the composite).", columns: "campaign_id uuid, from_date, to_date, pillar, score, value, unit, coverage, status" },
  { table: "market_ads", scope: "shared", what: "Public competitor ads from the ad libraries (shared store).", columns: "competitor_key, competitor, platform, ad_id, first_seen, last_seen, active bool, format, headline, body, cta, landing_url, theme, offer, hook, tone" },
  { table: "market_posts", scope: "shared", what: "Public competitor posts.", columns: "competitor_key, competitor, platform, post_id, date, post_type, text, likes, comments, shares, views, followers, theme, sentiment" },
  { table: "market_seo", scope: "shared", what: "Competitor search presence by month.", columns: "competitor_key, domain, geo, month, source, est_traffic, keywords, top3, top10" },
  { table: "algo_rules", scope: "shared", what: "The platform rule base.", columns: "rule_key, platform, area, title, statement, source_title, source_url, as_of, status" },
  { table: "category_benchmarks", scope: "shared", what: "Category medians across the client base (three brands or more).", columns: "category_key, geo, platform, funnel_stage, metric, period, median, p25, p75, brands, currency" },
];
const TABLES = new Set(ASK_SCHEMA.map((t) => t.table));

const KEYWORDS = new Set(["select", "from", "where", "and", "or", "not", "in", "exists", "any", "all", "some", "on", "as", "over", "filter", "within", "group", "values", "using", "when", "then", "else", "case", "by", "having", "join", "union", "intersect", "except", "distinct", "limit", "offset", "with", "lateral", "array", "row", "order", "between", "like", "ilike", "is", "partition", "recursive", "materialized"]);
const FUNCS = new Set([
  "sum", "count", "avg", "min", "max", "stddev", "stddev_pop", "stddev_samp", "variance", "var_pop", "var_samp", "corr", "covar_pop", "covar_samp", "regr_slope", "regr_intercept", "regr_r2", "percentile_cont", "percentile_disc", "mode", "bool_and", "bool_or", "every", "string_agg", "array_agg",
  "row_number", "rank", "dense_rank", "ntile", "lag", "lead", "first_value", "last_value", "nth_value", "percent_rank", "cume_dist",
  "coalesce", "nullif", "greatest", "least", "abs", "round", "ceil", "ceiling", "floor", "trunc", "sqrt", "power", "exp", "ln", "log", "mod", "sign", "width_bucket",
  "lower", "upper", "initcap", "length", "char_length", "trim", "btrim", "ltrim", "rtrim", "substr", "substring", "left", "right", "replace", "split_part", "concat", "concat_ws", "position", "strpos", "regexp_replace", "starts_with",
  "to_char", "to_date", "to_number", "date_trunc", "date_part", "extract", "age", "make_date", "now", "cast", "generate_series", "unnest", "array_length", "cardinality", "jsonb_array_length", "jsonb_typeof",
  "numeric", "decimal", "varchar", "char", "float", "timestamp", "time",
]);
const BANNED = /\b(insert|update|delete|merge|truncate|drop|alter|create|grant|revoke|copy|call|do|execute|prepare|deallocate|listen|notify|unlisten|vacuum|analyze|analyse|reindex|cluster|refresh|lock|set|reset|show|begin|commit|rollback|savepoint|release|declare|fetch|move|close|checkpoint|discard|load|into|returning|explain|import|reassign|abort|security|tablesample)\b/;
const MAX_COST = 5e6, MAX_LEN = 8000;
export const ROW_CAP = 500;

export class AskRejected extends Error {}

/** Checks the text of the statement. Returns the statement ready to run (with :audit bound to $1) and whether it uses the brief parameter. */
export function validateSql(input: string): { sql: string; usesAudit: boolean } {
  let sql = String(input ?? "").trim();
  if (!sql) throw new AskRejected("Write a query first.");
  if (sql.length > MAX_LEN) throw new AskRejected(`The query is too long (over ${MAX_LEN} characters).`);
  sql = sql.replace(/;\s*$/, "");
  if (sql.includes("\u0000")) throw new AskRejected("The query contains a character that is not allowed.");
  // Strip string literals and quoted identifiers, checking the rest character by character.
  let bare = "";
  const quoted: string[] = [];
  for (let i = 0; i < sql.length; i++) {
    const ch = sql[i];
    if (ch === "'" || ch === '"') {
      if (ch === "'" && /[eEbBxXuU&]$/.test(bare) && !/[\w][eEbBxXuU&]$/.test(bare)) throw new AskRejected("Escape and special string forms (E'…', U&'…', B'…') are not allowed.");
      let j = i + 1, lit = "";
      for (;;) {
        if (j >= sql.length) throw new AskRejected("A quote is not closed.");
        if (sql[j] === ch) { if (sql[j + 1] === ch) { lit += ch; j += 2; continue; } break; }
        lit += sql[j++];
      }
      if (ch === '"') quoted.push(lit);
      bare += ch === "'" ? " '' " : ` "q${quoted.length - 1}" `;
      i = j;
      continue;
    }
    bare += ch;
  }
  if (bare.includes(";")) throw new AskRejected("Only one statement is allowed: remove the semicolon.");
  if (bare.includes("--") || bare.includes("/*") || bare.includes("*/")) throw new AskRejected("Comments are not allowed in the query.");
  if (/\$/.test(bare)) throw new AskRejected("Dollar quoting and numbered parameters are not allowed. Use :audit for the current audit's id.");
  if (bare.includes("\\")) throw new AskRejected("Backslashes are not allowed outside string values.");
  const low = bare.toLowerCase();
  if (!/^\s*\(*\s*(select|with)\b/.test(low)) throw new AskRejected("Only a single SELECT (or WITH … SELECT) query can be run here.");
  const banned = BANNED.exec(low);
  if (banned) throw new AskRejected(`"${banned[1].toUpperCase()}" is not allowed: this console only reads data.`);
  if (/\bfor\s+(update|share|no\s+key|key\s+share)\b/.test(low)) throw new AskRejected("Row locks (FOR UPDATE / FOR SHARE) are not allowed.");
  if (/\bpg_|information_schema|\bpg\b/.test(low) || quoted.some((q) => /pg_|information_schema/i.test(q))) throw new AskRejected("System catalogues (pg_*, information_schema) cannot be read here.");
  if (/"q\d+"\s*\(/.test(bare)) throw new AskRejected("A quoted name cannot be called as a function.");
  if (/"q\d+"\s*\.\s*|\.\s*"q\d+"/.test(bare) && quoted.some((q) => !/^[a-z_][a-z0-9_]*$/.test(q))) throw new AskRejected("Quoted names may only be used as column labels.");
  const ctes = new Set<string>();
  for (const m of low.matchAll(/\b([a-z_][a-z0-9_]*)\s*(?:\([a-z0-9_,\s]*\)\s*)?as\s+(?:not\s+)?(?:materialized\s+)?\(/g)) ctes.add(m[1]);
  for (const m of low.matchAll(/([a-z_][a-z0-9_]*)\s*\(/g)) {
    const name = m[1];
    const before = low.slice(0, m.index).trimEnd();
    if (before.endsWith(".")) throw new AskRejected("Schema-qualified function calls are not allowed.");
    if (KEYWORDS.has(name) || FUNCS.has(name) || ctes.has(name)) continue;
    throw new AskRejected(`The function "${name}" is not on the allowed list. Allowed: aggregates, window functions, maths, text and date functions.`);
  }
  if (/\b(current_setting|set_config|session_user|current_role)\b/.test(low)) throw new AskRejected("Session settings cannot be read or changed here.");
  const usesAudit = /:audit\b/.test(bare);
  if (/(^|[^:]):(?!audit\b)[a-z_]/i.test(bare)) throw new AskRejected("The only parameter is :audit (the current audit's id).");
  const out = usesAudit ? sql.replace(/(?<!:):audit\b/g, "$1::uuid") : sql;
  return { sql: out, usesAudit };
}

type PlanNode = { "Relation Name"?: string; "Function Name"?: string; "Total Cost"?: number; "Plan Rows"?: number; Plans?: PlanNode[] };
function walk(n: PlanNode, rels: Set<string>, fns: Set<string>) {
  if (n["Relation Name"]) rels.add(n["Relation Name"]);
  if (n["Function Name"]) fns.add(n["Function Name"]);
  for (const c of n.Plans ?? []) walk(c, rels, fns);
}

export type AskResult = { columns: string[]; rows: (string | number | boolean | null)[][]; row_count: number; truncated: boolean; ms: number; sql: string; tables: string[] };
const cellOut = (v: unknown): string | number | boolean | null => {
  if (v == null) return null;
  if (typeof v === "number") return isFinite(v) ? v : null;
  if (typeof v === "boolean") return v;
  if (v instanceof Date) return v.toISOString().slice(0, isNaN(+v) ? 0 : v.getUTCHours() + v.getUTCMinutes() + v.getUTCSeconds() === 0 ? 10 : 19).replace("T", " ");
  if (typeof v === "bigint") return Number(v);
  const s = typeof v === "object" ? JSON.stringify(v) : String(v);
  if (/^-?\d+(\.\d+)?$/.test(s) && s.length < 16) return Number(s);
  return s.length > 400 ? s.slice(0, 400) + "…" : s;
};

/** Validate, plan-check and run one read-only query as the brand. Throws AskRejected with a plain reason. */
export async function runSandboxed(tenantId: string, input: string, opts: { campaignId?: string | null; maxRows?: number; timeoutMs?: number } = {}): Promise<AskResult> {
  const { sql, usesAudit } = validateSql(input);
  if (usesAudit && !(opts.campaignId && /^[0-9a-f-]{36}$/i.test(opts.campaignId))) throw new AskRejected("The query uses :audit but no audit is selected.");
  const params = usesAudit ? [opts.campaignId] : [];
  const cap = Math.max(1, Math.min(opts.maxRows ?? ROW_CAP, 5000));
  const timeout = Math.max(1000, Math.min(opts.timeoutMs ?? 8000, 30000));
  const t0 = Date.now();
  const work = tx([tenantId], async (q) => {
    await q.q(`set local transaction_read_only = on`);
    await q.q(`set local statement_timeout = ${timeout}`);
    let plan: PlanNode;
    try {
      const ex = await q.q<Record<string, unknown>>(`explain (format json) ${sql}`, params);
      const raw = ex[0]?.["QUERY PLAN"];
      const parsed = (typeof raw === "string" ? JSON.parse(raw) : raw) as { Plan: PlanNode }[];
      plan = parsed[0].Plan;
    } catch (e) {
      throw new AskRejected(`The query could not be planned: ${(e as Error).message}`);
    }
    const rels = new Set<string>(), fns = new Set<string>();
    walk(plan, rels, fns);
    const outside = [...rels].filter((r) => !TABLES.has(r));
    if (outside.length) throw new AskRejected(`"${outside[0]}" is not part of the canonical schema this console can read.`);
    const badFn = [...fns].filter((f) => !FUNCS.has(f.toLowerCase()));
    if (badFn.length) throw new AskRejected(`The function "${badFn[0]}" is not on the allowed list.`);
    if ((plan["Total Cost"] ?? 0) > MAX_COST) throw new AskRejected("The query is too heavy to run here (the planner's cost estimate is over the limit). Add a filter on campaign_id = :audit or a date range, or aggregate less.");
    let rows: Record<string, unknown>[];
    try {
      rows = await q.q<Record<string, unknown>>(`select * from (${sql}) _ask limit ${cap + 1}`, params);
    } catch (e) {
      throw new AskRejected(`The query failed: ${(e as Error).message}`);
    }
    return { rows, tables: [...rels] };
  });
  let timer: ReturnType<typeof setTimeout> | undefined;
  const guard = new Promise<never>((_, rej) => { timer = setTimeout(() => rej(new AskRejected(`The query ran for more than ${Math.round((timeout + 4000) / 1000)} seconds and was abandoned. Narrow it with a filter.`)), timeout + 4000); });
  try {
    const { rows, tables } = await Promise.race([work, guard]);
    const truncated = rows.length > cap;
    const shown = rows.slice(0, cap);
    const columns = shown.length ? Object.keys(shown[0]) : [];
    return { columns, rows: shown.map((r) => columns.map((c) => cellOut(r[c]))), row_count: shown.length, truncated, ms: Date.now() - t0, sql: input.trim().replace(/;\s*$/, ""), tables };
  } finally {
    if (timer) clearTimeout(timer);
    work.catch(() => {});
  }
}
