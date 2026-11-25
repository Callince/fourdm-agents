# Audience+ — cold-start workflow audit

**Date:** 2026-09-24 · **Method:** a fresh, empty `AUDIENCE_DATA_DIR` (no demo brand), driving the real
App Router route handlers from tsx scripts. No `next dev`, no `next build`, the live service on 4960 untouched.

The owner's verdict under test: *"audience + is too difficult to set up at the backend and its not working in
real world case."*

**Verdict in one line: the first half is true and it is the onboarding's design, not the product's. The second
half is true for one specific, very likely first move — importing a lead back-catalogue — and that is a real bug.**

---

## Headline metrics

| | |
|---|---|
| **Distinct values a user must paste to satisfy everything the app asks for** | **29** |
| **External consoles they must visit for that** | **17** |
| Distinct values to paste for the shortest path to a real, cited insight | **0** |
| External consoles for that path | **0** |
| Values / consoles for a sensible "good" setup (AI narration + ad spend + market data, no tag, no audience sync) | **5 / 4** |

The 29 = 22 non-optional credential fields across the 13 credential kinds in `src/lib/credentials.ts`
(12 further fields are optional) + 3 environment variables (`AUDIENCE_PUBLIC_URL`, `AUDIENCE_CNAME_TARGET`,
`AUDIENCE_KMS_KEY`) + 2 DNS record values + the tracking snippet + the WhatsApp webhook URL.

The 17 consoles: DNS provider · the brand's website or GTM · a host for the public deployment · Google Cloud
(Data Manager) · Google Ads · Google Cloud again (GA4/GSC OAuth client + consent screen) · GA4 · Search Console ·
developers.facebook.com · Meta Business settings · Meta Ads Manager · Meta app → WhatsApp · OpenRouter ·
Anthropic · Windsor.ai · DataForSEO · Ahrefs (+ Apify and Calendarific if wanted — 19 at the outside).

**The gap between 29/17 and 0/0 is the whole finding.** Everything needed for first value already exists in the
product; the onboarding does not know that, and leads with the 29.

---

## 1. The real journey, cold start to first value

Grades: **BLOCKER** = cannot proceed without infrastructure, money or someone else's permission ·
**FRICTION** = possible but confusing or slow · **FINE**.

### 0 · Deploy

| | |
|---|---|
| User does | Runs `./service.sh install`, or deploys to a public host and sets 3 env vars. |
| Leaves the app | Yes — a hosting provider, and DNS. |
| Pastes | `AUDIENCE_PUBLIC_URL`, `AUDIENCE_CNAME_TARGET`, `AUDIENCE_KMS_KEY`. |
| Time | 0 min on localhost; half a day to a real HTTPS host with DNS. |
| If wrong | Nothing says the CNAME target is still the placeholder. `AUDIENCE_CNAME_TARGET` defaults to `cname.audienceplus.app`, which is **NXDOMAIN** (verified). |
| Grade | **FINE** for everything except tracking, dealer links, WhatsApp and Meta OAuth — **BLOCKER** for those four. |

### 1 · Sign-up

`GET /api/auth/state` → `{needsSetup:true}`. `POST /api/auth/setup` takes agency name, your name, email,
password (≥10 chars). Four fields, ~1 minute, clean 409 if a workspace already exists. **FINE.**

Note: **"Load a demo brand" is checked by default** (`src/app/login/page.tsx:16`). Good for a first look, and
it is also why the genuinely-new-customer path is under-tested: everything downstream has a plausible-looking
Voltra Motors to render.

### 2 · First brand

`POST /api/tenants` — name required, **domain optional and not marked `required` in the dialog**
(`src/components/shell/new-brand.tsx:41`). Bad domains get the contract's 422 with a readable message
(`domain: Enter a domain like brand.com`). ~30 s. **FINE — unless the domain is left blank, then BLOCKER
(see Bug 1).**

### 3 · Wizard step 1 — Brand

`done: true` unconditionally. **FINE.**

### 4 · Wizard step 2 — Connect domain

