# Social Team Open — Automated Social Media Strategy Builder (OpenRouter + Anthropic)

A separate, standalone fork of **Social Team** that wires the recommendation from
*"Social Team — Agent Analysis & Open-Source LLM Feasibility Assessment"*
(6 Aug 2026): keep Claude on the agents where judgment and creative voice are the
product, and route the agents where correctness and structure are the product to
open-weight models via **OpenRouter**. Same 9-agent network, same brief form,
same output schema, same exporters, same UI — only the model-routing layer
changed. This app does not touch Social Team's code, database, or service in
any way; it runs on its own port, its own database, its own launchd service.

## Run

Installed the same way as Social Team — an **always-on background service**
(macOS launchd) at **http://localhost:4801** (Social Team stays on 4800; both
can run side by side).

```bash
cd ~/AIAgents/social-team-open
./service.sh install     # first run — writes the launchd plist + starts it
./service.sh status      # is it running? + health
./service.sh restart     # reload after you edit the app's code
./service.sh logs        # tail the service log
./service.sh stop        # stop for this session
./service.sh uninstall   # remove auto-start entirely
```

Or double-click **`Start Social Team Open.command`** to run it in the foreground
for a session. To run manually: `node server.js` (requires Node 22.5+, same as
Social Team). Zero npm dependencies — nothing to `npm install`.

## What changed vs. Social Team

**Nothing about the workflow.** The brief form, the 9 agents' roles, their exact
prompts and output schema, the dependency-respecting run waves, the JSON
repair/continuation logic, the caching, the Project Brain, per-brief context
files, live-data sources (Apify/DataForSEO/Windsor.ai), and the four export
formats are all byte-for-byte the same design as Social Team.

**Only the model client changed** — `agents/claude.js` (single-provider,
Anthropic-only) is replaced by `agents/llm.js` (dual-provider: Anthropic direct
+ OpenRouter), and each agent's provider/model assignment in `agents/pipeline.js`
follows the tiered-hybrid recommendation:

| # | Agent | Provider | Model | Why |
|---|-------|----------|-------|-----|
| 1 | Form Creation | — | — | No live model call (brief persistence only) |
| 2 | Brand Researcher | **Anthropic** | Claude Opus 5 | Deep synthesis + judgment — kept on Claude |
| 3 | Setting the Objective | **OpenRouter** | GLM-5.2 (`z-ai/glm-5.2`) | Structured, KPI-table-driven — correctness over voice |
| 4 | Social Media Audit — Brand | **OpenRouter** | Kimi K3 (`moonshotai/kimi-k3`) | Diagnostic; Kimi has genuine native web search |
| 5 | Social Media Audit — Competition | **OpenRouter** | Kimi K3 | Same profile as Agent 4 |
| 6 | Algorithm Understanding | **OpenRouter** | Kimi K3 | Needs current information — only Kimi has autonomous search |
| 7 | Build Platform-wise Strategy | **Anthropic** | Claude Opus 5 | Highest-stakes synthesis — kept on Claude |
| 8 | Build Big Ideas | **Anthropic** | Claude Opus 5 | Creative-director tier — kept on Claude |
| 9 | Build Smaller Ideas | **Anthropic** | Claude Opus 5 | Creative execution — kept on Claude |

Override any agent in Settings ⚙ by typing `anthropic:claude-opus-5` or
`openrouter:z-ai/glm-5.2` (omit the prefix to keep the agent's current provider
and just swap the model id) — or use the model picker described next, which
is quicker for the common case.

## Per-agent model picker (pick before you run)

Each agent in the runner (not the pre-brief pipeline preview — the actual
Brief → Run screen) has a dropdown right next to its Run button: 1 Anthropic
model plus 4 open-weight alternatives, picked for the same kind of work that
agent does. Changing it saves immediately as that agent's override — same
mechanism as the Settings ⚙ field above, just faster to reach — and takes
effect the moment you click Run.

Two tiers, matching the two kinds of work in the pipeline:

