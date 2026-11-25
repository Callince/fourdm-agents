# SEO Campaign Manager — engineering contract (read fully before writing code)

An agentic SEO workflow: **Brief form → Connect accounts → Campaign builder (22 agents) → work plan, reports and a
change document → separate live dashboard.** The product spec is `SPEC.md` (the user's build document, with their
five decisions at the end) — read the sections for your agents.

Architecture is a deliberate copy of Performance Campaign Manager / Audience+: Next.js **16.3** App Router + Tailwind v4 +
shadcn-style components + Recharts, embedded Postgres 18 (PGlite) with row-level security, plus a **Python engine**
(`python/scm`, venv `./.venv`, Python 3.9: pandas 2.3, numpy 2, scikit-learn 1.6, scipy, Scrapy 2.13, Selenium 4.36,
requests, bs4, lxml, parsel, w3lib, tldextract, openpyxl, python-docx, python-pptx, pypdf, reportlab 4.4, matplotlib 3.9, joblib).
**Not installed: networkx, statsmodels, xgboost, lightgbm, extruct** — use numpy/scipy/sklearn instead; never `pip install`.
App root `~/AIAgents/seo-campaign-manager`, port **5070**. Env prefix `SCM_`.

## The user's five decisions (binding)
1. **1,000 tracked keywords per brand** (`campaigns.tracked_keywords`, default 1000).
2. **Recommend only.** The app never changes a website, CMS, Business Profile or any account. Every change is written into a
   **change document** for a person to carry out by hand. No CMS write code anywhere.
3. **GA4 BigQuery export is used automatically** when it can be reached (found and queried without the user doing anything);
   otherwise audience flow is reconstructed from aggregates and labelled as a reconstruction.
4. **Ranking comparison windows are 30 days and 60 days, offered as tabs** (`WINDOWS` in `src/lib/seo.ts`). Anything that shows
   Winning / Lost / Retention must compute both windows and let the user switch.
5. **No lead classifier.** Nothing about lead classification, lead scoring or a 98% target exists in this app. The ML section
   is two models only: keyword win-probability and the organic forecast. The optional sales sheet is only joined to landing
   pages by the SEO to Sales agent.

