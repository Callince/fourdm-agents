# Performance Campaign Manager — engineering contract (read fully before writing code)

An agentic performance-marketing workflow: **Brief form → Connect accounts → Campaign builder (9 agents) →
media plan (.xlsx) → live first-party funnel**, plus a **separate lead-classification (ML) dashboard**.
Architecture is a deliberate copy of Audience+ (`~/AIAgents/audience-plus` — read it for patterns, never edit it):
Next.js **16.3** App Router + Tailwind v4 + shadcn-style components + Recharts, embedded Postgres 18 (PGlite) with
row-level security, plus a **Python engine** (`python/pcm`, venv `./.venv`: pandas 2.3, numpy 2, scikit-learn 1.6,
Scrapy 2.13, Selenium 4.36, python-docx, python-pptx, pypdf, openpyxl, requests, bs4, lxml).
App root `~/AIAgents/campaign-manager`, port **5050**.

## Ground rules
- **Do NOT run `next dev`, `next build`, `next start`, or anything on port 5050**, and never open `./data` — several
  engineers share this folder. The lead builds and runs the app. You verify with `npx tsc --noEmit` (ignore errors
  that are only in other slices' files) and with tsx test scripts against a **scratch database**:
  `PCM_DATA_DIR=$(mktemp -d) PCM_LLM=off node --conditions=react-server --import tsx scripts/<slice>-test.mts`
  (`scripts/_fixture.mts` → `fixture()` gives `{agencyId, tenantId, campaignId}` for the demo brand "Voltra Motors").
  Python: `cd python && echo '<json>' | ../.venv/bin/python -m pcm <command>`. Write a `python/tests/test_<slice>.py`
  runnable with `../.venv/bin/python -m unittest` (no network).
- **No paid or outward calls in tests**: no LLM calls (`PCM_LLM=off` forces the no-model path), no Apify runs, no
  writes to any ad platform, no emails. Read-only calls to public web pages and read-only Windsor calls (Connect
  slice only, tiny date ranges) are fine. Never print or log a credential. Don't `pip install` — if you need a
  package that isn't in the venv, say so in your report and degrade gracefully.
- **Only create/edit files you own** (ownership table below). Need a change elsewhere? Describe it in your final
  report; don't make it. Shared foundation is read-only: `src/server/{db,http,auth,vault,audit,llm,py,tenants,campaigns}.ts`,
  `src/server/agents/{types,pipeline}.ts`, `src/server/demo/*`, `src/server/schema.sql`, `src/lib/*`,
  `src/components/ui/*`, `src/components/{shell,page-header,logo,providers}*`, `src/app/globals.css`, layouts,
  `python/pcm/{__main__,util}.py`.
- **Honesty rules (non-negotiable — these are what this product is judged on):**
  1. Every number shown is computed in code (Python/pandas or SQL) from stored rows. A model never invents,
     rounds, or "estimates" a figure that is presented as measured. Ratios with a zero denominator are absent
     (`null` → shown as "—"), never 0.
  2. Anything not measured is labelled: `basis: "observed" | "estimated" | "assumed"` travels with the value and
     the UI shows it. Competitor spend, CPC, CPM and CPL are **not public** — they are estimates with a stated
     method and a range, never a single confident figure.
  3. Missing data is stated ("No Google Ads account connected — this section is empty"), never silently filled.
     A demo/synthetic row never appears for a real brand: demo fixtures are used **only when `campaign.is_demo`**.
  4. No fabricated success: if a crawl was blocked, a source returned nothing, or an accuracy target was missed,
     the output says so plainly, with the reason.

## Next.js 16 — differs from older versions
- `params` / `searchParams` / `cookies()` / `headers()` are **async** (await them).
- If unsure about an API, read `node_modules/next/dist/docs/`.
- Pages under `src/app/(app)/<route>/page.tsx` are client components (`"use client"`) that fetch from `/api/*` with
  `useApi` — the pattern used across Audience+ (e.g. `~/AIAgents/audience-plus/src/app/(app)/leads/page.tsx`).

## Database
- `import { tx, sys, sysOne, type Q } from "@/server/db"`.
- **`tx([tenantId], async (q) => …)`** — role `app_user`, RLS on. Use it for ALL brand data. `q.q<T>(sql, params)` →
  rows, `q.one<T>` → row | null. `$1…` placeholders. `sys()` bypasses RLS — bootstrap / scheduler tenant lists only.
- **Never await network, Python or an LLM inside a `tx()`** — PGlite serialises transactions. Read in one tx,
  do the slow work outside, write in another.
- Schema: `src/server/schema.sql` — **read it; your tables are already there** (`campaigns, documents, connections,
  ad_rows, ga4_rows, gsc_rows, agent_runs, competitor_ads, plan_items, funnel_snapshots, lead_datasets, lead_models,
  lead_scores, llm_usage, credentials, oauth_connections, alerts`). Extra tables/columns go in **your own** idempotent
  `src/server/schema/<slice>.sql` (`create table if not exists` / `add column if not exists`), with `tenant_id uuid
  not null` and the RLS block:
  ```sql
  alter table X enable row level security; alter table X force row level security;
  drop policy if exists tenant_isolation on X;
  create policy tenant_isolation on X using (tenant_id = any (app_tenants())) with check (tenant_id = any (app_tenants()));
  grant select, insert, update, delete on X to app_user;
  grant usage on all sequences in schema public to app_user;
  ```
- JSONB params: `JSON.stringify(obj)`. Bulk insert: `insert … select … from jsonb_to_recordset($1::jsonb) as x(col type,…)`
  in chunks of ≤2000 rows. Cast in SQL (`::int`, `::float`, `to_char(date,'YYYY-MM-DD')`) so JSON is clean —
  `count(*)`/`numeric` come back as strings and `date`/`timestamptz` as JS Dates otherwise.
- After a bulk load run `analyze <table>` (PGlite has no autovacuum stats; nested loops get slow).

## API routes — `src/server/http.ts`
```ts
import { z } from "zod";
import { tenantRoute, body, query, bad, notFound, unprocessable, upstream } from "@/server/http";
export const GET  = tenantRoute(async ({ auth, req }) => { const { c } = query(req); return {...}; });
export const POST = tenantRoute<{ id: string }>(async ({ req, auth, params }) => { const input = await body(req, Schema); … }, { min: "analyst" });
```
`auth.tenantId` is the active brand. Success → the resource itself (never `{data}`); failure → throw the helpers
(`bad(message, hint?)`, `notFound("Thing")`, `upstream(message, hint)`) — they render
`{error:{code,message,hint}}`. To return a file, return a `Response`.
**Active campaign:** every page works on one campaign. Server: `import { activeCampaign } from "@/server/campaigns"` →
`await activeCampaign(auth.tenantId, query(req).c)` (the `?c=` id, else the brand's newest; throws 404 when the brand
has none). Client: `import { useCampaign } from "@/lib/campaign"` → `{ campaign, campaignId, campaigns, loading, withC(url) }`
(`withC("/api/x")` appends `?c=<id>`); render `<NoCampaign />` from the same file when `!campaign`.

## Client — `src/lib/api.ts`, UI kit
`useApi<T>(url | null, { poll?: ms })` → `{data, error, loading, reload}`; `api.get/post/put/patch/del`. Wrap fetches
in `<Async state={…}>{(d) => …}</Async>` (`@/components/ui/states`: `Async, LoadingBlock, EmptyState, ErrorState, Skeleton`).
Kit: `button` (variants default|brand|secondary|outline|ghost|destructive; `loading`), `card` (`Card, CardHeader, CardTitle,
CardDescription, CardContent, CardFooter`), `badge` (default|outline|success|warning|danger|info|muted|brand), `tabs`,
`table` (`Table, THead, TBody, TR, TH, TD`), `dialog` (`Dialog, DialogContent{title,description,wide}`), `form`
(`Input, Textarea, Select, Label, Field{label,hint,error}, Switch, Checkbox`), `progress`, `tooltip`, `dropdown`,
`PageHeader{title,description,icon,accent,actions}` (`@/components/page-header`), `toast` from `sonner`, icons from
`lucide-react`. Helpers in `@/lib/utils`: `cn, fmt, fmtInt, compact, pct, signedPct, ago, dateShort, dateTime`,
and `money(n, currency)` / `Markdown` (`@/components/markdown`) for agent documents.
**Charts:** `import { Chart, Donut, BarList, Funnel, Heatmap, Sparkline, PALETTE } from "@/components/ui/charts"`
(`<Chart spec={{type:"area"|"line"|"bar"|"hbar"|"stacked"|"donut"|"barlist"|"funnel"|"heatmap"|"table", data, x, series, unit}}/>`).
Raw Recharts is allowed for a visual the kit lacks (treemap, radial, scatter, sankey-like) — theme it from the CSS vars.
**Design bar:** international-grade, colourful and vibrant — this is a selling point. Use the module accents
(`var(--m-brief|--m-connect|--m-builder|--m-plan|--m-funnel|--m-leads|--m-overview|--m-settings)`), the chart palette
`var(--c1…--c8)`, `.brand-gradient`, `.brand-text`, `.mesh`, `.glow-card`, KPI tiles with a coloured icon chip,
generous spacing, `font-display` headings, `tabular` numbers. Every list/chart has loading, empty and error states.
Works in light and dark, and at 375px width. No lorem ipsum, no fake numbers in empty states.

## LLM — `src/server/llm.ts` (read it)
Inside an agent use **`ctx.llm({system, prompt, json?})`** — returns `LLMResult | null`. **`null` means no key or a failed
call: you must then return a complete document built from the computed numbers alone, with `mode: "rules"`.**
Outside agents: `runLLM({tenantId, campaignId, task, system, prompt, json})` and catch `LLMUnavailable`.
Prompt rules: send aggregated tables only (≤ ~60 rows per table, trimmed text), state the brand/category/period/
geography/objective, and tell the model: use only the supplied figures, cite them, write `not available` rather than
guessing, British/Indian English, no filler. Ask for JSON (`json: true`) when you need structure; validate every field
you read from it (models return wrong shapes) and fall back per-field to the code-computed value.

## Python engine — `src/server/py.ts`, `python/pcm`
`await runPy<T>("command", input, { timeoutMs, onLog })` (agents: `ctx.py("command", input, timeoutMs?)`).
Each sub-package `python/pcm/<pkg>/__init__.py` exposes `COMMANDS = {"command_name": fn}` where
`fn(input: dict) -> jsonable`. **Import heavy libs (pandas, sklearn, scrapy, selenium) inside functions**, never at
package top level. `from pcm.util import log, safe_div, to_jsonable`; `log("…")` lines appear in the live work log —
log real progress ("crawled 14/40 pages"), it is what the user watches. Raise an exception with a clear message on
failure. Return plain dicts/lists (NaN/inf become null automatically). Python 3.9 — no `match`, no `X | Y` types.

## Agents — `src/server/agents/types.ts`, `pipeline.ts` (read both)
`src/server/agents/<key>/index.ts` exports `run(ctx: AgentCtx): Promise<AgentResult>` →
`{ output, markdown, mode: "llm" | "rules" }`. Order: brand → past → objective → competitors → budget → algorithms →
benchmarks → architect → firstparty. `ctx.prior.<key>?.output` holds upstream results — **always handle absence**.
`ctx.campaign` is the brief (`Campaign` in `src/server/campaigns.ts`: brand, category, brand_url, landing_url,
start_date, end_date, geography, competitors[{name,url}], budget{currency,total,monthly[{month,amount}]}, budget_text,
objective, mediums[{platform,sub}], is_demo). `ctx.documents` are the analysed brief uploads.
- `markdown` is the agent's document: a real strategist's write-up with headings, tables and specific numbers
  (GitHub-flavoured markdown incl. tables). 600–1500 words. It is rendered in the builder and exported.
- `output` is structured and **must contain the required keys for your agent listed below** (downstream agents and
  the .xlsx read them); add any other keys you like. Keep it under ~150 KB.
- `src/components/agents/<key>.tsx` default-exports `View({ output, campaignId })` — a rich visual summary of
  `output` (KPI tiles, charts, tables) shown above the document. Must render safely on any/partial `output`.
- When `ctx.campaign.is_demo`, network-bound steps (site crawl, competitor scan) use bundled fixtures in
  `python/pcm/<pkg>/fixtures/` and say so in the log; all computation still runs for real.

### Required `output` keys
- **brand** `{ summary, category:{name, dynamics[], seasonality[], purchase_cycle}, positioning, products[{name, price?, note?}],
  usps[], audiences[{name, description, signals[]}], tone, site:{pages_crawled, method, tracking:{ga4,gtm,meta_pixel,google_ads,other[]},
  conversion_paths[], landing_page:{url, h1, cta[], form_fields, issues[]}}, performance_implications[], gaps[], sources[{url,title}] }`
- **past** `{ has_data, window:{from,to}, currency, totals:{spend,impressions,clicks,leads,conversions,cpm,cpc,ctr,cvr,cpl},
  by_platform[], by_medium[], campaigns[{platform,medium,campaign,objective,spend,impressions,clicks,leads,cpm,cpc,ctr,cpl,verdict:"continue"|"fix"|"drop",reason}],
  adsets[{…,audience}], narratives[{platform,narrative,spend,ctr,cpl,verdict}], final_table[{platform,medium,campaign,adset,narrative,spend,cpm,cpc,cpl,leads}],
  monthly[], learnings[], optimisations[], continue[], drop[], audiences_saved[] }`
- **competitors** `{ competitors[{name,url,mediums[],ads_observed,active_ads,formats{},narratives[],est_monthly_spend:{low,high,basis,method},landing_pages[],takeaways[]}],
  by_medium[], final_table[{competitor,platform,medium,campaign,adset,narrative,spend_low,spend_high,cost_note,outcome_note,basis}], learnings[], coverage:{sources[],gaps[]} }`
- **budget** `{ currency, total, by_platform[{platform,amount,share,why}], by_month[{month,amount,weight,events[]}], by_platform_month[{platform,month,amount}],
  seasonality[{date,name,effect}], assumptions[], risks[] }`
- **benchmarks** `{ currency, benchmarks[{platform,medium,cpm,cpc,ctr,cvr,cpl,range:{low,high},confidence,basis:{own,competitor,seasonal_adj,market}}],
  least_cost_path[], optimisations[], forecast:{spend,leads,cpl,low,high} }`
- **firstparty** `{ has_data, as_of, funnel[{stage,value}], buckets[{name,size,definition,stage,platforms[],expected}], activation[], insights[] }`

## File ownership
| Slice | Owns |
|---|---|
| **Lead (foundation, brief, builder, plan, overview, settings)** | everything not listed below; agents `objective`, `algorithms`, `architect`; `python/pcm/{docs,planxlsx}` |
| **S1 Brand + Competitors** | `python/pcm/crawl/**`, `python/pcm/competitors/**`, `python/tests/test_s1*.py`, `src/server/agents/{brand,competitors}/**`, `src/server/competitors/**`, `src/components/agents/{brand,competitors}.tsx`, `src/app/api/competitors/**`, `scripts/s1-*.mts` |
| **S2 Past + Budget + Benchmarks** | `python/pcm/past/**`, `python/pcm/budget/**`, `python/pcm/benchmarks/**`, `python/tests/test_s2*.py`, `src/server/agents/{past,budget,benchmarks}/**`, `src/server/pastdata/**`, `src/components/agents/{past,budget,benchmarks}.tsx`, `src/app/api/past/**`, `scripts/s2-*.mts` |
| **S3 Connect accounts** | `src/server/connect/**`, `src/server/schema/connect.sql`, `src/app/api/connect/**`, `src/app/api/oauth/**`, `src/app/(app)/connect/**`, `src/components/connect/**`, `scripts/s3-*.mts` |
| **S4 First-party funnel** | `python/pcm/funnel/**`, `python/tests/test_s4*.py`, `src/server/agents/firstparty/**`, `src/server/firstparty/**`, `src/server/schema/firstparty.sql`, `src/components/agents/firstparty.tsx`, `src/app/api/funnel/**`, `src/app/(app)/funnel/**`, `scripts/s4-*.mts` |
| **S5 Lead classification** | `python/pcm/leads/**`, `python/tests/test_s5*.py`, `src/server/leads/**`, `src/server/schema/leads.sql`, `src/app/api/leads/**`, `src/app/(app)/leads/**`, `scripts/s5-*.mts` |

## Cross-slice interfaces (exact — others call these)
- **S3** `src/server/connect/index.ts`:
  `pullAll(tenantId, {days?: number}) → {ok, rows:{ads,ga4,gsc}, messages[]}` — pull paid + GA4 + GSC for the brand's
  *ready* connections into `ad_rows` / `ga4_rows` / `gsc_rows` (replace the pulled window; default 180 days ads, 90 days GA4/GSC);
  `pullFirstParty(tenantId)` — GA4 (hourly grain when the route offers it) + GSC for the last 3 days, used every hour;
  `connectionSummary(tenantId) → [{key,label,route,status,accounts[]}]`.
- **S4** `src/server/firstparty/index.ts`: `tick(tenantId, kind: "hourly" | "report")` (scheduler calls hourly; `report`
  every 2nd hour) and `src/server/firstparty/demo.ts` `seedDemo(tenantId, campaignId)`.
- **S5** `src/server/leads/index.ts`: `registerLeadDocument(tenantId, documentId) → {datasetId, message}` (called after a
  `kind='leads'` upload; `documents.path` is the stored file) and `src/server/leads/demo.ts` `seedDemo`.
- **S1** `src/server/competitors/demo.ts` `seedDemo` (fills `competitor_ads`); **S2** `src/server/pastdata/demo.ts`
  `seedDemo` (fills `ad_rows` with ≥9 months of realistic synthetic history: 2–3 platforms, 12+ campaigns, ad sets,
  narratives, clear winners and losers, a festive spike).
- Keys: `import { serviceKey, providerKey } from "@/server/llm"` → `serviceKey(tenantId, "apify" | "windsor")`.
  Vault: `import { getCredential, putCredential } from "@/server/vault"` inside a `tx`.

## Final report (what you send back)
≤ 250 words: what works (with the test command and its real output tail), what is unverified and why, anything you
could not do, and any change you need in a file you don't own. Report failures plainly — a wrong "all green" costs
far more than an honest gap.
