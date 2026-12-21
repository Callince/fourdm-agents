# Brand Measurement Manager — build contract for the measurement layer

Read `CONTRACT.md` first (foundation: database, routes, UI kit, models, Python bridge, ground rules). This file adds what is
specific to the measurement modules. Where the two disagree, this file wins.

## What the app is
One place for a brand to understand what its marketing achieved in **any period the user picks**:

1. **Performance** — campaigns run, medium used, amount spent; funnel fill (reach at the top of the funnel, the total audience
   available in each planned segment, and how much of it has been reached to date); which narratives work on which platform;
   every way of grouping the delivery (platform, campaign, narrative, creative, audience, format, time …).
2. **Website audience** — how people move through the site, who they are (demographics, interests), what they intend, what
   we have learnt about them, how to nurture them continuously, and how strongly they connect with the brand (the brand
   connect score and how to read it).
3. **SEO achievements** — what organic search achieved in the period and what it did for the brand. A measurement of
   achievements, never an audit: no issue lists, no "fix this" scoring. Methods come from `~/AIAgents/seo-campaign-manager`.

It is a **measurement** tool: it reports what happened, how sure we are, and what to decide. It never changes an ad account or a site.

## How a measurement page works
- Data arrives through **Refresh data** (the three pipeline stages: brief → ingest → features). Nothing else pulls.
- Every measurement module is **on demand for a brief and a period**:
  `GET /api/measure/<area>/<thing>?c=<briefId>&from=YYYY-MM-DD&to=YYYY-MM-DD&cmp=prev|yoy|none`.
  Server: `const s = await scopeOf(auth.tenantId, req)` (`@/server/measure/period`) → `Scope {tenantId, campaign, campaignId, period, compare, compareMode, days}`.
  Compute for `s.period`, and for `s.compare` when it is not null, and return both sides (`Delta` from `@/lib/measure`).
- Wrap anything that takes more than ~300 ms in `cached(s, "<module>", "<variant>", () => compute())` (`@/server/measure/cache`). The
  cache key is brief × period × variant; it is invalidated automatically when new data is pulled. Include `s.compareMode` and
  any filter in `variant`. `?fresh=1` → pass `{fresh: true}`.
- Work that takes more than ~20 s (training a model, a crawl) is a **job**: `startJob(s, kind, jobKey(s, variant), async (log) => …)`
  and `latestJob(s, kind, key)` from the same file. `POST` starts it and returns the job; `GET` returns `{job, result}`; the page
  polls with `useApi(url, {poll: 2500})` while `job.status === "running"` and shows `job.log` as a live work log.
- Client: `const m = useMeasure()` (`@/lib/period`) → `{campaign, campaignId, campaigns, loading, period, compare, compareMode, days, withP, href, setPeriod}`.
  `useApi<T>(m.withP("/api/measure/…"))` (withP returns null until the brief is loaded — pass it straight to useApi).
  Put `<MeasureBar m={m} />` in the PageHeader `actions`. When `!m.loading && !m.campaign` render `<NoCampaign what="…" />`.
  Link between measurement pages with `m.href("/funnel")` so the brief and period carry over.
- Shared vocabulary lives in `src/lib/measure.ts` — **read it fully**: `Period, Delta, Measured, Basis, delta(), ratio(), STAGES, LENSES,
  LensRow, NARRATIVE_THEMES, VERDICTS, BRAND_PILLARS, SCORE_BANDS, bandOf(), Fact, FactPack, CouncilFinding, FunnelFill, SegmentFill, StageFill`.
- Tables of the measurement layer: `src/server/schema/m_measure.sql` — **read it fully**. Do not add columns to it; a slice that needs
  its own table writes `src/server/schema/n_<slice>.sql` (same RLS block as in CONTRACT.md).