| | |
|---|---|
| User does | Creates `CNAME id.<brand>.com → <AUDIENCE_CNAME_TARGET>` at the brand's DNS provider, then presses **Verify DNS now**. |
| Leaves the app | Yes — the DNS provider, which on an agency engagement usually belongs to the *client's* IT. |
| Pastes | 2 values (host, target). |
| Time | 5 minutes of work, plus hours or days of waiting for someone else's permission. |
| If wrong | Genuinely good messages: `id.kestrelmotors.example doesn't exist in DNS yet. Add CNAME … → …; changes can take a few minutes to propagate.` Flattened/ALIAS records are handled. |
| Grade | **BLOCKER.** This is the wizard's only hard gate: `canContinue` requires `cname_status === 'verified'` or an explicit test-mode opt-in (`src/app/(app)/settings/page.tsx:40`). |

Two ways this breaks beyond "someone else owns DNS": **Bug 1** (no domain → no escape hatch) and **Bug 2**
(verification passes against a target that does not exist).

### 5 · Wizard step 3 — Consent banner · 6 · step 4 — Event selection

One save each (`PUT /api/settings/consent`, `PUT /api/settings/events`); each sets its own `*_reviewed` flag
and publishes a new notice version. Verified: both steps flip to `done` with a single click.
The generated DPDP notice is real and itemised. ~5 minutes. **FINE** — with the honest caveat the
SETUP-GUIDE already makes, that a person has to read the notice before it goes live.

### 7 · Wizard step 5 — Credentials

`done` requires at least one credential whose **live** test passed (`src/server/settings.ts:70`). There is no
key you can obtain without leaving the app and, for the ad platforms, without someone else's admin rights.
Skippable (`canContinue` allows it), and every unsaved test answers cleanly:
`{"ok":false,"message":"Nothing saved yet for this connection."}`; "Re-test everything" with zero credentials
returns 200 with an empty result list. 20 minutes for the keys you own; days for the ones you don't.
**FRICTION** — but the step can never read *done* for a customer who buys none of the data vendors, so the
progress bar is permanently incomplete.

### 8 · Wizard step 6 — Team

The wizard itself marks it reviewed on Continue. **FINE.**

### 9 · Wizard step 7 — Outcome capture

`done` once a dealer portal token, an `outcome_ingest` row or a recent `deal_outcome` exists. But **dealers are
not a step in the wizard at all** — they live on `/leads?tab=dealers`. Minting a link for a dealer that does not
exist is a clean 404 (`Dealer not found`), which is correct and useless: the user has no idea they were
supposed to add dealers first. **FRICTION**, and it is the trigger for Bug 3.

### 10 · Install / tag

Three honest modes (`/api/ingest/import/setup`): tag, GTM, **"I can't touch the site"**. The GTM container
export is real and correct (`exportFormatVersion: 2`, All-Pages trigger, no secrets in it). The snippet is
produced even with an unverified CNAME — pointing at `http://localhost:4960/s/<key>/sdk.js`, which is useless
on a real site but not misleading, since the Install tab shows CNAME state alongside.
**FINE** with GTM · **BLOCKER** without site access, *except* that no-tag mode is a genuine, complete answer —
which the wizard never mentions.

### 11 · Credentials & ad accounts / Connections

10 cards, `readiness: {done: 0, total: 10}`. On a cold install the single "most useful next step" the app
names is:

> *"Google Ads audiences still needs one of: Google's Data Manager API, Windsor.ai, a file export."*

That is priority 1 in `src/server/connect/catalog.ts` and it is the most-permissioned thing in the product
(Google Cloud project + Google Ads admin + Customer Match terms). The card text itself is excellent — it
tells you the file export needs nothing — but the *ordering* tells a brand-new customer that their first job
is the hardest one. See Recommendation 1. **FRICTION, and the single biggest cause of the owner's verdict.**

### 12 · Segments

Rule segments work on an empty brand and say so honestly (`0 visitors match (0.0% of 0)`). Clustering refuses
with the best error message in the product: `Only 0 visitor profiles so far — clustering needs at least 20.`
hint `Install the tag and let the rollup build visitor features first.` **FINE.**

### 13 · Sync / export

Creating an export of an empty segment is a clean 400 with a genuinely useful hint
(`0 of 0 members are both consented and identified` … `0 have no marketing consent and 0 have no email or
phone on file`). **FINE.**