## Ground rules
- **Do NOT run `next dev`, `next build`, `next start`, or anything on port 5070**, and never open `./data` — several
  engineers share this folder at the same time. The lead builds and runs the app. You verify with `npx tsc --noEmit`
  (ignore errors that are only in other slices' files) and with tsx test scripts against a **scratch database**:
  `SCM_DATA_DIR=$(mktemp -d) SCM_LLM=off SCM_PROVIDERS=off SCM_AUTO_PULL=off SCM_SCHEDULER=off node --conditions=react-server --import tsx scripts/<slice>-test.mts`
  (`scripts/_fixture.mts` → `fixture()` gives `{agencyId, tenantId, campaignId}` for the demo brand "Voltra Motors"; call the
  seeders you need yourself, e.g. `(await import("@/server/connect/demo")).seedDemo(tenantId, campaignId)`).
  Python: `cd python && echo '<json>' | ../.venv/bin/python -m scm <command>`. Write `python/tests/test_<slice>.py`
  runnable with `cd python && ../.venv/bin/python -m unittest tests.test_<slice>` (no network).
- **No paid or outward calls, ever, from you**: no LLM calls (`SCM_LLM=off`), no DataForSEO / Ahrefs / Apify calls
  (`SCM_PROVIDERS=off` makes the provider clients throw `ProviderUnavailable`), no emails, no writes to any account.
  Reading a public web page in a manual check is fine. Never print or log a credential.
- **Only create/edit files you own** (ownership table below). Other slices are writing their files right now. Need a change
  elsewhere? Describe it in your final report; don't make it. Shared foundation is read-only:
  `src/server/{db,http,auth,vault,audit,llm,py,tenants,campaigns,brief,geo,documents,scheduler}.ts`, `src/server/agents/{types,pipeline,shared,data}.ts`,
  `src/server/demo/*`, `src/server/schema.sql`, `src/server/schema/seo.sql`, `src/lib/*`, `src/components/ui/*`,
  `src/components/{shell,page-header,logo,providers,markdown}*`, `src/components/agents/index.tsx`, `src/app/globals.css`, layouts,
  `python/scm/{__main__,util,cluster,demoworld}.py`.
  Files marked `STUB` in your ownership are placeholders — replace them completely.
- **Honesty rules (non-negotiable — this is what the product is judged on):**
  1. Every number shown is computed in code (Python/pandas or SQL) from stored rows. A model never invents, rounds or
     "estimates" a figure presented as measured. A ratio with a zero denominator is absent (`null` → "—"), never 0.
  2. Anything not measured is labelled: `basis: "observed" | "estimated" | "assumed"` travels with the value and the UI shows
     it. Search volumes, keyword difficulty, competitor traffic and share of voice built on them are **third-party estimates**;
     only the brand's Search Console / GA4 figures are first-party. Label the source (`gsc`, `ga4`, `dataforseo`, `ahrefs`, `crawl`).
  3. Missing data is stated ("Search Console is not connected — this section is empty"), never silently filled. A demo /
     synthetic row never appears for a real brand: fixtures are used **only when `campaign.is_demo`**. For a real brand with
     no provider key, the agent still runs on what it has (GSC, GA4, its own crawl) and lists what is missing in `coverage.gaps`.
  4. No fabricated success: a blocked crawl, an empty source, a model below its accuracy bar — say so plainly, with the reason.
  5. AI-engine results vary between runs: report **rates with the sample size**, never a single yes/no.
  6. Every claim carries evidence: `output.evidence[]` + `evidence_ids` on actions (see Agents).

## Next.js 16 — differs from older versions
- `params` / `searchParams` / `cookies()` / `headers()` are **async** (await them). If unsure, read `node_modules/next/dist/docs/`.
- Pages under `src/app/(app)/<route>/page.tsx` are client components (`"use client"`) that fetch from `/api/*` with `useApi`.
- `path.join(process.cwd(), …)` that points into `.venv` or `python` must carry `/*turbopackIgnore: true*/` (see `src/server/py.ts`).

## Database
- `import { tx, sys, sysOne, type Q } from "@/server/db"`.
- **`tx([tenantId], async (q) => …)`** — role `app_user`, RLS on. Use it for ALL brand data. `q.q<T>(sql, params)` → rows,
  `q.one<T>` → row | null. `$1…` placeholders. `sys()` bypasses RLS — bootstrap / scheduler / `algo_updates` only.
- **Never await network, Python or an LLM inside a `tx()`** — PGlite serialises transactions. Read in one tx, do the slow
  work outside, write in another. Several agents now run **at the same time**: keep transactions short.
- Schema: `src/server/schema.sql` + **`src/server/schema/seo.sql` — read it; the shared tables are already there** with their
  writer named in the comments: `gsc_rows, ga4_rows, ga4_pages, ga4_paths, ga4_events, api_cache, kw_metrics, domain_keywords,
  serp_rows, tracked_keywords, rank_history, crawl_pages, backlinks, ai_probes, local_rows, algo_updates, work_items,
  tracking_snapshots, ml_models, alerts, agent_runs, documents, connections, credentials`. Extra tables/columns go in **your
  own** idempotent `src/server/schema/<slice>.sql` with `tenant_id uuid not null` and the RLS block:
  ```sql
  alter table X enable row level security; alter table X force row level security;
  drop policy if exists tenant_isolation on X;
  create policy tenant_isolation on X using (tenant_id = any (app_tenants())) with check (tenant_id = any (app_tenants()));
  grant select, insert, update, delete on X to app_user;
  grant usage on all sequences in schema public to app_user;
  ```
- JSONB params: `JSON.stringify(obj)`. Bulk insert: `insert … select … from jsonb_to_recordset($1::jsonb) as x(col type,…)`
  in chunks of ≤2000 rows. Cast in SQL (`::int`, `::float`, `to_char(date,'YYYY-MM-DD')`) — `count(*)`/`numeric` come back
  as strings and dates as JS Dates otherwise. After a bulk load run `analyze <table>`.
- **Rows → pandas:** aggregate in SQL, then `const { path } = await ctx.csv(sql, params)` (temp CSV, ≤600k rows) and pass
  `path` to Python, which reads it with pandas and deletes it. Never pass more than a few thousand rows as JSON on stdin.
- **Organic filter:** `ga4_rows.channel = 'Organic Search'`. AI-engine referrals: `source_medium ~* '(chatgpt\.com|chat\.openai\.com|perplexity\.ai|claude\.ai|gemini\.google\.com|copilot\.microsoft\.com)'`.
  Brand vs non-brand: a query is brand when it contains any of `campaign.brand_terms` (case-insensitive word match).

## API routes — `src/server/http.ts`
```ts
import { z } from "zod";
import { tenantRoute, body, query, bad, notFound, unprocessable, upstream } from "@/server/http";
export const GET  = tenantRoute(async ({ auth, req }) => { const { c } = query(req); return {...}; });
export const POST = tenantRoute<{ id: string }>(async ({ req, auth, params }) => { const input = await body(req, Schema); … }, { min: "analyst" });
```
`auth.tenantId` is the active brand. Success → the resource itself (never `{data}`); failure → throw the helpers. To return a
file, return a `Response`. **Active campaign:** server `import { activeCampaign } from "@/server/campaigns"` →
`await activeCampaign(auth.tenantId, query(req).c)`. Client `import { useCampaign, NoCampaign, CampaignPicker } from "@/lib/campaign"` →
`{ campaign, campaignId, campaigns, loading, withC(url) }`.

## Client — `src/lib/api.ts`, UI kit
`useApi<T>(url | null, { poll?: ms })` → `{data, error, loading, reload}`; `api.get/post/put/patch/del`. Wrap fetches in
`<Async state={…}>{(d) => …}</Async>` (`@/components/ui/states`: `Async, LoadingBlock, EmptyState, ErrorState, Skeleton`).
Kit: `button` (variants default|brand|secondary|outline|ghost|destructive; `loading`), `card`, `badge`
(default|outline|success|warning|danger|info|muted|brand), `tabs`, `table` (`Table, THead, TBody, TR, TH, TD`), `dialog`, `form`
(`Input, Textarea, Select, Label, Field{label,hint,error}, Switch, Checkbox`), `progress`, `tooltip`, `dropdown`,
`PageHeader{title,description,icon,accent,actions}`, `toast` from `sonner`, icons from `lucide-react`. Helpers in `@/lib/utils`:
`cn, fmt, fmtInt, compact, pct, signedPct, ago, dateShort, dateTime, money`; `Markdown` from `@/components/markdown`.
**Charts:** `import { Chart, Donut, BarList, Funnel, Heatmap, Sparkline, PALETTE } from "@/components/ui/charts"`
(`<Chart spec={{type:"area"|"line"|"bar"|"hbar"|"stacked"|"donut"|"barlist"|"funnel"|"heatmap"|"table", data, x, series, unit}}/>`) —
read the file before using it. Raw Recharts is allowed for a visual the kit lacks. Open an existing page in
`~/AIAgents/campaign-manager/src` (read-only reference, e.g. `components/agents/past.tsx`) to see the house style.
**Design bar:** international-grade, colourful and vibrant. Module accents `var(--m-brief|--m-connect|--m-builder|--m-plan|--m-live|--m-keywords|--m-overview|--m-settings)`,
chart palette `var(--c1…--c8)`, `.brand-gradient`, `.glow-card`, KPI tiles with a coloured icon chip, `font-display` headings,
`tabular` numbers. Every list/chart has loading, empty and error states. Light + dark, and 375px wide. No lorem ipsum, no fake
numbers in empty states. Shared constants (scope, keyword types, the four keyword statuses and their colours, windows,
workstreams): `src/lib/seo.ts`.

## LLM — `src/server/llm.ts`
Inside an agent use **`ctx.llm({system, prompt, json?})`** → `LLMResult | null`. **`null` means no key or a failed call: you
must then return a complete document built from the computed numbers alone, with `mode: "rules"`.** Outside agents:
`runLLM({tenantId, campaignId, task, system, prompt, json})` and catch `LLMUnavailable`. Tasks: one per agent key, plus
`report` and `alert`. Prompt rules: send aggregated tables only (≤ ~60 rows each, use `clip()` from `agents/shared`), include
`briefBlock(ctx.campaign)`, prepend `STYLE` from `agents/shared` to the system prompt, ask for JSON when you need structure,
**validate every field you read** (models return wrong shapes) and fall back per-field to the code-computed value. The model
writes reasons, meaning and strategy; it never supplies a number.

## Python engine — `src/server/py.ts`, `python/scm`
`await runPy<T>("command", input, { timeoutMs, onLog })` (agents: `ctx.py("command", input, timeoutMs?)`). Each sub-package
`python/scm/<pkg>/__init__.py` exposes `COMMANDS = {"command_name": fn}` where `fn(input: dict) -> jsonable`. **Import heavy
libs (pandas, sklearn, scrapy, selenium, matplotlib) inside functions.** `from scm.util import log, safe_div, to_jsonable`;
`log("crawled 14/40 pages")` lines are the live work log the user watches. Raise with a clear message on failure. Python 3.9 —
no `match`, no `X | Y` types. Command names must be unique across packages: prefix them with your package name.
- `from scm.cluster import cluster_keywords(keywords, seeds=None, brand_terms=None)` → `{keyword: cluster}` — the one
  clustering function. Pass existing clusters as `seeds` (`ctx.prior.past.output.clusters` → name → top queries) so every
  agent uses the **same cluster names**.
- `scm.demoworld` — the demo brand's deterministic world (keywords with volumes, clusters, pages, competitors, cities,
  `position(domain, kw, days_ago)`, `ctr(pos)`, `seasonality(month)`, `h(...)`). **All demo data must derive from it** so the
  slices agree (same keywords, same positions, same pages). Read it.

