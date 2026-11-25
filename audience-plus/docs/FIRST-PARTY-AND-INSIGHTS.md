# First-party data without a tag, and the insight engine

Built 2026-11-22. This is the v2 direction: **freeze the behaviour layer, get first-party data in
through Windsor, and turn it into a few numbers an agency can be held to.**

## Why this exists

Audience+ could describe on-site behaviour only if the client deployed our tag. In practice that is
the step that never happens — Komaki's tag has never fired, and every first-party table sat empty for
months while a valid Windsor key and selected ad accounts were in place.

But almost every client already has **GA4** and a verified **Search Console** property, and Windsor.ai
already brokers both under the same key Audience+ holds. So the first-party route now needs **nothing
on the client's website**.

## What arrives, and what still needs the tag

| | Without a tag (GA4 + GSC via Windsor) | Needs our tag |
|---|---|---|
| Sessions, users, engagement, session length | yes | — |
| Channels, source/medium | yes | — |
| Landing pages | yes | — |
| Geography (state) | yes | — |
| Search queries, brand vs non-brand demand | yes | — |
| GA4 key events | yes, **if the brand configured any** | — |
| Per-visitor identity, recordings, heatmaps, scroll, form fields | no | yes |
| Behaviour attached to a named lead | no | yes |

GA4 is aggregate by nature. That boundary is stated in the UI rather than left to be discovered, and
in `CAPABILITIES` (`src/server/ingest/notag/mode.ts`).

## Three traps found in real Komaki data — all handled in code

**1. Twelve GA4 properties measuring one website.** Komaki has a property per scooter model, but the
tag fires site-wide, so all twelve report the same sessions. Summing them overstates traffic ~12x.

Detection is NOT raw correlation: any two Indian consumer sites share a weekday cycle and a festival
trend, which alone gives r ≈ 0.7 between unrelated properties. Two tests must both fire
(`overlapPairs` in `firstparty/queries.ts`):
- correlation of **day-over-day changes** (differencing removes the shared cycle and trend);
- **stability of the daily ratio** between them (coefficient of variation).

Measured on Komaki's two: diffCorrelation 0.89, ratioCv 0.11 → flagged. Totals then fall back to the
largest single property (2,371,645 sessions) instead of the summed 4,294,832, and the UI says why.
`firstparty-test.mts` includes the negative case: unrelated sites sharing a weekly cycle must NOT flag.

**2. Windsor's branded flag is wrong.** Its `branded_vs_nonbranded` is documented as "branded if the
domain name is included in the search query" — for komaki.in that tests for the string `komaki.in`, so
the query `komaki` (55,132 clicks) came back NON-branded. Windsor called 1,827 of 1,384,416 branded
impressions branded: wrong by ~750x.

Brand classification is therefore ours (`firstparty/brand.ts`): the registrable domain label plus the
distinctive words of the brand name, generic words ("electric", "scooter", "india") dropped. Komaki
yields `["komaki"]`. The daily brand series is derived by fetching query x date (440,006 query-days)
and collapsing it in memory to two rows a day — correct trend, trivial storage.

Result: **73% of Komaki's search clicks are people asking for Komaki by name**, at average position
1.7, against 27% unbranded market demand at position 6.7. That is the growth-headroom argument, and it
was invisible before.

**3. Search Console under-reports query-level data.** Google suppresses rare queries, so ANY
query-derived split sums below the site total — 68.6% of clicks for Komaki. Shares are published as
shares *of the covered subset*, with the coverage figure beside them, so the gap is never read as
missing traffic.

## The insight engine

`engine/insights.py` — pure Python (pandas, numpy, scipy, scikit-learn, statsmodels). It never touches
the database: PGlite allows one process, so Node extracts the frames, hands them over as JSON on
stdin, and reads JSON back. That also makes every run reproducible from its input.

Eleven scenarios: `qualified_lead_rate`, `cost_per_qualified_lead`, `dealer_conversion`,
`response_time_effect`, `channel_quality`, `landing_page_quality`, `brand_demand`, `geo_opportunity`,
`lead_quality_model`, `spend_reallocation`, `seasonality`.

### The gates are the product

A number is `reportable` only if it earned it; otherwise it comes back `held` / `insufficient` with the
reason, visible to us and never shown to a client.