### 14 · Leads

CSV import works with zero credentials, scores and bands each lead, backdates `created_at`, clears the SLA
clock for historical rows, and de-duplicates. Then **Bug 3** happens. **BLOCKER in practice.**

### 15 · Dealer outcomes

Dealer close-out links mint fine; a bad token is a clean 404 (`This link isn't valid.`). The CSV importer has a
good client-side column matcher (`stage`, `outcome`, `won_lost` → `status`). Dealers must be willing to tap a
WhatsApp link — someone else's behaviour, but cheap. **FINE**, gated on Bug 3.

### 16 · The reports

All 19 assessments return 200 on a completely empty brand, with no NaN and no Infinity anywhere, and every one
carries at least one caveat naming what is missing. The flagship Search-to-Sale says exactly what it needs:
*"8 more weeks of closed-deal history and 10 more attributed closed deals needed."* This layer is the best-built
part of the product. **FINE.**

---

## 2. Bugs, with evidence

Reproduce with the scripts added by this audit:

```bash
SCRATCH=/private/tmp/claude-501/-Users-bharathviswanathan-Desktop/d68a4869-29de-4c92-ba17-a595752f2851/scratchpad
rm -rf $SCRATCH/wa-db && mkdir -p $SCRATCH/wa-db
AUDIENCE_DATA_DIR=$SCRATCH/wa-db node --conditions=react-server --import tsx scripts/coldstart-journey.mts   # empty-state sweep, 50 GETs
AUDIENCE_DATA_DIR=$SCRATCH/wa-db node --conditions=react-server --import tsx scripts/coldstart-deep.mts      # 19 assessments, segments, research
AUDIENCE_DATA_DIR=$SCRATCH/wa-db node --conditions=react-server --import tsx scripts/coldstart-blockers.mts  # wizard completability
AUDIENCE_DATA_DIR=$SCRATCH/wa-db node --conditions=react-server --import tsx scripts/coldstart-parked.mts    # Bug 3 + minimum path
AUDIENCE_DATA_DIR=$SCRATCH/wa-db node --conditions=react-server --import tsx scripts/coldstart-alerts.mts    # every scheduled job on a new brand
```

`scripts/coldstart-kit.mts` is the harness: it enters Next's request `AsyncLocalStorage` manually so a script
can call `tenantRoute` handlers (which need `cookies()`) and keep a session cookie across calls. Until now **no
script in `scripts/` exercised a single authenticated route handler** — that absence is itself the best evidence
for the central hypothesis.

### Bug 1 — A brand created without a domain makes wizard step 2 impossible to complete · **HIGH**

* `src/components/shell/new-brand.tsx:41` — the "Website domain" input has no `required`; `src/app/api/tenants/route.ts:15` accepts `""`.
* `src/server/tenants.ts:18` — no domain ⇒ `cname_host = null`.
* `src/app/(app)/settings/_c/domain.tsx:60` — when `host` is falsy the panel renders **only a sentence**. The **"Continue in test mode"** button (line 86) sits *inside* the `host ? …` branch, so the one control that can unblock the step is hidden exactly when it is needed.
* `src/app/(app)/settings/page.tsx:40` — `canContinue` for step 2 is `st.done || st.testMode`. Both false.

Reproduce (`coldstart-blockers.mts`, first section): create `{name: "Harrow Estates"}` with no domain →
`cname_host: null`, `domain` step `{done: false, testMode: false}`; `POST /api/settings/domain/verify` → 400
`Set the brand's website domain first`; `POST /api/settings/domain/test-mode` → **200**, and the step
immediately unblocks. So the API is fine and the dead end is purely the hidden button.

What a user sees: a disabled **Continue**, a footer saying *"Verify DNS (or explicitly choose test mode) to
continue"*, and no way to choose test mode. The only route out is to guess that step 1 is where the domain
lives.

*Filed, not fixed* — adding a control is structural. Copy improved (see "Fixed" below).

### Bug 2 — CNAME verification checks the record's text, not that the collector exists · **HIGH**

