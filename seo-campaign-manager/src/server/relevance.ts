import "server-only";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { tx } from "./db";
import type { Campaign } from "./campaigns";
import { geoOf } from "./geo";
import { PY_DIR, runPy } from "./py";
import type { AgentCtx } from "./agents/types";
import type { LLMResult } from "./llm";

/**
 * The brand relevance gate (server side).
 *
 * Nothing reaches a report, a keyword list, a cluster or a content idea unless it connects directly to the brand, its
 * category or its product lines. Search volume is never a reason to keep a keyword.
 *
 *   1. code      python/scm/relevance.py — built from the brief, the brand's own pages and its own clicked queries.
 *                Every Python command receives the profile as `_relevance`, so all agents apply one gate.
 *   2. model     keywords the code check passes are shown to the agent's model, which removes the ones that only
 *                share a word with the category ("coffee table" for a coffee brand); keywords with a weak link are
 *                kept ONLY when the model confirms them. With no model, weak links are left out.
 *   3. purge     keyword-tool rows already stored for off-topic keywords are deleted, so an earlier run cannot leak.
 *   4. wording   every model call carries the relevance rule, and any sentence naming an inappropriate term is removed.
 */

export type Verdict = "brand" | "core" | "adjacent" | "review" | "off";
export type Profile = Record<string, unknown> & { hash: string };

const BLOCK = (() => {
  try {
    const j = JSON.parse(fs.readFileSync(path.join(/*turbopackIgnore: true*/ PY_DIR, "scm", "relevance_block.json"), "utf8")) as { pattern: string };
    return new RegExp(j.pattern, "i");
  } catch {
    return /(^|[^a-z0-9])(sex|porn|xxx|nude|escort|casino|betting)([^a-z0-9]|$)/i;
  }
})();

const cache = new Map<string, { at: number; p: Profile; stamp: string }>();
const norm = (k: string) => k.trim().toLowerCase().replace(/\s+/g, " ");

function hashOf(c: Campaign) {
  return crypto.createHash("sha1").update(JSON.stringify([c.category, c.seed_keywords, c.targets?.named_keywords ?? [], c.brand_terms, c.negative_terms])).digest("hex").slice(0, 16);
}

/** What the gate is built from: the brief, the brand's own pages, its own clicked queries and the model's stored verdicts. */
export async function relevanceProfile(tenantId: string, c: Campaign, fresh = false): Promise<Profile> {
  const hit = cache.get(c.id);
  const hash = hashOf(c);
  // what the profile is built from, in one cheap row: a new crawl, a new Search Console pull or a new model verdict rebuilds it
  const stamp = JSON.stringify(await tx([tenantId], (q) => q.one(
    `select (select count(*) from crawl_pages where campaign_id = $1 and is_own)::int p, (select to_char(max(date),'YYYY-MM-DD') from gsc_rows where tenant_id = $2) d,
            (select count(*) from kw_relevance where campaign_id = $1)::int o`, [c.id, tenantId])).catch(() => null));
  if (!fresh && hit && hit.p.hash === hash && hit.stamp === stamp && Date.now() - hit.at < 60_000) return hit.p;
  const [pages, queries, overrides] = await tx([tenantId], async (q) => [
    await q.q<{ title: string; h1: string; page_type: string }>(
      `select title, h1, page_type from crawl_pages where campaign_id = $1 and is_own and status = 200 and title <> ''
        order by (page_type in ('product','category')) desc, coalesce(inlinks, 0) desc limit 500`, [c.id]).catch(() => []),
    await q.q<{ query: string; c: number }>(
      `select query, sum(clicks)::float8 c from gsc_rows where tenant_id = $1 and search_type = 'web' and query <> '' and date > current_date - 200
        group by 1 having sum(clicks) >= 1 order by 2 desc limit 1500`, [tenantId]).catch(() => []),
    await q.q<{ keyword: string; verdict: string }>(`select keyword, verdict from kw_relevance where campaign_id = $1 and profile_hash = $2`, [c.id, hash]).catch(() => []),
  ] as const);
  const p: Profile = {
    hash, brand: c.brand, category: c.category, is_demo: c.is_demo, brand_terms: c.brand_terms ?? [], negative_terms: c.negative_terms ?? [],
    seed_keywords: c.seed_keywords ?? [], named_keywords: c.targets?.named_keywords ?? [], competitor_names: (c.competitors ?? []).map((x) => x.name).filter(Boolean),
    cities: geoOf(c).cities, pages: pages.map((x) => [x.title.slice(0, 160), x.h1.slice(0, 160), x.page_type]), queries: queries.map((x) => [x.query.slice(0, 120), x.c]),
    overrides: Object.fromEntries(overrides.map((o) => [o.keyword, o.verdict])),
  };
  cache.set(c.id, { at: Date.now(), p, stamp });
  return p;
}