## Where the numbers come from (read `src/server/schema/audit.sql`)
- Paid delivery: `fact_daily f` (brief currency, ad level, daily; `campaign_id` = the brief) joined to `dim_entity e` on
  `e.campaign_id = f.campaign_id and e.level = 'ad' and e.platform = f.platform and e.campaign = f.campaign and e.adset = f.adset and e.ad = f.ad`
  for `funnel_stage, audience, audience_type, objective, campaign_type, geo, format, theme`. Campaign-level attributes: the `level = 'campaign'` row.
  `fact_daily` covers the brief's window plus the six months before it; a period outside what was pulled returns empty data and a gap
  line naming the dates available — never an error, never zeros dressed up as a result.
- Medium / placement / device exist only on `ad_rows` (account currency, tenant-wide, `medium`, `placement`, `device`).
- Reach is **not additive**. `ad_reach` holds reach per entity and period exactly as the platform reported it. For a period with no
  exact row: report the largest single reported sub-period as a floor (`basis: "estimated"`, with `low` = that floor and
  `high` = the sum of sub-periods), and say so. Never add weekly reach and call it reach.
- GA4: `ga4_rows` (day × channel × source/medium × campaign × landing page × device × city), `ga4_pages`, `ga4_paths` (page-to-page steps;
  `source` says exact or reconstructed), `ga4_events`, `ga4_users` (only with the BigQuery export), `fact_ga4_daily` (GA4 matched to a
  platform campaign), `ga4_demo` (one dimension per row — never cross two dims, never sum a dim to get site totals).
- Search: `gsc_rows` (query × page × day; undercounts — Google hides rare queries), `seo_site_daily` (site totals per day; the
  authoritative grain for clicks, impressions, position; segments total / brand / non_brand), brand vs non-brand by `campaign.brand_terms`.
- Organic social: `social_rows`, `social_posts`.

## Honesty rules (every slice, no exceptions)
- Every number is computed in SQL or Python from stored rows. A model never supplies or computes a number.
- A ratio with a zero or missing denominator is `null` (shown "—"), never 0. Use `ratio()` / `delta()` from `@/lib/measure`, `safe_div` in Python.
- Every figure that is not directly observed carries `basis: "estimated" | "assumed"` and the UI shows a badge and, for estimates, the range.
- Missing data is stated, never filled: each module returns `gaps: string[]` (what could not be measured and why, in plain words,
  with what the user can do about it). An empty state shows the gap, not placeholder numbers.
- A comparison (a lift, a "working / not working" verdict, a segment difference) is stated only with enough data: give the interval
  (`bmm.stats.bootstrap_ci`, `delta_ci`, Wilson) and call a difference whose interval crosses zero "not significant". Below the
  minimum sample say "too little data" with the sample it has. State the minimums you use in the module's `method` text.
- Demo rows never appear for a real brand (`campaign.is_demo`). Demo data comes only from `python/bmm/demoworld.py` (extend it in your
  own package; deterministic, seeded).
- Name the method actually used in every model-based result (`method: "k-means on standardised features (k=5, silhouette 0.41)"`), with
  its holdout or stability measure. A model that does not beat its simple baseline is not shown as a model — show the baseline.
- British/Indian English, no exclamation marks, sentences under ~30 words; rupees with Indian digit grouping (`money`, `fmt` helpers).

## Python (`python/bmm/<pkg>`)
Python 3.9. The venv has: pandas 2.3, numpy 2.0, scikit-learn 1.6, scipy 1.13, statsmodels, **tensorflow 2.20 (Keras 3)**, matplotlib 3.9,
Scrapy 2.13, Selenium 4.36, requests, bs4, lxml, parsel, tldextract, openpyxl, xlsxwriter, python-docx, python-pptx, pypdf, reportlab.
Never `pip install`. Import heavy libraries inside functions (TensorFlow takes seconds to import: only in the command that trains).
- Use `bmm.stats` (bootstrap_ci, delta_ci, robust_z, stl_like, quantile_cuts …) rather than re-implementing; read it first.
- Use `bmm.fastcrawl` for fetching pages (Scrapy / requests first, Selenium only for pages that need rendering; robots.txt obeyed). No paid
  calls from Python. Crawls are polite: ≤ 2 requests a second per host, a real User-Agent, stop on 429.
