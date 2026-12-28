# Five-minute live refresh Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Every 5 minutes, brands whose brief runs today get yesterday and today's ad rows and GA4 stored, and pages show it.

**Architecture:** A `live` window on the existing pull runner (`run` in connect/pull.ts) reads only daily ad rows
(new `pullAdsLive` in connect/ads.ts) and GA4 at hourly grain, records nothing in the pull history, and never runs
beside a full pull. `liveRefresh()` in connect/api.ts picks the brands, backs off on failure and rebuilds totals when
rows changed; the scheduler calls it every 5 minutes. Pages: the brief preset ends today, pacing counts the elapsed
part of today, and the period bar shows "Updated N min ago" from a new `/api/measure/fresh`.

**Tech Stack:** Next.js (this repo's version), TypeScript, embedded Postgres; tests are `node --import tsx` scripts.

**Spec:** `docs/superpowers/specs/2026-12-28-bmm-live-refresh-design.md`

## Global Constraints
- Dates are UTC days (`today()` in connect).
- Refresh window = max(brief start, yesterday) → today, only when brief start ≤ today ≤ brief end, never for demo brands.
- Backoff after failures: 5, 10, 20, 40, then 60 minutes.
- `BMM_LIVE=off` disables it; the scheduler is off under `BMM_SCHEDULER=off`.
- No reach, totals, creative copy, headlines, audiences, breakdowns, social or Search Console in the refresh.
- Detail fields kept from stored rows of the same ad (stored value first): narrative, audience, format, landing_url, creative_url.
- Test run: `BMM_PYTHON=… BMM_DATA_DIR=$(mktemp -d) BMM_LLM=off BMM_PROVIDERS=off BMM_AUTO_PULL=off BMM_SCHEDULER=off node --conditions=react-server --import tsx scripts/live-refresh-test.mts`

## Review Focus
1. A full pull asked for while a refresh runs: it must wait, then run whole (not be skipped or run beside it).
2. Windsor answers today with nothing for an account that had today's rows: the safeguard keeps them (no wipe).
3. The nightly trim and S1 must not remove today's rows.
4. A brand with no ready ad/GA4 connection, or a brief that ended yesterday: no refresh, no error.
5. A refresh that changed nothing must not rebuild totals (cost every 5 minutes).

---

### Task 1: The live read

**Files:**
- Modify: `brand-measurement-manager/src/server/connect/ads.ts`, `.../connect/pull.ts`, `.../connect/trim.ts`
- Test: `brand-measurement-manager/scripts/live-refresh-test.mts` (fake Windsor as in `scripts/a2-test.mts`)

**Interfaces:**
- Produces: `pullAdsLive(tenantId, conn, item, access, win: Win, log): Promise<AdsOutcome>` (ads.ts);
  `Plan.live?: Win`; `pullLive(tenantId: string, win: Win, opts?: { onLog?: PullLog }): Promise<PullResult> | null`
  (pull.ts; null when a full pull is in flight); `pullAll` waits for an in-flight live refresh first.

- [ ] **Step 1: Write the failing test** — brand with brief (today−20 → today+10), ready meta_ads, google_ads, ga4 on
  windsor; yesterday's Meta row stored with narrative "Stored copy". Assert after `pullLive(t, {from: yesterday, to: today})`:
  today's Meta and Google rows stored; yesterday's Meta row still has narrative "Stored copy"; Windsor saw no request
  with creative, reach (`frequency`) or headline fields; `connections.config.last_pull` unchanged; GA4 rows stored for
  today; `pullLive` returns null while `inflight` holds `all:<tenant>` (start a `pullAll` and call `pullLive` at once);
  `trimToBrief(t)` leaves today's rows; Windsor answering today empty for an account with stored today rows leaves them.
- [ ] **Step 2: Run it** — Expected: FAIL (`pullLive` is not exported).
- [ ] **Step 3: Implement** `pullAdsLive` (Meta: `W_META_ADS + W_META_ADS_EXTRA`; Google: `W_GADS_ADGROUP`/`W_GADS_CAMPAIGN + W_GADS_EXTRA`;
  others: `W_GENERIC_ADS`; one chunk; `replaceAdRows(..., sel)`; fill detail from stored rows with
  `max(field)` grouped by account, campaign, adset, ad over the last 60 days); `Plan.live` in `run` (ads → `pullAdsLive`,
  social not due); `pullLive`; `pullAll` awaits `live:<tenant>`; trim's upper bound = min(brief end, today).
- [ ] **Step 4: Run it** — Expected: PASS.
- [ ] **Step 5: Commit**.

### Task 2: The five-minute pass

**Files:** Modify `src/server/connect/api.ts`, `src/server/scheduler.ts`; extend `scripts/live-refresh-test.mts`.

**Interfaces:**
- Consumes: `pullLive`.
- Produces: `liveRefresh(now?: number): Promise<{ brands: number; refreshed: number; changed: number; failed: number }>`;
  `freshAt(tenantId): Promise<string | null>` (latest of `config.live_at` and successful `last_pull.at` over ready ads/GA4 connections).

- [ ] **Step 1: Failing test** — `liveRefresh()` counts the live brand as refreshed and changed; a second call with
  nothing new: refreshed 1, changed 0; with Windsor failing: failed 1, and a call 4 minutes later skips the brand
  (refreshed 0), one 6 minutes later tries again; a brand whose brief ended yesterday is not counted; `freshAt` is set.
- [ ] **Step 2: Run** — Expected: FAIL (`liveRefresh` missing).
- [ ] **Step 3: Implement** — skip while `jobs` shows a running pull; fingerprint (count, sums) of `ad_rows` and
  `ga4_rows` over the window before/after; on change `afterPull(t, "daily")`; on success `mergeConfig(..., { live_at })`
  on each ready ads/GA4 connection; scheduler: 5-minute interval, not when `BMM_LIVE=off`.
- [ ] **Step 4: Run** — Expected: PASS. **Step 5: Commit**.

### Task 3: Today on the pages

**Files:** Modify `src/lib/measure.ts` (brief preset), `src/server/measure/perf/summary.ts` (pacing),
`src/lib/period.tsx` (MeasureBar line); Create `src/app/api/measure/fresh/route.ts`; Test `scripts/live-pages-test.mts`.

**Interfaces:**
- Produces: `expectedShare(window: Period, now: Date): number` (exported from summary.ts or `src/lib/measure.ts`);
  `GET /api/measure/fresh` → `{ at: string | null; today: string; live: boolean }`.

- [ ] **Step 1: Failing test** — `presetPeriod("brief", {start: "2026-12-01", end: "2026-12-31"}, new Date("2026-12-28T12:00:00"))`
  → to "2026-12-28"; with end "2026-12-20" → to "2026-12-20"; `presetPeriod("28d", …)` still ends "2026-12-27";
  `expectedShare({from:"2026-12-01",to:"2026-12-31"}, new Date("2026-12-28T12:00:00Z"))` = (27 + 0.5) / 31.
- [ ] **Step 2: Run** — Expected: FAIL. **Step 3: Implement**; pacing note "Counted to today, <time> UTC — today is still
  changing." when today is in the window and has spend; MeasureBar shows "Updated N min ago" (poll 60 s) and, when the
  period ends today and `live`, "Today so far, still changing".
- [ ] **Step 4: Run** the test, `npx tsc --noEmit -p .`, `npx next build` — Expected: PASS / 0 / exit 0. **Step 5: Commit**.

### Finally
Run the related suites (a-span, a-store, a-test, a-trim, short-answer, refresh-totals, foundation) — all exit 0.