/** Add the profile to a Python command's input (every command an agent runs goes through this). */
export async function withRelevance(tenantId: string, c: Campaign, input: unknown): Promise<unknown> {
  if (!input || typeof input !== "object" || Array.isArray(input) || "_relevance" in (input as object)) return input;
  try {
    return { ...(input as object), _relevance: await relevanceProfile(tenantId, c) };
  } catch {
    return input;
  }
}

type Judged = { verdicts: Map<string, { verdict: Verdict; reason: string }>; anchors: string[]; empty: boolean };
/** The code verdict for each keyword. `hints` = keywords a keyword tool calls related (lets them reach the model). */
export async function judgeKeywords(tenantId: string, c: Campaign, keywords: string[], hints: string[] = [], signal?: AbortSignal): Promise<Judged> {
  const list = [...new Set(keywords.map(norm).filter(Boolean))];
  const r = await runPy<{ verdicts: [string, Verdict, string][]; profile: { anchors: string[]; empty: boolean } }>(
    "relevance_judge", { keywords: list, hints: hints.map(norm), _relevance: await relevanceProfile(tenantId, c) }, { timeoutMs: 120_000, signal });
  return { verdicts: new Map(r.verdicts.map(([k, v, why]) => [k, { verdict: v, reason: why }])), anchors: r.profile.anchors ?? [], empty: !!r.profile.empty };
}

const MODEL_CAP = 1200, BATCH = 300;

export type GateResult = { keep: Set<string>; off: Map<string, string>; model: boolean; anchors: string[]; empty: boolean; /** weak links left out because no model judge was available to confirm them */ unconfirmed: number };

/**
 * The full gate for a list of keywords: code verdict, then the model on everything the code passed or found weak.
 * `weight` (search volume or impressions) only decides which keywords the model sees first when the list is longer
 * than it will read — it never keeps a keyword.
 */