## Providers — `src/server/providers/index.ts` (Connect slice builds it; everyone else calls it)
```ts
export class ProviderUnavailable extends Error { provider: "dataforseo"|"ahrefs"|"apify"|"pagespeed"; reason: "off"|"demo"|"no_key"|"rejected"|"no_credit"|"plan"|"error"; hint: string }
export async function dfs<T = unknown>(tenantId: string, path: string, payload: Record<string, unknown>, opts?: { ttlHours?: number }): Promise<{ result: T[]; cached: boolean; costUsd: number | null }>
//   path e.g. "/v3/dataforseo_labs/google/ranked_keywords/live"; payload is ONE task object; result = tasks[0].result ?? []
export async function ahrefs<T = unknown>(tenantId: string, path: string, params: Record<string, string | number | boolean>, opts?: { ttlHours?: number }): Promise<{ data: T; cached: boolean }>
//   path e.g. "/v3/site-explorer/refdomains"
export async function apifyRun<T = unknown>(tenantId: string, actor: string, input: Record<string, unknown>, opts?: { ttlHours?: number; maxItems?: number; timeoutSecs?: number }): Promise<{ items: T[]; cached: boolean }>
export async function pagespeed(tenantId: string, url: string, strategy?: "mobile" | "desktop"): Promise<{ lab: Record<string, number | null>; field: Record<string, number | null> | null; cached: boolean }>
export async function providerStatus(tenantId: string): Promise<Record<"dataforseo"|"ahrefs"|"apify", { ok: boolean; reason?: string; note?: string; balance?: number | null }>>
```
Every call is cached in `api_cache` (default ttl 7 days; never repeated for the same brand + request) and throws
`ProviderUnavailable` when `SCM_PROVIDERS=off`, when the brand is the demo brand, or when the key is missing / rejected /
out of credit / the plan does not include the endpoint. **Callers must catch it**, log the reason once
(`ctx.log`), add it to `coverage.gaps` and carry on with what they have. Calls go from TypeScript (never from Python);
Python only computes.

