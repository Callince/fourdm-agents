# Performance Marketing - Team

An agentic AI network that runs an end-to-end performance marketing team: it takes
one brief and produces brand research, a forensic audit of your own paid media and
of every competitor's, a decoded algorithm playbook for every ad platform, a
full-funnel platform-wise strategy, a retargeting architecture, a 12-month media
plan and a complete influencer programme — then exports the whole thing as a
.pptx / .docx / .xlsx / .pdf.

Built on the same architecture as **Social Team**: zero-dependency Node (built-in
`node:sqlite`), one `server.js` + `db.js` + `agents/` + a `public/` SPA, settings
stored in the database, and the same UI, UX and colour scheme.

- **Runs at** http://localhost:4810
- **Always on** — installed as a macOS launchd service, auto-starts at login and
  relaunches on crash.

---

## The 12 agents

| # | Agent | Tier · default model | Consumes | Produces |
|---|---|---|---|---|
| 1 | Form Creation | Analyst · DeepSeek-V3 | — | the brief |
| 2 | Brand Researcher | Deep research · DeepSeek-R1 | brief | context report (SOV, positioning, USP, perception, ATL, scale, gaps, SWOT, trends) |
| 3 | Setting the Objective | Deep research · DeepSeek-R1 | brief + 2 | platform-level funnel objectives with TOFL→MOFL→BOFL thresholds |
| 4 | Performance Campaign Audit — Brand | Analyst · DeepSeek-V3 | brief | account/campaign/bidding/budget/creative audit + scorecards |
| 5 | Competitor Performance Audit | Analyst · DeepSeek-V3 | brief | the same audit for every competitor + attack map |
| 6 | Algorithm Understanding & Learning | Deep research · DeepSeek-R1 | brief | auction/ranking/delivery mechanics, 2-year change log, SOPs |
| 7 | Platform-wise Performance Strategy | Strategist · Kimi K2 | 2–6 | funnel blueprint, ecosystem scan, campaign inventory, master plan |
| 8 | Retargeting Strategist | Strategist · Kimi K2 | 7 + 3 | segment map, triggers, zero-waste/zero-spillover architecture |
| 9 | The Actual Plan | Strategist · Kimi K2 | 7 + 8 | 12-month month-by-month plan with targets vs actuals |
| 10 | Influencer Intelligence | Strategist · Kimi K2 | 7 + 9 | strategy, 3 alternative plans, exhaustive creator lists |
| 11 | Marketplace Specialist | Deep research · DeepSeek-R1 | brief + 2 + 6 + 7 | Amazon/Flipkart/Meesho/Myntra algorithm decode, organic + sponsored audit, campaign inventory, ROAS targets, bidding, budgets, analyst watch list, monthly plan per marketplace |
| 12 | Quick Commerce Specialist | Deep research · DeepSeek-R1 | brief + 2 + 6 + 7 | Zepto/Blinkit/Instamart/Flipkart Minutes/BigBasket/Amazon Fresh/JioMart Express audit + strategy with dark-store availability economics, bidding, budgets, watch list, monthly plan per platform |

## The chain

Agents run **one at a time, strictly top to bottom** — never in parallel:

```
2 → 3 → 4 → 5 → 6 → 7 → 8 → 9 → 10 → 11 → 12
```

Each agent starts only once the previous one has finished and been written to the
database, and receives the **complete output of every agent above it** — full
sections and full table contents, not summaries (capped at 150k chars, shared
evenly across the chain).

Every agent is then instructed to work in two steps:

1. **Build the comprehensive context** — read the whole chain, synthesise what is
   now established fact, carry forward the actual figures, audiences, benchmarks
   and budgets the earlier agents produced, and note what is still unresolved.
2. **Do its own task on that basis** — staying consistent with the chain, and
   stating explicitly (with a reason) wherever it must depart from an earlier
   conclusion. Silent contradiction is treated as a failure.

Each agent opens its output with a short **"Context carried forward"** section
showing exactly what it took from the chain.

