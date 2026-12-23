import "server-only";
import { sys } from "../db";
import { KB_VERSION, RULES, SHIPPED_AS_OF, type CheckDef } from "./rules";

/**
 * S1 · the platform rule base. A versioned, GLOBAL table (`algo_rules`) of how each platform ranks and delivers, every
 * rule with the platform's own page and the date that page was last read.
 *
 *   ensureRules()   idempotent seed of the shipped rules (a refreshed `as_of` is never moved backwards)
 *   refreshRules()  monthly: re-reads every source page with a plain request (no paid call), confirms it still exists
 *                   and still carries the rule's phrases, and re-stamps `as_of`; otherwise the rule is left to go stale
 *   rulesFor()      the active rules for a set of brief platforms
 */
export const STALE_DAYS = 90;
export type AlgoRule = {
  rule_key: string; platform: string; area: string; title: string; statement: string; check_def: CheckDef | null;
  source_title: string; source_url: string; as_of: string; age_days: number; stale: boolean; basis: "documented" | "observed";
  version: number; last_checked: string | null; last_status: string | null; check_note: string;
};

/** Brief platform keys (src/lib/audit.ts PLATFORMS) → rule-base platforms. */
const PLATFORM_MAP: Record<string, string[]> = {
  meta: ["meta"], google_ads: ["google_ads"], linkedin: ["linkedin"], youtube: ["youtube"],
  organic_social: ["instagram_organic", "facebook_organic", "youtube"], search: ["google_search"],
  instagram_organic: ["instagram_organic"], facebook_organic: ["facebook_organic"], google_search: ["google_search"],
};
export const rulePlatforms = (platforms: string[]): string[] => [...new Set((platforms.length ? platforms : ["meta", "google_ads"]).flatMap((p) => PLATFORM_MAP[p] ?? []))];
export const PLATFORM_LABEL: Record<string, string> = { meta: "Meta Ads", google_ads: "Google Ads", youtube: "YouTube", linkedin: "LinkedIn Ads", instagram_organic: "Instagram (organic)", facebook_organic: "Facebook (organic)", google_search: "Google Search" };

const g = globalThis as unknown as { __pamRulesSeeded?: number };

/** Make sure the rule base holds the shipped rules (idempotent). */
export async function ensureRules(): Promise<{ rules: number }> {
  if (g.__pamRulesSeeded !== KB_VERSION) {
    const rows = RULES.map((r) => ({ ...r, check_def: r.check_def ? JSON.stringify(r.check_def) : null, confirm: JSON.stringify(r.confirm), version: r.version ?? KB_VERSION, as_of: SHIPPED_AS_OF }));
    await sys(
      `insert into algo_rules (rule_key, platform, area, title, statement, check_def, source_title, source_url, as_of, version, status, basis, confirm)
       select x.rule_key, x.platform, x.area, x.title, x.statement, x.check_def::jsonb, x.source_title, x.source_url, x.as_of::date, x.version, 'active', x.basis, x.confirm::jsonb
         from jsonb_to_recordset($1::jsonb) as x(rule_key text, platform text, area text, title text, statement text, check_def text, source_title text, source_url text, as_of text, version int, basis text, confirm text)
       on conflict (rule_key) do update set platform = excluded.platform, area = excluded.area, title = excluded.title, statement = excluded.statement, check_def = excluded.check_def,
         source_title = excluded.source_title, source_url = excluded.source_url, basis = excluded.basis, confirm = excluded.confirm, version = excluded.version,
         as_of = greatest(algo_rules.as_of, excluded.as_of), status = 'active', updated_at = now()
       where algo_rules.version < excluded.version or algo_rules.confirm is null`,
      [JSON.stringify(rows)]);
    // A rule that is no longer shipped is retired, not deleted — past reports cite it.
    await sys(`update algo_rules set status = 'retired', updated_at = now() where status = 'active' and not (rule_key = any($1::text[]))`, [RULES.map((r) => r.rule_key)]);
    g.__pamRulesSeeded = KB_VERSION;
  }
  const n = await sys<{ n: number }>(`select count(*)::int n from algo_rules where status = 'active'`);
  return { rules: n[0]?.n ?? 0 };
}