## Agents — `src/server/agents/types.ts`, `pipeline.ts`, `shared.ts` (read all three)
`src/server/agents/<key>/index.ts` exports `run(ctx: AgentCtx): Promise<AgentResult>` → `{ output, markdown, mode: "llm" | "rules" }`.
The 22 agents, their order, dependencies and scope gates are in `AGENT_META` (types.ts). Agents that do not read each other
run in parallel. `ctx.prior.<key>?.output` holds upstream results — **always handle absence** (failed, skipped, out of scope).
`ctx.campaign` is the brief (`Campaign` in `src/server/campaigns.ts`; helpers `brandDomain(c)`, `competitorDomains(c)`),
`ctx.geo` (`src/server/geo.ts`: countries, cities, DataForSEO location code, engines with assumed weights), `ctx.documents`,
`ctx.salesSheet`, `ctx.csv`, `ctx.py`, `ctx.llm`, `ctx.log`.
- `markdown` is the agent's document: a real strategist's write-up with headings, tables and the specific numbers, 600–1500
  words (GitHub-flavoured markdown). It is rendered in the builder and exported into the strategy report.
- `output` is structured, ≤ ~200 KB, and **must contain the keys listed for your agent below** plus the three common keys:
  - `actions: Action[]` — every recommended change, in the exact `Action` shape in types.ts (id unique within the agent with
    the agent's prefix, specific `title`, `detail` with the figures, **`how_to` = exact steps / code / copy a person follows**,
    `workstream`, `owner`, `page`, `effort_hours`, `impact {metric, value, low, high, basis}`, `priority`, `evidence_ids`).
    These become the work plan and the change document. An agent with nothing to recommend returns `[]`.
  - `evidence: Evidence[]` — what each claim rests on (`{id, kind, ref, note}`; `ref` = a URL, a query, a table+filter).
  - `coverage: { sources: string[], gaps: string[] }` — what was read, and what could not be (with the reason).