`src/server/settings.ts:28` — `verifyCname` does `dns.resolveCname(host)` and compares the returned string to
`CNAME_TARGET`. It never resolves the target. `CNAME_TARGET` defaults to `cname.audienceplus.app`
(`src/server/settings.ts:6`), which is **NXDOMAIN** (`host cname.audienceplus.app` → `not found: 3(NXDOMAIN)`).

So a diligent customer on a default install creates `CNAME id.brand.com → cname.audienceplus.app`, presses
Verify, gets *"Domain verified — the identity cookie is now first-party"*, and `test_mode` is **cleared**
(`src/app/api/settings/domain/verify/route.ts:14`). Tracking is now "live" against a host that does not exist,
and the app has stopped warning them. The flattened-A fallback (`settings.ts:37`) does resolve the target —
so the *less* standard record is checked more strictly than the documented one.

*Filed.* Fix: resolve `CNAME_TARGET` (or HTTP-probe `/c/<key>/config` through the new host) before declaring
verified, and refuse to verify at all while the target is still the placeholder.

### Bug 3 — A historical lead import parks every lead permanently, and takes the whole dealer/outcome layer with it · **HIGH · the "not working in the real world" bug**

Chain:

1. `src/server/ingest/notag/leads-import.ts:236` routes each imported lead at import time. A new customer has no dealers yet ⇒ `pickDealer` returns `no_dealer` (`src/server/leads/routing.ts:103`) and every lead is parked.
2. `src/server/leads/routing.ts:53` counts capacity against leads assigned **today**, so even *with* dealers a bulk import exhausts `sum(capacity_per_day)` and parks the rest as `no_capacity`.
3. `src/server/leads/jobs.ts:86` — the retry sweep only picks up parked leads with `created_at >= now() - interval '7 days'`. Imported leads are backdated, so **they are never retried**.
4. There is no bulk re-route endpoint or UI action anywhere (`grep -rn "reroute" src/app` finds only label strings). `PATCH /api/leads/[id]` assigns one lead at a time.

Reproduce (`coldstart-parked.mts`): import 300 leads dated 10–180 days ago → `[{routing_flag: "no_dealer", n: 300}]`.
Add two dealers. Run `slaSweep` twice → `{retried: 0}`. Flags unchanged: **300 still `no_dealer`**, all 300
older than the sweep's 7-day window.

Downstream damage, measured after also importing 200 matched outcomes:

* `/api/outcomes/coverage` → `{eligible: 0, covered: 0, unassigned: 278, coverage: null, health: "insufficient"}` — because eligibility requires `l.dealer_id is not null` (`src/server/outcomes/coverage.ts:20,32`). Wizard step 7 and the coverage card stay red with 200 outcomes on file.
* `/api/dealers/leaderboard` → both dealers `{assigned: 0, outcomes: 0, conversionRate: null, slaRate: null}`.
* `/api/overview` → `sla = null`, and the Leads board shows 300 leads with "No dealer for this area".

A customer doing the single most obvious first thing therefore ends up with a product that shows nothing about
its own data. That is the owner's second sentence, exactly.

*Filed.* Minimal fix is small but genuinely structural: (a) drop or widen the sweep's `created_at` window and
order by `updated_at` so old parked leads are retried without starving new ones; (b) make `dealerCandidates`
ignore today's capacity when the lead is historical; (c) add a "Re-route N unassigned leads" action, and run it
automatically the first time a dealer is created.

### Bug 4 — Recording an outcome invents a first-contact time, and that number is published to the peer benchmark pool · **MEDIUM-HIGH**

`src/server/leads/outcomes.ts:43`:

```sql
update leads set status = $3, first_contact_at = coalesce(first_contact_at, now()), …
```

For a backdated lead, "first response" becomes the lead's *age*. Measured: after importing 200 outcomes onto
leads 10–180 days old, `/api/benchmarks` reports this brand's `first_response_mins = 105,066` — **73 days** —
with `n = 52, enough: true`. `src/server/benchmarks/metrics.ts:100-114` computes it as
`median(first_contact_at − created_at)` and `put()`s it into the anonymised, opt-in, k≥5 peer pool. One brand
that back-loads its history poisons a metric other tenants read.

*Filed.* Fix: leave `first_contact_at` null when the outcome is backfilled (pass the importer's `closedAt`
through, or a `backfill: true` flag), and exclude leads whose first contact was synthesised from the
first-response metric.

