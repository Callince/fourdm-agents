# Audience+ — engineering contract (read fully before writing code)

Audience+ is a first-party audience intelligence + lead-quality platform (see the spec summary at the bottom).
Next.js **16.3** App Router + Tailwind v4 + shadcn-style components + Recharts, Postgres 18 (embedded PGlite, or real
Postgres via DATABASE_URL). App root: `~/AIAgents/audience-plus`. Port 4960.

## Next.js 16 — differs from older versions
- `params` / `searchParams` / `cookies()` / `headers()` are **async** (await them). Middleware is now `proxy.ts`.
- If unsure about an API, read `node_modules/next/dist/docs/` (e.g. `01-app/03-api-reference/03-file-conventions/route.md`).
- **Do NOT run `next dev`, `next build` or `next start`** — several engineers share this folder and `.next/`.
  To type-check a build without disturbing the running service, build to a separate directory:
  `NEXT_DIST_DIR=.next-verify npx next build` (then delete `.next-verify`). Only `./service.sh restart`
  should ever write the shared `.next/`.
  The lead runs builds. You verify with `npx tsc --noEmit` (ignore errors that are only in *other* modules'
  in-progress files) and with tsx scripts (below).

## File ownership — only create/edit files you own
If you need a change in a file you don't own, don't edit it: describe the change in your final report.
Shared foundation (read-only for module engineers): `src/server/{db,http,auth,vault,audit,rollup,seed,llm,tenants}.ts`,
`src/server/schema.sql`, `src/lib/*`, `src/components/ui/*`, `src/components/{shell,page-header,logo,providers}*`,
`src/app/globals.css`, `src/app/layout.tsx`, `src/app/(app)/layout.tsx`.

## Database
- `import { tx, sys, sysOne, type Q } from "@/server/db"`.
- **`tx([tenantId], async (q) => …)`** — runs as role `app_user` with RLS on `app.tenant_ids`. Use it for ALL tenant data.
  `q.q<T>(sql, params)` → rows, `q.one<T>(sql, params)` → row | null. Postgres placeholders `$1…`.
- `sys()` bypasses RLS — only for auth/bootstrap/listing tenants for a scheduler. Never for request-path tenant data.
- **Never await a network call (LLM, ad platform, DNS, HTTP) inside a `tx()`** — PGlite serializes transactions;
  read inside one tx, call the network outside, write results in another tx.
- Core schema: `src/server/schema.sql` (read it — all tables are there). If your module needs new tables/columns,
  put them in **your own** idempotent file `src/server/schema/<module>.sql` (`create table if not exists`,
  `alter table … add column if not exists`). Every new tenant table needs `tenant_id uuid not null`, and:
  ```sql
  alter table X enable row level security; alter table X force row level security;
  drop policy if exists tenant_isolation on X;
  create policy tenant_isolation on X using (tenant_id = any (app_tenants())) with check (tenant_id = any (app_tenants()));
  grant select, insert, update, delete on X to app_user;
  grant usage on all sequences in schema public to app_user;
  ```
- JSONB params: pass `JSON.stringify(obj)`. Arrays for `text[]` can be passed as JS arrays. Bulk inserts:
  `insert … select * from jsonb_to_recordset($1::jsonb) as x(col type, …)`.
- `pg`/PGlite returns `timestamptz` as JS `Date`, `bigint`/`count(*)` as string unless cast `::int`, `numeric` as string —
  cast in SQL (`::int`, `::float`) so API JSON is clean.

## Data layers — what may be read where
- `event_raw` (raw events) is touched ONLY by ingestion, the Rollup Engine (`src/server/rollup.ts`) and compliance
  (erasure/retention). Dashboards, assessments, segmentation, lead implicit scoring and every LLM prompt read the rollups:
  - `session_rollup` (one row per session), `event_rollup` (tenant, period 'day'|'hour', period_start, metric, dim_key,
    dim_value, value, visitors), `visitor_features` (one feature vector per visitor). See rollup.ts for every metric name.
- `runRollup(tenantId, kind)` from `@/server/rollup` recomputes incrementally.
- Consent: `visitor_features.has_marketing_consent` / `has_analytics_consent` (latest `consent_records` per purpose).
  Purposes: `analytics`, `marketing`, `lead_followup`.

## HTTP contract (internal APIs under `src/app/api/**/route.ts`)
```ts
import { tenantRoute, authed, publicRoute, body, query, bad, notFound, forbidden, conflict, upstream, ApiError } from "@/server/http";
export const GET = tenantRoute(async ({ auth, req, params }) => { … return { items } });   // auth.tenantId is the active brand
export const POST = tenantRoute(async ({ auth, req }) => { const input = await body(req, Zod); … }, { min: "analyst" });
```
- Return plain JSON objects (the resource). Errors: `throw bad("message", "hint")`, `notFound("Lead")`, `new ApiError(status, code, msg, hint)`.
  The wrapper produces `{ error: { code, message, hint, fields, requestId } }`, 422 for zod errors, 500 without leaking internals.
- Tenant roles: `viewer < dealer_ops < analyst < admin`. Reads: default. Writes: `{ min: "analyst" }`; lead ops: `{ allow: ["dealer_ops","analyst"] }`; settings/credentials: `{ min: "admin" }`.
- `auth`: `{ userId, email, name, role, tenantId, tenantIds, tenantRole, agencyId }`.
- Log config/credential changes with `audit(q, auth, tenantId, "module.action", target, detail)` from `@/server/audit`.
- Validate every input with zod (`import { z } from "zod"`). Dynamic route params: `params` is already awaited by the wrapper.