- `src/components/agents/<key>.tsx` default-exports `View({ output, campaignId })` — a rich visual summary (KPI tiles,
  charts, tables) shown above the document. Must render safely on any/partial `output`. (Currently `STUB`.)
- When `ctx.campaign.is_demo`, provider- and network-bound steps use data derived from `scm.demoworld` and say so in the log;
  all computation still runs for real through the same code path as a real brand.
- An agent must finish in a few minutes: cap crawls and provider calls by `campaign.depth` (`standard` | `deep`) and log the cap.

### Required `output` keys (downstream agents, the board, the plan and the exports read these — exact names)
- **brand** `{ summary, category:{name, dynamics[], seasonality[{month, index}], search_behaviour[]}, products[], audiences[], universe:{keywords, monthly_volume, available_clicks, brand_clicks, brand_share, leader, leader_share, median_share, basis}, leaders[{domain, name, kind:"competitor"|"publisher"|"marketplace", share, what_works[]}], what_works[], headroom:{to_median_clicks, to_leader_clicks}, site:{pages_crawled, cms_detected, method}, sources[{url,title}] }`
- **past** `{ has_data, sources:{gsc, ga4, paths:"bigquery"|"reconstructed"|"none"}, window:{from,to}, totals:{clicks, impressions, ctr, position, sessions, engaged_sessions, engagement_rate, avg_engagement_s, key_events, cvr}, monthly[{month, clicks, impressions, ctr, position, sessions, key_events}], yoy, brand_split:{brand_clicks, non_brand_clicks}, clusters[{cluster, clicks, impressions, ctr, position, trend_pct, top_queries[], top_pages[]}], keywords:{top[], low_ctr[], striking[], gained[], lost[]}, pages:{top[], decayed[], zero_click[], cannibal[{query, pages[]}]}, landing[{page, cluster, sessions, engagement_rate, avg_engagement_s, key_events, cvr}], favourites[{page, avg_engagement_s, views, why}], flows:{source, useful[{path[], sessions, cvr}], not_useful[{path[], sessions, exit_rate}], meaning[]}, sessions:{by_device[], by_city[], by_hour[], new_vs_returning}, ctr_curve[{position, ctr, impressions}], anonymised_share, update_overlay[], final_table[{cluster, keyword, landing_page, clicks, impressions, ctr, position, sessions, avg_engagement_s, key_events, cvr}], learnings[], continue[], drop[] }`
- **objective** `{ objective, primary:{kpi, baseline, target, unit}, kpis[{kpi, baseline, target, unit, monthly[{month, target}], measure, basis}], feasibility:{verdict:"achievable"|"stretching"|"not realistic", reasons[], would_need[]}, secondary[], guardrails[] }`
- **competitors** `{ competitors[{name, domain, kind:"listed"|"discovered", sov, est_traffic, keywords_top3, keywords_top10, clusters_owned[], strengths[], gaps[]}], sov:{universe_keywords, basis, overall[{domain, sov, is_brand}], by_cluster[{cluster, leader, shares:{[domain]: sov}}], brand_vs_nonbrand, by_location[], trend[{month, [domain]: sov}]}, keyword_gap:{missing[{keyword, volume, best_competitor, position}], weak[], unique[]}, cluster_ownership[{cluster, owner, brand_sov, open:boolean}], what_worked[], final_table[], learnings[] }`
- **algorithms** `{ engines[{engine, weight, basis, covered_by?, systems[{name, what, status:"confirmed"|"inferred", source}]}], directives:{keywords[], content[], technical[], backlinks[], ai[], local[], architecture[], eeat[]}, changelog[{date, engine, title, kind, official, url, brand_impact}], last_checked }`
- **keywords** `{ portfolio[{keyword, cluster, kw_type, intent, volume, difficulty, position, win_prob_top3, win_prob_top10, target_position, target_month, target_page, page_action:"improve"|"create", exp_clicks, exp_conversions, basis}], mix[{kw_type, count, share, why}], clusters[{cluster, keywords, volume, target_page, page_action}], excluded[{keyword, why}], tracked, model:{status, metrics} }` — and it fills `tracked_keywords` (portfolio first, then the brand's top owned keywords, capped at `campaign.tracked_keywords`), `kw_metrics`, and seeds `rank_history`.
- **analyser** `{ windows:{ "30": W, "60": W }, tolerance, by_cluster[] }` where `W = { from, to, prev_from, prev_to, counts:{winning, lost, retention, ai}, clicks_at_stake:{winning, lost, retention}, keywords[{keyword, cluster, status:"winning"|"lost"|"retention", ai:boolean, sub_tags[], pos_prev, pos_now, delta, url, clicks, impressions, reason, reason_basis:"evidence"|"inferred", action, strategy, priority}] }`
- **backlinks** `{ brand:{ref_domains, dr, dofollow_share, new_lost_monthly[{month, new, lost}], anchors[], link_types[], deep_link_share, toxic[], reclaim[]}, competitors[{domain, ref_domains, dr, gap}], category_patterns[], intersect[{ref_domain, dr, links_to[]}], targets[{domain, dr, relevance, why, method, priority}], velocity:{needed_per_month, basis}, plan[] }`
- **ai** `{ engines[{engine, prompts, runs, mention_rate, citation_rate, sov, basis}], prompts[{prompt, cluster, stage, engine, runs, mention_rate, citation_rate, cited_url, competitors[], accurate}], overviews[{keyword, has_overview, brand_cited}], sov_by_cluster[], trusted_sources[{domain, citations, brand_present}], readiness[{check, status:"pass"|"warn"|"fail", note}], referrals[{engine, sessions}], strategy[], targets_by_month[] }`
- **local** `{ locations[{location, score, pack_presence, avg_rank, rating, reviews, has_page, gaps[]}], scorecard[{entity, is_brand, score, components:{pack, rank, reviews, rating, pages, citations}}], category_avg, missing_pages[], grid[{location, keyword, brand_rank, leader}], plan[] }`
- **sales** `{ has_conversions, value_basis, table[{cluster, keyword_group, landing_page, clicks, sessions, engaged_sessions, key_events, cvr, leads, sales, revenue, value_per_session, reasoning, action}], quadrants:{high_traffic_low_cvr[], low_traffic_high_cvr[]}, assisted, by_device[], by_location[], limits[] }`
- **onpage** `{ inventory:{pages, by_type[], indexable}, pages[{url, page_type, cluster, words, traffic, issues[], decision:"keep"|"improve"|"merge"|"redirect"|"remove", vs_top}], gaps[{cluster, keywords[], page_to_create}], metadata:{counts:{missing_title, dup_title, long_title, missing_desc, dup_desc, missing_h1, multi_h1}, rewrites[{url, title_now, title_new, desc_now, desc_new, h1_now, h1_new}]}, alt:{images, missing, rewrites[{url, src, alt_new}]}, briefs[{id, page, page_action, keyword, cluster, intent, outline[], questions[], proof[], internal_links[], schema[], title, description}], calendar[{month, items[]}] }`
- **technical** `{ score, areas[{area, score, pass, warn, fail}], issues[{id, area, check, severity:"critical"|"high"|"medium"|"low", status:"fail"|"warn", urls_affected, sample_urls[], template, why, fix, effort_hours, risk}], wins[], schema:{found[{type, pages}], missing[{type, page_type, why, jsonld}], errors[]}, js:{templates[{template, sample_url, words_raw, words_rendered, links_raw, links_rendered, risk}]}, cwv:{field, lab[{template, url, lcp, inp, cls, ttfb}]}, platform:{cms, detected_by, limits[], suggestions[]}, vs_competitors[], crawl:{pages, rendered, method, capped} }` — and it fills `crawl_pages` (own site, `is_own = true`) which onpage / architecture / eeat / international read.
- **architecture** `{ depth[{depth, pages}], deep_targets[], orphans[], authority[{url, internal_rank}], cannibalisation[{keyword, urls[], decision, keep}], hubs[{cluster, pillar, supporting[], missing[]}], internal_links[{from, to, anchor, why}], redirects[{from, to, why}] }`
- **serp** `{ keywords[{keyword, features[], intent, page_type, ai_overview, click_opportunity, basis}], feature_counts[{feature, keywords}], winnable[{keyword, feature, how}] }`
- **eeat** `{ scorecard[{entity, is_brand, score, signals:{}}], site_signals[{signal, status, note}], brand_serp:{…}, entity[{check, status, note}], reviews[{platform, rating, count, vs_competitors}], plan[] }`
- **media** `{ surfaces[{surface, clicks, impressions, share}], image:{…}, video:{keywords_with_video, …}, discover, news, plan[] }`
- **international** `{ in_scope, markets[], structure, hreflang:{found, issues[]}, plan[] }`
- **forecast** `{ models:{win_probability:{status, metrics}, forecast:{status, metrics, method}}, monthly[{month, baseline, expected, low, high}], kpis[{kpi, baseline_total, expected_total, low, high, target, gap}], ranked_actions[{agent, action_id, title, workstream, impact, effort_hours, score}], gap_to_objective, assumptions[] }`
- **architect** `{ workstreams[{workstream, items, effort_hours, kpi}], months[{month, items, effort_hours, capacity_hours}], capacity:{content_per_month, dev_hours_per_month, fits:boolean, fit_plan_items, objective_plan_items}, measurement[{workstream, metric, shows_by}], risks[], items }` — and it fills `work_items`.
- **tracking** `{ as_of, schedule[{source, every, lag}], funnel[{stage, value, vs_baseline}], status_board:{ "30":{…counts}, "60":{…counts} }, alerts[], live:boolean }`
- **auditor** `{ reports[{agent, verdict:"passed"|"corrected"|"flagged", checks, failed, flagged[{claim, why}]}], cross_checks[{check, status, note}], totals }`

## File ownership
| Slice | Owns |
|---|---|
| **Lead (foundation)** | everything not listed below: brief, builder, overview, settings pages; `SPEC.md`; pipeline; integration |
| **S1 Connect + providers** | `src/server/connect/**` (incl. `demo.ts` STUB), `src/server/providers/**`, `src/server/schema/connect.sql`, `src/server/settings.ts`, `src/app/api/connect/**`, `src/app/api/oauth/**`, `src/app/api/settings/**`, `src/app/(app)/connect/**`, `src/app/(app)/settings/**`, `src/components/connect/**`, `python/scm/demofirst/**`, `python/tests/test_s1*.py`, `scripts/s1-*.mts`. May edit **only** `serviceKey` in `src/server/llm.ts`. |
| **S2 First-party analysis** | agents `brand, past, objective, sales` (`src/server/agents/<key>/**`, `src/components/agents/<key>.tsx`), `python/scm/{crawl,docs,brandintel,past,objective,sales}/**`, `python/tests/test_s2*.py`, `scripts/s2-*.mts` |
| **S3 Keywords** | agents `competitors, keywords, analyser, serp`, `src/server/keywords/**` (incl. `demo.ts` STUB), `src/app/api/keywords/**`, `src/app/(app)/keywords/**`, `python/scm/{competitors,kwselect,analyser,serp,winprob}/**`, `python/tests/test_s3*.py`, `scripts/s3-*.mts` |
| **S4 Site** | agents `technical, onpage, architecture, international`, `src/server/crawl/**` (incl. `demo.ts` STUB), `python/scm/{sitecrawl,technical,onpage,architecture,international}/**`, `python/tests/test_s4*.py`, `scripts/s4-*.mts` |
| **S5 Authority + AI** | agents `algorithms, backlinks, ai, local, eeat, media`, `src/server/authority/**` (incl. `demo.ts` STUB), `src/server/algo/**` (STUB), `python/scm/{algo,backlinks,aivis,local,eeat,media}/**`, `python/tests/test_s5*.py`, `scripts/s5-*.mts` |
| **S6 Plan + tracking** | agents `forecast, architect, tracking, auditor`, `src/server/tracking/**` (STUB), `src/server/{plan,reports}/**`, `src/server/schema/plan.sql`, `src/app/api/{plan,live,reports}/**`, `src/app/(app)/{plan,live}/**`, `python/scm/{forecast,planxlsx,reports,tracking,audit}/**`, `python/tests/test_s6*.py`, `scripts/s6-*.mts` |

## Cross-slice interfaces (exact — others call these)
- **S1** `src/server/connect/index.ts`: `pullAll(tenantId, {days?}) → {ok, rows:{ga4, gsc, pages, paths}, messages[]}` (GSC: up to 16
  months, day × query × page × country × device, paginated so the long tail is not truncated, plus search types image / video /
  news / discover; GA4: `ga4_rows`, `ga4_pages`, `ga4_events`, and `ga4_paths` from BigQuery when reachable else reconstructed);
  `pullFirstParty(tenantId)` (GA4 today/yesterday + latest GSC days — used hourly); `connectionSummary(tenantId) →
  [{key,label,route,status,accounts[]}]`; `src/server/connect/api.ts` keeps `pullIfStale, waitForPull, dailyPulls, reapInterruptedPulls`.
  `src/server/connect/demo.ts` `seedDemo(tenantId, campaignId)` fills `gsc_rows, ga4_rows, ga4_pages, ga4_paths, ga4_events` with 16
  months of demoworld-derived history (the GA4 key event is the test-ride enquiry).
- **S1** `src/server/providers/index.ts` — as above; and `estimateBuildCost(tenantId, campaignId) → {lines[{provider, what, units, usd}], total_usd, basis}`.
- **S3** `src/server/keywords/demo.ts` `seedDemo` fills `kw_metrics, domain_keywords, serp_rows, rank_history` for the demo brand;
  `src/server/keywords/index.ts` `statusBoard(tenantId, campaignId, window: 30 | 60) → W` (recomputed from `rank_history` +
  `gsc_rows`, used by the `/keywords` page and by S6's live dashboard and tracking tick) and `refreshRanks(tenantId, campaignId)`
  (appends today's positions for the tracked keywords: GSC always; DataForSEO only when the campaign is live).
- **S4** `src/server/crawl/demo.ts` `seedDemo` fills `crawl_pages`; `src/server/crawl/index.ts` `crawlSite(tenantId, campaignId, {maxPages, render}) → {pages, rendered, capped}` and `quickHealth(tenantId, campaignId) → {score, changed[]}` (re-checks robots.txt, sitemap and the priority pages — used by tracking daily/weekly).
- **S5** `src/server/authority/demo.ts` `seedDemo` fills `backlinks, ai_probes, local_rows`; `src/server/algo/index.ts`
  `refreshAlgoUpdates() → {added}` (Scrapy/requests over the official sources into `algo_updates`; safe to call daily).
- **S6** `src/server/tracking/index.ts` `tick(tenantId, kind: "hourly" | "report" | "daily" | "weekly")` — decides which campaigns are
  due; writes `tracking_snapshots` and `alerts`. Free refreshes (GSC, GA4, own-site checks) run for every built campaign;
  **paid refreshes (DataForSEO / Ahrefs / Apify) only when `campaigns.status = 'live'`** (the user presses "Go live" on `/live`).
- Keys: `import { serviceKey } from "@/server/llm"` → `serviceKey(tenantId, "apify" | "windsor" | "dataforseo" | "ahrefs")` (S1 extends it).
  Shared key store `~/.config/fourdm/connectors.json` (`dfs_login`, `dfs_api_key`, `ahrefs_api_key`, `apify_token`, `windsor_api_key`).

## Final report (what you send back)
≤ 250 words: what works (with the test command and its real output tail), what is unverified and why, anything you could not
do, and any change you need in a file you don't own. Report failures plainly — a wrong "all green" costs far more than an
honest gap.