### Bug 5 — Region-level lead and outcome analysis is silently withheld whenever there are no sessions · **MEDIUM**

`src/server/assessments/catalog/geo.ts:38` — `rows` is built by mapping over `regions`, which comes from
`session_rollup` only; the `leads` result (which has `l.region`, `outcomes`, `won` — everything needed) is
merged *into* those rows. With no tag there are no sessions, `regions` is empty, `rows` is empty, and
`byWon = rows.filter(r => r.outcomes >= 20)` can never fire.

Measured: with 300 leads and 200 outcomes across two states, `geo_quality` returns
`caveats: ["Too few recorded dealer outcomes per region (need 20+) to rank regions on lead→sale rate."]` —
it has 200 of them. "Which regions close best" is the single most valuable question a no-tag automotive client
can ask, and the data is right there.

This is the clearest fingerprint of the central hypothesis: the demo brand has 6.5k sessions, so `regions` is
never empty and this path never ran.

*Filed.* Fix: build `rows` from the union of `regions` and `leads` keys.

### Bug 6 — `0/0` is reported as `0%`, not "no data" · **MEDIUM (honesty, not correctness)**

`src/server/assessments/stats.ts:27` — `pctv = (a,b) => round(b ? 100*a/b : 0)`. Every rate in the assessment
layer therefore reads **0%** when the denominator is zero. On an empty brand `geo_quality` states *"Overall
session conversion rate: 0%"* — a claim, from zero sessions. `/api/overview` and `/api/leads/stats` get this
right (`engaged: null`, `compliance: null`), so the two layers disagree about how to say "unknown".

*Filed* — changing `pctv` touches every assessment. Fix: return `null` for `b === 0` and let the fact renderer
print "n/a", which `Builder.f` already supports (Deep Research prints `"n/a"` for the S2S yield).

### Bug 7 — Two internally inconsistent answers to "what is our outcome coverage?" · **LOW-MEDIUM**

On the same data: `/api/outcomes/coverage` → `coverage: null, health: "insufficient"` (requires a dealer),
while `/api/benchmarks` → `outcome_coverage = 0.40, n = 130, enough: true` (`benchmarks/metrics.ts:116`, no
dealer requirement). Two cards, two numbers, no explanation. *Filed.*

### Bug 8 — A brand-new install raises an alert on its first night · **LOW**

`coldstart-alerts.mts` runs every scheduled job against a brand created seconds earlier. Nothing throws (good),
but one alert appears:

```
s2s_market / info / "Search-to-Sale is running on first-party data only"
"No DataForSEO credentials — Google Trends interest and SERP positions are skipped."
```

A customer who has configured nothing yet is told something is wrong on day 1. *Filed.* Fix: suppress
market-data alerts until the brand has any first-party data at all, or until someone has opened
Search-to-Sale.

### Bug 9 — Omitting a dealer's numeric field produces `received NaN` instead of a message · **LOW**

`src/app/api/dealers/route.ts:17-18` — `z.coerce.number()` turns a missing field into `NaN`:
`{"capacityPerDay":"Invalid input: expected number, received NaN","slaMinutes":"Invalid input: expected number, received NaN"}`.
The UI always pre-fills `20`/`30` so a human never sees it; an API or scripted integration does, and the DB
already has those exact defaults (`schema.sql:269-270`). *Filed* (a `.default()` interacts with
`Fields.partial()` used by PATCH, so it wants a test, not a blind edit).

### What is *not* broken — and it matters

Across ~50 GET endpoints, 19 assessment previews, 11 scheduled jobs and every write path, on a brand with
literally zero rows:

* **No 500s. No crashes. No NaN. No Infinity.** Every division in `stats.ts` is guarded.
* Every tenant route answers **409 `no_tenant`** (not 500) when no brand is selected.
* Every error carries the contract's `{code, message, hint?, fields?, requestId}` and an `X-Request-Id`.
* Every empty chart returns `[]`, every unknown rate returns `null` at the API layer, every assessment carries a caveat.
* Every LLM-dependent path degrades to `narratedBy: "rules"` with a labelled note, exactly as the contract requires.
* No alerts fire on a fresh brand until the first nightly, and then only the one in Bug 8.

