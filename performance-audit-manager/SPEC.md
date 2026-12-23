

# Performance Audit Manager — product document (the user's build document; the product was called "PerfAudit+" when it was written)
 · 

## Summary
PerfAudit+ is one application that runs a brand's full performance audit end to end. It starts from the brief, pulls first-party data through Windsor.ai, scores every campaign on a fixed set of measurement indices, models competitors with measured accuracy, reads the GA4 funnel and audience quality, and writes the next campaign plan. Every number is computed in Python. LLMs only reason over numbers the code has already computed, and a QA gate traces each figure in the report back to the cell it came from.
Three design calls drive the rest:
- A fixed pipeline, not free-roaming agents. The stages always run in the same order (a DAG, a directed acyclic graph), and LLM calls are individual steps inside it. That keeps runs reproducible, cheap and auditable. Agents that loop freely give different answers on the same data and are hard to cost.
- 4DM's own client base is the calibration set. The 31 active brands on Windsor give real spend, CPL and traffic. Competitor estimates are checked against these true figures, so accuracy is measured rather than claimed.
- Your existing agents become modules. Each skill keeps its domain logic (algorithm knowledge, scoring frameworks, planning method) and plugs into one stage of the pipeline.
Cost. Every run is capped at $2.50 and comes in three depths: Lite at about $0.45, Standard at $1.56 and Deep at $2.37 (Section 12). Paid scraping is limited to competitor ads. Everything else is Python on official APIs or local models, and LLM tokens go only to judgement.
What this is built from, and the limits. I read the 14 agent skills synced to your account and the names of the 30 apps in ~/AIAgents. I could not read the app code itself, because the folder-access request timed out. The app-to-stage mapping in the next section is inferred from folder names and needs checking against the code. One request in the brief, 90% accuracy on competitor data, cannot be promised as stated. Section 6 shows what can reach that bar and what will be reported as a range.

## Agent inventory
Eleven of your skills map directly onto pipeline stages. Their reference files become the stages' rulebooks: algorithm notes, scoring frameworks and planning methods. Nothing is rewritten from scratch.
Existing agent (skill)
What it already does
Role in PerfAudit+
Stage
brand-strategy-director
Brand excavation, competitor universe, whitespace map
Brand understanding and competitor set
S0, S3
performance-marketing-strategist
11-input intake, audience architecture, funnel, least-cost model, phasing
Intake schema, algorithm knowledge, next-campaign planner
S0, S1, S9
fb-ig-strategy
Meta algorithm signals, competitor scraping, SOV
Meta organic algorithm rules, social share of voice
S1, S3, S5
social-media-audit
7-pillar social scoring
Organic social pillar score
S5
seo-brand-audit
Ahrefs and GSC analysis, keyword gap, SERP share of voice
Search pillar, brand-search lift input
S3, S5
linkedin-content-intelligence
8 LinkedIn content buckets
LinkedIn pillar for B2B brands
S5
influencer-intelligence
12-dimension creator scoring, pricing
Influencer pillar, when the brand used creators
S5, S9
annual-digital-strategy
16-pillar framework, KPI matrix, roadmap
Report structure and KPI matrix
S9, S10
social-media-creative-director
Creative ideation, platform-native concepts
Creative direction for the next campaign
S9
humanlike-reasoning
Calibrated judgement, bias checks
Judgement layer on every verdict
S6, S9
wp-backend-auditor
Core Web Vitals, landing page speed
Landing-page diagnosis when the conversion rate is the weak link
S6
The apps in ~/AIAgents likely cover the code side. Going by folder names only: perfaudit and performance-team for the core engine, audience-plus for segments, campaign-manager for execution, dashboard for the front end, strategy-builder and strategy-team for planning, seoaudit-plus and seo-team for search, social-team-FinalApplication for organic social, influencer-plus for creators, and brain as a candidate for the model router. This needs checking against the code before any of it is reused.