export async function gateKeywords(ctx: AgentCtx, keywords: string[], opts: { hints?: string[]; weight?: Map<string, number>; what?: string } = {}): Promise<GateResult> {
  const c = ctx.campaign;
  const list = [...new Set(keywords.map(norm).filter(Boolean))];
  const keep = new Set<string>(), off = new Map<string, string>();
  if (!list.length) return { keep, off, model: false, anchors: [], empty: false, unconfirmed: 0 };
  const profile = await relevanceProfile(ctx.tenantId, c);
  const had = profile.overrides as Record<string, string>;
  const j = await judgeKeywords(ctx.tenantId, c, list, opts.hints ?? []);
  const passed: string[] = [], weak: string[] = [];
  for (const k of list) {
    const v = j.verdicts.get(k);
    if (!v || v.verdict === "off") off.set(k, v?.reason ?? "no direct link to the brand's category or product lines");
    else if (v.verdict === "brand" || had[k] === "on") keep.add(k);
    else if (v.verdict === "review") weak.push(k);
    else { keep.add(k); passed.push(k); }
  }
  // ── the model reads what the code passed (to remove look-alikes) and what it found weak (to admit real ones) ──
  const w = (k: string) => opts.weight?.get(k) ?? 0;
  const seeds = new Set([...(c.seed_keywords ?? []), ...(c.targets?.named_keywords ?? [])].map(norm));
  const forModel = [...passed.filter((k) => !seeds.has(k)).map((k) => ({ k, weak: false })), ...weak.map((k) => ({ k, weak: true }))].sort((a, b) => w(b.k) - w(a.k)).slice(0, MODEL_CAP);
  let model = false;
  const rejected: string[] = [], admitted: string[] = [];
  const ask = async (batch: { k: string; weak: boolean }[]): Promise<boolean> => {
    const A = batch.filter((x) => !x.weak), B = batch.filter((x) => x.weak);
    const r = await ctx.llm({
      json: true,
      system: `You are the relevance judge for an SEO strategy. Decide, keyword by keyword, whether a person typing it into a search engine could be looking for THIS brand's products or product lines, or for information directly about them. Be strict: a keyword that only shares a word with the category but means something else (another product, another industry, a place to visit, a piece of furniture, a medical or adult topic) is NOT related. Search volume is irrelevant. Return ONE JSON object and nothing else: {"a_unrelated": [numbers from list A that are NOT directly related], "b_related": [numbers from list B that ARE directly related]}.`,
      prompt: `BRAND: ${c.brand}\nCATEGORY: ${c.category || "not stated"}\nWEBSITE: ${c.brand_url}\nSEED KEYWORDS: ${(c.seed_keywords ?? []).slice(0, 25).join(", ") || "none"}\nPRODUCT LINES AND PAGES ON THE BRAND'S SITE: ${(profile.pages as string[][]).filter((p) => p[2] === "product" || p[2] === "category").slice(0, 30).map((p) => p[1] || p[0]).join(" | ") || "not read"}\nMUST NOT BE ASSOCIATED WITH: ${(c.negative_terms ?? []).join(", ") || "nothing stated"}\n\nLIST A — passed a word check; name the ones that are NOT directly related:\n${A.map((x, i) => `${i + 1}. ${x.k}`).join("\n") || "(none)"}\n\nLIST B — weak link only; name the ones that ARE directly related:\n${B.map((x, i) => `${i + 1}. ${x.k}`).join("\n") || "(none)"}`,
    });
    if (!r) return false;
    let o: unknown = r.json;
    if (o == null && r.text) { try { o = JSON.parse(r.text.replace(/^```(?:json)?/i, "").replace(/```\s*$/, "").trim()); } catch { o = null; } }
    const ids = (v: unknown, n: number) => (Array.isArray(v) ? [...new Set(v.map((x) => Number(x)).filter((x) => Number.isInteger(x) && x >= 1 && x <= n))] : null);
    const a = ids((o as Record<string, unknown> | null)?.a_unrelated, A.length), b = ids((o as Record<string, unknown> | null)?.b_related, B.length);
    if (!a || !b) { ctx.log("Relevance judge: the model's reply was not the list asked for — its batch keeps the code check's decision, and weak links stay out."); return true; }
    if (A.length >= 10 && a.length > 0.7 * A.length) ctx.log(`Relevance judge: the model called ${a.length} of ${A.length} checked keywords unrelated — too many to trust, so this batch keeps the code check's decision.`);
    else for (const i of a) rejected.push(A[i - 1].k);
    for (const i of b) admitted.push(B[i - 1].k);
    return true;
  };
  if (forModel.length) {
    const batches: { k: string; weak: boolean }[][] = [];
    for (let i = 0; i < forModel.length; i += BATCH) batches.push(forModel.slice(i, i + BATCH));
    model = await ask(batches[0]);                              // no model configured → one null and nothing more is tried
    if (model && batches.length > 1) await Promise.all(batches.slice(1).map(ask));
  }
  for (const k of rejected) { keep.delete(k); off.set(k, "judged unrelated to the brand's category and product lines"); }
  for (const k of admitted) keep.add(k);
  for (const k of weak) if (!keep.has(k)) off.set(k, model ? "only a weak link to the brand's category, and the model judge did not confirm it" : "only a weak link to the brand's category, and no model judge was available to confirm it");
  if (rejected.length || admitted.length) {
    const rows = [...rejected.map((k) => ({ keyword: k, verdict: "off" })), ...admitted.map((k) => ({ keyword: k, verdict: "on" }))];
    await tx([ctx.tenantId], (q) => q.q(
      `insert into kw_relevance (tenant_id, campaign_id, keyword, verdict, judged_by, profile_hash)
       select $1, $2, x.keyword, x.verdict, 'model', $4 from jsonb_to_recordset($3::jsonb) as x(keyword text, verdict text)
       on conflict (campaign_id, keyword) do update set verdict = excluded.verdict, profile_hash = excluded.profile_hash, at = now()`, [ctx.tenantId, c.id, JSON.stringify(rows), profile.hash]));
    cache.delete(c.id);
  }
  if (off.size) ctx.log(`Relevance gate${opts.what ? ` (${opts.what})` : ""}: ${keep.size} of ${list.length} keywords relate directly to ${c.brand}'s category and product lines; ${off.size} left out${model ? `, ${rejected.length} of them by the model judge` : ""}. Search volume is not a reason to keep a keyword.`);
  if (j.empty) ctx.log("Relevance gate: the brief has no category and no seed keywords, and no product page has been read — add a category or seed keywords to the brief so relevance can be checked in code.");
  return { keep, off, model, anchors: j.anchors, empty: j.empty, unconfirmed: model ? 0 : weak.filter((k) => !keep.has(k)).length };
}