- TensorFlow results must be reproducible (`tf.keras.utils.set_random_seed`), small (a few thousand parameters; seconds to train on CPU),
  compared with a scikit-learn baseline on held-out data, and the command must fall back to the baseline — and say so — when TensorFlow
  cannot be imported or the data is too thin.
- Large inputs arrive as a CSV path (TypeScript: `exportCsv(tenantId, sql, params)` from `@/server/agents/data` → `{path, rows}`; Python reads it
  with pandas and deletes it). JSON on stdin only for small inputs.
- Tests: `python/tests/test_<slice>_*.py`, `unittest`, no network, deterministic.

## The insight council — `src/server/council/index.ts` (lead-owned)
`runCouncil({tenantId, campaign, section, period, question?, facts, rules, allow?, userId?, log?}) → CouncilRun`. Up to five models from
different labs read the same facts through different lenses, a chair merges them and counts agreement, another lab verifies.
**Each slice exposes its facts**, it does not call the council itself:

```ts
// src/server/measure/<area>/facts.ts
export async function <area>Facts(s: Scope): Promise<FactPack>   // FactPack from @/lib/measure
```
- `facts`: 30–80 `Fact`s — the figures a senior marketer would want cited. `id` is short and stable (`perf.spend`, `perf.cpa.meta`,
  `fun.fill.awareness`, `nar.ctr.price_value.meta`, `web.engaged_rate`, `seo.clicks.change`), `label` says exactly what it is including
  the period side ("Spend, this period" / "Spend, previous period"), `display` is exactly as printed (use `displayOf` from `@/server/cells`
  or the `money`/`pct` helpers), `group` is a short heading. Include the comparison-period figure and the change as separate facts.
  No fact for a figure that could not be measured.
- `rules`: what the numbers alone say — a one-sentence `headline` (no figures) and 4–8 findings written by code from thresholds, each
  `{title, body, evidence: [fact ids], kind, confidence, action, horizon}`. Bodies may contain only figures that are facts (write them from
  the same display strings). This is the complete result when no model key exists, so it must read well on its own.
- `allow`: campaign / ad / page names containing digits. `gaps`: as above.

## UI
House style: read `src/app/(app)/builder/page.tsx`, `src/components/ui/charts.tsx`, `src/components/ui/states.tsx` before writing a page.
Every page: `PageHeader` with icon + accent + `<MeasureBar>`; a row of KPI tiles (coloured icon chip, big `font-display tabular`
number, change vs the comparison period with an up/down colour that respects whether up is good); then the charts; then the detail
table; a "How this is measured" disclosure with the method text and the gaps. Loading, empty and error states everywhere (`<Async>`).
Light + dark, usable at 375 px. Charts through `Chart / Donut / BarList / Funnel / Heatmap / Sparkline`; raw Recharts only for a visual
the kit lacks (Sankey, scatter, radar, composed). Colours from `var(--c1…--c8)` and the `--m-*` accents only.
Accents: Performance pages `var(--m-builder)`, funnel `var(--m-live)`, narratives `var(--m-brief)`, explorer `var(--m-keywords)`, website
audience pages `var(--m-flow)` and `var(--m-aiq)`, brand score `var(--m-overview)`, SEO `var(--m-plan)`, insights `var(--m-settings)`.
Do not edit `src/components/shell/nav.ts`: report the routes you created and the lead adds them.

## Testing your slice
As in CONTRACT.md: a tsx script against a scratch database — copy the set-up from `scripts/foundation-test.mts` (fixture → `seedDemo` →
run the three stages), then call your seeders and your module functions and assert on shapes and on a few exact numbers you can derive
by hand from the demo world. Run with the variables inline:
`BMM_DATA_DIR=$(mktemp -d) BMM_LLM=off BMM_PROVIDERS=off BMM_AUTO_PULL=off BMM_SCHEDULER=off PATH=$HOME/.local/node/bin:$PATH node --conditions=react-server --import tsx scripts/<slice>-test.mts`
(Node is not on PATH on this machine: always prefix `PATH=$HOME/.local/node/bin:$PATH`.) Delete the scratch directory afterwards.
`PATH=$HOME/.local/node/bin:$PATH npx tsc --noEmit` must be clean for your files. Never run `next dev/build/start`; never open `./data`;
never touch a sibling app's folder except to read source; no paid or outward calls; never print a credential.