## Pipeline, stage by stage
An audit runs through 11 stages. S2 and S3 run in parallel, and every stage writes to the shared data store, so any stage can be re-run on its own. Each stage ends with a gate: if the check fails, the run stops with a named reason instead of carrying a bad number forward.
- S0 Brief and brand understanding. A structured intake: brand, category, geography, objective (awareness, leads, sales, app installs), campaign window, budget, named competitors, KPIs promised to the client, and the audit question. brand-strategy-director runs a light excavation covering product truth, price tier, audience and brand tension. Gate: the objective and campaign window must be set, or nothing downstream can be judged.
- S1 Algorithm intelligence. A versioned knowledge base of how each platform currently ranks and delivers: Meta delivery and learning phase, Advantage+, Google Smart Bidding, Performance Max, Search Quality Score, the IG and FB organic signals, YouTube, LinkedIn, and Google Search updates. A monthly deep-research job refreshes it, and each rule carries a source and a date. The rules become checks in S5, for example "more than 50 conversions per week per ad set" for exiting Meta's learning phase. Gate: any rule older than 90 days is flagged in the report.
- S2 First-party ingest (Windsor.ai). Pulls every connected account at daily grain: Meta Ads, Google Ads, GA4, Search Console, FB and IG organic, YouTube, LinkedIn, plus CRM where it exists. Gate: reconciliation. Spend in Windsor must match the platform's reported total within 1%, and GA4 paid sessions are compared with platform clicks.
- S3 Market and competitor procurement. Apify actors cover the Meta Ad Library, Google Ads Transparency Center, IG, FB and YouTube posts, and comments. DataForSEO, Ahrefs and Semrush cover search. Runs are cached by brand and date range, so a re-run costs nothing.
- S4 Normalise and build features. One canonical schema across platforms. A campaign-name parser extracts funnel stage, audience, geography and creative ID from naming conventions. Currency, time zone and attribution windows are aligned.
- S5 Measurement indices. About 25 indices per campaign, ad set and creative (Section 4), each benchmarked against the brand's own history and the 4DM category benchmark.
- S6 Campaign forensics. For each campaign: a verdict (scale, fix or stop), a CPA decomposition into the CPM, CTR and conversion-rate effects, the drivers, what could have been better, and a confidence label.
- S7 Audience and funnel (GA4). An intent score per source, campaign and segment, the funnel with drop-offs, path flows, and the segments to save for targeting and retargeting (Section 7).
- S8 Competitor modelling. Spend, activity, creative and share-of-voice estimates, each carrying a measured error band (Section 6).
- S9 Strategy and next campaign. Lessons carried forward, course corrections, the KPI tree with targets, budget allocation from response curves, a test plan, audience and retargeting plan, creative direction and a campaign-management cadence.
- S10 Report and QA. Writes .docx, .pptx and .xlsx files and a live dashboard. The QA gate checks that every number in the narrative matches a computed cell and that every claim carries a source and a date.
After each run, the lessons are written back to the brand's history. The next audit starts with what was learned last time.

