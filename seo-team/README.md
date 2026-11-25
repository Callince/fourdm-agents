# SEO - Team

An agentic SEO network built on the same architecture as **Performance Marketing - Team**, running the SEO grouping of the [4DM Prompt Studio library](https://ai.fourdm.services/library?category=seo) as a single chained pipeline instead of thirteen disconnected copy-paste prompts.

Zero external dependencies. Node 22.5+ (uses `node:sqlite`). Runs at **http://localhost:4820**.

```bash
node server.js
```

---

## The process flow

One brief. Fourteen agents. They run **strictly one at a time, top to bottom** — each one receives the complete output of every agent above it and is required to synthesise it into a comprehensive context *before* doing its own work. That is what makes the keyword planner genuinely built on the audit deck, and the meta optimiser genuinely built on the keyword plan.

| # | Agent | Workflow source in the library |
|---|-------|-------------------------------|
| 1 | Form Creation | the unified brief — the union of every input the SEO prompts ask for |
| 2 | Brand Understanding | Strategy → *Brand strategy*, angled onto search |
| 3 | Algorithm Understanding — Google · Bing · Yahoo | authored: every SEO prompt demands "know the algorithm and every update Mar 2025 → Mar 2026" — this agent researches it once and writes the rules the whole chain is scored against |
| 4 | SEO Brand Audit Deck | SEO → *SEO brand audit deck* (all 10 sections) |
| 5 | Keyword Planner | SEO → *Keyword planner* (150–175 primary + secondary, quarter-wise plan) |
| 6 | Meta Data Optimiser | SEO → *Meta data optimiser* |
| 7 | Technical Audit | SEO → *Technical audit* (mobile-first + code) |
| 8 | WordPress Backend Audit | SEO → *WordPress rework* (Core Web Vitals) |
| 9 | Schema Audit | SEO → *Schema audit* (JSON-LD vs competitors) |
| 10 | On-Page Content Audit | SEO → *On-page audit* (page-type by page-type) |
| 11 | Off-Page / Backlink Audit | SEO → *Off-page audit* (DA tiers, 15 strategies, disavow, digital PR) |
| 12 | SEO Execution Workflow | Execution → *SEO execution workflow* (junior-proof fix plan) |
| 13 | SEO Blog Writer | Content → *Blog writer* |
| 14 | SEO Blog Optimiser | SEO → *Blog optimiser* |

Each agent's prompt body lives in `agents/<name>.js` and follows its library prompt point for point. The shared requirements every library prompt repeats — the data-source doctrine, "use exact accurate numbers, never invent metrics", the algorithm-alignment demand — are hoisted into `agents/framework.js` so every agent inherits them.

## The unified form

The library exposes a different subset of fields on each prompt page. This app asks for the **union**, once:

- Brand name · Brand URL · Brand category · Geography · Competitors (up to 6) · Audience segments
- SEO objective / KPI · Period
- **SEO Scope**: search engines (Google/Bing/Yahoo pre-ticked, per the process flow) · search surfaces (organic, AI Overviews, GBP, Merchant, images, video, news, Discover) · page types to audit · CMS + admin URL · local SEO focus · priority URLs · sitemap
- **Keyword & content inputs**: top primary keywords (meta optimiser) · target keywords (blog optimiser) · blog narrative · blog primary keywords · word count · number of content outputs · existing blog URL to optimise
- Output format (.docx / .pptx / .xlsx / .pdf) · Skills to apply · SEO & analytics accounts
- **Context files** — any extension. The keyword/meta Excel sheets, audit decks and workflow documents the library prompts refer to are attached here; text is extracted and given to every agent as ground truth.

Competitor websites are **discovered automatically** so the audits crawl verified domains rather than guesses.

## Connectors

**Apify is the master scraper.** Every page, SERP and open-web document the network reasons about is pulled through it:

- `apify/website-content-crawler` — deep site crawls to Markdown, and **raw HTML** crawls for `<head>`, meta, canonical, hreflang, JSON-LD and page-weight audits
- `apify/rag-web-browser` — open-web research (algorithm changelogs, benchmarks, PR targets)
- `apify/google-search-scraper` — live SERPs with their features (AI Overview, PAA, sitelinks)

**SEO data**, layered together on every run and required to be reconciled:

| Connector | Supplies |
|---|---|
| **Ahrefs** | Domain Rating, backlink stats, organic keywords, referring domains by DR (the DA-tier table), keyword difficulty |
| **DataForSEO** | keyword demand, ranked keywords, **Google *and Bing* SERPs**, backlink profiles + spam score, on-page snapshots, Lighthouse / Core Web Vitals |
| **Semrush** | the cross-check layer — domain ranks, organic positions, Authority Score, backlink overview |
| **Windsor.ai** | Google Search Console + GA4 — top queries, top pages, impressions, clicks, CTR, average position |
| **WordPress** | the live backend via REST (application password, read-only): theme, plugins, pages, posts, media mix and alt-text coverage |

Agents are instructed to layer Ahrefs and DataForSEO, cross-check against Semrush, and — where sources disagree — **show both and say which they trust and why**, never silently average them.

Missing a connector never breaks a run: that source is skipped, and the agent falls back to labelled modelled estimates.

## The keyword universe

The keyword planner is asked for 150–175 primary plus 150–175 secondary keywords, each with volume, difficulty, intent and per-domain positions. It used to receive **45 keyword rows** — so it correctly wrote `[data needed]` for the rest. The agent was being honest about a gap in its inputs; the fix was to close the gap.

`agents/keywords.js` now pulls the whole universe from every connected tool and merges it into one table:

| Tool | Endpoints |
|---|---|
| **DataForSEO** | `keyword_ideas` · `keyword_suggestions` · `related_keywords` · `keywords_for_site` (brand **and each competitor**) · `ranked_keywords` (brand **and each competitor**) · `bulk_keyword_difficulty` · `search_intent` |
| **Ahrefs** | `matching-terms` · `related-terms` · `organic-keywords` per domain |

The competitor pulls matter most: `keywords_for_site` and `ranked_keywords` against each competitor *are* the gap analysis. Without them the gap table could only ever be invented.

**Result on a live brand: 45 rows → 700**, with 267 competitor-gap keywords (a competitor ranks, the brand does not). Difficulty and intent are backfilled in bulk for any keyword the discovery endpoints didn't return them for, and volume is reconciled across Ahrefs and DataForSEO by the same policy used everywhere else.

### Relevance is a tier, not a filter on volume

Broad expansion wanders. Seeded with "digital & media agency" in India, these endpoints return `ind vs sa` at 55M/mo — and sorting by raw volume puts cricket scores and adult terms at the top of a B2B keyword plan. That is *worse* than an empty table: a planner handed those would build a strategy around them.

So volume never promotes a keyword on its own. Each one is assigned a tier and ordered by tier first:

| Tier | Test |
|---|---|
| **1** | someone in the competitive set actually ranks for it — relevance proven by evidence |
| **2** | contains a term from the brief's own category / primary keywords |
| **3** | contains a service term **learned** from what the set really ranks for (`seo`, `influencer`, `advertising`…) |
| **0** | discarded |

The tier-3 vocabulary is learned rather than hardcoded, because "Digital & Media Agency" alone rejects "seo services". Place names are excluded from it — competitors rank for "digital marketing agency mumbai", so `mumbai` would otherwise be learned and then admit "gold rate today in mumbai" at 1M/mo. A geographic token may narrow a keyword that already qualifies; it can never qualify one by itself.

The block tells the agents plainly that this **is** their dataset and that `[data needed]` is reserved for figures genuinely absent from it, and it reports how many keywords were discarded so the filtering is visible rather than silent.

## Audit data — the same treatment for everything else

`agents/audit.js` applies the keyword-universe principle to every other thing the audits must verify. The prompts demand exhaustive checkable tables; handing an agent summary counts and asking for those guarantees either `[data needed]` or invention.

**Backlinks** — the DA-tier band table (0-20 / 20-40 / 40-60 / 60-80 / 80-90 / 90+) built from the real per-referring-domain list for the brand *and* each competitor, plus anchor-text distribution, evidenced toxic candidates, and the **link gap**: domains linking to a competitor but not to you, which is the outreach list.

**Meta** — a ledger of every crawled page (title + length, description + length, H1, canonical, robots) and a measured defect list: missing, duplicate and over/under-length titles and descriptions, pages with no H1 or several.

**Alt text & images** — every `<img>` with its alt, format, lazy-loading and explicit dimensions, and an exception list naming each asset that fails.

**Schema** — the JSON-LD `@type`s present per page, invalid blocks flagged, and pages with no structured data at all.

**Headings & content depth** — the H1/H2/H3 map and per-page word and internal-link counts.

> **A bug worth recording.** `crawlHtml` used Apify's default `readableText` transformer, which runs Readability and returns only the article body — the entire `<head>` is discarded. Every page therefore came back with no title, no meta description and no JSON-LD, so the schema audit reported "NO JSON-LD FOUND" on every page regardless of truth, and the alt-text audit reported *0 missing alt* when the real figure was **68 of 124**. Fixed with `htmlTransformer: 'none'`. When a crawler reports a site uniformly missing something basic, suspect the crawler before believing the finding.

## Models — the top 5, per agent

Every agent runs at the deep-research bar: maximum reasoning effort and live web search on every call. Every agent offers the **same roster of five frontier reasoning models**, selected to match Claude Opus / Fable on quality and depth — plus the Anthropic models themselves.

| Model | Context | Output | Price (in/out per M) |
|---|---|---|---|
| **GPT-5.6 Sol Pro** *(default)* | 1.05M | 128k | $5 / $30 |
| **Gemini 3.1 Pro** | 1.05M | 64k | $2 / $12 |
| **Kimi K3** — 2.8T, open-weight | 1.05M | — | $3 / $15 |
| **Grok 4.5** | 500k | — | $2 / $6 |
| **Qwen3.8 Max** | 1M | 131k | $2 / $6 |
| Claude Opus 5 · Claude Fable 5 | 1M | 128k | $5 / $25 |

Selection criteria — all four mandatory:

1. **Frontier-class reasoning.** Each is its lab's most capable generally available reasoning model, not a distilled or flash/mini variant.
2. **Configurable reasoning effort.** Each accepts `reasoning.effort = high`, which `llm.js` forces on every call — the depth is requested, not hoped for.
3. **A context window this network can actually use.** The framework injects up to ~170k chars of prior agent output + ~70k of Apify-scraped assets + ~120k of attached context files — ~90k+ tokens before the model writes a word. Anything under ~400k context is unusable here.
4. **A large output ceiling.** These agents emit 30k-token documents full of tables; a 16k cap would truncate every run.

Both provider paths are built: the five frontier models route through **one OpenRouter key** (`:online` supplies live web search); Opus 5 and Fable 5 route to the **Anthropic Messages API** directly (adaptive extended thinking + server-side `web_search`). The model is selectable **per agent**, in the runner and in Settings — hover any option for its context window, output ceiling and price.

A per-agent override pointing at a model no longer on the roster is ignored, not honoured: `modelFor()` falls back to the default, so no agent can silently drop below the deep-research bar.

## Running one agent

Any agent can be run on its own — but an agent read out of order is worthless, so asking for one means *making it correct*. Agent 12 exists to synthesise the nine audits above it; run alone it would produce a confident document built on nothing.

So each agent declares what it `consumes` and `produces`, and the dependency graph is **derived** from those declarations (`agents/deps.js`) — never hand-maintained. Pressing **Run** on any agent:

1. resolves its full prerequisite closure, in pipeline order;
2. serves every prerequisite that is already current from the database, at no cost;
3. runs only what is genuinely missing or stale;
4. then runs the agent itself.

If a prerequisite fails, the target does **not** run — a gap in the chain is reported rather than papered over.

Each row shows what it needs and what re-running it invalidates, plus a live freshness chip (`current` / `stale` / `not run`). `GET /api/projects/:id/plan/:agent` returns the plan without running anything, and the UI shows it for confirmation before spending anything.

| Agent | Prerequisites | Re-running invalidates |
|---|---|---|
| 2 Brand Understanding | — (standalone) | 12 |
| 3 Algorithm Understanding | 1 | 11 |
| 4 SEO Brand Audit Deck | 2 | 10 |
| 5 Keyword Planner | 3 | 5 |
| 6 Meta Data Optimiser | 4 | 4 |
| 7 Technical Audit | 3 | 3 |
| 8 WordPress Backend Audit | 4 | 1 |
| 9 Schema Audit | 4 | 1 |
| 10 On-Page Content Audit | 5 | 3 |
| 11 Off-Page / Backlink Audit | 3 | 1 |
| 12 SEO Execution Workflow | 10 | — |
| 13 SEO Blog Writer | 6 | 1 |
| 14 SEO Blog Optimiser | 7 | — |

## No-rerun cache

Every agent output is stored with an input fingerprint. Re-running on identical inputs serves the stored result — **no model call, no tokens**.

Two properties make this actually save money rather than just look like it does:

**Each agent is fingerprinted only against what it reads.** Previously any brief edit invalidated all thirteen agents. Now the technical audit doesn't care about a blog word count, and `output_format` is in no agent's fingerprint at all, because it selects the exporter and never the analysis.

| Change | Agents re-run (before → after) |
|---|---|
| `output_format` docx → pptx | 13 → **0** |
| blog word count | 13 → **1** (blog writer) |
| blog narrative | 13 → **2** |
| top primary keywords | 13 → **3** |
| geography | 13 → 13 *(correct — genuinely shared)* |

**An agent's fingerprint includes its dependencies' output.** Without this, individual runs are quietly unsafe: ReRun the keyword planner, then Run the meta optimiser, and you'd get the meta optimiser's old result — built on the *old* keyword plan — looking perfectly current. Now an upstream change invalidates exactly its downstream agents and nothing else (changing agent 5's output invalidates 6, 10, 12, 13, 14).

## Cognition — how hard each agent thinks

Ported from **The Brain**'s region architecture. A single model asked a single question produces a single account, and its confidence in that account measures its own fluency rather than the account's truth. So several genuinely different minds contribute and an executive judges between them.

**Before** a high-stakes agent writes, two *other* models examine the task: one stress-tests where the reasoning will break and which claims cannot be evidenced, one names what an ordinary version would miss. Their findings enter the prompt as constraints. This is where most of the quality comes from — it is far cheaper to tell the writer where the hard parts are than to produce 30k tokens and discover it flattened them.

**After** it writes, a **different model attacks the output** — invented figures, generic filler, missing deliverables, internal contradictions — and the agent's own model revises, accepting what is right and rejecting what is not. The critic is always a different model from the writer, because a model reviewing itself mostly agrees with itself. A revision that drops more than 20% of the sections is rejected, so "revising" can never quietly shrink the deliverable.

**Confidence is derived from evidence separation**, never from the model's own claim about itself:

| Situation | Confidence |
|---|---|
| grounded + reconciled + critic says "holds" | HIGH (0.81) |
| grounded, critic "shaky", revised | MEDIUM (0.47) |
| grounded but critic **broke** it | **LOW (0.17)** |
| no grounding, many `[data needed]` | LOW (0.11) |

Capped at 0.95 — no internal state certifies correctness. Each run also reports coverage (sections produced vs blocks requested), a goal-drift check, and anything the critic flagged as possible fabrication.

| Mode | Behaviour |
|---|---|
| `off` | exactly the behaviour before this layer — a true no-op |
| `standard` *(default)* | deliberate on the 5 high-stakes agents, critique where the expected value of the extra call justifies it (~2–3 extra calls) |
| `deep` | deliberate + critique on every agent |

The craft standard (practitioner prose, banned register, and a non-negotiable no-fabrication clause) is applied in **all** modes because it costs nothing.

## Knowledge base — Pinecone

Add a Pinecone API key in Settings and the index is created on first use. Every completed run is chunked by section, embedded (`llama-text-embed-v2`, 1024d, cosine) and stored in a per-brand namespace.

Three jobs, deliberately separated because they have different correctness bars:

**Exact reuse — must be 100% correct.** Keyed on an *equality* match of the run fingerprint, so a hit is byte-identical work under byte-identical conditions and is served verbatim with zero tokens. Nearest-neighbour scoring plays no part in this path: "close enough" is not a basis for a board decision. It runs as a second tier behind the local SQLite mirror, so the cache survives loss of the local file.

**Semantic recall — grounding, may be approximate.** Before an agent runs, the brand's accumulated prior work is retrieved by relevance and injected as context, labelled as prior work and explicitly subordinate to live data. Approximation is fine here because the agent still does the work and still cites its sources — recall only makes it better informed. It excludes the agent's own copy of the result it's about to regenerate, so an agent can't paraphrase itself instead of working.

**Durability.** A manifest record per run carries the fingerprint and its chunk ids, so a complete output can be reassembled from Pinecone alone.

### Archived — rebuild a past run without calling a model

Every agent row carries an **Archived** button whenever the knowledge base holds a past run of that agent for this brand. Clicking it rebuilds the output exactly as the agent produced it — from stored vectors, with **no model call and no tokens**.

This is a different question from the automatic cache. The cache asks *"is there a run under byte-identical conditions?"* and answers yes or no. The archive asks *"what has this agent produced for this brand before?"* and lets a person choose — which is the right shape for a human decision and the wrong shape for an automatic one, because an archived run was produced under a brief that has since changed.

So restoring is always explicit. With one archived run it restores straight away; with several you pick, and each is listed with its date, size, model, and whether it still matches the brief as it stands. The restored output carries a provenance block:

> **⧉ Restored from the archive**
> This output was NOT regenerated — it was rebuilt from the knowledge base exactly as this agent produced it on 2026-08-16 14:02.
> Original model: moonshotai/kimi-k3 · reconstruction: pinecone-reassembled (46 of 46 stored chunks).
> ⚠ The brief has CHANGED since this ran, so it reflects the earlier inputs — not the brief as it stands now.

Restored runs behave like any other: they render, export, and feed the chain. Because the fingerprint kept is the *original* one, the freshness check correctly reports them as stale when the brief has moved on, and that staleness cascades to every downstream agent.

**Fidelity.** Sections are stored with their original JSON shape where it fits, so a restore reproduces tables as tables and bullet lists as bullet lists rather than flattening everything to prose. For runs stored before that field existed, the shape is recovered from the text (pipe-delimited rows → table, `•` lines → bullets).

### Consolidation (the "sleep" pass)

**Consolidate memory** replays everything stored for a brand and distils it into at most 25 **durable facts** — what the brand is, who it really competes with in search, its established technical weaknesses, decisions already taken, what repeatedly came back as `[data needed]`. Recall then ranks those facts *ahead* of raw audit text, because one sentence of established fact earns its context budget far better than a page of a three-month-old audit. The audits themselves are kept: evidence is never deleted. Fact ids are derived from the fact text, so re-consolidating updates rather than duplicates.

### Optimisation

`Optimise now` in Settings (or `POST /api/vector/optimise`) compacts the store: where the same agent has been re-run on identical inputs, only the newest copy is kept. Superseded copies otherwise compete for retrieval slots, which makes recall both slower and less precise. It is deliberately conservative — a run is dropped only when a strictly newer run for the same agent **and** the same fingerprint exists, so nothing distinct is ever lost. `Preview optimisation` reports what would be removed without touching anything.

### Why Pinecone isn't the only store

Pinecone caps record metadata at 40 KB; agent outputs here routinely exceed 200 KB. So outputs are chunked for retrieval and SQLite is kept as the fast local mirror and the authoritative equality cache — an equality check on a hash must not depend on a network round-trip or on approximate scoring. Without a Pinecone key every one of these functions no-ops and the app behaves exactly as it did before.

## Run as a service

```bash
./service.sh install    # stays live at :4820, auto-starts at login
./service.sh restart    # reload after editing the app
./service.sh status
./service.sh logs
```

## Layout

```
server.js            REST API + static SPA host (port 4820)
db.js                SQLite schema: projects · runs · outputs · context_files
agents/
  pipeline.js        the 14-agent registry — the process flow itself
  framework.js       shared context assembly, SEO standard, analyst bar, runner
  llm.js             OpenRouter + Anthropic streaming clients, Project Brain
  models.js          model roster (5 open-source + the Anthropic equivalent)
  data.js            Apify · DataForSEO · Ahrefs · Semrush · Windsor · WordPress
  crawlers.js        per-agent Apify crawl plans (site, raw HTML, SERP, research)
  discover.js        automatic competitor-website discovery
  skills.js          the skills catalog attached to a brief as requirements
  context.js         per-brief file attachments + text extraction
  report.js          brief + all agent runs → one deliverable
  brand.js algorithm.js auditDeck.js keywordPlanner.js metaOptimiser.js
  technicalAudit.js wordpressAudit.js schemaAudit.js onpageAudit.js
  offpageAudit.js execution.js blogWriter.js blogOptimiser.js
exporters/           docx · pptx · xlsx · pdf (hand-rolled OOXML, no deps)
public/              the SPA
brain/               Project Brain — drop brand documents here, all agents read them
```
