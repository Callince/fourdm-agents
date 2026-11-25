# influencer++

Influencer discovery and connect for brands across Instagram, YouTube, TikTok and Facebook, in any market.
http://localhost:5020 · launchd `com.fourdm.influencer-plus` (`./service.sh install|restart|status|logs|setup`) · `npm test` (offline, no paid calls).

## Flow (one Discover = one run, every stage saved and resumable)
| Stage | What happens | Where |
|---|---|---|
| context | brief + uploaded files (PDF/Word/PowerPoint/Excel/CSV/text, read by `probe/extract.py`) → summary, themes, audience, must-avoids; handles named in files are added | `lib/agents.js` |
| plan | hashtags, searches and account terms per platform × market, in the markets' languages (model) + deterministic category/market/competitor queries | `lib/agents.js`, `lib/discover.js basePlan` |
| discover | all in parallel: Instagram hashtag + account search, TikTok video/hashtag/account search (proxy in the market), YouTube Data API search (or Apify/DataForSEO), Google results → facebook.com pages + "top creators in X" articles mined by our Scrapy crawler (`probe/lists.py`) | `lib/discover.js` |
| enrich | each candidate measured from their own profile + recent posts (Apify profile scrapers, YouTube API); creator memory reused for 3 days; our own crawler (`probe/profiles.py`, HTTP + Selenium) cross-checks follower counts on public pages | `lib/discover.js enrich/crossCheck` |
| classify | engagement (platform convention, medians), views, cadence, momentum, authenticity flags vs this run's population, sponsorship detection, brands tagged, competitor mentions, geography evidence, category relevance, tier with written reason, fee benchmark | `lib/metrics.js`, `lib/pricing.js` |
| scan | shortlist in code → real comment samples → platform-specific analysts (synopsis, audience, class, quality, sentiment labels per comment, brands endorsed, fit, ideas) → code verification → correlation score | `lib/scan.js` |
| optimise | quota-constrained knapsack (λ search) for the objective + budget; optimiser model may swap within 5% of the optimum; projections, SOV vs competitors (rate-based), alternative objectives | `lib/optimise.js` |
| dashboard / reports | one model → docx/pptx/xlsx/pdf (`probe/report.py`), Claude Sonnet designs; "Ask for a report" planned by Claude from a fixed catalogue | `lib/report.js` |

## Influencer base (`#/base`, `lib/base.js`, `lib/importer.js`, `probe/table.py`)
- Every run writes to it: all discovered candidates (after discovery), measured numbers (after classify), synopses (after scan). Creators already in the base that fit a new brief join that run's discovery (`base_per_platform`, default 150).
- Merge per platform + handle: an empty value never overwrites a known one; measured followers beat imported ones; lists are unions; "UAE"/"KSA"/"Dubai" normalise to market names.
- Search + filters (text, platform, tier, market, category, follower range, source, measured, contact, sort), pagination, detail drawer, remove.
- Downloads of exactly the filtered list: Excel (every field, up to 50,000 rows), PDF and Word (landscape, up to 3,000 rows), CSV; also saved in Reports/Influencer base/.
- Import any file: tables are pulled out in code (header row found, delimiter detected), Claude Sonnet maps each table's columns (any names/language, per-platform columns), code parses every row ("1.2M", "12,5k", lakh, URLs, @handles); files without tables are read by Claude in chunks and a creator is kept only if its handle/link is in the text. Preview first, then "Add to the base".
- "Refresh numbers" re-measures the top ≤300 of the filtered list from their own pages (paid Apify calls; asks first).