**The empty-state engineering is genuinely good.** The problem is not robustness.

---

## 3. The honest minimum path to first value

Using only what exists today. **Zero credentials, zero external consoles.**

| # | Do this | Where | Time | What you get |
|---|---|---|---|---|
| 1 | Sign up (untick the demo brand) | the app | 1 m | — |
| 2 | Add the brand — **with its domain**, even if you'll never install a tag | the app | 1 m | avoids Bug 1 |
| 3 | Settings → Install → **"I can't touch the site"** | the app | 10 s | stands the CNAME step down (`test_mode`), and the capability panel honestly lists what does and doesn't work |
| 4 | Leads → Dealers → add your dealers **(do this BEFORE any import — Bug 3)** | the app | 5 m | routing, SLA and the leaderboard become possible |
| 5 | Settings → Consent, then Events — one save each | the app | 5 m | a real itemised DPDP notice, v2 published |
| 6 | Import the lead history CSV (`/api/ingest/import/leads`) | the app | 10 m | leads scored, banded and routed; `lead_seriousness` becomes readable |
| 7 | Import the close-out CSV (`/api/outcomes/import`) | the app | 10 m | **first real insight** |
| 8 | Mint dealer close-out links and WhatsApp them | the app | 5 m | outcomes keep arriving without a DMS |

**Elapsed: 35–40 minutes of in-app work, plus however long it takes to pull two CSVs out of the DMS.**

Measured at step 7, on 300 leads and 200 outcomes:

* `lead_to_sale_rate = 26% (n=200)`, `time_to_close_days = 12 (n=52)`, six `lost_share_*` splits — all `enough: true`
* `lead_seriousness` — full band-by-band close rates from `leads` + `deal_outcomes`
* the scoring model **actually retrains**: `{trained: true, outcomes: 200, version: 2}` with a holdout AUC and a calibration table
* Benchmarks unlock the moment the brand opts in

Then the **next** milestone, for 1 value and 1 console (~3 minutes): paste an OpenRouter key → every narrative
stops saying "rule-based". Add Anthropic and Deep Research, Brand Uplift and lead rationales come alive. Add a
Windsor.ai key (1 value, 1 console) and Campaigns shows cost per *real* lead and per *sale*.

### What the app does instead

| The wizard presents | Truth |
|---|---|
| Step 2 **Connect domain** as the one hard gate | Optional. The whole product runs in no-tag mode, and the app knows it (`ingest/notag/mode.ts` classifies every capability) — but the wizard never offers that answer. |
| Step 5 **Credentials** as a step with a completion state | Nothing in the minimum path needs a credential. It can never read *done* for a customer who buys no data vendors. |
| Step 7 **Outcome capture** last, with no mention of dealers | Dealers are the prerequisite for steps 4→7 of the real path and are not a wizard step at all. |
| Connections: **"0 of 10"**, next step = Google Ads audiences | 0 of 10 is the correct count of external integrations and the *wrong* measure of readiness. The card itself says a file export needs no setup; the ordering buries that. |
| Overview hero = Search-to-Sale | Needs 8 weeks of closed-deal history and 10 attributed deals. A day-1 customer's hero metric is permanently `insufficient`. |
| Overview empty states: *"Install the SDK on your site"* | Tag-centric. Correct for the demo brand; wrong for the customer who will import. |

Conversely, **everything genuinely required is required for a real reason** — DNS for a first-party cookie that
survives Safari ITP, a Google Cloud project because Google closed the old route in April 2026, Meta Business
admin because Meta owns that permission. The SETUP-GUIDE's "what needs an access point you didn't mention"
table is unusually honest. None of that work is invented. It is just all presented as step 2 of 7 rather than
as month 2.

---

## 4. The smallest change set that makes the owner's verdict false

Ranked by (verdict moved) ÷ (effort).

### 1. Ask "can you put a tag on the site?" as the wizard's **first** question · S (½ day)

`src/app/(app)/settings/page.tsx` + `src/app/(app)/settings/_c/install.tsx`

