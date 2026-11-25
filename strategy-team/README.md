# Strategy - Team

An agentic strategy network built on the finished architecture of **SEO - Team**, running the three core prompts of the **Strategy grouping** of the [4DM Prompt Studio library](https://ai.fourdm.services/library?category=strategy) as a single chained pipeline.

Zero external dependencies. Node 22.5+ (uses `node:sqlite`). Runs at **http://localhost:4840**.

```bash
node server.js
```

---

## What it produces

Three strategies from one brief, each building on the last:

| Library prompt | Slug | What it delivers |
|---|---|---|
| **Competitor strategy — weekly workflow** | `strategy-competitor` | Competitor matrix, SERP scrape of the priority set, schema coverage audit, SOV tracker, content-velocity benchmark, first-strike 12 queries, backlink delta, GMB benchmark — broken down for the weeks requested |
| **Brand strategy (award-grade)** | `strategy-brand` | Positioning, promise, ethos, segmentation, persona, brand line, creative pegs, supremacy and domination routes, mood boards, colour and design, omnichannel approach |
| **Digital marketing strategy (1 year)** | `strategy-digital` | A full-year awareness → engagement → conversion plan across SEO and social: the customer journey, the three-stage social audit, platform-level plans and a phased roadmap |

## Why this is a chain, not a picker

The Content network's eight writers are **alternatives** — a brief names one, one runs. These three are **not alternatives**, and the library says so itself. The digital-strategy prompt requires the plan to be aligned *"largely based on the communication message of the competitors"*, which cannot happen before the competitor work exists; and it asks for a year across SEO and social that has to execute a brand position somebody has already decided.

So all three run, in dependency order. Run individually they still work — `deps.js` resolves the prerequisite closure first, so asking for the digital strategy alone builds the competitor and brand work it needs rather than inventing it.

## The process flow

**12 agents, strictly sequential**, each receiving the complete output of every agent above it.

| # | Agent | What it is for |
|---|-------|----------------|
| 1 | Form Creation | the brief, and the attached SEO workflow document + keyword sheet |
| 2 | Brief & Document Decode | reads the attachment line by line, extracts the competitive-research track, breaks it down for the weeks requested; becomes the category expert |
| 3 | Brand & Communication Decode | what the brand is, what it can claim, and how it currently speaks across site, blog and every platform |
| 4 | Algorithm & Platform Standard | Google Mar 2025 → Mar 2026, plus every social algorithm over two years, converted into the rubric this work is graded on |
| 5 | Deep Research Dossier | every fact the strategy stands on, each one sourced — the anti-hallucination layer |
| 6 | Benchmark Study | 3–4 international and ~5 Indian acclaimed brands dissected; the bar the brand strategy is written to |
| **7** | **Competitor Strategy** | the library prompt |
| **8** | **Brand Strategy** | the library prompt |
| **9** | **Digital Strategy** | the library prompt |
| 10 | Human Voice & Language Edit | the de-AI pass across all three documents, plus grammar, dictionary and thesaurus |
| 11 | Fact & Standards Verification | a numbered fix list — it reports, it never rewrites |
| 12 | Final Strategy Pack | applies the fixes and ships the board-ready pack |

## The "not AI written" requirement

Point 5 of the library's brand-strategy prompt demands creativity that is *"not stereotyped, artificial, forceful, AI written"*. That is enforced by code, not by asking.

`agents/humanity.js` is a **deterministic scanner** — a lexicon of machine tells scored by severity, sentence-length variance, paragraph uniformity, opener repetition, parallel-heading structure. It runs over **all three strategy documents**, returns exact offending spans, and those become a numbered fix list for Agent 10. It then **runs again on the edited text**, so an edit that swapped one tell for another is caught rather than congratulated. Anything still flagged goes to Agent 12 to remove.

## Where the facts come from

Fabrication is separated from composition on purpose. A model asked to produce a year-long strategy *and* get every figure right will trade the second for the first, invisibly.

**Agent 5** gathers and sources every fact *before* anyone is under pressure to make a recommendation land, and the strategists are restricted to that dossier. **Agent 11** then traces every claim back to it; anything that traces to nothing is a BLOCKER. Where a figure is genuinely unavailable the answer is `[data needed — source]`.

## Models

Open-weight first, running at maximum reasoning with live web research. Defaults are **split by role**:

- **context agents** → the cheapest frontier model that can hold the chain (DeepSeek V4 Pro)
- **the three strategies, the voice edit and the final pack** → the roster's best writer (Kimi K2 Thinking)

Note the three strategists **keep web search**, unlike the Content network's writers. That is deliberate: a writer executes a plan the chain already researched, whereas a strategist is still deciding, and the decision turns on what a competitor did last month.

Token budgets are set per agent in `models.js` — see the note there on why a tight output cap plus high reasoning effort silently starves the deliverable.

## Connectors

**Apify** is the master scraper — the brand's site, every competitor property, the SERPs and the social platforms. Layered with **Ahrefs + DataForSEO**, cross-checked against **Semrush**, with **Search Console + GA4 via Windsor.ai**.

Configured ≠ working: **Settings → Test all connections** probes every API for real.

## Everything inherited from SEO - Team

- **Individual agent runs.** `deps.js` derives the dependency graph from each agent's `consumes`/`produces`. Running one agent resolves its full prerequisite closure and runs only what is missing or stale.
- **No-rerun caching.** Each agent is fingerprinted against the brief fields it reads *plus a hash of every dependency's output*, so an upstream change invalidates exactly what is downstream.
- **Pinecone knowledge base**, its own `strategy-team` index — namespaces must not collide with the other apps.
- **Cognition layer**, off by default. High stakes here means the research dossier, the benchmark, all three strategies, the verification and the final pack.
- **Exporters** — `.docx` / `.pptx` / `.xlsx` / `.pdf`, zero-dependency.
- **Overlapping-run guard** — `run-all` returns 409 while anything is in flight for the brief.

## Service

```bash
./service.sh install
```

Always-on launchd service (`com.fourdm.strategy-team`) on port 4840. Registered in `~/Desktop/.claude/launch.json` as `strategy-team`.
