# SEOAudit++ — build map against "SEO++ Architecture and Phase 1 Build Plan v4"

SEOAudit++ is SEO++ rebuilt on a private AI engine (Ollama), at `~/AIAgents/seoaudit-plus`,
`http://localhost:5010`, launchd `com.fourdm.seoaudit-plus`. SEO++ (port 4995) is untouched.

Rule followed throughout: at every stage the pipeline, flow of action, agents, prompts, crawler
and back-end code are SEO++'s; what changes is where the AI runs, plus the modules and
platform layers the plan adds.

## Stack — plan vs build

| Plan v4 | SEOAudit++ | Why |
|---|---|---|
| Next.js + NestJS | SEO++'s zero-dependency Node server + plain-JS front end | "reuse SEO++ code at every stage" |
| PostgreSQL + RLS | SEO++'s node:sqlite (WAL); tenant isolation enforced in ONE guard (`server.js guard()` + `lib/tenancy.js canSee/canEdit`), cross-tenant reads tested | same code base; SQLite has no RLS |
| Redis + BullMQ | in-process queues: engine GPU queue (`lib/engine.js slot()`), nightly AI batch table, schedulers | single machine |
| BigQuery (GSC/GA4 bulk export) | not built — needs a Google Cloud project (plan §14 decision) | GSC/GA4 come through Windsor as in SEO++ |
| Crawlee + Playwright | SEO++'s Scrapy crawler + Selenium render, plus a new `--mode list` | reuse |
| Ollama (vLLM later) behind OpenAI-compatible endpoint | Ollama native `/api/chat` + `/api/embed`; provider adapters local / RunPod / private URL | `format: json`, `num_ctx`, seed |
| Claude API for synthesis | Claude Sonnet 5.5 for the report designer, strategy narrative and final content (when the key is set), as in SEO++ | plan §9 |

## AI engine and GPU manager (plan §10) — `lib/engine.js`

* States asleep → waking → ready → draining → asleep; every change in `gpu_event`.
* Leases: audits (server-side, heartbeat by the job), AI features in the UI (heartbeat 60 s,
  expire after 3 misses), short per-call leases; `gpu_lease` mirrors them.
* Idle sleep (10 min), 4-hour confirmation, daily / monthly spend caps, liveness checks,
  an independent watchdog every minute, a cost meter per session (`gpu_session`, usage ledger).
* Overnight batch window (02:00 IST): alert explanations are queued and run in one wake-up.
* **E2E Networks TIR (India) — the recommended GPU route.** Provider `e2e`: a TIR Model Endpoint
  (vLLM, Hourly billing, Active Workers 0 → E2E scales it to zero), OpenAI-compatible
  `/v1/chat/completions`, bearer token. Wake = first request scales it up (cold start polled up to
  15 min); sleep = E2E's idle timeout, which the cost meter adds to each session. Embeddings stay
  on this Mac. E2E GPU *nodes* are deliberately not used: a powered-off node keeps billing.
  Tested end to end against a stand-in OpenAI-compatible endpoint; not yet against a real TIR endpoint.
* Providers: `local` (this Mac, private port, models in `data/engine/models`), `runpod`
  (start/stop pod by REST; needs an auth proxy in front of Ollama), `remote` (any private URL,
  e.g. Cloud Run GPU with scale-to-zero, or a GPU box over Tailscale). Switch in Settings.
* Nothing about the engine reaches users: every API reply passes `engine.scrub()`, log lines
  are scrubbed at the source, agents are labelled by ROLE ("Analyst model"). Admins see model
  tags only in Settings → AI engine. A test fails if any reply names the engine.

Models on this 8 GB Mac: `qwen3:4b-instruct-2507` (all text roles) and `qwen3-embedding:0.6b`
(Apache 2.0, per plan §9). On a 24–48 GB GPU, set larger models per role in Settings.

## Multi-model GPU layout and the parity gate

SEO++ runs its agents on six large open-weight models (GLM 5.3 753B, GLM 5.3 Flash 321B,
DeepSeek V4 Flash 304B, Kimi K3 2.78T, DeepSeek V4 Pro 1.65T, Qwen3.8 27B). Self-hosting all of
them would take several 8×H200 nodes that cannot usefully scale to zero. SEOAudit++ therefore:

* runs **tiers**, each its own endpoint with its own lifecycle, queue, cost meter and failover:
  FAST tier = Qwen/Qwen3.8-27B (the exact model SEO++ uses for schema; 1× L40S, FP8) and LARGE
  tier = zai-org/GLM-5.3-Flash (the exact model SEO++ uses for technical + backlinks, the same
  family as its GLM 5.3 agents; 8× H100, FP8), each with a RunPod Serverless backup;
* maps every agent to a tier by the model it runs on in SEO++ (`lib/models.js`, `seopp` field);
* keeps Claude for strategy, final content and the report designer, as SEO++ does;
* holds only the primary tier open during an audit; secondary tiers sleep after their own idle
  limit, and an audit pre-warms the tiers its AI stages use while the crawl runs;
* **parity gate** (`lib/parity.js`): each agent's output is compared with SEO++'s for the same
  brand (metrics in code + a blind Claude judge). Pass = judge score ≥ 95% of SEO++, coverage
  ≥ SEO++ − 2 pts, unverified numbers ≤ SEO++ + 1. A failing agent runs on Claude until it
  passes, so output never drops below SEO++. Settings → AI capabilities → Run parity test.

## Capability registry (plan §9) — `lib/models.js`

SEO++'s 12 agents, plus intent, explain, aiparse, drafts and final. Each one has an engine
role or Claude, a prompt version and a fallback, stored in settings and editable in
Settings → AI capabilities. Audit write-ups are chunked for the local model's reading window.

## Evaluation harness — `lib/evals.js`, `test/gold/`

Intent classifier: deterministic rules first, the fast model for the rest; gold-set accuracy is
recorded per (capability, engine, model, prompt version) with a 90% target.
**The starter gold set is 48 keywords and was visible while the rules were written; plan §13
asks for 500 keywords labelled by the SEO specialists. Extend `test/gold/intent.json`.**

## Accuracy principles (plan §4) — `lib/store.js`

Every response from a data source is an `ingestion_run` (source, endpoint, params hash,
credentials redacted, status, quality, cost, raw payload kept gzip in `data/raw/`). Python
DataForSEO SERP pulls report their raw files the same way. Bad pulls are quarantined.
Usage ledger: API cost, AI-engine seconds, Claude tokens. Verification gates: report summaries
(SEO++), alert explanations, content (numbers must exist in the data payload).

## Modules (plan §3)

| # | Module | Status |
|---|---|---|
| 1 | Workspaces & access | `lib/tenancy.js`: orgs, users, owner/admin/analyst/client roles, sessions, sign-in on/off, white-label branding, API tokens, audit log |
| 2 | Performance analytics | SEO++ (GSC + GA4 via Windsor) + Bing Webmaster Tools (`lib/firstparty.js`, needs the Bing key) |
| 3 | Rank tracking | SEO++ (DataForSEO live, cities, devices, daily tracker, stored SERPs); rank drops re-checked by Apify (second vendor) |
| 4 | Technical audit | SEO++ (rules with evidence, PSI) + CrUX field data + crawl-to-crawl change detection; GSC URL Inspection needs Google OAuth (not built) |
| 5 | Crawl & log intelligence | `lib/logs.js`: log upload, reverse-DNS + forward-verified Googlebot/Bingbot, crawl-budget waste, orphans, pages Google ignores |
| 6 | Keyword research | SEO++ + embeddings + gated intent classifier |
| 7 | Competitor & content gap | SEO++ portfolio / gaps / narrative insights |
| 8 | Backlinks | SEO++ backlink audit |
| 9 | AI search visibility | `lib/aivis.js`: repeated sampling on ChatGPT / Gemini / Perplexity / Claude via DataForSEO LLM Responses, deterministic mention + citation matching, Wilson ranges, SOV, LLM Mentions totals |
| 10 | Content studio | `lib/content.js`: brief (code) → outline/draft (engine) → final (Claude) → gate + grader → review queue → export |
| 11 | Internal linking | embeddings (stored) × internal authority; broken/orphan link findings |
| 12 | Local SEO | local-pack visibility by city from stored SERPs; GBP waits for a Windsor GBP account (none linked) |
| 13 | Alerts & anomalies | `lib/monitor.js`: priority-URL monitor (3 h), verified alerts, rank-drop and traffic anomalies, false-positive rate |
| 14 | Recommendations & tasks | work-plan tasks → tasks that close only on verified evidence (re-crawl + rules, or the next audit) |
| 15 | Reporting & forecasting | SEO++ reports + "Ask for a report" + scheduled white-label reports (`lib/schedule.js`) |