This order also satisfies every declared dependency: 3 needs 2; 7 needs 2–6;
8 needs 3 and 7; 9 needs 7 and 8; 10 needs 7 and 9; 11 and 12 need 2, 6 and 7.

If one agent fails, the chain continues — later agents run with the context of
whatever completed, and the runner shows which one failed.

### Deep research only — one roster for every agent

There is no "fast" or "analyst" tier anywhere in the app. **Every** agent runs at
the deep-research bar, and every agent's dropdown offers the same six options:
the five strongest open-weight reasoning models, then the Anthropic equivalent.

| | Model | Provider |
|---|---|---|
| **default** | DeepSeek-R1 (671B MoE) | OpenRouter |
| | Kimi K2 (1T MoE) | OpenRouter |
| | Qwen3-235B-A22B | OpenRouter |
| | GLM-4.6 (355B MoE) | OpenRouter |
| | Llama 4 Maverick (400B MoE) | OpenRouter |
| *last, never default* | Claude Opus 5 | Anthropic |

Every run, on both paths, uses **maximum reasoning effort and live web search**:

- **Open models** → OpenRouter with `reasoning.effort = "high"` and `:online`
  (its web-search plugin), 32k output budget.
- **Anthropic** → Messages API with adaptive extended thinking at high effort and
  server-side `web_search`.

Agents are also instructed to research before writing, apply extended world
knowledge, and reason past their first instinct. An override that is not one of
the six offered models is rejected and falls back to the default, so no agent can
run below the deep-research bar.

Each agent is gated on the key its *own* selected model needs, so you can run the
whole network on OpenRouter alone, on Anthropic alone, or mix the two per agent.
The choice is stored per agent and is part of the run fingerprint.

**Runs are slow by design** — a single deep-research agent typically takes several
minutes, a full 9-agent network run considerably longer. Each row shows a live
elapsed timer while it works.

---

## The database — nothing re-runs unless you ask

Every agent output is stored against the **brand** with a SHA-256 *input
fingerprint* covering: the brand, every brief field, the Planning Requirement,
attached context files, the Project Brain, and the selected model.

- **Run** → if a stored result exists for that exact fingerprint, it is served
  straight from the database. No model call, no tokens. The row is marked
  `cached` and a **saved** pill appears on the agent.
- **ReRun** (or the *Force re-run* toggle) → always bypasses the store and calls
  the model. While an agent is in flight both its buttons lock and the row shows
  a live timer; clicking again tells you it is already running rather than
  stacking a duplicate job. During a full-network run, a Run/ReRun click on an
  individual agent is refused with an explanation instead of being ignored.
- Change *anything* — a competitor, a tick-box, a context file, the model — and
  the fingerprint changes, so that agent runs fresh on its next Run.

Tables: `projects` (briefs), `runs` (every output + fingerprint), `outputs`
(generated files), `context_files`, `settings`.

---

## Per-agent web crawling

Every agent gets its own crawl plan, so the model receives the actual digital
assets it needs rather than a generic blob. Three verified Apify crawlers do the
work (`agents/crawlers.js`):

| Crawler | Actor | Used for |
|---|---|---|
| Deep site crawl | `apify/website-content-crawler` | the brand's and competitors' whole sites → clean Markdown |
| Open-web research | `apify/rag-web-browser` | search + scrape: reviews, news, benchmarks, platform changelogs, creators |
| SERP | `apify/google-search-scraper` | who ranks and who advertises for a term |

Plans by agent — brand research crawls the brand site plus every competitor site
and searches reviews/news/market share; the brand audit crawls landing paths, the
Meta Ad Library and category CPC benchmarks; the competitor audit crawls each
rival's site and ad library; the algorithm agent sweeps platform changelogs; the
influencer agent hunts creators and rate cards; the marketplace and q-commerce
specialists pull listings, ad-platform documentation, algorithm changes and
category ACOS/ROAS benchmarks for exactly the platforms named in the Planning
Requirement.

