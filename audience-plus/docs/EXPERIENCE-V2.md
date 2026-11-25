# Audience+ v2 — Experience analytics (behaviour layer): engineering handoff

Read this before touching `src/server/behaviour/**`, `src/app/(app)/experience/**`, the SDK's experience block, or
`/c/[key]/b|r`. Method and thresholds: *Audience+ v2 — Behaviour Intelligence Method & Science Spec*
(https://claude.ai/artifact/QcggkucuFQgHw6Z6n7QrK3). System diagram: https://claude.ai/artifact/2sVcwcc3D6aLzVwAaGuHXi

Built 2026-11-21. Status: **the spec's five phases are built**. Phases 1–3 (capture + pipeline, Experience views,
science engine + Study Builder) plus Markov journey attribution; phase 4's **conversion propensity** and
**behaviour archetypes** (`propensity.ts`, `archetypes.ts`, `models.ts`) with their UI, API and validity gates;
**LLM pattern summaries** (`patterns.ts`); the **lead-module join** (`lead-link.ts`); and the **same-origin
collector path**. The only deferred item is ClickHouse, which the spec itself scopes as the scale-out path for
`bx_events` rather than pilot work.

## Decision that departs from the spec

The spec said "Python science engine + ClickHouse". This app is TypeScript end to end on Postgres (PGlite or
`DATABASE_URL`), with every statistic in TS and RLS on every tenant table. The behaviour layer is therefore built
**natively in TS on Postgres**, reusing RLS, the vault, the scheduler, consent records and the compliance module.
ClickHouse remains the scale-out path when behaviour volume outgrows Postgres (same table shapes; `bx_events` →
ClickHouse first).

## Flow

1. **SDK** (`src/sdk/audience-sdk.js`, block "experience analytics") — runs only when the brand enabled the
   `experience` category AND the visitor granted `analytics` + `experience` (or, anonymous tier, the brand enabled
   it and the visitor has made no choice yet). Captures: click element + offset (selector from id /
   `data-ap-key` / tag+class+nth), rage (3 in 600 ms / 30 px), dead (clickable + no DOM change, navigation or
   request in 1 s), error clicks, field dwell (name + ms, never the value), section attention
   (`data-ap-section`, ≥50% visible), max scroll, LCP/INP/CLS, a 40-column pointer grid (desktop). Batches every
   10 s + final on pagehide to `POST /c/[key]/b`. Recording: sampled once per browser session, lazily loads
   `/s/[key]/rec.js` (vendored @rrweb/record, MIT), all inputs masked, `data-ap-mask` / `data-ap-block` honoured,
   chunks to `POST /c/[key]/r`. Rebuild the minified SDK after edits: `node --import tsx scripts/ingest-build-sdk.mts`.
2. **Collector** — `src/server/behaviour/ingest.ts` (batch) and `replay.ts` (chunks). Consent is re-checked
   server-side from `consent_records` (`hasExperienceConsent`). Paths templated (`paths.ts`), query strings never
   stored, selectors/labels re-scrubbed, bots dropped, rate-limited, 64KB / 256KB caps. Recordings: gzip →
   AES-256-GCM under the tenant's vault data key (`sealBytesForTenant`) → `DATA_DIR/replay/<tenant>/<session>/<seq>.bin`.
3. **Tables** — `src/server/schema/behaviour.sql`. Raw: `bx_pageviews`, `bx_events`, `bx_sections`, `bx_move`,
   `bx_replay_chunks`. Derived: `bx_sessions`, `bx_session_pages`. Anonymous tier: `bx_heat_anon`,
   `bx_scroll_anon` (day-level counters, no session/visitor/time columns). `bx_studies`, `bx_weights`. All RLS.
4. **Models (phase 4)** — `models.ts` (pure: AUC, Brier, calibration, gradient-boosted trees, DBSCAN, ARI,
   silhouette); `propensity.ts` (features from the first k events, time-split holdout, AUC ≥ 0.70 + Brier gates);
   `archetypes.ts` (session vectors → DBSCAN → weekly ARI ≥ 0.6 gate → LLM draft name → human approval).
   Two departures from the spec, both noted in the file headers: LightGBM → trees implemented here, HDBSCAN →
   DBSCAN. Every gate and threshold is unchanged, so a weaker learner fails the gate rather than shipping quietly.