## Measurement index catalogue
Every index is a pure Python function with unit tests, and each one is benchmarked two ways: against the brand's own trailing 6 months and against the 4DM category median from the client base. A raw number on its own is never shown as a verdict.
Index
Formula (summary)
What it tells you
Data
Media Efficiency Index (MEI)
Weighted geometric mean of benchmark ÷ actual for CPM, CPC and CPL or CPA
Whether the money bought media at a fair price
Windsor ads
CPA decomposition
Log split of the CPA change into CPM, CTR and CVR effects
Why cost per result moved
Windsor ads
Click-to-Session Integrity (CSI)
GA4 paid sessions ÷ platform link clicks
Accidental clicks, bots, broken tagging
Ads + GA4
Intent Depth Score (IDS)
z-scored blend of engagement rate, engaged time, pages per session, scroll, key events, return rate
How serious the traffic was
GA4
Funnel Leakage Index
Largest stage-to-stage drop vs benchmark
Where the funnel breaks
Ads + GA4
Creative Fatigue Index
CTR decay slope against cumulative frequency, per creative
When a creative wore out
Ads
Frequency Saturation Point
Frequency at which marginal reach per ₹ falls below 50% of its start
Where reach stopped being worth buying
Meta
Learning Health
Share of spend in ad sets that exited the learning phase
Whether the account was too fragmented to optimise
Meta
Fragmentation Index
Active ad sets per ₹1L of weekly budget
Over-splitting of budget
Meta, Google
Search Waste %
Spend on search terms with zero conversions and low relevance ÷ total spend
Money lost on bad queries
Google Ads
Impression Share Loss
Share lost to budget vs share lost to rank
Whether to raise budget or fix quality
Google Ads
Quality Score Mix
Spend-weighted Quality Score distribution
Ad and landing-page relevance
Google Ads
Budget Pacing Index
Actual ÷ planned spend by day
Delivery discipline
Ads + plan
Spend Concentration (HHI)
Herfindahl index across campaigns
Over-reliance on one campaign
Ads
Brand Search Lift
Change in brand-query impressions in GSC during flights, from a causal model
Whether awareness spend moved demand
GSC
Lead Quality Index
Qualified ÷ total leads, by source
Whether cheap leads were real
CRM (if connected)
Ad Share of Voice
Brand's active ads ÷ category active ads, weighted by run days
Paid presence against competitors
Apify
Search Share of Voice
CTR-weighted rank share on the tracked keyword set
Organic search presence
DataForSEO
Social Share of Voice
Brand engagements ÷ category engagements
Organic social presence
Apify + Windsor
Algorithm Alignment Score
Share of S1 platform rules the account follows
Whether the setup worked with the platform or against it
S1 + ads
Landing Page Health
LCP, INP and CLS at the 75th percentile, mobile
Whether the page cost conversions
PageSpeed
The CPA decomposition is the core of the forensics, because it shows which lever moved:
[]

The headline Performance Audit Score (0 to 100) is a weighted sum of pillar scores. The weights depend on the objective set in S0. A lead-generation brief weights Lead Quality and the CPA indices heavily. An awareness brief weights reach, frequency and Brand Search Lift.
[]

## Analytical and statistical models
Each question gets the simplest model that answers it honestly, and each model has a minimum-data rule. When a brand's data is below that minimum, the app falls back to the simpler method and says so in the report. It does not run a heavy model on thin data and present the output as insight.
Question
Model
Python library
Minimum data
Did this campaign cause the result?
Bayesian structural time series (pre and post, with control series)
tfcausalimpact
8 weeks pre-period, a stable control series
What did each channel contribute, and where does it saturate?
Bayesian marketing mix model with adstock and Hill saturation
pymc-marketing (Google Meridian as a cross-check)
About 52 weeks of weekly spend and outcomes. Below that, response curves only
How should budget be split next time?
Constrained optimiser over the fitted response curves
scipy.optimize
A fitted MMM or per-channel curves
Which touchpoints matter in the path?
Markov-chain removal effect, compared with GA4 data-driven attribution
ChannelAttribution on the GA4 BigQuery export
GA4 BigQuery export switched on
When did a creative wear out?
Piecewise regression of CTR on cumulative frequency
statsmodels
7 days of delivery per creative
What looks abnormal?
STL decomposition plus a robust z-score on the residuals
statsmodels
4 weeks of daily data
Which audiences convert, and which look alike?
Gradient-boosted classifier on GA4 user features, with SHAP for the drivers
lightgbm, shap
About 1,000 converting users
How big must the next test be?
Power analysis for two proportions
statsmodels.stats.power
The baseline conversion rate
Is the change real or noise?
Bootstrap confidence intervals on every reported delta
numpy / scipy
Always applied
Two rules apply everywhere. Every delta in the report carries a confidence interval, and a change whose interval crosses zero is labelled "not significant". The humanlike-reasoning layer then reads these outputs and writes the judgement, including what the data cannot tell us.