const SELECT = `select rule_key, platform, area, title, statement, check_def, source_title, source_url, to_char(as_of,'YYYY-MM-DD') as_of, (current_date - as_of)::int age_days,
  (current_date - as_of) > ${STALE_DAYS} stale, basis, version, last_checked, last_status, check_note from algo_rules where status = 'active'`;

/** The active rules for these brief platforms (all platforms when the list is empty), stalest first within a platform. */
export async function rulesFor(platforms: string[] = []): Promise<AlgoRule[]> {
  await ensureRules();
  const want = platforms.length ? rulePlatforms(platforms) : null;
  return sys<AlgoRule>(`${SELECT} ${want ? "and platform = any($1::text[])" : ""} order by platform, area, rule_key`, want ? [want] : []);
}
export async function kbState(): Promise<{ kb_version: number; last_refresh: string | null; rules: number; stale: number }> {
  const r = await sys<{ last_refresh: string | null; rules: number; stale: number }>(
    `select to_char(max(last_checked),'YYYY-MM-DD') last_refresh, count(*)::int rules, count(*) filter (where (current_date - as_of) > ${STALE_DAYS})::int stale from algo_rules where status = 'active'`);
  return { kb_version: KB_VERSION, last_refresh: r[0]?.last_refresh ?? null, rules: r[0]?.rules ?? 0, stale: r[0]?.stale ?? 0 };
}