**Demo data for your tables:** each slice exports `seed<Slice>Demo(tenantId: string, campaignId: string): Promise<void>` from
`src/server/measure/<area>/demo.ts`, filling the tables it reads that the foundation's `seedDemo` does not fill (deterministic, from
`bmm.demoworld` + your own Python demo command). The lead wires them into the demo-brand set-up. The demo must tell a believable story
with visible differences (a narrative that clearly works on one platform and not on another, a segment that is nearly filled and one
that is barely touched, keywords that climbed) — and at least one honest gap.

## Ownership (wave 1 — all running at the same time; edit only your own files)
Lead-owned, read-only: everything listed in CONTRACT.md, plus `src/lib/{measure.ts,period.tsx}`, `src/server/measure/{period,cache}.ts`,
`src/server/council/**`, `src/server/schema/m_measure.sql`, `BUILD.md`, `src/components/shell/**`.

| Slice | Owns |
|---|---|
| **A · Extra pulls** | `src/server/connect/extra/**`, `src/server/schema/n_pulls.sql`, the call sites it must add in `src/server/connect/{pull,catalog,ads}.ts` (minimal, additive), `scripts/a2-*` |
| **B1 · Performance & explorer** | `src/server/measure/perf/**`, `src/app/api/measure/perf/**`, `src/app/(app)/{performance,explorer}/**`, `src/components/measure/perf/**`, `python/bmm/perf/**`, `python/tests/test_perf_*`, `scripts/perf-*` |
| **B2 · Funnel fill & narratives** | `src/server/measure/{funnel,narratives}/**`, `src/app/api/measure/{funnel,narratives}/**`, `src/app/(app)/{funnel,narratives}/**`, `src/components/measure/{funnel,narratives}/**`, `python/bmm/{funnelfill,narratives}/**`, `python/tests/test_{funnel,narr}_*`, `scripts/{funnel,narr}-*` |
| **C1 · Website movement & who the audience is** | `src/server/measure/site/**`, `src/app/api/measure/site/**`, `src/app/(app)/{journeys,audience}/**`, `src/components/measure/site/**`, `python/bmm/{sitemove,sitecrawl,whois}/**`, `python/tests/test_site_*`, `scripts/site-*` |
| **C2 · Segments, nurture & brand connect** | `src/server/measure/{segments,brand}/**`, `src/app/api/measure/{segments,brand}/**`, `src/app/(app)/{segments,brand}/**`, `src/components/measure/{segments,brand}/**`, `python/bmm/{segmodel,nurture,brandscore}/**`, `python/tests/test_{seg,brand}_*`, `scripts/{seg,brand}-*` |
| **D · SEO achievements** | `src/server/measure/seo/**`, `src/server/schema/n_seo.sql`, `src/app/api/measure/seo/**`, `src/app/(app)/seo/**`, `src/components/measure/seo/**`, `python/bmm/seowins/**`, `python/tests/test_seo_*`, `scripts/seo-*` |

Cross-slice imports allowed: `funnelFill(s)` from `@/server/measure/funnel` (B2 owns; a STUB with the final signature is in place),
and nothing else — read the tables instead.

## Final report of every slice (concise, facts only)
Routes and API endpoints created (for the nav); exported functions with signatures (`<area>Facts`, `seed<Slice>Demo`, anything the
overview could call for headline numbers — name one cheap `summary(s)` function returning 4–6 headline `Delta`s); tests run with the real
tail of their output; anything that does not work or was left out, exactly; any change you need in a file you do not own.