Platform: per-tenant usage ledger, AI spend caps, public read-only API (`/api/v1/*`, Bearer
token), provenance on every pull, accuracy dashboard (`lib/accuracy.js`).

## Needs a decision or credentials (plan §14)

* Google Cloud project for GSC / GA4 bulk export to BigQuery.
* Google OAuth for GSC URL Inspection (SEOAudit++ reads GSC through Windsor today).
* Bing Webmaster Tools API key; IndexNow key file on each site.
* A Google Business Profile account linked in Windsor.
* GPU provider (RunPod / Cloud Run) and whether client data may be processed outside India.
* The 500-keyword intent gold set and the other acceptance datasets (SEO specialists).

## Brands without Search Console or GA4 (2026-11-02)

What each area rests on when first-party data is missing, tested against the brands where the truth is known:

| Area | Source now | Measured accuracy / caveat |
|---|---|---|
| Traffic | DataForSEO bulk traffic estimate, close variants ignored | 1.02× (Fybros), 1.27× (Kundan), 0.2× (Komaki) of real clicks. Shown as a range, not corrected: 3 brands is too few. Audits of connected brands add to the range (`trafficcal|` labels). |
| Ranking keywords | DataForSEO ranked keywords, paged (brand 5,000, competitors 2,000), confirmed on live Google | Positions a median 2.7–4 places from Search Console on 3 brands. A site thin in DataForSEO's index (Kshetra: 21) relies on the live checks. |
| Index coverage | Ranking evidence, then site: on up to 60 pages (`index_check`, `index_check_max`) | Separated a real page from a fake one on Komaki; site: can miss, so a miss is "not found" (T50), an error is unknown. |
| Backlinks | Spam-filtered referring domains for every domain, DataForSEO history and broken links | Kshetra: 64 clean of 2,890. 403s (crawler blocked) are not broken links; targets our crawl saw answering are dropped. |
| Meta | M14 from the highest-demand ranked keyword; M16 from the title Google shows | M15 (CTR loss) has no substitute. |
| Schema | Raw JSON-LD plus the rendered sample | A template where the sample gained JSON-LD is "unverified" (S10), not "no schema". |
| Technical, on-page, code, speed | Own crawl, Chrome, PageSpeed (sample now led by the top-demand pages) | Independent of first-party data. |

SEO++'s 2026-11-02 round is ported too: Google-redirect results (`real_site`), 1-12 month snapshots, market view, exact `rankedFor`, verified listings. `live_rank_cap` is now 2,500, which adds live checks and time on large keyword sets.

Cannot be replaced: real clicks, CTR, conversions, engagement. They stay listed as not measured.

## Run strategy (target: one audit in 15–16 min, zero timeouts, no quality loss)

Measured on run 9 (komaki.in, 25.3 min): crawl 18.0 min, AI write-ups 6.8 min after it,
strategy lost 6 min to timeouts. What sets each number, and what was changed (2026-10-25):