## LLM
```ts
import { runLLM, LLMUnavailable, type TaskKey } from "@/server/llm";
const r = await runLLM({ tenantId, task: "segment_naming", system, prompt, json: true });   // r.json, r.text, r.provider, r.model, r.costUsd, r.tokensIn/Out, r.ms
```
- Tasks: `segment_naming | stat_narration | search_intent` (OpenRouter), `lead_scoring | brand_uplift | deep_research` (Anthropic).
- **Prompts contain only pre-aggregated statistics** you computed in code — never raw event rows. The LLM interprets,
  names and narrates; it never computes numbers. Put exact numbers in the prompt and tell it to quote, not recompute.
- No key configured → `LLMUnavailable` is thrown. Catch it and produce a deterministic rule-based narrative from the
  same facts, and mark the output `narratedBy: "rules"` so the UI can label it ("Rule-based summary — add an API key
  for AI narration"). Other errors → show them (never swallow silently).
- Record provider/model/tokens/cost/duration on whatever row the result belongs to.

## Credentials
`import { getCredential } from "@/server/vault"` inside a tx: `const c = await getCredential(q, tenantId, "meta_ads")` →
`{ secret: {…fields}, meta, status } | null`. Kinds and field names: `src/lib/credentials.ts`. Missing credential ⇒ fail
loudly with a hint to Settings → Credentials (and for background jobs, insert an `alerts` row).

## UI
- Pages: `src/app/(app)/<module>/page.tsx`, `"use client"`, fetch from your API with `useApi<T>(url)` / `api.post(...)`
  (`@/lib/api`). The shell (sidebar, brand switcher, dark mode, mobile drawer) is provided by the layout.
- Start each page with `<PageHeader title description icon accent="var(--m-<module>)" actions />` from `@/components/page-header`.
  Module accents: overview, audience, leads, campaigns, research, settings (CSS vars `--m-*`, Tailwind `text-m-leads` etc.).
- Components: `@/components/ui/{button,card,badge,form(Input,Textarea,Select,Label,Field,Switch,Checkbox),dialog(Dialog,DialogContent,Sheet),tabs,dropdown,tooltip(Tip),states(Async,LoadingBlock,EmptyState,ErrorState,Skeleton),table(Table,THead,TBody,TR,TH,TD),progress,charts(Chart,ChartSpec,Sparkline,BarList,Funnel,Donut,Heatmap)}`.
  Icons: `lucide-react`. Toasts: `import { toast } from "sonner"`. Utils: `cn, fmt, fmtInt, compact, pct, signedPct, ago, until, dateShort, dateTime` from `@/lib/utils`.
- **Every list and chart has explicit loading, empty (with a clear next action) and error (what went wrong + what to do) states** — use `<Async state={…} isEmpty empty={<EmptyState …/>}>`.
- **All charts go through `<Chart spec={…}/>` / BarList / Funnel / Heatmap / Sparkline** — one chart language across the product.
- Mobile-first (works at 375px; tables scroll horizontally; dialogs fit), dark-mode safe (use tokens: `bg-card`, `text-muted-foreground`, `border` — never hard-coded greys). Generous whitespace, rounded-2xl cards, `font-display` for headings, `tabular` class for numbers.
- Tone: short, plain labels. Numbers formatted with `fmt/compact/pct`.

## Testing server code without Next
A seeded copy of the database (demo brand "Voltra Motors": ~97k events, 6.5k sessions, 3.5k visitor profiles, 498 leads,
397 outcomes, 22 dealers) lives at `$TEMPLATE=/private/tmp/claude-501/-Users-bharathviswanathan-Desktop/d68a4869-29de-4c92-ba17-a595752f2851/scratchpad/apdata-template`.
**Copy it** to your own dir and point at it; never write to the template or to `./data`:
```bash
cp -R $TEMPLATE /private/tmp/claude-501/-Users-bharathviswanathan-Desktop/d68a4869-29de-4c92-ba17-a595752f2851/scratchpad/<you>-db
AUDIENCE_DATA_DIR=<that dir> node --conditions=react-server --import tsx scripts/<you>-test.mts
```
Scripts must be `.mts` (top-level await). `import "server-only"` works because of `--conditions=react-server`. Path alias `@/` works.
Get the tenant id with `(await sys("select id from tenants"))[0].id`. Put your scratch scripts in `scripts/<module>-*.mts`.

## Spec summary (the source document)
One platform, two faces on one identity & event layer: **audience intelligence** (research, segmentation, uplift) for brand
marketing and **lead intelligence** (qualification, routing, seriousness scoring) for dealer ops. CNAME first-party cookie set
server-side via Set-Cookie (survives Safari ITP), consent-gated; anon_id pre-conversion, phone/email-deterministic after.
Rollup Engine is the mandatory intermediary. LLM layer: OpenRouter for cheap tasks, Anthropic direct for reasoning-critical
ones (Brand Uplift is locked to Anthropic). Segmentation = real statistics (k-means over rollup feature vectors) then the LLM
names clusters. Only SHA-256 hashed identifiers ever leave, only for visitors whose consent covers marketing activation; a
segment with non-consented members flags and excludes them. Lead module: explicit score (LLM-extracted intent/budget/urgency)
+ implicit score (behavioural, neutral baseline for first-time converters), kept separate then combined; DealOutcome feeds
back into scoring and into Brand Uplift. Dashboard: Overview · Audience · Leads · Campaigns · Deep Research · Settings.