## Competitor modelling and the accuracy framework
90% accuracy is achievable for what competitors visibly do, and probably for ranking who spends more, but not for absolute rupee spend. The Meta Ad Library and the Google Ads Transparency Center show creatives, start dates, active status and placements. For commercial ads in India they show no spend. Every competitor spend figure is therefore modelled, and the app reports its measured error instead of a promised one.
How the model is built. The calibration set is 4DM's own clients. For each one, the app scrapes its public footprint exactly as it would a competitor's, then compares the result with the real spend in Windsor. A hierarchical Bayesian regression (pymc) learns daily spend per active ad from the footprint: active-ad count, run days, new creatives per week, format mix, placements, category and geography. Partial pooling by category lets a thin category borrow strength from similar ones. The model is validated by leaving one brand out at a time, so a score is never measured on a brand the model trained on.
[]

Competitor metric
Method
Target
How it is shown
Active ads, formats, run dates, posting rate, organic engagement
Observed directly by scraping
≥ 95% completeness, checked against a monthly manual sample
Exact number
Creative themes, hooks, offers, tone
Vision and text classification (Section 8), with a human-labelled check set
≥ 90% agreement with human labels
Exact label, with the share in each theme
Who outspends whom
Pairwise ranking from the spend model
≥ 90% pairwise accuracy on held-out brands
Rank, shown only if the target is met
Absolute monthly spend
Spend model
80% of true values fall inside the stated 80% band
Range (low to high), never a single figure
Organic search traffic
Median of Ahrefs, Semrush and DataForSEO, corrected by each category's bias against clients' real GSC data
Error measured per category
Range, with that category's measured error
Three rules keep this honest:
- A metric that misses its target on the held-out brands is shown as "directional", with its band. It is never printed as a hard number.
- Every modelled figure is labelled "modelled" and carries its error band. Where a platform has no first-party account connected, the app asks before using modelled data. Modelled data comes from public sources, covers the last 6 months, and is restricted to the platforms that matter for the brand's category.
- The model is recalibrated monthly as new client data lands. Drift above 10 points on any target pauses that metric until it is fixed.

## Audience, GA4 funnel and segments
The audience layer answers three questions per campaign: how serious the traffic was, where the funnel lost it, and which segments to build for the next campaign. Audience+ already does segmentation and pushes custom audiences to Meta and Google, so PerfAudit+ uses it as its segment engine instead of building a second one.
Two data depths. Windsor gives GA4 aggregates by source, medium, campaign, landing page and device. That is enough for the Intent Depth Score and the funnel. User-level paths, lookalike modelling and Markov attribution need the GA4 BigQuery export switched on for the brand. The report states which depth each audit ran at.
How serious the audience was. Each session is scored on the Intent Depth Score and placed in one of four tiers. Tier cut-offs are set from the brand's own distribution (quantiles), not from fixed industry numbers. The report then shows the tier mix for every campaign, which separates campaigns that bought cheap clicks from those that bought interest.
Tier
Typical behaviour (GA4 signals)
What it says about the campaign
Bounced
Not an engaged session, one page, no scroll
Mismatch between the ad's promise and the page, or poor placements
Browsing
Engaged session, low time, no key events
Interest without intent; top-of-funnel value only
Evaluating
Product, pricing or spec pages, scroll depth, return visit
Real consideration; the core retargeting pool
High intent
Key events: form start, add to cart, call click, dealer locator, WhatsApp
Close to converting; the most valuable audience
The funnel. In the app it is drawn as a funnel chart with a Sankey of paths, filtered by campaign, platform and audience. Stages run: impressions, link clicks, landing-page sessions, engaged sessions, evaluation events, key events (leads or add to cart), and qualified leads or orders. Each drop is compared with the brand's history and the category benchmark, and the Funnel Leakage Index names the worst stage.
Segments to build next. Every segment has a GA4 definition, a size, a recency window and a destination platform:
Segment
Definition
Use in the next campaign
Hot abandoners
Key event started, not completed, last 7 days
BOFU retargeting with an offer or reassurance
Evaluators
Evaluation pages or return visit, no key event, last 30 days
MOFU proof: reviews, comparisons, demos
Engaged video viewers
50% or more of a video watched on Meta or YouTube
MOFU sequencing into product content
Converters
Completed key event, last 180 days
Exclusion list for acquisition; seed for lookalikes
High-value lookalike seed
Top-decile converters by order value or lead quality
Lookalike and value-based bidding seed
Cold-traffic bouncers
Bounced tier from cold campaigns
Exclusion, so retargeting money is not wasted
Segments are checked for overlap before export. Overlap above 10% between two segments triggers an exclusion rule. That carries over the "zero spillover" rule from performance-marketing-strategist.