**Judgment / synthesis / creative** (Brand Research, Strategy, Big Ideas, Small Ideas):
Claude Opus 5 (default) · DeepSeek V4 Pro · Kimi K3 · MiniMax M3 · Qwen3 Max Thinking

**Structured / diagnostic / correctness** (Objective, both Audits, Algorithm Understanding):
Claude Sonnet 5 (default) · GLM-5.2 · DeepSeek V3.1 Terminus · Kimi K2 Thinking · Qwen3 Max

Every open-weight slug was checked against openrouter.ai/models before shipping
this — real, currently-listed models, not guessed ones. Live web search (on the
5 agents that use it) keeps working no matter which model you pick — OpenRouter's
web-search plugin is model-agnostic. One caveat worth knowing: Qwen3 Max has no
extended-reasoning mode by design, so it trades some depth for very reliable
instruction-following — fine for structured/audit work, not what you'd want for
Strategy or Big Ideas.

## Auto-filled social handles (new in Social Team Open)

Type a brand name — and, as you list them, competitor names — and the brief
form quietly web-searches for each one's verified official handles on
Instagram, Facebook, YouTube, LinkedIn, X and TikTok, then fills in the
**Social handles** and **Competitor social handles** fields for you. It only
fills in what it can actually verify; it never guesses a handle, and it never
overwrites a platform you've already typed in by hand — it only adds what's
missing. A status line under the fields shows what was found; review it
before running the pipeline, same as you would any auto-filled field.

This needs either provider key configured (Anthropic or OpenRouter — whichever
you have set up in Settings) and runs on a fast/cheap model with web search,
not one of the 9 pipeline agents. Populated handles then feed straight into
the existing Apify live-scraping step — the brand's handles as before, and now
competitor handles too, so the competitor-audit agent gets real profile data
instead of working from the brand name alone.

## How each provider is wired (parity with Social Team's quality mechanisms)

Social Team's quality bar rests on four mechanisms (see the assessment doc,
§4). Here's how each one is replicated per provider in `agents/llm.js`:

- **Extended reasoning.** Anthropic agents get `thinking:{type:'adaptive'}` +
  `output_config:{effort:'high'}`, exactly as Social Team. OpenRouter agents get
  `reasoning:{effort:'high'}` — OpenRouter's unified reasoning parameter, which
  it normalizes across providers/models (confirmed to work with GLM's
  high/xhigh reasoning tiers and Alibaba/Qwen-style thinking models).
- **Live web search**, on the same 5 of 9 agents as Social Team
  (`brand_research`, `audit_brand`, `audit_comp`, `algorithm`, `strategy`).
  Anthropic agents use Claude's native server-side `web_search` tool. OpenRouter
  agents use OpenRouter's managed web-search plugin (`plugins:[{id:'web'}]`),
  which is Exa-backed for non-native models like Kimi/GLM — this is the
  standard, best-documented way to bolt search onto an open model, per the
  migration research (§3 of the assessment doc), and it means quality on those
  three agents now also depends on Exa's freshness/coverage rather than
  Anthropic's, which is a real, known trade-off worth watching in the pilot.
- **Strict JSON at long output length.** Deliberately **unchanged** — both
  providers use the same prompt-based `SCHEMA_INSTRUCTION` + `parseJSON`/
  `repairJSON` + `complete()` continuation-stitching approach as Social Team,
  rather than each provider's own structured-output mode. Every inference
  provider researched (Fireworks, Together, DeepInfra, OpenRouter passthrough)
  still truncates JSON mid-structure at the token cap regardless of schema
  enforcement, so Social Team's proven repair-and-continue mechanism is kept
  as the actual safety net on both providers, not layered under an
  unproven strict-mode dependency.
- **Project Brain + context files.** Fully provider-agnostic, copied unchanged.
  This app's `brain/` folder is its own — separate from Social Team's — so drop
  your brand documents here again (Settings ⚙ → Project Brain).

## Connections (Settings ⚙)

