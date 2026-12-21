# Brand Measurement Manager — engineering contract (read fully before writing code)

A brand measurement application built on a reusable foundation: **Measurement brief → Connect accounts → Refresh data
(a fixed pipeline of 3 stages, S0–S2, each ending in a gate) → measurement modules that read the canonical layer, plus an
ask-the-data console.** The foundation was forked from Performance Audit Manager and pruned to the parts every
measurement module needs: sign-in and workspaces, the key vault, settings and model routing, documents, the brief,
first-party connections and pulls (Windsor.ai, the lead sheet), demo data, the numbers register, the cost governor, the
scheduler, exports, Code Fixer.

| Stage | Key | What it leaves behind |
|---|---|---|
| S0 | `brief` | the checked brief and brand understanding (`agent_runs.output`, cells `S0.*`) |
| S1 | `ingest` | first-party tables reconciled against the platforms' own totals (`ad_rows`, `ad_reach`, `ga4_rows`, `gsc_rows`, …; cells `S1.*`) |
| S2 | `features` | the canonical layer: `dim_entity`, `fact_daily`, `fact_ga4_daily` (cells `S2.*`) |

Measurement modules live in `src/server/measure/**` (and `src/server/council/**`), with their own schema files
`src/server/schema/m_*.sql`; they read the tables above and never re-pull or re-join first-party data.

