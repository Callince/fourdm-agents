# Audience+

First-party audience intelligence and lead quality on one consented identity & event layer.
Built from *Audience+ — Product Architecture* (2026-09-19).

**Open:** http://localhost:4960 · always-on via launchd (`com.fourdm.audience-plus`) · card on the Apps Dashboard (4700).

## Run

```bash
./service.sh install     # build (first time) + start at login
./service.sh restart     # rebuild + reload after code changes
./service.sh status      # health
./service.sh logs
npm run dev -- -p 4961   # hacking (separate port; don't run next dev on 4960 while the service is up)
```

First visit → create the agency admin account. Tick “Load a demo brand” to get *Voltra Motors*
(synthetic, clearly labelled) with ~97k events, 3.5k visitor profiles, ~500 leads, 22 dealers.

## Stack

Next.js 16 (App Router) · Tailwind v4 · shadcn-style components (Radix) · Recharts · Postgres 18.
Without `DATABASE_URL` the app runs **embedded Postgres (PGlite)** persisted in `data/pg`;
set `DATABASE_URL` to use a real Postgres/Timescale server — same schema, same RLS.
Fonts: Bricolage Grotesque (display), Mona Sans (text), Geist Mono (numbers).

## Architecture (matches the spec)

| Spec module | Where |
|---|---|
| CNAME identity + consent-gated Set-Cookie | `src/app/c/**`, `src/server/ingest/**`, SDK at `/s/<key>/sdk.js` (`src/sdk`) |
| Ingestion gateway + webhooks (WhatsApp, IVR, lead ads) | `src/app/c/**`, `src/app/api/ingest/**` |
| Event store (time-partitioned) | `event_raw` in `src/server/schema.sql`, monthly partitions |
| Rollup Engine (mandatory intermediary) | `src/server/rollup.ts` → `session_rollup`, `event_rollup`, `visitor_features` |
| LLM orchestration (OpenRouter + Anthropic, Uplift locked to Anthropic) | `src/server/llm.ts` |
| Assessments (16) + Deep Research | `src/server/assessments/**`, `src/server/research/**` |
| Segmentation (k-means++ → LLM naming) + ad sync | `src/server/segments/**`, `src/server/adsync/**` |
| Lead qualification, routing, SLA, outcomes feedback | `src/server/leads/**` |
| Settings, vault, onboarding wizard, team | `src/app/(app)/settings`, `src/server/vault.ts`, `src/server/checks.ts` |
| DPDP: notice generation, erasure, retention, breach | `src/lib/taxonomy.ts`, `src/server/compliance.ts`, `/compliance` |
| Scheduler (minute / hourly / nightly) | `src/server/scheduler.ts`, started from `src/instrumentation.ts` |
| **Experience analytics (v2)** — heatmaps, friction, attention, journeys, recordings, SEO / paid / direct studies | `/experience`, `src/server/behaviour/**`, `/c/[key]/b`, `/c/[key]/r`, `/s/[key]/rec.js` — see [docs/EXPERIENCE-V2.md](docs/EXPERIENCE-V2.md) |

**Tenant isolation:** every tenant table has row-level security keyed on `tenant_id` and checked
against the request's *authorized tenant list* (`app.tenant_ids`), enforced at the query layer by
running as role `app_user`. Agency admins see every brand; client users only theirs.

**Secrets:** AES-256-GCM envelope encryption. Per-brand data key wrapped by a KEK from
`AUDIENCE_KMS_KEY` (base64 32 bytes; use your cloud KMS in production) or `data/vault.key`.
Rotation re-encrypts every credential. All credential/config changes are audit-logged.

## Cross-domain intelligence (the white space)

| Report | Inputs joined | Where |
|---|---|---|
| **Search-to-Sale Index (S2S)** — flagship | market search visibility (DataForSEO Trends + SERP / Ahrefs, or first-party organic demand) × on-site research × dealer close-outs, per topic × state | `/search-to-sale`, Overview hero, Deep Research `search_to_sale` |
| **Festival & wedding-season timing** | editable regional calendar (reference dates, Calendarific, CSV) × sessions / intent / leads / deals — event study + natural-control DiD; forward playbook with campaign start dates | `/festivals`, Settings → Data inputs, Deep Research `festival_timing` |
| **Sentiment → dealer demand** | brand mentions & sentiment (DataForSEO Content Analysis, CSV, Apify) × dealer-locator rate — lagged correlation, permutation + Granger tests, spike event studies | `/sentiment`, Settings → Data inputs, Deep Research `sentiment_demand` |
| **Category benchmarks** | anonymised, opt-in, k ≥ 5 contributors, dominance rule, own agency excluded, p25/median/p75 only | `/benchmarks` |
| **Outcome capture (the moat)** | no-login dealer links, signed DMS webhook, CSV import, coverage alerts, learning-loop panel | Leads → Outcomes, Overview, setup wizard step 7 |