Move the existing three-way mode chooser (`/api/ingest/import/setup` — it is already built, already writes
`collection_mode`, and `setupState` already stands the domain step down for `none`) to the front of the wizard.
Answer "I can't touch the site" and steps 2 and 10 **disappear** rather than being skipped. Answer "GTM" and
step 2 becomes "copy this into a Custom HTML tag".

This one change removes the only hard gate, removes Bug 1's dead end, and replaces the product's
most-permissioned first ask with a question the user can actually answer.

### 2. Make Dealers a wizard step, before leads · S (½ day)

`src/app/(app)/settings/page.tsx`, reusing `src/app/(app)/leads/_c/dealers.tsx`

Insert **"Your dealers or sales outlets"** as step 3. It is the prerequisite for routing, SLA, the leaderboard,
outcome coverage and step 7, and it is currently invisible during setup. Fixes the *cause* of Bug 3; Bug 3's
code fix (item 4) handles customers who already tripped it.

### 3. Re-shape the wizard into two phases and re-scope the progress bar · S (½ day)

`src/app/(app)/settings/page.tsx:26-34`, `src/server/settings.ts:64-73`

```
Start here (4 steps, all in-app, no credentials)
  1 Brand          2 How we collect     3 Dealers        4 Consent & events
Connect the outside world (optional, do it when you need it)
  Tracking domain · Data & AI keys · Ad accounts · Team · Outcome automation
```

Compute the progress bar over phase 1 only, so a customer who has done the real work sees **4/4**, not the
**2/7** we measured at first value. Add an explicit `optional: true` to the phase-2 steps and stop showing them
as incomplete work.

### 4. Fix the parked-lead trap · M (1 day) — **the one correctness fix that must ship**

* `src/server/leads/jobs.ts:86` — drop the 7-day `created_at` window; order by `updated_at` (oldest-retried-first) so a permanently unroutable lead cannot starve new ones.
* `src/server/leads/routing.ts:53` — skip today's-capacity when the lead is historical (the importer already knows: `leads-import.ts:222`).
* `src/app/api/leads/route.ts` (or a new `/api/leads/reroute`) — a bulk "Re-route N unassigned leads" action, surfaced on the Leads board whenever `routing_flag in ('no_dealer','no_capacity')` has rows, and fired automatically the first time a dealer is created.
* `src/server/leads/outcomes.ts:43` and `src/server/benchmarks/metrics.ts:100` — stop synthesising `first_contact_at` on backfilled outcomes, and exclude synthesised values from `first_response_mins` (Bug 4).

### 5. Re-order and re-frame Connections · S (½ day)

`src/server/connect/catalog.ts` (priorities) + `src/server/connect/readiness.ts:374`

* Move **AI models** to priority 1 — it is one paste, one console, it unblocks every narrative in the product, and it is the only connection a customer can complete alone in three minutes.
* Move the two audience-sync cards below the data cards.
* Change the readiness line from *"0 of 10 connections"* to *"Nothing here is required. Audience+ works on your own data; these add outside data."* Today's headline — *"Google Ads audiences still needs one of…"* on a brand with no data at all — is the single sentence most likely to produce the owner's verdict.
* When a card's prerequisite belongs to someone else, lead with that: **"This needs admin on the Google Ads account. If that isn't you → Ask someone else for this"** — `src/server/connect/handoff.ts` already writes the request; promote it from a link to the card's primary action.

### 6. Pick the Overview hero by maturity · S (½ day)

`src/server/overview.ts`, `src/components/overview/intelligence.tsx`

Search-to-Sale needs 8 weeks and 10 deals; `/api/s2s/overview` already returns
`maturity: {level: "early", progress: 0}`. Use it: while `level === "early"`, promote a metric the customer
*does* have (lead→sale rate, dealer close rates, lost-reason mix) and render S2S as a progress card —
*"Search-to-Sale unlocks in 8 weeks · 0 of 10 attributed deals"* — instead of an empty hero.

### 7. Copy changes where the wording is the actual blocker · XS (1 hour)