Everything is bounded (`BUDGET` in `crawlers.js`: 18 pages a site, 6 per
competitor, 5 searches an agent, 60k chars injected) and memoized per
project + agent, so a run never re-crawls. `respectRobotsTxtFile` is on. Without
an Apify token the whole layer no-ops and agents fall back to their own web search.

## Automatic social-handle discovery

**You never fill the social handles section.** As soon as the brand, URL,
category, geography or competitor list settles, the app finds the official
handles for the brand *and every competitor* and fills the form itself
(`agents/discover.js`).

How it resolves, cheapest first:

1. Fetch the entity's homepage directly (plain HTTPS, no token, ~1s) and harvest
   the social links from its header/footer, then `/contact` and `/about`.
2. No URL known → resolve one by search, but only accept a domain that carries
   the entity's name — otherwise a retailer's product page gets mistaken for the
   brand and its handles harvested.
3. Still thin → search the open web, then one `site:`-scoped sweep for whichever
   of instagram / youtube / facebook / linkedin / x / tiktok is still missing.

Accuracy guards, because a wrong "verified" handle is worse than a missing one:

- Share/intent/login URLs and post permalinks are never captured.
- Any handle found by *search* must carry a distinctive token of the entity's
  name — category words like "coffee" don't count.
- A separated handle carrying a foreign word is rejected (`bru-coffee-and-gelato`
  is not `Bru`).
- Opaque IDs (`youtube channel/UC…`) are accepted only from the brand's own site.
- Category + geography from the brief disambiguate generic names — without them
  "Bru" resolves to a UK coffee shop.

Discovered handles are saved with the brief, injected into every agent prompt
(competitors included), and drive the Apify profile scrapes. Anything wrong can
be corrected under **Override manually**.

## Live data sources

Configured in Settings; each is optional and skipped cleanly when absent.

| Source | What it feeds |
|---|---|
| **Windsor.ai** | GA4, Search Console, Google/Meta/TikTok/LinkedIn/Amazon Ads — rolled up per source into impressions, clicks, CTR, spend, CPC, CPM, conversions, CPA, ROAS |
| **Apify** | Per-platform profile scraping driven by the brief's social handles (actor auto-selected per platform) + Meta Ad Library observation for the brand and competitors |
| **DataForSEO** | Category keyword demand with volume, CPC and competition, plus organic/paid domain footprint |

Where no connection exists, agents are instructed to build the closest **modelled**
estimate and label it as modelled with its derivation and confidence — never to
fabricate a precise figure.

---

## Running it

It is already installed as an always-on service. To manage it:

```bash
~/Desktop/performance-team/service.sh status
```

| Command | Effect |
|---|---|
| `./service.sh restart` | reload after editing server-side code |
| `./service.sh stop` / `start` | stop / start for this login session |
| `./service.sh logs` | tail the service log |
| `./service.sh uninstall` | remove auto-start |

Front-end edits (`public/`) need only a browser reload.

Because launchd owns port 4810, `preview_start` **by name** will report the port
in use — that is expected. Open `http://localhost:4810` directly instead.

---

## First-run checklist

1. Open http://localhost:4810
2. Click ⚙ and add your **OpenRouter API key** — every agent's default model runs
   on it. Add an **Anthropic API key** too only if you want to switch some agents
   to the Anthropic option in their dropdown.
3. Optionally add **Windsor.ai**, **Apify** and **DataForSEO** credentials, and
   upload brand documents to the **Project Brain**.
4. Fill the Performance Brief — Brand is the only mandatory field. Typing a brand
   already in the database auto-fills the rest of the form from its last brief.
5. Attach any context files (decks, past plans, performance exports — any extension).
6. **Run all agents**, then export in your chosen format.

The pipeline is **live-only**: with no usable key for the model an agent is set
to, that agent reports a clear, actionable error naming the model and the
provider it needs — never placeholder output.