## States / cities (`lib/regions.js`, `geo/`)
- `geo/regions/<ISO2>.json` built by `geo/build.py` from GeoNames (CC BY 4.0): every country's states/provinces/emirates and every city of 15,000+ people with its state and aliases (Bombay → Mumbai → Maharashtra). Rebuild: download admin1CodesASCII.txt + cities15000.txt into geo/ and run `python3 geo/build.py`.
- Wizard: optional states/cities per country; the server validates each one. Discovery searches them first (round-robin across the chosen places, with old city names still used in hashtags: #bangalore, #gurgaon).
- Every creator gets a state (and city) from evidence: post locations > profile/bio > captions (capped), ambiguous words ("Mobile", "Reading") never count; `region_match` = in city / in state / elsewhere / unknown. Shortlist and correlation favour the chosen places; Settings → "When you choose states / cities" can make it strict.
- Base stores state + city (an imported city fills its state); filter by state; exports carry State and City.

## Geography — understood, located, gated (`lib/geoparse.js`, `lib/locate.js`, `lib/locator.js`, `lib/geogate.js`)
- **Understand the input:** "Describe your geography" → known groups (GCC, South India, metro cities, West Coast…) + every phrase matched to GeoNames countries/states/cities (old names included) → leftovers and "except" read by Claude, then validated (districts fall back to their state, with a note). Stored as `geo_text` + geos + regions.
- **Locate stage** (after enrich, before classify): every signal scored for EVERY country; residence evidence (Instagram "account based in" 7, profile country 6, bio place / single flag 3, phone code 2.5, website domain 1.5, AI reader high 4 / medium 2.5) is kept apart from activity (post locations 1.5, ×0.4 for creators posting from 3+ countries; caption places; caption script; search market). "outside" needs residence evidence elsewhere with a +2 margin — travel posts alone never exclude (Beer Biceps' Bali posts once made him "Indonesia"). Unclear creators: Instagram About section (paid add-on, capped `ig_about_cap`, Settings switch) then the AI reader (`locator` agent) — answers kept only if every quote is in the creator's text and the place exists.
- **Gate** (shortlist, optimiser, re-optimise): country confirmed or likely (Settings: confirmed only); with states/cities, the state must match (Settings: exact city / prefer). Shortfalls are reported per tier, never padded. On the old method runs #1/#2 recommended 3 and 1 creators based outside India.

## Contact details (`lib/contacts.js`, `probe/contacts.py`) — stage `contacts`, runs beside `scan`
- From what creators publish: bio / channel description / Facebook page fields / "for collabs mail…" captions (e-mails incl. "[at] [dot]", phones, WhatsApp, "managed by @x"), then our Scrapy crawler reads their websites and link-in-bio pages (robots.txt obeyed — Linktree forbids crawlers; Beacons answers 403; both reported, never bypassed). Nothing guessed or bought.
- Stored per run row and in the base (`contacts` JSON + email/phone/contact columns). Reports: "How to reach them" section after the mix, Contact column, Contacts + Recommended-mix contact columns in Excel; drawer shows each value with where it was found.
- Backfill for everything already stored: Influencer base → "Find contacts for everyone" (`POST /api/contacts/backfill`): base + every finished run + its reports rebuilt.

## Cost log (`lib/meter.js`, `lib/costs.js`)
- Every paid call is metered with run + stage (AsyncLocalStorage carries them): Apify billed amount per actor run, OpenRouter/Anthropic cost per model call, reused/cached calls at $0, YouTube API quota free. `GET /api/runs/:id/costs`; run header, Data & method → Cost log, report section "Cost of this run" and Excel sheet "Cost log". Runs before metering fall back to stage-inferred crawler rows + agent records (noted).

## Honest limits
- Fees are a transparent benchmark (Settings → Rate card), never presented as quotes; a typed quote replaces it and re-optimises.
- Instagram/Facebook give no creator country; geography is evidence-scored (profile country, post locations, bio, language, market of the search) and shown per creator.
- Share of voice covers the creators measured in the run, not the whole market (stated on every chart).
- Anonymous Instagram pages answer 401 and TikTok does not load from India: our own crawler stops at login walls/challenges (never bypassed); Apify's cloud crawlers cover both.
- Optional, free: a YouTube Data API key adds channel country, the paid-placement flag and comments at no cost.