5. **Science** — `derive.ts` (sessions: channel via spec §4 rules from `session_rollup`, friction flags, U-turns,
   EQI, lead link + dealer-qualified); `science.ts` (friction F, attention zones, heatmaps, Markov journeys,
   studies with 385-session gate, device mix-adjustment, z-test / Mann–Whitney, Benjamini–Hochberg, min-effect,
   SQI per cohort, fix priority, weight refit by logistic regression at ≥300 conversions); `stats.ts` (pure).
6. **Jobs** — `jobs.ts` via the scheduler: hourly derive; nightly derive + weight refit + retention (raw 90 d,
   derived 395 d, recordings on their own expiry, files deleted). Erasure in `compliance.ts` covers every bx table
   and the recording files.
7. **Patterns** — `patterns.ts`: candidate patterns are computed here from the same functions the dashboard
   reads (friction by fix priority, seen-and-skipped sections, Markov carriers, stable archetypes), each with a
   supporting-session count and a link to the view holding those sessions. Only patterns at or above 30 sessions
   are offered to the model, and a claim citing a key we did not supply is **dropped**, not shown with a caveat.
   Without an LLM key the patterns are still returned and the UI lists them without a narrative.
8. **Lead join** — `lead-link.ts`, called from `leads/intake.ts` after the lead row exists. Stores the session's
   EQI and the **pre-form** propensity on the lead (`bx_eqi`, `bx_propensity`, `bx_propensity_k`) and surfaces
   them through `leadDetail`. It deliberately does not touch `implicit_score` / `combined_score` — see Rules.
9. **Same-origin path** — `ExperienceSettings.sameOriginPath` (e.g. `/ap`). When set with a known site domain the
   snippet is served from the brand's own origin and `collectorBase` prefers it over the CNAME; the snippet API
   returns the exact rewrite rule to paste into the brand's front end. The SDK now derives its base from the
   script's **path**, not just its origin, so one build serves all three deployments.
10. **UI** — `/experience`: Overview, Heatmaps (demo site framed same-origin with scripts disabled; client sites use
   the latest recording's snapshot via rrweb Replayer), Friction, Attention, Journeys, **Propensity** (both
   variants, their gate verdicts, calibration, feature importance, score distribution), **Archetypes** (clusters,
   centroids, the ARI/stability banner, draft name + Approve), **Patterns** (narrative, claims with clickable
   evidence, the pattern list), Studies, Recordings (5-minute per-user ticket, every view audit-logged), Settings
   (admin; switching on republishes the consent notice; same-origin path).

## Rules (do not break)

- Raw `bx_*` tables are read only by `src/server/behaviour/**` and compliance — same rule as `event_raw`.
- Never call `sys()`-based helpers (e.g. `tenantByKey`) inside `tx()`: PGlite serialises transactions → deadlock.
- Heavy queries: `set local enable_nestloop = off` and semi-joins on `bx_sessions`; never join raw events to
  sessions without it (it took a heatmap from 10 s to 95 ms, journeys from 23 s to 130 ms).
- Replay scrubbing is key-aware (`scrubReplay`): only text-bearing fields. Blanket regex over the tree corrupts
  SVG path data — there is a test for this.
- A rate below 385 sessions is never shown; the UI shows `n < 385`.
- **Propensity is fit in two variants, and the difference matters.** `propensity` scores the first k events
  whatever they are; on seeded data it reaches AUC ~0.98, but ~90% of its gain is form-field activity, and
  touching a form is a *precondition* of submitting one, not a prediction of it. It is a lead-scoring signal,
  used at form submit. `propensity_preform` cuts the window at the visitor's first form-field event and drops
  field features, so it must predict from browsing alone (AUC ~0.82 on the same seed, top feature `pv_views`).
  **Only the pre-form variant is worth acting on mid-session.** Never quote the first-k AUC as the model's
  accuracy without saying which variant it is.
- Archetype names are written only by `approveArchetype`. A run that fails the ARI gate, and a first run with
  nothing to compare against, are stored but never shown. Noise sessions are never assigned or named.
- `started_at` comes back from the driver as a `Date`, not a string — the time split sorts on epoch ms.
- **The lead join does not feed the fitted score.** `implicit_score` and `combined_score` come from a model whose
  weights were fitted without EQI or propensity; adding them to the blend would change what every existing weight
  and every historical band meant. The two values are stored and shown beside the score. Wiring them in is a
  decision for whoever refits the scoring model, at which point they become fitted inputs rather than a thumb on
  the scale.