## Model routing: Anthropic and OpenRouter
Each job goes to the cheapest model that does it well enough, and most tagging never reaches an LLM: rules and local models handle it first. Opus writes the plan only in Deep runs, and Sonnet writes it otherwise. One security rule overrides cost: the client's first-party data goes only to Anthropic directly. OpenRouter handles public scraped data, routed only to providers with zero data retention.
Job
Primary model
Fallback
Price per 1M tokens, input / output (USD)
Next-campaign plan in Deep runs (S9)
Claude Opus 5.5
Claude Sonnet 5.5
$4 / $20
Executive summary, the plan in Lite and Standard runs, forensics on flagged campaigns, code builder, deep research (S1, S6, S9, S10)
Claude Sonnet 5.5
Claude Opus 5.5
$2 / $10; Batch API $1 / $5
First-party tagging the local models are unsure about (about 10%): search-term relevance, campaign-name parsing, comment sentiment
Claude Haiku 5.5
Claude Sonnet 5.5
$0.10 / $0.50 (prompts up to 100K tokens)
Competitor tagging the local models are unsure about: ad copy themes, offers, hooks
DeepSeek V4.1 Flash (OpenRouter)
Claude Haiku 5.5
Cheapest provider varies; check on the day
Creative vision: images, video frames, on-screen text
Gemini 3.7 Flash (OpenRouter)
Claude Sonnet 5.5
$0.75 / $3.75
Cross-model verifier: checks the narrative against the numbers JSON
Gemini 3.7 Flash (OpenRouter)
Claude Haiku 5.5
$0.75 / $3.75
Embeddings for theme clustering and dedupe
An OpenRouter embedding model, stored in Pinecone
—
Pennies per audit
Prices were taken from search results on 26 Nov 2026 (Anthropic pricing, OpenRouter benchmarks). OpenRouter prices move weekly, so the router reads live prices from OpenRouter's models API instead of hard-coding them.
Cost controls built into the router:
- Prompt caching. The algorithm knowledge base, the brand context and the index definitions are the same on every call in a run. Cached reads cost 5% of the input price on Opus 5.5 and Sonnet 5.5.
- Batch API. Forensics for 40 campaigns does not need to stream, so it runs at half price.
- Structured outputs only. Every LLM step returns JSON validated against a Pydantic schema, and a malformed reply is retried once on the fallback model.
- A token budget per audit, with a hard stop and an alert.
- No arithmetic in LLMs. Numbers are injected as computed values with their IDs. The verifier rejects any figure in the narrative that does not match one of those IDs.