- **Anthropic API key** — required for the 4 agents kept on Claude (Brand
  Researcher, Strategy, Big Ideas, Small Ideas).
- **OpenRouter API key** — required for the 4 agents routed to open models
  (Setting the Objective, both audits, Algorithm Understanding). Get one at
  [openrouter.ai](https://openrouter.ai) — it funds calls to GLM-5.2 and Kimi K3
  at OpenRouter's per-token rates (a fraction of Anthropic's, per the
  assessment's cost section).
- The two keys are **independent** — you can run only the Anthropic-routed
  agents with just an Anthropic key, or only the OpenRouter-routed agents with
  just an OpenRouter key. This app is **live-only**: an agent whose provider has
  no key returns a clear per-agent error, never demo/placeholder output.
- **Project Brain** and **Per-agent models** work exactly as in Social Team.
- **Live data sources** — all optional, all independent, all skipped silently
  (agents proceed on the brief + Project Brain) when their key is blank:
  - **Apify** — per-platform social profile/post scraping, driven by the
    handles on the brief.
  - **DataForSEO** — category keyword ideas + search volume for the brand's
    market (login + password, Basic auth).
  - **Windsor.ai** — connected organic/paid metrics across linked ad/social
    accounts.
  - **Ahrefs** *(new in Social Team Open)* — Domain Rating, organic keyword
    count, and estimated monthly organic traffic for the brand's own site and
    any competitor entered as a domain. Feeds the audit and algorithm agents
    a real authority benchmark instead of a guess. Get a key from your
    Ahrefs account under API access; it costs API units per lookup (2 calls
    per domain, brand + up to 3 competitors per run).

## Before you trust this on a client deck

The assessment doc that this app implements was explicit: pilot before
promoting. Re-run 4–5 real past briefs through both Social Team (Claude on
every agent) and Social Team Open (this tiered routing), and blind-compare the
`objective` / `audit_brand` / `audit_comp` / `algorithm` outputs against Social
Team's own `DEPTH & QUALITY BAR` wording — specificity, non-genericness,
mechanism/number/example density — before relying on them unreviewed. If an
agent's OpenRouter output doesn't hold up, override it back to Anthropic in
Settings for that agent; nothing else in the app needs to change.

## Layout

```
social-team-open/
├── server.js            HTTP API + static SPA (port 4801)
├── db.js                SQLite schema (own database — separate from Social Team's)
├── agents/
│   ├── llm.js            Dual-provider client: Anthropic direct + OpenRouter, per-agent routing
│   ├── pipeline.js        9-agent registry with the wired provider/model per agent
│   ├── framework.js       Context assembly + runAgent (provider-aware live-only gating)
│   ├── brandResearch.js   Agent 2 (Anthropic · Opus 5) — unchanged from Social Team
│   ├── objective.js       Agent 3 (OpenRouter · GLM-5.2) — unchanged from Social Team
│   ├── auditBrand.js      Agent 4 (OpenRouter · Kimi K3) — unchanged from Social Team
│   ├── auditComp.js       Agent 5 (OpenRouter · Kimi K3) — unchanged from Social Team
│   ├── algorithm.js       Agent 6 (OpenRouter · Kimi K3) — unchanged from Social Team
│   ├── strategy.js        Agent 7 (Anthropic · Opus 5) — unchanged from Social Team
│   ├── bigIdeas.js        Agent 8 (Anthropic · Opus 5) — unchanged from Social Team
│   ├── smallIdeas.js      Agent 9 (Anthropic · Opus 5) — unchanged from Social Team
│   ├── report.js, data.js, context.js, extract.js, skills.js — unchanged from Social Team
├── exporters/            Zero-dep .pptx/.docx/.xlsx/.pdf + zip writer — unchanged
├── public/               index.html · app.js · styles.css — dual-provider Settings UI
├── brain/                drop brand documents here (own folder, separate from Social Team's)
└── data/                 social-team-open.sqlite · outputs/<briefId>/
```