/** Page HTML → searchable text (Meta's help pages carry their copy as escaped markup inside scripts, so tags are unescaped first). */
export function pageText(html: string): string {
  return html.replace(/\\u003C/gi, "<").replace(/\\u003E/gi, ">").replace(/\\u0026/gi, "&").replace(/\\u2019/gi, "’").replace(/\\\//g, "/").replace(/\\"/g, '"')
    .replace(/<[^>]{0,2000}>/g, " ").replace(/&nbsp;|&#160;/g, " ").replace(/&amp;/g, "&").replace(/&#39;|&rsquo;|&#x27;/g, "’").replace(/&quot;|&ldquo;|&rdquo;/g, '"')
    .replace(/[‘’']/g, "’").replace(/[“”]/g, '"').replace(/\s+/g, " ").toLowerCase();
}
export type SourceCheck = { status: "confirmed" | "changed" | "missing" | "unreachable"; http: number | null; missing: string[]; text?: string };
/** One plain, unauthenticated read of a public documentation page. */
export async function checkSource(url: string, phrases: string[], fetcher: typeof fetch = fetch): Promise<SourceCheck> {
  try {
    const r = await fetcher(url, { redirect: "follow", headers: { "user-agent": "Mozilla/5.0 (compatible; rule-base-check/1.0)", accept: "text/html,*/*", "accept-language": "en" }, signal: AbortSignal.timeout(25_000) });
    if (r.status === 404 || r.status === 410) return { status: "missing", http: r.status, missing: phrases };
    if (!r.ok) return { status: "unreachable", http: r.status, missing: [] };
    const text = pageText(await r.text());
    const missing = phrases.filter((p) => !text.includes(p.toLowerCase().replace(/['‘’]/g, "’")));
    return { status: missing.length ? "changed" : "confirmed", http: r.status, missing, text };
  } catch {
    return { status: "unreachable", http: null, missing: [] };
  }
}

/**
 * The monthly refresh. Plain requests only — nothing paid. A page that answers and still carries the rule's phrases
 * re-stamps the rule. A page whose wording changed is, when a model key exists, read by the research model (public
 * text only); the rule is re-stamped only if the model quotes a sentence that is really on the page. Everything else
 * keeps its old date and goes stale, which the S1 gate then flags.
 */
export async function refreshRules(): Promise<{ checked: number; updated: number; stale: number }> {
  await ensureRules();
  if (process.env.PAM_PROVIDERS === "off") return { checked: 0, updated: 0, ...(await staleCount()) };
  const rules = await sys<{ rule_key: string; statement: string; source_url: string; confirm: string[] | null }>(`select rule_key, statement, source_url, confirm from algo_rules where status = 'active' and source_url <> '' order by source_url`);
  const byUrl = new Map<string, typeof rules>();
  for (const r of rules) byUrl.set(r.source_url, [...(byUrl.get(r.source_url) ?? []), r]);
  let checked = 0, updated = 0;
  for (const [url, group] of byUrl) {
    const page = await checkSource(url, []);
    for (const r of group) {
      checked++;
      const phrases = Array.isArray(r.confirm) ? r.confirm : [];
      const missing = page.text ? phrases.filter((p) => !page.text!.includes(p.toLowerCase().replace(/['‘’]/g, "’"))) : phrases;
      let status: SourceCheck["status"] = page.status === "confirmed" ? (missing.length ? "changed" : "confirmed") : page.status;
      let note = status === "confirmed" ? "" : status === "changed" ? `The page no longer contains: ${missing.join("; ")}` : status === "missing" ? `The source page answered ${page.http}` : "The source page could not be reached";
      if (status === "changed" && page.text) {
        const verdict = await researchCheck(r.statement, page.text).catch(() => null);
        if (verdict?.still_true && verdict.quote && page.text.includes(verdict.quote.toLowerCase().slice(0, 160))) { status = "confirmed"; note = `Wording changed; confirmed by the research model against: “${verdict.quote.slice(0, 200)}”`; }
        else if (verdict && !verdict.still_true) note += " — the research model reads the page as no longer supporting the rule. A person should review it.";
      }
      if (status === "confirmed") updated++;
      await sys(`update algo_rules set last_checked = now(), last_status = $2, check_note = $3, as_of = case when $2 = 'confirmed' then current_date else as_of end, updated_at = now() where rule_key = $1`, [r.rule_key, status, note.slice(0, 600)]);
    }
    await new Promise((res) => setTimeout(res, 400)); // be a polite reader
  }
  return { checked, updated, ...(await staleCount()) };
}
async function staleCount() {
  const r = await sys<{ n: number }>(`select count(*)::int n from algo_rules where status = 'active' and (current_date - as_of) > ${STALE_DAYS}`);
  return { stale: r[0]?.n ?? 0 };
}

/** Public page text only (no client data). Runs only when a model key exists; otherwise returns null. */
async function researchCheck(statement: string, text: string): Promise<{ still_true: boolean; quote: string } | null> {
  if (process.env.PAM_LLM === "off") return null;
  const { runLLM, LLMUnavailable, parseJson } = await import("../llm");
  const tenant = await sys<{ id: string }>(`select id from tenants where not is_demo order by created_at limit 1`);
  if (!tenant[0]) return null;
  // The part of the page most likely to hold the rule: around its most distinctive words.
  const words = statement.toLowerCase().match(/[a-z0-9.%+-]{5,}/g) ?? [];
  const at = words.map((w) => text.indexOf(w)).filter((i) => i >= 0).sort((a, b) => a - b);
  const mid = at.length ? at[Math.floor(at.length / 2)] : 0;
  const excerpt = text.slice(Math.max(0, mid - 5000), mid + 7000);
  try {
    const r = await runLLM({ tenantId: tenant[0].id, task: "research", json: true, anthropicOnly: false,
      system: "You check whether a platform's own documentation page still supports a stated rule. Answer only from the page text given. Reply as JSON: {\"still_true\": boolean, \"quote\": \"one sentence copied exactly from the page that supports or contradicts the rule\"}.",
      prompt: `RULE: ${statement}\n\nPAGE TEXT (lower-cased excerpt):\n${excerpt}` });
    const j = parseJson(r.text) as { still_true?: unknown; quote?: unknown } | null;
    return j && typeof j.still_true === "boolean" && typeof j.quote === "string" ? { still_true: j.still_true, quote: j.quote } : null;
  } catch (e) {
    if (e instanceof LLMUnavailable) return null;
    throw e;
  }
}