## Data procurement: Python first, Apify only where no API exists
Nine of the thirteen data jobs now run in Python on official APIs or local models, and eight of those cost nothing per call. Apify is kept for the two jobs that have no official route, competitor Meta ads and competitor Google ads, plus two optional Deep-run extras. The other change from the first draft: competitor data is cached across all 4DM clients, so a competitor pulled for one brand this week costs nothing for the next.
Job
Route
Cost per run
Why this route
Brand's Meta, Google, LinkedIn ads
Windsor.ai
$0 (subscription)
Already connected; first-party truth
GA4
Windsor aggregates; GA4 Data API (google-analytics-data) for custom dimensions
$0
Official, free
Search Console
Windsor; Search Console API
$0
Official, free
Landing-page speed
PageSpeed Insights API
$0
Official, free
Competitor Instagram posts and engagement
Instagram Graph API, Business Discovery, from 4DM's own IG business account
$0
Returns other professional accounts' media with likes, comments and views. Saves and shares are not available
Competitor YouTube videos
YouTube Data API v3
$0 (daily quota)
Official, free
Competitor and brand SEO
DataForSEO Labs
$0.012 per task + $0.00012 per item
Pay per call; Ahrefs and Semrush only for cross-checking anomalies
Creative OCR and transcripts
EasyOCR and faster-whisper, run locally
$0
Already on your machine; no API needed
Theme tagging and sentiment
Local sentence-transformers and a multilingual sentiment model
$0
Handles about 90% of items before any LLM is called
Competitor Meta ads
Apify automation-lab/facebook-ads-library
$0.00039 per ad + $0.005 per run
Essential: Meta's Ad Library API excludes commercial ads not shown in the EU
Competitor Google ads
Apify silva95gustavo/google-ads-scraper
$0.0013 per ad
Essential: the Transparency Center has no official API
Competitor Facebook page posts (Deep only)
Apify apify/facebook-posts-scraper
$0.0025 per post
No open API for other brands' page posts
Comment text for sentiment (Deep only)
Apify apify/facebook-comments-scraper
$0.0017 per comment
Business Discovery gives comment counts, not text
Rules that keep Apify spend near zero:
- Shared competitor cache. Pulls are stored by competitor and date with a 7-day TTL. 4DM clients overlap by category (TMT bars, footwear, coffee, dairy), so many competitors are already fresh in the cache.
- Incremental and active-only. Only active ads and only items newer than the last pull, sorted most recent first and capped per competitor.
- One run per job. All competitors go into a single actor run, at the lowest memory setting, so the per-run start charge is paid once.
- Fallback actors stay listed (apify/facebook-ads-scraper, scrapesage/google-ads-transparency-scraper). They are used only when the canary check fails, since they cost more per result.
Apify prices are the Silver-tier Store listings on 26 Nov 2026. DataForSEO prices are from its Labs pricing page. The Instagram route follows Meta's Business Discovery documentation.

## Application architecture and tech stack
The stack is Python on the back end, since that is where your pipelines already live, with a Next.js front end. It is multi-tenant from day one, so one install serves every 4DM client with each brand's data walled off.
[]

Data enters at the bottom and moves up. The Analytics layer is where every number is computed, and the Intelligence layer above it only reads those results.
Component
Choice
Why this one
Orchestration
Prefect
Python-native DAGs, retries, caching per task, schedules for monthly refreshes
API
FastAPI with Pydantic
Typed contracts shared by the LLM steps and the front end
Warehouse
DuckDB over Parquet for analytics, Postgres for app state
Fast columnar analytics with no server to run; Postgres row-level security keeps tenants apart
Model router
LiteLLM-style router with your own routing table (or brain, if it already does this)
One interface over Anthropic and OpenRouter, with fallbacks and cost logging
Agent runtime
Claude Agent SDK, only for the code builder and deep research
The rest of the pipeline is fixed steps and does not need an agent loop
Front end
Next.js, with Plotly for the funnel and Sankey
Matches your existing Next.js work
Secrets
A cloud secret manager; tokens encrypted at rest
No API keys in config files or chat
Observability
Structured logs per run, cost per stage, an alert on failed gates
Shows what each audit cost and where it stopped
Security and reliability. Each tenant's data is isolated by row-level security and separate storage prefixes. Every pull and every export is logged with who ran it. Rate limits are set per connector. Client first-party data never leaves Anthropic plus your own infrastructure (see Section 8). Each stage is idempotent, so a failed run resumes from the failed stage instead of starting over.

