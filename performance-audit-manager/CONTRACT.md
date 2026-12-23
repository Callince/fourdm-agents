# Performance Audit Manager — engineering contract (read fully before writing code)

One application that runs a brand's full performance audit end to end: **Audit brief → Connect accounts → Run the audit
(a fixed pipeline of 11 stages, S0–S10, each ending in a gate) → campaign forensics, audience & funnel, competitors, the
next-campaign plan, the report (.docx), the board deck (.pptx), the data workbook (.xlsx) and a live dashboard.**
The product document is `SPEC.md` (the user's build document) — read the sections for your stages. Where SPEC.md names
a stack (Prefect, FastAPI, DuckDB, pymc …) **this contract wins**: the user asked for the app to be built exactly on the
lines of SEO Campaign Manager, so the architecture is that app's.

Architecture (a deliberate copy of `~/AIAgents/seo-campaign-manager`, read-only reference for house style):
Next.js **16.3** App Router + Tailwind v4 + shadcn-style components + Recharts, embedded Postgres 18 (PGlite, on its own
worker thread) with row-level security, plus a **Python engine** (`python/pam`, venv `./.venv`, Python 3.9: pandas 2.3,
numpy 2, scikit-learn 1.6, scipy, requests, bs4, lxml, openpyxl, python-docx, python-pptx, pypdf, reportlab, matplotlib 3.9, joblib).
**Not installed: statsmodels, lightgbm, shap, pymc, tfcausalimpact, easyocr, faster-whisper, sentence-transformers, duckdb** —
implement the method with numpy / scipy / scikit-learn and NAME the method actually used; never `pip install`.
App root `~/AIAgents/performance-audit-manager`, port **5100**. Env prefix `PAM_`. Session cookie `pam_session`.
In the database and the shared code an **audit is a row of `campaigns`** (the foundation's name); the UI says "audit".
The brand's ad campaigns are "campaigns" in `ad_rows` / `dim_entity`. Don't confuse the two: `campaign_id` (uuid) is always
the audit; `campaign` (text) is always an ad campaign's name.

## Design rules from the product document (binding)
1. **A fixed pipeline, not free-roaming agents.** Stages always run in the same order; a model call is one step inside a
   stage. Same data in → same numbers out. No agent loops.
2. **Every number is computed in Python or SQL.** Models only reason over numbers the code has already computed.
   **No arithmetic in a model.** Numbers reach a prompt as *cells* (id → display string) and come back as `{{cell_id}}` tokens.
3. **The numbers register.** Any figure that may be printed is first registered with `ctx.cells([...])`
   (`src/server/cells.ts`: `{id, label, value, unit, basis, low?, high?, source, as_of}` → stored with its exact display
   string). Stage markdown and every narrative string in `output` use `{{cell_id}}` for figures (plain digits are fine in
   tables you build from the same computed values through `displayOf`, but a sentence written by a model must use tokens).
   Cell ids: `<stage code>.<what>.<entity>` e.g. `S5.mei.account`, `S6.cpa.meta|vm_bofu_leads_testride`, `S8.spend.ather-energy.low`.
4. **Benchmarked two ways, never a raw number as a verdict:** against the brand's own trailing 6 months (the 6 months before
   the audit window) and against the category median from the client base (`category_benchmarks`, ≥3 brands, else "no
   category benchmark yet" — say it).
5. **Minimum-data rules.** Each model has one (SPEC §5). Below it, fall back to the simpler method **and say so** in
   `output` (`ml_models.status = 'below_minimum'`, `fallback`). Never present a heavy model's output on thin data.
6. **Every delta carries a confidence interval** (bootstrap); an interval that crosses zero is labelled "not significant".
7. **Competitor figures are modelled and say so** (SPEC §6): what is observed is exact; spend is a **range**, never a single
   figure; a metric below its accuracy target on held-out brands is "directional"; with too few calibration brands the
   metric is "not calibrated" and no spend range is shown at all. Accuracy is *measured*, never promised.
8. **First-party data goes only to Anthropic.** `ctx.llm({... firstParty: false})` only for public scraped data.
9. **Cost: three depths under a hard $2.50 cap** (`DEPTHS` in `src/lib/audit.ts`, `src/server/providers/plan.ts`,
   `budget.ts`). Honour `ctx.caps` (competitors, ads per competitor, vision count, forensic write-ups, planner model) —
   they are what the governor left after pricing the plan. Every paid call goes through `src/server/providers` (reserved
   and metered). When `ctx.llm` returns null (no key, failure, or the cap is reached) write from the computed numbers.
10. **Templated findings.** Deterministic findings ("CPA rose {{…}}, of which CPM explains {{…}}") are written from
    templates filled by code. Model tokens are spent only on judgement: the summary, the why, the plan.
11. **Recommend only.** The app never changes an ad account, a website, an audience or a budget. It writes what a person should do.
12. **Honesty.** Missing data is stated, never silently filled. A demo / synthetic row never appears for a real brand
    (fixtures only when `campaign.is_demo`; shared-store rows carry `is_demo`). A ratio with a zero denominator is `null` ("—"), never 0.
    A blocked pull, an empty source, a model below its bar — say so plainly, with the reason, in `coverage.gaps`.

## Ground rules
- **Do NOT run `next dev`, `next build`, `next start`, or anything on port 5100**, and never open `./data` — several
  engineers share this folder at the same time. The lead builds and runs the app. You verify with `npx tsc --noEmit`
  (ignore errors that are only in other slices' files; yours must be clean) and with tsx test scripts against a **scratch database**:
  `PAM_DATA_DIR=$(mktemp -d) PAM_LLM=off PAM_PROVIDERS=off PAM_AUTO_PULL=off PAM_SCHEDULER=off node --conditions=react-server --import tsx scripts/<slice>-test.mts`
  Write the variables inline exactly like that (in zsh a variable holding several assignments is NOT split).
  `scripts/_fixture.mts` → `fixture()` gives `{agencyId, tenantId, campaignId}` for the demo brand "Voltra Motors"; call the
  seeders you need yourself, e.g. `(await import("@/server/connect/demo")).seedDemo(tenantId, campaignId)`. The fixture
  deletes its scratch dir on exit; each scratch DB is 100–400 MB and the disk has under 10 GB free — never leave one behind.
  Python: `cd python && echo '<json>' | ../.venv/bin/python -m pam <command>`. Write `python/tests/test_<slice>*.py`
  runnable with `cd python && ../.venv/bin/python -m unittest tests.test_<slice>` (no network).
- **No paid or outward calls, ever, from you**: no model calls (`PAM_LLM=off`), no Apify / DataForSEO calls
  (`PAM_PROVIDERS=off` makes the provider clients throw `ProviderUnavailable`), no emails, no writes to any account.
  Never print or log a credential. Never `pkill`/`killall` by pattern — stop only a process you started, by its exact PID.
- **Only create/edit files you own** (ownership table below). Other slices are writing their files right now. Need a change
  elsewhere? Describe it in your final report; don't make it. Lead-owned and read-only for everyone:
  `src/server/{db,http,auth,vault,audit,py,tenants,campaigns,brief,geo,documents,scheduler,cells,awake,lag,steady,reset,resolve}.ts`,
  `src/server/agents/{types,pipeline,shared,data}.ts`, `src/server/providers/{budget,plan}.ts`, `src/server/demo/*`,
  `src/server/schema.sql`, `src/server/schema/{audit,run,spend}.sql`, `src/lib/*`, `src/components/ui/*`,
  `src/components/{shell,page-header,logo,providers,markdown}*`, `src/components/agents/index.tsx`, `src/server/fixer/**`,
  `src/components/fixer/**`, `src/app/globals.css`, layouts, `python/pam/{__main__,util}.py`, `CONTRACT.md`, `SPEC.md`.
  Files marked `STUB` in your ownership are placeholders — replace them completely.
- Extra tables/columns go in **your own** idempotent `src/server/schema/<slice>.sql` (files load alphabetically after
  `schema.sql`; name yours so it sorts after `audit.sql`, e.g. `b_indices.sql`), with `tenant_id uuid not null` and the RLS block:
  ```sql
  alter table X enable row level security; alter table X force row level security;
  drop policy if exists tenant_isolation on X;
  create policy tenant_isolation on X using (tenant_id = any (app_tenants())) with check (tenant_id = any (app_tenants()));
  grant select, insert, update, delete on X to app_user;
  grant usage on all sequences in schema public to app_user;
  ```

## Next.js 16 — differs from older versions
- `params` / `searchParams` / `cookies()` / `headers()` are **async** (await them). If unsure, read `node_modules/next/dist/docs/`.
- Pages under `src/app/(app)/<route>/page.tsx` are client components (`"use client"`) that fetch from `/api/*` with `useApi`.
- `path.join(process.cwd(), …)` that points into `.venv` or `python` must carry `/*turbopackIgnore: true*/` (see `src/server/py.ts`).

## Database
- `import { tx, sys, sysOne, type Q } from "@/server/db"`.
- **`tx([tenantId], async (q) => …)`** — role `app_user`, RLS on. Use it for ALL brand data. `q.q<T>(sql, params)` → rows,
  `q.one<T>` → row | null. `$1…` placeholders. `sys()` bypasses RLS — only for the shared stores (`market_*`, `algo_rules`,
  `category_benchmarks`, `calibration_points`), bootstrap and scheduler jobs.
- **Never await network, Python or a model inside a `tx()`.** Read in one tx, do the slow work outside, write in another.
  Stages run at the same time: keep transactions short.
- **Schema: `src/server/schema.sql` + `src/server/schema/audit.sql` — read `audit.sql` fully; every shared table is there
  with its writer.** Summary: first-party `ad_rows` (extended), `ad_reach`, `ad_search_terms`, `ad_keywords`,
  `ad_impression_share`, `ad_account_totals`, `ga4_rows`, `ga4_pages`, `ga4_paths`, `ga4_events`, `ga4_users`, `gsc_rows`,
  `social_rows`, `social_posts`, `crm_leads`; canonical `dim_entity`, `fact_daily`, `fact_ga4_daily`; results `index_values`,
  `cells`, `segments`, `ml_models`, `audit_history`, `exports`, `recipes`; shared `algo_rules`, `market_pulls`, `market_ads`,
  `market_posts`, `market_comments`, `market_seo`, `market_serp`, `calibration_points`, `category_benchmarks`.
- JSONB params: `JSON.stringify(obj)`. Bulk insert: `insert … select … from jsonb_to_recordset($1::jsonb) as x(col type,…)`
  in chunks of ≤2000 rows. Cast in SQL (`::int`, `::float8`, `to_char(date,'YYYY-MM-DD')`) — `count(*)`/`numeric` come back
  as strings and dates as JS Dates otherwise. After a bulk load run `analyze <table>`. PGlite has no autovacuum: prefer
  `delete … where campaign_id = $1` + insert for per-audit tables; avoid rewriting large tables needlessly.
- **Rows → pandas:** aggregate in SQL, then `const { path } = await ctx.csv(sql, params)` (temp CSV, ≤600k rows) and pass
  `path` to Python, which reads it with pandas and deletes it. Never pass more than a few thousand rows as JSON on stdin.
- Paid traffic in GA4: `ga4_rows.source_medium ~* '(cpc|ppc|paid|paidsocial|paid_social|display|cpm|video)'` or channel in
  ('Paid Search','Paid Social','Display','Paid Video','Cross-network','Paid Shopping'). The exact join of GA4 to a platform
  campaign is done ONCE, by S4, into `fact_ga4_daily` — every later stage reads that table, never re-joins.

## API routes — `src/server/http.ts`
```ts
import { z } from "zod";
import { tenantRoute, body, query, bad, notFound, unprocessable, upstream } from "@/server/http";
export const GET  = tenantRoute(async ({ auth, req }) => { const { c } = query(req); return {...}; });
export const POST = tenantRoute<{ id: string }>(async ({ req, auth, params }) => { const input = await body(req, Schema); … }, { min: "analyst" });
```
`auth.tenantId` is the active brand. Success → the resource itself (never `{data}`); failure → throw the helpers. To return a
file, return a `Response`. **Active audit:** server `import { activeCampaign } from "@/server/campaigns"` →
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
read the file before using it. Raw Recharts is allowed for a visual the kit lacks (Recharts 3 has `Sankey`, `Funnel`, `ScatterChart`, `ComposedChart`).
Open a page in `~/AIAgents/seo-campaign-manager/src` (read-only, e.g. `src/app/(app)/keywords/board.tsx`, `components/agents/past.tsx`) to see the house style.
**Design bar:** international-grade, colourful and vibrant. Module accents `var(--m-brief|--m-connect|--m-builder|--m-plan|--m-live|--m-keywords|--m-overview|--m-settings|--m-aiq|--m-fixer)`,
chart palette `var(--c1…--c8)`, `.brand-gradient`, `.glow-card`, KPI tiles with a coloured icon chip, `font-display` headings,
`tabular` numbers. Every list/chart has loading, empty and error states. Light + dark, and 375px wide. No lorem ipsum, no fake
numbers in empty states. Every modelled figure shows a "modelled" badge and its range; every index shows both benchmarks.
Shared constants (objectives, depths, platforms, verdicts, tiers, the index catalogue, pillars and weights): **`src/lib/audit.ts` — read it.**

## Models — `src/server/llm.ts`
Inside a stage use **`ctx.llm({system, prompt, json?, task?, firstParty?})`** → `LLMResult | null`. **`null` means no key, a
failed call, or the cost cap is reached: you must then return a complete document built from the computed numbers alone,
with `mode: "rules"`.** Outside stages: `runLLM({tenantId, campaignId, task, system, prompt, json, anthropicOnly})` and catch
`LLMUnavailable`. Tasks (the routing table, SPEC §8) are in `TASKS`: one per stage plus `tag_first_party`, `tag_public`,
`vision`, `verifier`, `ask_data`, `research`, `strategy_deep`. Prompt rules: aggregated tables only (≤ ~60 rows each, use
`clip()` from `agents/shared`), include `briefBlock(ctx.campaign)`, prepend `STYLE` from `agents/shared` to the system
prompt, pass figures as a `cells` map `{id: display}` and require `{{id}}` tokens back, ask for JSON when you need structure,
**validate every field you read** (models return wrong shapes) and fall back per-field to the code-written text. After a model
reply, run `fillCells()` (cells.ts) — a reply that uses an unknown token or a bare figure not in the register is rejected
for that field and the templated text is used instead (helper: `src/server/qa/guard.ts`, slice E — `guardText(text, cellMap) → {ok, text, problems[]}`).

## Python engine — `src/server/py.ts`, `python/pam`
`await runPy<T>("command", input, { timeoutMs, onLog })` (stages: `ctx.py("command", input, timeoutMs?)`). Each sub-package
`python/pam/<pkg>/__init__.py` exposes `COMMANDS = {"command_name": fn}` where `fn(input: dict) -> jsonable`. **Import heavy
libs (pandas, sklearn, scipy, matplotlib) inside functions.** `from pam.util import log, safe_div, to_jsonable`;
`log("fitted 6/12 response curves")` lines are the live work log the user watches. Raise with a clear message on failure.
Python 3.9 — no `match`, no `X | Y` types. Command names must be unique across packages: prefix them with your package name.
NaN/inf never reach JSON (`to_jsonable` handles it) — a missing value is `None`.
- `pam.demoworld` (slice A writes it first; everyone may import it) — the demo brand's deterministic world. **All demo data
  derives from it** so the slices agree. See "The demo world" below.
- `pam.stats` (slice B) — shared statistics every slice uses instead of re-implementing: `bootstrap_ci(values or (num, den) pairs, stat, n=2000, seed) → (low, high)`,
  `delta_ci(a, b, …) → {delta, low, high, significant}`, `robust_z(series)`, `stl_like(series, period=7) → {trend, seasonal, resid}`,
  `power_two_proportions(p1, mde_rel, alpha=0.05, power=0.8) → n_per_arm`, `hill(x, vmax, k, s)`, `adstock(x, decay)`,
  `piecewise_break(x, y) → {break_x, slope_before, slope_after, r2}`, `quantile_cuts(values, qs)`.

## Providers — `src/server/providers/index.ts` (slice A builds it; everyone else calls it)
```ts
export class ProviderUnavailable extends Error { provider: "dataforseo"|"apify"|"pagespeed"|"instagram"|"youtube"; reason: "off"|"demo"|"no_key"|"rejected"|"no_credit"|"plan"|"budget"|"error"; hint: string }
export async function dfs<T = unknown>(tenantId, path, payload, opts?: { ttlHours?: number }): Promise<{ result: T[]; cached: boolean; costUsd: number | null }>
export async function apifyRun<T = unknown>(tenantId, actor, input, opts?: { ttlHours?: number; maxItems?: number; timeoutSecs?: number; line?: string; estUsd?: number; memoryMbytes?: number }): Promise<{ items: T[]; cached: boolean; costUsd: number | null }>
export async function pagespeed(tenantId, url, strategy?: "mobile" | "desktop"): Promise<{ lab: Record<string, number | null>; field: Record<string, number | null> | null; cached: boolean }>
export async function igBusinessDiscovery(tenantId, username, opts?: { limit?: number }): Promise<{ profile: {followers: number|null, media_count: number|null}; media: {id, timestamp, media_type, caption, like_count, comments_count, permalink}[]; cached: boolean }>
export async function youtubeChannelVideos(tenantId, channelIdOrHandle, opts?: { limit?: number }): Promise<{ channel: {subscribers: number|null}; videos: {id, published_at, title, views, likes, comments}[]; cached: boolean }>
export async function providerStatus(tenantId): Promise<Record<"dataforseo"|"apify"|"instagram"|"youtube", { ok: boolean; reason?: string; note?: string; balance?: number | null }>>
```
Every call is cached in `api_cache` and throws `ProviderUnavailable` when `PAM_PROVIDERS=off`, when the brand is the demo
brand, or when the key is missing / rejected / out of credit — **or when the run's cost cap or the line's allowance is
reached (`reason: "budget"`)**. Callers must catch it, log the reason once (`ctx.log`), add it to `coverage.gaps`, mark the
pillar partial and carry on. Paid calls go from TypeScript (never from Python); Python only computes.
Keys: `serviceKey(tenantId, "apify" | "windsor" | "dataforseo" | "instagram" | "youtube")` (from `@/server/llm`).
Shared key store `~/.config/fourdm/connectors.json`.

## Stages — `src/server/agents/types.ts`, `pipeline.ts`, `shared.ts` (read all three)
`src/server/agents/<key>/index.ts` exports `run(ctx: AgentCtx): Promise<AgentResult>` →
`{ output, markdown, mode: "llm" | "rules", gate }`. The 11 stages, their order and dependencies are in `AGENT_META`.
`ctx.prior.<key>?.output` holds upstream results — **always handle absence**. `ctx.campaign` is the brief (`Campaign` in
`src/server/campaigns.ts`; helpers `brandDomain`, `competitorDomains`, `competitorKey`, `currencyOf`), `ctx.currency`,
`ctx.geo`, `ctx.caps`, `ctx.documents`, `ctx.leadSheet`, `ctx.csv`, `ctx.py`, `ctx.cells`, `ctx.llm`, `ctx.log`, `ctx.stopped()`.
- **`gate`** (`Gate` in types.ts): what the stage checked before handing on. `hard: true, passed: false` **stops the run**
  with `reason` — a full, plain sentence naming the cause and what the user should do (they can fix it and Resume, or
  Override; an override is printed in the report). Use a hard failure only where SPEC says the run must not carry a bad
  number forward; everything else is a soft flag (`hard: false`) that travels into the report. Always fill `checks[]`.
- `markdown` is the stage's document: a real auditor's write-up with headings, tables and the specific figures, 400–1200
  words (GitHub-flavoured). It is rendered on the audit page and reused by the report. Figures as `{{cell_id}}` tokens or
  through `displayOf`.
- `output` is structured, ≤ ~200 KB, and **must contain the keys listed for your stage below** plus the common keys:
  - `actions: Action[]` — every recommended change, in the exact `Action` shape in types.ts. May be `[]`.
  - `evidence: Evidence[]` — what each claim rests on. External claims carry `url` and `pulled` (date).
  - `coverage: { sources: string[], gaps: string[] }` — what was read, and what could not be (with the reason).
- `src/components/agents/<key>.tsx` default-exports `View({ output, campaignId })` — a rich visual summary (KPI tiles,
  charts, tables) shown above the document. Must render safely on any/partial `output`. (Currently `STUB`.)
- When `ctx.campaign.is_demo`, provider- and network-bound steps use data derived from `pam.demoworld` and say so in the log;
  all computation still runs for real through the same code path as a real brand.
- **Speed:** a stage should finish in seconds to a couple of minutes on the demo brand (a full demo run under ~2 minutes with
  models off). Aggregate in SQL, vectorise in pandas, never loop row by row over daily facts, cap model prompts.

### Required `output` keys (downstream stages, the pages and the exports read these — exact names)
- **brief (S0)** `{ intake:{brand, category, geography, objective_type, objective, window:{start,end,days}, budget, competitors[], kpis_promised[], audit_question}, understanding:{product_truth, price_tier, audience, tension, category_dynamics[], basis:"model"|"brief"}, missing[], questions[] }`
  — gate (hard): objective type and the audit window are set (window ≥ 14 days, end ≥ start, end not in the future).
- **algorithms (S1)** `{ rules[{rule_key, platform, area, title, statement, check_def, source_title, source_url, as_of, age_days, stale, basis}], stale_count, platforms[], checks_for_s5[{rule_key, platform, metric, level, op, threshold, window_days}], kb_version, last_refresh }`
  — gate (soft): any rule older than 90 days is flagged.
- **ingest (S2)** `{ sources[{key, label, platform, status:"ready"|"missing"|"empty"|"error", route, accounts[], rows, from, to, note}], window:{from,to}, history_from, currency, reconciliation[{platform, account_id, month, detail_spend, platform_total, diff_pct, passed}], ga4_vs_clicks[{platform, clicks, ga4_sessions, ratio}], ga4_depth:"aggregate"|"user_level"|"none", crm:{rows, source}, missing_sources[{key, label, impact}], modelled_needed[], attribution_sources:{platform, ga4, crm} }`
  — gates: (hard) at least one paid platform has spend rows inside the audit window; (hard) for every account-month where the
  platform total is known, |detail − total| ≤ 1%; (soft) GA4 paid sessions vs platform clicks reported; (soft) missing sources listed.
- **market (S3)** `{ pulls[{competitor, key, kind, items, cached, cost_usd, ok, note, source}], brand_footprint:{meta_ads, google_ads, source}, cache_hits, partial:boolean, canary:{ok, note}, seo:{domains, source}, serp:{keywords, date} }`
  — gate (soft): a competitor pull that failed marks the competitor pillar partial; the run goes on.
- **features (S4)** `{ entities:{campaigns, adsets, ads}, platforms[{platform, campaigns, spend}], parse:{by_method:{convention, rules, model, settings}, classified_spend_share, unsure[{entity_key, campaign, why}]}, currency:{audit, converted[{from, rate, basis}]}, timezone, attribution:{note, windows:{}}, ga4_match:{matched_spend_share, by_match:{}}, window:{from,to,days}, history:{from,to,days}, totals:{spend, impressions, clicks, results, result_name} }`
  — writes `dim_entity`, `fact_daily`, `fact_ga4_daily`. Gate (hard): ≥ 90% of in-window spend sits on campaigns with a funnel stage.
- **indices (S5)** `{ score:{value, objective_type, pillars[{pillar, label, score, weight, indices[]}], cell_id}, account[{index_key, label, value, unit, display, benchmark_own, benchmark_category, score, status, ci_low, ci_high, significant, basis, reason_na, cell_id, tells}], by_platform[…], campaigns[{entity_key, platform, campaign, funnel_stage, spend, results, cpa, score, indices:{[index_key]:{value, display, status, score}}}], na[{index_key, label, reason}], benchmarks:{own:{from,to}, category:{available, brands, note}}, recipes[{key,label,value}] }`
  — writes `index_values`. Gate (soft→listed): every catalogue index is computed or has `reason_na`.
- **forensics (S6)** `{ campaigns[{entity_key, platform, campaign, funnel_stage, verdict:"scale"|"fix"|"stop"|"insufficient", confidence:"high"|"medium"|"low", score, rank, spend, results, cpa, cpa_prev, cpa_change_pct, decomposition:{cpm_pts, ctr_pts, cvr_pts, total_pct, ci_low, ci_high, significant, period:{a:{from,to}, b:{from,to}}}, drivers[], lever:"cpm"|"ctr"|"cvr"|null, could_save, could_save_cell, why, better, written:boolean, cells:{}}], ranked[entity_key], strengths[], weaknesses[], anomalies[{date, platform, campaign, metric, z, note}], side_by_side:{platform_conversions, ga4_key_events, crm_leads, note} }`
  — `actions` here are the **course corrections to make now**. Gate (soft): every verdict has a confidence label.
- **audience (S7)** `{ depth:"aggregate"|"user_level", tiers:{method, cutoffs:{}, overall:{bounced, browsing, evaluating, high_intent}, by_campaign[{entity_key, platform, campaign, sessions, bounced, browsing, evaluating, high_intent, ids}], by_platform[…]}, funnel:{stages[{stage, label, value, rate_from_prev, benchmark_own, benchmark_category, gap_pts}], worst_stage, leak_index, by_platform[…], by_campaign[…]}, paths:{source:"bigquery"|"reconstructed"|"none", nodes[{name}], links[{source, target, value}], note}, segments[{key, name, definition, size, size_basis, recency_days, destination, use_next}], overlap[{a, b, pct, rule}], attribution:{available, method, channels[{channel, removal_effect, ga4_share}], note}, lookalike:{status, auc, drivers[{feature, direction, importance}], note}, reading }`
  — writes `segments`. Gate (soft): the depth is stated; any pair of segments overlapping > 10% carries an exclusion rule.
- **competitors (S8)** `{ competitors[{name, key, domain, meta:{active_ads, total_ads, new_per_week, run_days_median, formats:{}, placements:{}}, google:{active_ads, formats:{}}, organic:{platforms[{platform, posts, engagement_rate, followers}]}, themes[{theme, share}], offers[], hooks[], tone, spend:{low, high, basis:"modelled", shown:boolean, why_not}, rank:{value, shown:boolean}, traffic:{low, high, basis:"modelled"}, completeness}], brand:{…same shape, from first-party}, sov:{ad[{name, share, is_brand}], search[…], social[…]}, accuracy:{activity:{target, measured, label}, themes:{…}, pairwise:{…}, spend_band:{…}, traffic:{…}}, model:{status:"ready"|"not_calibrated"|"paused", n_brands, method, validation:"leave-one-brand-out", pairwise_accuracy, band_coverage, mape}, partial:boolean, notice }`
  — gate (soft): a metric that misses its target on held-out brands is shown as directional; drift > 10 points pauses it.
- **strategy (S9)** `{ lessons[{lesson, evidence_cells[]}], kpi_tree:{objective, north_star:{kpi, baseline, target, unit, cells:{}}, branches[{kpi, baseline, target, unit, driver_of, basis}]}, budget:{total, currency, method:"mmm"|"response_curves"|"proportional", minimum_note, split[{platform, funnel_stage, share, amount, expected_results, marginal_cpa, basis}], curves[{channel, vmax, k, s, r2, points, saturation_spend}], vs_last[{platform, was, now}]}, test_plan[{id, hypothesis, metric, baseline, mde_rel, sample_per_arm, duration_days, budget}], audiences[{segment, role, platform, exclusions[]}], creative_direction[{theme, why, formats[], evidence}], cadence:{weekly[], kill_rules[], scale_rules[], alerts[{metric, threshold}]}, causal:{method, status, effect, ci_low, ci_high, note}, next_window:{start,end} }`
  — `actions` = next-campaign actions + the course corrections carried from S6. Gate (hard): the split sums to the budget (±1) and every target traces to a baseline cell.
- **report (S10)** `{ files[{id, kind, filename, size}], qa:{passed, numbers_checked, mismatches[{where, figure}], unsourced[{where, claim}], tone[{where, issue}], charts[{name, ok, issue}], modelled_unlabelled[]}, summary, sections[{id, title, markdown}], overridden_gates[{stage, gate, by, at}], stale_rules[], sources[{title, url, pulled}] }`
  — writes `exports`, `audit_history`. Gate (hard): the QA gate — a number mismatch blocks the export.

## The demo world (`python/pam/demoworld.py`, slice A) — what a full demo run must show
"Voltra Motors", electric scooters, objective **leads** (test-ride enquiries), INR, audit window = the six full months that
ended last month (`src/server/demo/brief.ts`), with the six months before it as history. Twelve ad campaigns whose names
follow `VM_<Funnel>_<Objective>_<Theme>_<Audience>_<Geo>`; each has a designed character the audit should find:

| Campaign (platform) | Designed character → what the audit should conclude |
|---|---|
| `VM_TOFU_Awareness_S2-Launch-Video_Broad_IN-5Cities` (meta) | healthy reach, frequency saturates late in the flight; brand-search lift visible in GSC during its flights |
| `VM_MOFU_Traffic_S2-Range_Interest-EV_BLR-CHN` (meta) | good CTR, sessions mostly "evaluating" — feeds retargeting |
| `VM_BOFU_Leads_TestRide_LAL-1pc_BLR` (meta) | best CPL, high qualified rate → **scale** |
| `VM_BOFU_Leads_TestRide_RTG-30d_All` (meta) | efficient but small; frequency high → scale carefully |
| `VM_BOFU_Leads_Exchange-Offer_Broad_HYD-PUN` (meta) | 14 ad sets on a small budget, most never exit learning; CPM rose mid-window → **fix** (fragmentation, CPM effect dominates the CPA rise) |
| `VM_MOFU_Engagement_Reels_Students_KOC` (meta) | cheap clicks, clicks ≫ GA4 sessions, bounced tier dominant, leads unqualified → **stop** |
| `VM_Search_Brand_Exact_IN` (google_ads) | high QS, high impression share → keep |
| `VM_Search_NonBrand_EV-Scooter_IN-5Cities` (google_ads) | ~25% of spend on zero-conversion irrelevant terms; share lost to rank → **fix** (search waste) |
| `VM_Search_Competitor_Conquest_IN` (google_ads) | low QS, high CPA → stop or fix |
| `VM_PMax_Leads_TestRide_IN` (google_ads) | volume, lead quality below Meta lookalike |
| `VM_YouTube_Awareness_Instream_IN-5Cities` (google_ads) | reach + brand search lift |
| `VM_Display_RTG_30d_IN` (google_ads) | creative fatigue: CTR decays with cumulative frequency |

Each has 1–14 ad sets and 2–6 creatives (image / video / carousel) with headline text. GA4 carries the same campaign names
in `campaign` (utm_campaign) for most, one campaign with a mismatched utm (normalised match), and one untagged (unmatched).
A lead sheet (`crm_leads`) with qualified / won flags by utm_campaign. Organic IG/FB/YouTube rows. Five named competitors
(the brief's) with public ad footprints, plus a **synthetic calibration panel of 14 other "client" brands** (slice D,
`is_demo = true`) so the spend model can be fitted and validated in demo mode. Deterministic: same seed → same rows.

## File ownership
| Slice | Owns |
|---|---|
| **Lead** | everything not listed below: schema, pipeline, governor, cells, brief/audit model, demo brief, scheduler, Code Fixer, integration, service |
| **A · Connect + ingest (S2)** | `src/server/connect/**` (incl. `demo.ts`), `src/server/providers/{index,keys,estimate}.ts`, `src/server/apify.ts`, `src/server/settings.ts`, `src/server/llm.ts`, `src/server/llm-peers.ts`, `src/server/schema/connect.sql`, `src/app/api/{connect,oauth,settings}/**`, `src/app/(app)/{connect,settings}/**`, `src/components/connect/**`, stage `ingest` (`src/server/agents/ingest/**`, `src/components/agents/ingest.tsx`), `python/pam/demoworld.py`, `python/pam/{demofirst,ingest}/**`, `python/tests/test_a*.py`, `scripts/{a-,s1-,rowstream-,steady-,windsor-steady-,store-spans-}*` |
| **B · Features, indices, forensics (S4–S6)** | stages `features, indices, forensics` (server + view), `src/server/{features,indices,forensics,benchmarks}/**`, `src/server/schema/b_*.sql`, `src/app/api/forensics/**`, `src/app/(app)/campaigns/**`, `python/pam/{stats,features,indices,forensics}/**`, `python/tests/test_b*.py`, `scripts/b-*` |
| **C · Audience & funnel (S7)** | stage `audience` (server + view), `src/server/audience/**`, `src/server/schema/c_*.sql`, `src/app/api/audience/**`, `src/app/(app)/audience/**`, `python/pam/{audience,attribution,lookalike}/**`, `python/tests/test_c*.py`, `scripts/c-*` |
| **D · Brief, algorithms, market, competitors (S0, S1, S3, S8)** | stages `brief, algorithms, market, competitors` (server + view), `src/server/{market,algo}/**`, `src/server/schema/d_*.sql`, `src/app/api/competitors/**`, `src/app/(app)/competitors/**`, `python/pam/{brand,algo,market,tagging,spendmodel,demomarket}/**` (a package or a module), `python/tests/test_d*.py`, `scripts/d-*` |
| **E · Strategy, report, QA, dashboard, ask (S9, S10)** | stages `strategy, report` (server + view), `src/server/{strategy,report,qa,ask,dashboard}/**`, `src/server/schema/e_*.sql`, `src/app/api/{plan,exports,dashboard,ask}/**`, `src/app/(app)/{plan,dashboard,ask}/**`, `python/pam/{curves,planner,causal,reportdocx,reportpptx,reportxlsx,charts,qa}/**`, `tone.md`, `python/tests/test_e*.py`, `scripts/e-*` |
| **F · Front pages** | `src/app/(app)/{brief,builder,overview}/**`, `src/app/api/{brief,overview}/**`, `src/components/{brief,builder,overview}/**`, `scripts/f-*` |

## Cross-slice interfaces (exact — others call these)
- **A** `src/server/connect/index.ts`: `pullAll(tenantId, {days?}) → {ok, rows:{…per table}, messages[]}`; `connectionSummary(tenantId) → [{key,label,route,status,accounts[]}]`;
  `src/server/connect/api.ts` keeps `pullIfStale, waitForPull, dailyPulls, reapInterruptedPulls, windsorHeartbeat, retryOwed`.
  `src/server/connect/demo.ts` `seedDemo(tenantId, campaignId)` fills every first-party table for the demo brand (12 months) from `pam.demoworld`.
  `src/server/connect/leads.ts` `loadLeadSheet(tenantId, campaignId) → {rows, columns_mapped, unmapped[]}` parses the uploaded lead sheet into `crm_leads`.
- **B** `python/pam/stats` (above); `src/server/benchmarks/index.ts` `refreshCategoryBenchmarks()` and `categoryBenchmark(category, geo, platform, funnel_stage, metric) → {median, p25, p75, brands} | null`;
  `src/server/indices/index.ts` `indexTable(tenantId, campaignId, level?) → rows of index_values with labels` and `auditScore(tenantId, campaignId) → {value, pillars[]} | null`.
- **C** `src/server/audience/index.ts` `funnelFor(tenantId, campaignId, {platform?, entity_key?}) → funnel` and `segmentsFor(tenantId, campaignId)`.
- **D** `src/server/market/cache.ts` `cacheState(campaign) → CacheState`; `src/server/market/demo.ts` `seedDemo`; `src/server/algo/index.ts` `ensureRules()`, `refreshRules()`, `rulesFor(platforms[]) → rules`;
  `src/server/market/calibrate.ts` `recalibrate()`; `src/server/market/index.ts` `marketFor(campaign) → {ads, posts, seo, serp}` (reads the shared stores for the audit's competitors).
- **E** `src/server/qa/guard.ts` `guardText(text, cells: Map<string,{display:string}>) → {ok, text, problems[]}` (fills tokens, rejects bare figures that match no cell);
  `src/server/report/index.ts` `buildExports(tenantId, campaignId, kinds[]) → files`; `src/server/dashboard/index.ts` `dashboardFor(tenantId, campaignId, filters)`.
- **Lead** `ctx.cells`, `getCells(tenantId, campaignId, stage?)`, `fillCells`, `displayOf` (`src/server/cells.ts`); `planFor(campaign)`, `startBuild`, `controlBuild` (`pipeline.ts`).

## Final report (what you send back)
≤ 250 words: what works (with the test command and its real output tail), what is unverified and why, anything you could not
do, and any change you need in a file you don't own. Report failures plainly — a wrong "all green" costs far more than an
honest gap.