- 60 leads for a brand-level rate, 30 for one cell (dealer, channel, region)
- 385 sessions for a session-level claim (n = z²p(1−p)/e², p=.5, e=.05)
- 300 qualified leads before a model is fit, and AUC ≥ 0.70 on a **time-split** holdout that must also
  beat the base rate
- Benjamini-Hochberg at q=0.10 across the whole family — with eleven tests, roughly one in twenty
  uncorrected "findings" would be noise promoted to advice

Observed on the seeded demo brand (1,787 leads, 1,733 outcomes, 22 dealers): 5 reportable, including a
42.8% qualified-lead rate and dealer conversion spanning 34.2%–45.1% across 16 comparable dealers.
Two held — and both are the gates working:
- `response_time_effect` found 43.6% vs 41.2% and **failed BH correction**. The same scenario reports
  confidently on data with a real planted effect.
- `lead_quality_model` scored AUC 0.609, below the floor.

Dealer rates are **shrunk** toward the brand average in proportion to how little evidence each dealer
has (empirical Bayes), so a dealer who closed 2 of 2 cannot top the league table.

### Definitions the whole product depends on
- **qualified** — the DEALER moved it forward: status reached visit_scheduled, negotiation or won, or
  a recorded sale. Deliberately NOT our own lead score: a score grading itself is circular.
- **converted** — a recorded sale in `deal_outcomes`.

## Scheduling: the bug that kept the data empty

`startScheduler` marks the nightly slot as "recently run" at boot so it waits for 02:30. On any box
that restarts more often than daily — a dev machine, or a service under a watchdog — the nightly pull
therefore **never fires**. That is exactly why `ad_performance` was empty.

Freshness is no longer trusted to the nightly slot: the hourly tick pulls whenever what we hold is
older than `STALE_HOURS` (20) or absent (`stale()` in `scheduler.ts`).

## Operational notes
- **Never run a script against `./data` while the service is up.** PGlite is single-process; the
  watchdog restarting the service mid-script corrupted the WAL
  (`PANIC: could not locate a valid checkpoint record`) and the local dev DB had to be rebuilt. Stop
  the service AND `launchctl bootout gui/$(id -u)/com.fourdm.watchdog` first.
- Brand scoping: Windsor returns every client's properties. The pull refuses anything not selected for
  the brand, and re-checks per row on the way in.
- `AUDIENCE_PYTHON` sets the interpreter (needs pandas, numpy, scipy, scikit-learn, statsmodels).
- Tests: `node --conditions=react-server --import tsx scripts/firstparty-test.mts` (34, no DB needed).

## The Connections page (rebuilt 2026-11-22)

Windsor.ai is the primary route and the only thing shown by default: **one key covers Google Ads,
Meta, GA4 and Search Console**, needs nothing on the client's website and no Google Cloud project.
Three steps in one card (`_c/windsor-hub.tsx`): paste the key → tick this brand's accounts across all
four sources → pull. One `PUT /api/windsor/selection` and one `POST /api/windsor/pull` cover ads and
website data together.

Everything else — audience sync, AI models, market data, WhatsApp, the site tag, imports — is folded
into "Other ways to connect", opened on purpose. Showing a dozen equal-looking cards led people to
pick a hard route first, and two of those routes (the Google Ads developer token, legacy Customer
Match) are closed to new integrations anyway. The catalog's `ga4_gsc` card used to offer only "paste a
Google OAuth client and refresh token · Hard · needs a Google Cloud project", described as
reconciliation only; it now leads with the Windsor route and keeps OAuth as the alternative.

### Trap: a key can resolve without a credentials row

`windsorKey()` resolves vault → shared store (`~/.config/fourdm/connectors.json`) → `WINDSOR_API_KEY`.
Komaki has **no** per-brand Windsor credential and runs entirely on the shared agency key. Any check
written as `select count(*) from credentials where kind='windsor'` therefore reports "not set up"
while real data is flowing — which would have told the user to paste a key that already works.

Two places now resolve properly instead:
- `windsorKeySource(tenantId)` returns `brand | shared | env | null`, and the hub shows which.
- `connect/state.ts` synthesises the board's `creds.windsor` when a key resolves without a row, and
  the status is **evidence-based**: the recorded outcome of the last pull decides it (`ok` / `failed` /
  `untested`). No test call is made there, because the board loads on every page view.