## Reporting, outputs and the code builder
Every audit produces four outputs from the same computed data, so the deck, the report and the dashboard cannot disagree.
Output
Format
Audience
Built with
Audit report
.docx
Client marketing team
docx skill, house style from tone.md
Board deck
.pptx
Client CXOs
pptx skill, with the layout rules from the deck QA notes
Data workbook
.xlsx
Analysts, the 4DM team
xlsx skill: every index, campaign and segment table
Live dashboard
Web (Next.js)
4DM and the client, by login
Funnel chart, path Sankey, campaign table, segment explorer
The report answers the brief's questions in this order:
- Which campaigns worked, ranked by the objective-weighted score, with the reason for each.
- What could have been better in each campaign: the lever (CPM, CTR or CVR) that cost the most, and what fixing it would have saved.
- Strengths and weaknesses of the account: setup, algorithm alignment, creative, audience, landing pages.
- How the audience behaved on site: intent tiers, the funnel, where it leaked.
- Competitors: what they ran, how heavily, which themes and offers, and the share of voice, each with its accuracy label.
- Course corrections to make now, inside live campaigns.
- The next campaign: objective, KPI tree with targets, budget split from response curves, audience and retargeting plan, creative direction, test plan with sample sizes.
- Campaign management: a weekly optimisation cadence, kill and scale rules, and alert thresholds.
The code builder is an "ask the data" console inside the app. You type a question, for example "CPL by creative format for Tier-2 cities in October". Sonnet writes DuckDB SQL or pandas code against the canonical schema, the code runs in a sandbox (read-only data, no network, CPU and time limits), and the answer comes back with the code beside it. A useful query can be saved as a recipe. Once reviewed, a recipe becomes a new index that every future audit runs automatically.
The QA gate before anything is exported:
- Every number in the narrative matches a computed cell ID. Any mismatch blocks the export.
- Every external claim carries a source and the date it was pulled. The report ends with a Sources section.
- Modelled figures carry the "modelled" label and their error band.
- A tone lint runs against tone.md (banned words, no exclamation marks, Indian English).
- Charts are rendered to images and checked for clipped labels and empty series.