| Stage | Was | Now | Why |
|---|---|---|---|
| Crawl | 1 req/s (0.4 s floor gap, Chrome contending) | ≤ ~5 req/s on a fast server | `DOWNLOAD_DELAY` 0.2 s for full crawls; AutoThrottle still stretches the gap when latency rises, PoliteBackoff halves pace on 429/503. Benchmarked locally (komaki-like mock): 301 pages 161 s → 80 s, records field-identical. |
| Crawl requests | every redirect target re-fetched; links on reused pages ignored | each URL fetched once; reused pages' links followed | Fresh mock crawl 488 → 391 requests (0 duplicates); reuse crawl finds the same URL set as a fresh one. Redirects reused under the same 7-day / 15 %-rotation rule as pages (~30 % of a refresh's requests). |
| Redirect chains (T04) | counted from crawl-time chain meta (order-dependent, 2-hop chains counted twice) | measured from the redirect graph (URL → Location) | identical findings fresh vs reuse (ids, severity, affected, totals). |
| Chrome render | tail render during the crawl | after the crawl, 3 browsers (~2 min); PageSpeed still starts with the crawl | rendering during the crawl slowed it 3–6 min. |
| Audit write-ups | parts of 4 findings, ~6.5 min chain | parts of 3 (audits with > 4 findings), all in parallel | each part is write → GPU check → correct in sequence; shorter parts = shorter steps. Every part sees all finding titles; part 1 writes the summary. |
| Work plan | one 15-sprint reply, 6.5 min | groups of 4 sprints in parallel, whole schedule as context | group 1 also writes overview/team/governance; a group that fails twice gets task-derived goals (marked `defaulted`). |
| Claude calls | non-streamed, fixed 150 s–7 min limit, timeouts retried with the same limit (strategy: 4× fail) | streamed; aborted only after 90 s of silence; 429/529/5xx/overload back off (Retry-After) up to 5 tries; ≤ 16 in flight | tested against a local SSE mock: slow stream, stall, 529, mid-stream overload all recover. |
| GPU jobs | one failed status poll killed the job; poll gap grew to 8 s | status blips skipped (gives up after 5 in a row); poll every 1–2.5 s; submit retried | |
| GPU pre-warm | timer from the last crawl's length (fired late → idle billing) | removed; AI phase warms the cached endpoint (~2 s start) when write-ups begin | |
| Strategy | Claude ×2 → Opus → GPU fallback | Claude (streamed) → Opus → code baseline; never waits on the GPU | |
| Empty summary | possible if the summary part failed | built from the measured findings after the code gate | |

Expected for a repeat audit of komaki.in: resolve 0.4 + crawl ~5 + render ~2 + AI ~3 ≈ 11–12 min
(rankings, keyword analysis, strategy and the portfolio pre-fetch all run inside the crawl).
A FIRST crawl of a 3,000-page site has nothing to reuse: ~3,000 requests at ~4–5/s ≈ 11–12 min of
crawl, so ≈ 17 min end to end — the one case still above target.

**2026-11-02: crawl reuse is off by default (`crawl_reuse`, Settings → Run size), so the estimate above no longer holds.**
An audit now fetches every page on the audit day. From the stored crawl summaries and pages files:

| Measured | Requests fetched | Crawl time | Rate |
|---|---|---|---|
| komaki.in runs 4, 6, 7, 8 (2,261 of 3,316 URLs reused, 0.4 s gap) | 1,055 | 720–771 s | 1.37–1.47/s |
| komaki.in run 9 (same, Chrome contending) | 1,055 | 1,079 s | 0.98/s |
| komaki.in run 1 (no fetch-once yet, 125 reused) | 3,823 | 2,811 s | 1.36/s |
| kundancab.in run 10, fresh, 100 pages | 104 | 37.3 s | 2.79/s |
| kundancab.in run 11, 86 pages + 1 redirect reused | 17 | 15.5 s | — |

Reuse removed 2,261 of komaki.in's 3,316 requests. Full-site pacing (0.2 s gap) has never run on a real
large site; 2.8/s is the only fresh rate measured since the pacing work (on another, small site), 3.76/s
the local mock, 5/s the ceiling.

| komaki.in crawl | 2.8/s | 3.76/s | 5/s |
|---|---|---|---|
| With reuse (1,055 requests) | 6.3 min | 4.7 min | 3.5 min |
| Every page fresh (3,316 requests) | 19.7 min | 14.7 min | 11.1 min |
| Added | +13.4 min | +10.0 min | +7.6 min |