const chunk = <T,>(a: T[], n: number) => Array.from({ length: Math.ceil(a.length / n) }, (_, i) => a.slice(i * n, i * n + n));

/** Delete stored competitor / brand rankings for keywords the gate rejects (so an earlier run cannot leak into this one). */
export async function purgeRankings(ctx: AgentCtx): Promise<number> {
  const rows = await tx([ctx.tenantId], (q) => q.q<{ keyword: string; v: number }>(`select keyword, max(coalesce(volume, 0))::float8 v from domain_keywords where campaign_id = $1 group by 1`, [ctx.campaign.id]));
  if (!rows.length) return 0;
  const g = await gateKeywords(ctx, rows.map((r) => r.keyword), { weight: new Map(rows.map((r) => [norm(r.keyword), r.v])), what: "stored rankings" });
  const bad = rows.map((r) => r.keyword).filter((k) => !g.keep.has(norm(k)));
  for (const part of chunk(bad, 2000)) await tx([ctx.tenantId], (q) => q.q(`delete from domain_keywords where campaign_id = $1 and keyword = any($2::text[])`, [ctx.campaign.id, part]));
  return bad.length;
}

/** Delete stored keyword-tool metrics for keywords the gate rejects. `keep` = the result of a gate already run. */
export async function purgeMetrics(ctx: AgentCtx, g: GateResult): Promise<number> {
  const bad = [...g.off.keys()];
  for (const part of chunk(bad, 2000)) await tx([ctx.tenantId], (q) => q.q(`delete from kw_metrics where tenant_id = $1 and keyword = any($2::text[])`, [ctx.tenantId, part]));
  return bad.length;
}

/** The rule every model call carries. */
export function relevanceRule(c: Campaign): string {
  return `\nRELEVANCE RULE (overrides everything else): every keyword, topic, cluster, content idea and example you write must relate directly to ${c.brand}${c.category ? ` and its category (${c.category})` : ""} or its product lines. Use only keywords, topics and pages that appear in the data given to you — never introduce one of your own. Never suggest anything that is unrelated to the brand, inappropriate for a brand (adult, drugs, gambling, piracy, violence) or outside its product lines, whatever its search volume. If an item in the data looks unrelated to the brand, leave it out and do not mention it.`;
}

/** Remove any sentence of the model's reply that names an inappropriate term (unless that is the brand's own category). */
export function scrubModel(r: LLMResult, c: Campaign): LLMResult {
  if (BLOCK.test(`${c.category} ${(c.seed_keywords ?? []).join(" ")}`)) return r;
  const clean = (s: string) => (BLOCK.test(s) ? s.split(/(?<=[.!?])\s+|\n/).filter((x) => !BLOCK.test(x)).join(" ").trim() : s);
  const walk = (v: unknown): unknown => {
    if (typeof v === "string") return clean(v);
    if (Array.isArray(v)) return v.map(walk).filter((x) => x !== "");
    if (v && typeof v === "object") return Object.fromEntries(Object.entries(v as Record<string, unknown>).map(([k, x]) => [k, walk(x)]));
    return v;
  };
  if (r.json != null) r.json = walk(r.json);
  if (r.text && BLOCK.test(r.text)) {
    try {
      const j = JSON.parse(r.text.replace(/^```(?:json)?/i, "").replace(/```\s*$/, "").trim());
      r.json = r.json ?? walk(j);
      r.text = JSON.stringify(walk(j));
    } catch {
      r.text = clean(r.text);
    }
  }
  return r;
}