| File | Now | Should say |
|---|---|---|
| `src/components/shell/new-brand.tsx:40` | "Website domain" (optional, no hint that skipping breaks setup) | mark it required, or add *"You can add this later, but the tracking step needs it."* |
| `src/app/(app)/settings/page.tsx:28` | *"CNAME your tracking subdomain — verified live before you continue."* | *"Optional. Only needed if you'll collect behaviour from the website."* |
| `src/app/(app)/settings/page.tsx:30` | *"Credentials — each one is tested the moment you save it."* | *"Optional. Add keys when you want AI narration, ad spend or market data."* |
| `src/app/(app)/settings/page.tsx:33` | step 7 body talks only about dealer links / DMS / CSV | name the prerequisite: *"Add your dealers first (step 3)."* |
| `src/app/(app)/overview/page.tsx:209` | *"Install the SDK on your site or open the demo site"* | branch on `collection_mode`: in no-tag mode say *"Import a customer or lead CSV"*. |
| `src/app/(app)/overview/page.tsx:263` | *"Leads appear here the moment a form is submitted on your site."* | **fixed in this audit** |
| `src/app/(app)/settings/_c/domain.tsx:60` | *"Add the brand's website domain in Brand details first."* | **fixed in this audit** |

### 8. Bugs 2, 5, 6, 7, 8, 9 · M in total (1–2 days)

Bug 2 (verify the target actually resolves, and refuse to verify against the placeholder) is the one with real
customer consequences — a green tick on a dead collector. Bug 5 (union the region keys in `geo.ts`) is a
three-line change that unlocks the most valuable no-tag report in the product.

---

## 5. Verdict

**Is it too hard to set up? Yes — but almost none of that difficulty is necessary, and none of it is the
platform's engineering.** Audience+ is, underneath, in good shape: every one of the ~50 endpoints and 19
reports I drove against a completely empty brand returned correct, null-safe, well-caveated answers with the
contract's error shape, and every model-dependent feature degrades gracefully to rule-based narration. There
are no crashes to fix.

The difficulty is **onboarding design**. The wizard asks the hardest question second (a DNS record on a domain
the agency usually doesn't control, pointing at a collector host that on a default install does not exist), and
the Connections board greets a day-one customer with "0 of 10" and a next step that requires Google Cloud plus
Google Ads admin. Meanwhile the path that actually works — *"I can't touch the site" → add dealers → import two
CSVs* — reaches a real, cited, retrained-model insight in **under 40 minutes with nothing pasted and no console
visited**, and the product never once suggests it. The customer's impression of "29 values across 17 consoles"
is a presentation artefact, not a requirement.

There is also **one real correctness bug** behind "not working in the real world", and it sits on the most
likely first move. Import your lead history before adding dealers — which is exactly what the wizard's ordering
invites — and all of it parks as "No dealer for this area" and is *never* retried, because the retry sweep only
looks at the last 7 days and imported leads are backdated. From then on the dealer leaderboard, the SLA KPI and
the outcome-coverage card read zero while the data sits in the database. That is not a perception problem.

**What I would do first, in this order:** (1) ship the parked-lead fix and a "Re-route unassigned leads" button —
one day, and it turns "not working" into "working"; (2) move "can you put a tag on the site?" to the front of
the wizard and make Dealers step 3 — one day, and it deletes the only hard gate; (3) re-score the progress bar
over the four in-app steps and re-write the Connections headline to say these are optional — half a day.
Three days of work, no new infrastructure, no new money, and the owner's sentence stops being true.

---

### Fixed during this audit (trivial, provably safe)

* `src/app/(app)/overview/page.tsx` — leads empty-state copy no longer claims leads can only come from a form on the site (they also arrive by webhook and CSV import).
* `src/app/(app)/settings/_c/domain.tsx` — the no-domain message now says what is actually wrong and where to go, instead of pointing at a tab name that no longer exists in the wizard's flow.

`npx tsc --noEmit` and `npx eslint` are clean.

### Filed, not fixed

Bugs 1–9 above. All are either structural (a new control, a changed SQL window, a new bulk action, a shared
helper's return type) or need a test of their own.

### Audit artefacts left in the repo

`scripts/coldstart-als.mts`, `scripts/coldstart-kit.mts` (the request-context harness — the first thing in this
repo able to call `tenantRoute` handlers from a script), and `scripts/coldstart-{probe,journey,deep,blockers,parked,alerts}.mts`.
The scratch database was deleted.