End to end adds resolve 0.4 + render ~2 + the tail after the crawl. The tail above was estimated at ~3 min,
but was measured at 6.9 min on run 9 and 16.0 min on run 11 (no strategy overlap with a crawl, as its crawl took
15 s). With the 6.9 min tail a fresh komaki.in audit is about 20–29 min, against 13–16 min with reuse.
**A site of ~3,300 URLs cannot meet the 15–16 min target with every page fresh.** With a 9.3 min non-crawl
time the crawl budget is 6.7 min: about 1,100 URLs at 2.8/s, 1,500 at 3.76/s. A 100-page site loses about 22 s.
None of this has been validated by a run. `crawl_reuse=on` restores the old speed and reports a site partly
up to 7 days old.

Settings that override the defaults (none are set today): `audit_split_over` (4), `audit_part_size` (3),
`workplan_group` (4), `claude_parallel` (16), `check_timeout_s` (240), `render_during_crawl` (off),
env `SP_CRAWL_DELAY` / `SP_CRAWL_TARGET` for the crawler pace.

## First-party Google data + Business listings + Merchant audits (2026-10-25)

**One Google sign-in** (`lib/google.js`, Settings → "Google & first-party data"): a Google Cloud OAuth
client (Web application, redirect `http://localhost:5010/oauth/google/callback`) entered once as
`google_oauth_client_id` / `_secret`; then any number of client logins, read-only scopes, refresh
tokens in `google_conn`, never passwords. Business Profile (`business.manage`) and Merchant Center
(`content`) are separate consent buttons.

| Source | Used for | Pipeline slot (adds no run time) |
|---|---|---|
| Search Console API | query/page/date rows | `gsc.range` router: BigQuery export if it covers the whole range → API → Windsor; one source per range |
| BigQuery bulk export | complete, unsampled GSC | same router; properties chosen from what the export holds (domain property never summed with its subdomains) |
| URL Inspection API | T41 not indexed · T42 Google ignores canonical · T43 stale crawl · T44 fetch/robots · S09 rich-result errors | render window, ≤ `inspect_max` (200) URLs, 8 parallel, 2,000/day quota tracked |
| Business Profile APIs | owner view: reply rate (G08), unverified locations (G09), performance per period | collect, beside the crawl |
| Merchant API v1 | disapprovals (P08), warnings (P09), unclaimed site (P10), free-listing performance | collect, beside the crawl |
| Bing Webmaster Tools | clicks/impressions per period (dashboard) | collect, beside the crawl |

**Business listings audit (`local`, G01–G11)** and **Merchant / Shopping audit (`merchant`, P01–P10)**,
brand vs every competitor (`lib/localmerchant.js`): DataForSEO Business Data per city and DataForSEO
Merchant (Google Shopping); `probe/places.py` (Selenium, current Chrome UA, WebDriverWait ≤ 15 s,
6–14 s human-paced gaps, stops at the first block page — never bypasses one) for the live Maps
listing and Shopping page; local-pack and product-carousel share from the SERPs the rankings stage
already fetched; LocalBusiness / Product-Offer markup from the Scrapy crawl. Both areas score null
("not measured") when no source has data, so they never mark a site down for missing connections.
Each has its agent (write → GPU check → correct), its report section with a brand-vs-competitor table,
and its tab in the app.

**Not yet exercised live** (the user asked for no test runs): Google APIs (no OAuth client yet), the
DataForSEO business/merchant endpoints, and the browser probe against Google. Offline tests: router
(9 cases), Local/Merchant audits on synthetic evidence, crawler + audits on a local mock site.

## UI v5 (2026-10-25)
`public/styles.css` rewritten as one system (the stacked v1–v4 skins removed; backup of v4 in the
session scratchpad): SF / Inter type on Apple's scale, Apple system colours as accents (one per audit
area, colour-tile sidebar), indigo→blue brand gradient as the corporate anchor, capsule CTAs with
spring press, segmented controls, page enter + stagger, rings that draw in, KPI count-up, full dark
mode, reduced-motion respected, container-query finding rows, no horizontal overflow at 375 px.