## Cost per run: three depths, capped at $2.50
The three run depths cost an estimated $0.45, $1.56 and $2.37, under a hard $2.50 cap enforced by a cost governor. Quality holds because the analysis itself (every index, the forensics maths, the GA4 funnel and the models) is Python on first-party data at almost no cost, and it runs identically at every depth. What changes with depth is how many competitors are pulled and how much LLM judgement is bought.
Line item (USD)
Lite
Standard
Deep
Scope
Brand + 3 competitors
Brand + 5 competitors
Brand + 5 competitors + organic FB and sentiment
Apify: competitor Meta ads
0.06 (50 ads each)
0.30 (150 each)
0.40 (200 each)
Apify: competitor Google ads
0.08 (20 each)
0.39 (60 each)
0.39 (60 each)
Apify: competitor FB posts
—
—
0.25 (20 each)
Apify: comment text
—
—
0.14 (80 comments)
DataForSEO Labs
0.07
0.29
0.36
Free APIs and local models (Windsor, GA4, GSC, IG Business Discovery, YouTube, PageSpeed, OCR, tagging)
0
0
0
Haiku 5.5 (Batch): items local models could not tag
0.01
0.04
0.06
Gemini 3.7 Flash: vision on top creatives
—
0.04 (20 creatives)
0.08 (40 creatives)
Sonnet 5.5 (Batch): forensics on flagged campaigns
—
0.18 (10 campaigns)
0.27 (15 campaigns)
Sonnet 5.5: executive summary and next-campaign plan
0.22
0.30
0.10 (summary only)
Opus 5.5: next-campaign plan
—
—
0.29
Verifier
0.01
0.02
0.03
Total, nothing cached
0.45
1.56
2.37
These are estimates from listed prices and the stated volumes. The governor logs actual cost per stage from the first run. When a competitor is already in the shared cache, its Apify and DataForSEO lines drop to zero. A Standard run in a category 4DM already covers should then land closer to $1.
Where the savings come from, without cutting analysis:
- A tagging ladder. Rules first, then local embedding and sentiment models, and only items the local models are unsure about (about 10%) go to Haiku. An LLM never tags what a regex or a small model can.
- Templated findings. Deterministic findings ("CPA rose 32%, of which CPM explains 21 points") are written from templates filled by Python. LLM tokens are spent only on judgement: the summary, the why, and the plan.
- Forensics only where it matters. The LLM writes up the top and bottom campaigns by objective score, plus any that an index flags. Every other campaign gets its full index table and templated verdict.
- Vision only on top creatives. Local OCR and transcripts cover all creatives. The vision model sees only the top creatives by spend or engagement.
- Caching. The algorithm knowledge base and index definitions sit in a 1-hour prompt cache shared across runs. Cache reads cost 5% of the input price on Sonnet and Opus.
The cost governor. Before a run starts, it prices the plan: Apify events multiplied by caps, DataForSEO tasks and items, and token counts of the prompts. If the estimate exceeds the cap, it drops optional items in a fixed order: comments, then FB posts, then vision count, then the number of forensics write-ups, then Opus falls back to Sonnet. It never drops first-party indices, the funnel, the competitor ad pull or the QA gate. During the run it meters the cost each API reports back, and it stops the run with a partial-result flag if live spend reaches the cap.
Not in the per-run figure: hosting, the Windsor subscription, the DataForSEO deposit and the existing Ahrefs and Semrush plans. These are fixed monthly costs, not per-run costs.
Speed. At the prices above, the Batch API steps finish by the next morning. Switching those steps to the standard API finishes a Lite or Standard run in about 20 to 40 minutes, for roughly $0.20 more. That timing is an estimate to confirm in the pilot.

## Build plan, risks and what is needed
With one senior Python developer and one front-end developer, the build takes about 16 weeks. Most of the Python can be lifted from your existing apps, so that estimate should shrink once I have read the code. The plan delivers a usable pilot audit at week 8 rather than waiting for the whole system.
[]

The week-8 gate matters most, because it proves the audit is worth running before the competitor layer is paid for.
Risks to plan for:
- Windsor coverage gaps. Veegaland's GSC and GA4, for example, are not connected on Windsor. The app has to detect missing sources at intake and either ask for the connection or label the pillar "data needed".
- Thin data for small brands. MMM and lookalike models need volume. The minimum-data rules in Section 5 prevent weak models from producing confident output.
- Scraper breakage. Platforms change their pages. Fallback actors and weekly canary runs limit the damage, and an audit can still finish with the competitor pillar marked partial.
- Platform terms. Scraping covers public data only, and transparency-library data is used as published. First-party data stays under each client's consent, as in their agency agreement.
- Attribution disagreement. Platform-reported conversions, GA4 and CRM will not match. The report shows all three side by side and treats the CRM as the source of truth where one exists.
What I need from you:
- Read access to ~/AIAgents (the earlier request timed out), so the agent mapping and reuse plan can be checked against real code
- A pilot brand with Meta Ads, Google Ads, GA4 and GSC all connected on Windsor
- GA4 BigQuery export switched on for the pilot brand, for path-level and user-level analysis
- CRM or lead-sheet access for the pilot, so the Lead Quality Index can run
- A decision on hosting (your cloud account, or the same setup as Audience+)

## Sources
- Claude API pricing, Anthropic
- OpenRouter model prices, BenchLM summary (20 Oct 2026)
- Apify Store: actor prices, ratings and user counts as listed on 26 Nov 2026 (linked in Section 9)
- Internal: the 14 agent skills synced to the 4DM account, and project notes on Audience+, the SEO Builder workflow and the agency MCP stack