Architecture: Next.js **16.3** App Router + Tailwind v4 + shadcn-style components + Recharts, embedded Postgres 18
(PGlite, on its own worker thread) with row-level security, plus a **Python engine** (`python/bmm`, venv `./.venv`, Python 3.9: pandas 2.3,
numpy 2, scikit-learn 1.6, scipy, requests, bs4, lxml, openpyxl, python-docx, python-pptx, pypdf, reportlab, matplotlib 3.9, joblib).
**Not installed: statsmodels, lightgbm, shap, pymc, tfcausalimpact, easyocr, faster-whisper, sentence-transformers, duckdb** —
implement the method with numpy / scipy / scikit-learn and NAME the method actually used; never `pip install`.
App root `~/AIAgents/brand-measurement-manager`, port **5140**. Env prefix `BMM_`. Session cookie `bmm_session`.
In the database and the shared code a **measurement brief is a row of `campaigns`** (the foundation's name); the UI says
"measurement brief". The brand's ad campaigns are "campaigns" in `ad_rows` / `dim_entity`. Don't confuse the two:
`campaign_id` (uuid) is always the brief; `campaign` (text) is always an ad campaign's name.

## Ground rules
- **Do NOT run `next dev`, `next build`, `next start`, or anything on port 5140**, and never open `./data` — several
  engineers share this folder at the same time. The lead builds and runs the app. You verify with `npx tsc --noEmit`
  (ignore errors that are only in other slices' files; yours must be clean) and with tsx test scripts against a **scratch database**:
  `BMM_DATA_DIR=$(mktemp -d) BMM_LLM=off BMM_PROVIDERS=off BMM_AUTO_PULL=off BMM_SCHEDULER=off node --conditions=react-server --import tsx scripts/<slice>-test.mts`
  Write the variables inline exactly like that (in zsh a variable holding several assignments is NOT split).
  `scripts/_fixture.mts` → `fixture()` gives `{agencyId, tenantId, campaignId}` for the demo brand "Voltra Motors"; call the
  seeders you need yourself, e.g. `(await import("@/server/connect/demo")).seedDemo(tenantId, campaignId)`. The fixture
  deletes its scratch dir on exit; each scratch DB is 100–400 MB and the disk has under 10 GB free — never leave one behind.
  Python: `cd python && echo '<json>' | ../.venv/bin/python -m bmm <command>`. Write `python/tests/test_<slice>*.py`
  runnable with `cd python && ../.venv/bin/python -m unittest tests.test_<slice>` (no network).
- **No paid or outward calls, ever, from you**: no model calls (`BMM_LLM=off`), no Apify / DataForSEO calls
  (`BMM_PROVIDERS=off` makes the provider clients throw `ProviderUnavailable`), no emails, no writes to any account.
  Never print or log a credential. Never `pkill`/`killall` by pattern — stop only a process you started, by its exact PID.
- **Only create/edit files you own** (the foundation is shared; measurement modules own `src/server/measure/**`, `src/server/council/**`, `src/server/schema/m_*.sql`). Need a change
  elsewhere? Describe it in your final report; don't make it. Lead-owned and read-only for everyone:
  `src/server/{db,http,auth,vault,audit,py,tenants,campaigns,brief,geo,documents,scheduler,cells,awake,lag,steady,reset,resolve}.ts`,
  `src/server/agents/{types,pipeline,shared,data}.ts`, `src/server/providers/{budget,plan}.ts`, `src/server/demo/*`,
  `src/server/schema.sql`, `src/server/schema/{audit,run,spend}.sql`, `src/lib/*`, `src/components/ui/*`,
  `src/components/{shell,page-header,logo,providers,markdown}*`, `src/components/agents/index.tsx`, `src/server/fixer/**`,
  `src/components/fixer/**`, `src/app/globals.css`, layouts, `python/bmm/{__main__,util}.py`, `CONTRACT.md`.
- Extra tables/columns go in **your own** idempotent `src/server/schema/<slice>.sql` (files load alphabetically after
  `schema.sql`; name yours so it sorts after `audit.sql`, e.g. `m_reach.sql`), with `tenant_id uuid not null` and the RLS block:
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
  `social_rows`, `social_posts`, `crm_leads`; canonical `dim_entity`, `fact_daily`, `fact_ga4_daily`; results (schema kept from the fork; the stages that wrote some of these were removed) `index_values`,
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
  campaign is done ONCE, by S2, into `fact_ga4_daily` — every later stage reads that table, never re-joins.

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
Shared constants (objectives, depths, platforms, funnel stages, the cost cap): **`src/lib/audit.ts` — read it.**

## Models — `src/server/llm.ts`
Inside a stage use **`ctx.llm({system, prompt, json?, task?, firstParty?})`** → `LLMResult | null`. **`null` means no key, a
failed call, or the cost cap is reached: you must then return a complete document built from the computed numbers alone,
with `mode: "rules"`.** Outside stages: `runLLM({tenantId, campaignId, task, system, prompt, json, anthropicOnly})` and catch
`LLMUnavailable`. Tasks (the routing table) are in `TASKS`: one per stage (`brief`, `ingest`, `features`) plus `tag_first_party`, `tag_public`,
`vision`, `verifier`, `ask_data`, `research`, `alert`, `doc_analysis`. Prompt rules: aggregated tables only (≤ ~60 rows each, use
`clip()` from `agents/shared`), include `briefBlock(ctx.campaign)`, prepend `STYLE` from `agents/shared` to the system
prompt, pass figures as a `cells` map `{id: display}` and require `{{id}}` tokens back, ask for JSON when you need structure,
**validate every field you read** (models return wrong shapes) and fall back per-field to the code-written text. After a model
reply, run `fillCells()` (cells.ts) — a reply that uses an unknown token or a bare figure not in the register is rejected
for that field and the templated text is used instead (helper: `src/server/qa/guard.ts`, slice E — `guardText(text, cellMap) → {ok, text, problems[]}`).

## Python engine — `src/server/py.ts`, `python/bmm`
`await runPy<T>("command", input, { timeoutMs, onLog })` (stages: `ctx.py("command", input, timeoutMs?)`). Each sub-package
`python/bmm/<pkg>/__init__.py` exposes `COMMANDS = {"command_name": fn}` where `fn(input: dict) -> jsonable`. **Import heavy
libs (pandas, sklearn, scipy, matplotlib) inside functions.** `from bmm.util import log, safe_div, to_jsonable`;
`log("fitted 6/12 response curves")` lines are the live work log the user watches. Raise with a clear message on failure.
Python 3.9 — no `match`, no `X | Y` types. Command names must be unique across packages: prefix them with your package name.
NaN/inf never reach JSON (`to_jsonable` handles it) — a missing value is `None`.
- `bmm.demoworld` (slice A writes it first; everyone may import it) — the demo brand's deterministic world. **All demo data
  derives from it** so the slices agree.
- `bmm.stats` (slice B) — shared statistics every slice uses instead of re-implementing: `bootstrap_ci(values or (num, den) pairs, stat, n=2000, seed) → (low, high)`,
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
Every call is cached in `api_cache` and throws `ProviderUnavailable` when `BMM_PROVIDERS=off`, when the brand is the demo
brand, or when the key is missing / rejected / out of credit — **or when the run's cost cap or the line's allowance is
reached (`reason: "budget"`)**. Callers must catch it, log the reason once (`ctx.log`), add it to `coverage.gaps`, mark the
pillar partial and carry on. Paid calls go from TypeScript (never from Python); Python only computes.
Keys: `serviceKey(tenantId, "apify" | "windsor" | "dataforseo" | "instagram" | "youtube")` (from `@/server/llm`).
Shared key store `~/.config/fourdm/connectors.json`.

## Stages — `src/server/agents/types.ts`, `pipeline.ts`, `shared.ts` (read all three)
`src/server/agents/<key>/index.ts` exports `run(ctx: AgentCtx): Promise<AgentResult>` →
`{ output, markdown, mode: "llm" | "rules", gate }`. The 3 stages, their order and dependencies are in `AGENT_META`.
`ctx.prior.<key>?.output` holds upstream results — **always handle absence**. `ctx.campaign` is the brief (`Campaign` in
`src/server/campaigns.ts`; helpers `brandDomain`, `competitorDomains`, `competitorKey`, `currencyOf`), `ctx.currency`,
`ctx.geo`, `ctx.caps`, `ctx.documents`, `ctx.leadSheet`, `ctx.csv`, `ctx.py`, `ctx.cells`, `ctx.llm`, `ctx.log`, `ctx.stopped()`.
- **`gate`** (`Gate` in types.ts): what the stage checked before handing on. `hard: true, passed: false` **stops the run**
  with `reason` — a full, plain sentence naming the cause and what the user should do (they can fix it and Resume, or
  Override). Use a hard failure only where the run must not carry a bad
  number forward; everything else is a soft flag (`hard: false`). Always fill `checks[]`.
- `markdown` is the stage's document: a real analyst's write-up with headings, tables and the specific figures, 400–1200
  words (GitHub-flavoured). It is rendered on the Refresh data page. Figures as `{{cell_id}}` tokens or
  through `displayOf`.
- `output` is structured, ≤ ~200 KB, and must contain the common keys:
  - `actions: Action[]` — every recommended change, in the exact `Action` shape in types.ts. May be `[]`.
  - `evidence: Evidence[]` — what each claim rests on. External claims carry `url` and `pulled` (date).
  - `coverage: { sources: string[], gaps: string[] }` — what was read, and what could not be (with the reason).
- `src/components/agents/<key>.tsx` default-exports `View({ output, campaignId })` — a rich visual summary (KPI tiles,
  charts, tables) shown above the document. Must render safely on any/partial `output`.
- When `ctx.campaign.is_demo`, provider- and network-bound steps use data derived from `bmm.demoworld` and say so in the log;
  all computation still runs for real through the same code path as a real brand.
- **Speed:** a stage should finish in seconds to a couple of minutes on the demo brand (a full demo run under ~2 minutes with
  models off). Aggregate in SQL, vectorise in pandas, never loop row by row over daily facts, cap model prompts.

## Adding a stage
Add the key to `AGENT_ORDER` and `AGENT_META` (types.ts), a route in `TASKS` (llm.ts), a module
`src/server/agents/<key>/index.ts` exporting `run(ctx)`, its loader in `MODULES` (pipeline.ts), a plan line in
`src/server/providers/plan.ts` if it calls a model, and a view in `src/components/agents/index.tsx`.

## Outside a stage
- Python: `runPy<T>(command, input, { timeoutMs, onLog, signal })` from `@/server/py`.
- A query handed to Python as a CSV: `exportCsv(tenantId, sql, params) → { path, rows }` from `@/server/agents/data` (remove the file afterwards; `withCleanup` in `@/server/features/fx`).
- Models: `runLLM({ tenantId, campaignId, task, system, prompt, json, anthropicOnly })` from `@/server/llm`; catch `LLMUnavailable`.
- The active brief: `activeCampaign(tenantId, id?)` from `@/server/campaigns`.
- Files for download: `saveExport`, `listExports`, `exportFile`, `exportDir` in `@/server/exports` (table `exports`, served by `/api/exports`).
- Shared UI bits for platform and funnel-stage labels: `src/components/agents/parts.tsx`.

## Demo data
`src/server/demo` creates the demo brand ("Voltra Motors") and its brief (`demoBrief()`: six full months ending last
month); `src/server/connect/demo.ts` `seedDemo(tenantId, campaignId)` loads twelve months (the window and the six months
before it) of every first-party table from `bmm.demofirst`, which derives from `bmm.demoworld`. Smoke test:
`scripts/foundation-test.mts`.