All statistics are computed in code; models only narrate cited facts, and every number in a narrative is verified.
Demo data (365 days) plants known effects and is labelled synthetic everywhere.

## Connecting Google Ads and Meta (Connections)

**Connections** is the do-it-yourself connection manager: no developer console knowledge needed.
Per brand you choose where the audience-sync credential comes from; uploads, hashing, consent
filtering, run history and alerts are identical whichever you pick:

| Route | Google Ads | Meta | Setup effort | What leaves Audience+ |
|---|---|---|---|---|
| **Download a file, upload it yourself** | ✓ Customer Match CSV | ✓ Custom Audience CSV | none — no credentials at all | SHA-256 hashes only (in the file you download) |
| **Data Manager API** (service-account key) | ✓ | — | a Cloud project + service-account key; no developer token, no app review | SHA-256 hashes only |
| **Meta system-user token** | — | ✓ | a token from Business settings; Standard Access is enough, no App Review | SHA-256 hashes only |
| **Windsor.ai** (opt-in, acknowledged) | ✓ Customer Match | ✗ (Windsor has no Custom Audience actions) | one API key | normalised email/phone of consented members, hashed by Windsor |
| Sign in with Google / Continue with Facebook (OAuth) | reads accounts only — see below | ✓ | a Cloud OAuth client / Meta app | SHA-256 hashes only |

**Why OAuth is no longer the Google route.** Google closed Customer Match uploads through the Google
Ads API to new integrations on **1 April 2026** — `OfflineUserDataJobService` and `UserDataService`
Customer Match requests fail unless that Google Cloud project had already been uploading Customer
Match — and **developer tokens were sunset on 9 September 2026** (API access level now attaches to the
Cloud project). Google's documented replacement is the [Data Manager
API](https://developers.google.com/data-manager/api/devguides/audiences/google-ads/customer-match):
`POST https://datamanager.googleapis.com/v1/audienceMembers:ingest`, scope
`https://www.googleapis.com/auth/datamanager`, hex SHA-256 identifiers, ≤10,000 members per request,
`validateOnly` for a free dry run. It needs no developer token and no allowlisting, and a service
account avoids the OAuth redirect entirely. Windsor's Customer Match upload routes through the same
API, so a Google account connected inside Windsor long ago must be reconnected there to pick up the
Data Manager permission.

Meta is unaffected: a new Meta app has **Standard Access** to Ads Management by default, which is
enough to manage Custom Audiences on ad accounts your own business owns (App Review only raises rate
limits). The Custom Audience terms must be accepted once per ad account. Graph API and Google Ads API
versions are auto-detected and cached; `AUDIENCE_PUBLIC_URL` overrides the OAuth redirect base.

**Windsor.ai ad data** (optional): tick this brand's accounts; spend/clicks/conversions are pulled nightly
(or on demand), stored in `ad_performance`, and shown as cost per *real* lead and sale on Campaigns and in
the Channel & Campaign Quality report. Only selected accounts are ever pulled.

**Step-by-step setup:** [SETUP-GUIDE.md](SETUP-GUIDE.md) — which key goes where, the Google and Meta
console click-paths, what needs a public URL, and the access you must hold on each platform.

## What needs your input

- **API keys** (Settings → Credentials, each tested on save): OpenRouter, Anthropic, Google
  (Data Manager service-account key for audience sync; OAuth reads account structure only — no
  developer token, retired 9 September 2026), Meta Marketing API, WhatsApp BSP, GA4/Search Console OAuth,
  DataForSEO, Ahrefs. Without model keys every narrative falls back to a rule-based summary
  built from the same numbers, and is labelled as such.
- **CNAME target:** set `AUDIENCE_CNAME_TARGET` to the public hostname of your ingestion server
  before onboarding real brands (default placeholder `cname.audienceplus.app`).
- **SDF threshold:** `AUDIENCE_SDF_PLANNING_THRESHOLD` is a planning figure, not a legal one.

## API contract

Every internal endpoint returns the resource as JSON on success and
`{ "error": { "code", "message", "hint", "fields", "requestId" } }` on failure
(400 bad input · 401 session · 403 role · 404 · 409 · 413 · 422 validation · 429 rate limit · 502 upstream · 500).
Every response carries `X-Request-Id`.