- Patterns prompts carry aggregates only. There is a test asserting `patterns.ts` contains no `session_id`.

## Verify

```bash
# acceptance tests (72): consent gating, masking, no IP/query strings, encryption at rest, erasure, CORS,
# size caps, bots, RLS, rate limit, anonymous tier, SDK size/fingerprinting/typed-value static checks, statistics
cp -R <a seeded data dir> /tmp/ap-test
AUDIENCE_DATA_DIR=/tmp/ap-test AUDIENCE_SCHEDULER=off AUDIENCE_INGEST_ROLLUP=off \
  node --conditions=react-server --import tsx scripts/experience-test.mts

# seed a demo brand + synthetic behaviour into a scratch dir and print every analysis
AUDIENCE_DATA_DIR=/tmp/ap-seed AUDIENCE_SCHEDULER=off node --conditions=react-server --import tsx scripts/experience-seed-check.mts
# phase 4 end to end against a seeded brand: trains both variants, prints every gate decision
AUDIENCE_DATA_DIR=/tmp/ap-seed AUDIENCE_SCHEDULER=off node --conditions=react-server --import tsx scripts/experience-phase4-check.mts

npx tsc --noEmit
```

103 acceptance tests pass (2026-11-21), including the phase-4 maths, the structural guards that the
anti-leakage cut and the approval path cannot be removed, and a check that a model fit on noise lands below the
0.70 gate. `experience-phase4-check.mts` on the synthetic seed: both variants train, score and read back; the
archetype first run is held back and the second passes ARI.

Caveats on those seed numbers, because they are easy to over-read: the seed is synthetic, so no AUC here says
anything about Komaki. Re-running the archetype refit on unchanged data gives ARI 1.000 trivially — the gate is
only meaningfully exercised once a week of new sessions has arrived. Silhouette on the seed is 0.088, i.e. the
synthetic clusters are barely separated.

Verified 2026-11-21 in a real Chrome against `next dev`: consent banner lists the experience purpose; a visitor
session produced behaviour batches + recording chunks with zero page errors; channel classified Paid; rage
clicks detected; heatmap overlay drawn on the demo page; studies, attention, journeys and the player render.

## Deploy

No new npm dependencies (rrweb is vendored under `src/sdk/vendor` and `public/vendor/rrweb`). Run
`./service.sh restart`. Tables are created on boot. Then Experience → Settings → switch on (republishes the
notice). On the demo brand: Settings → "Load synthetic demo behaviour" (background job, a few minutes).
For Komaki: tag key blocks with `data-ap-section` and key controls with `data-ap-key` in the Next.js front end.

## Verified

`tsc --noEmit` clean; `eslint` clean on every changed file (the only repo-wide errors are in the two vendored
rrweb bundles, which predate this work); the 123-test acceptance suite passes; both check scripts run end to end.

**Production build: green** (`exit 0`, "Compiled successfully", 122 pages). CONTRACT.md forbids building into the
shared `.next/` while the service is serving from it, so `next.config.ts` now honours `NEXT_DIST_DIR`:

```bash
NEXT_DIST_DIR=.next-verify npx next build   # verify without touching the running service
./service.sh restart                        # rebuild .next/ and reload (what actually deploys locally)
```

The build emits two CSS-optimizer warnings ("Unexpected token") that predate this work: Tailwind scans
`src/app/favicon.ico` and reads its bytes as two class names. They are cosmetic — the selectors match nothing —
and `@source not` does not suppress framework-detected sources, so they are left alone rather than papered over.

Service restarted and checked on :4960 — health 200, `/experience` 307 (auth), the three new APIs 401 (gated, not
404), login page renders with zero console errors, and no errors in `data/service.log` after startup. The UI
behind the login was not exercised: that needs a signed-in session.

Still true: the live server at `/opt/audience-plus` has **newer** code than this checkout. Reconcile before
deploying, then deploy only via `scripts/deploy.sh`.

## Next

1. ClickHouse for `bx_events` when Postgres volume needs it (the spec's own scale-out path; same table shapes).
2. The spec's five open questions are still open. One bears directly on the model: **whether popup enquiries count
   in the primary consumer conversion rate changes the label propensity trains on.** Also replay sampling rate for
   Komaki, retention windows, and whether the Komaki team can tag `data-ap-section` / `data-ap-key`.
3. Calibrate every threshold in the pilot. The gates (385, 300, 0.70, 0.6, 30) are the spec's starting values.
