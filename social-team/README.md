# Social Team — Automated Social Media Strategy Builder

An agentic AI network that runs end-to-end social media team management off a
single strategy brief. This build ships **Agent 1 — Form Creation** and the
database + pipeline foundation the other eight agents plug into.

## Run

The app is installed as an **always-on background service** (macOS launchd), so it
stays live at **http://localhost:4800** across logins and restarts, and auto-
restarts if it ever crashes. Just open the URL — no manual start needed.

Manage the service with `./service.sh`:

```bash
cd ~/AIAgents/social-team
./service.sh status      # is it running? + health
./service.sh restart     # reload after you edit the app's code
./service.sh logs        # tail the server log
./service.sh stop        # stop for this session
./service.sh install     # (re)install / enable auto-start
./service.sh uninstall   # remove auto-start entirely
```

The service is defined in `~/Library/LaunchAgents/com.fourdm.social-team.plist`
(RunAtLoad + KeepAlive). **After changing any server-side code, run
`./service.sh restart`** to load it (static front-end edits just need a browser
reload).

To run it manually instead (foreground, for debugging): `node server.js`.
Requires Node 22.5+ (built-in `node:sqlite`). Zero npm dependencies.

## What's live now

**The full 9-agent network is wired.** Agent 1 collects the brief; agents 2–9
run in sequence, each reading the brief + every prior agent's output.

- **The Brief form (Agent 1)** — every input: Brand (required), Category, URL,
  Competitors, Platforms, Geography, Campaign Level Objective, Core Audience,
  Key Brand Message, Period, Creative Reference Count, Hashtag Count Per Item,
  Output Format (`.pptx / .docx / .xlsx / .pdf`), and a **Skills** multi-select.
- **Pipeline runner** — after saving a brief, run **all agents** or any single
  agent. Each agent shows live progress, a live/demo badge, and its structured
  output (summaries, bullet blocks, and tables) inline.
- **Agents 2–9** — each runs on its spec-assigned model with a strong expert
  prompt and produces the deliverable from its role (context report, objectives,
  brand & competitor audits with scorecards, algorithm SOPs, per-platform
  strategy, 36 big ideas, 15 small ideas + a 4-week calendar).
- **Live or demo** — with an Anthropic key (Settings ⚙) agents call their
  assigned model; without one they produce brief-specific structured output in
  demo mode, so the whole pipeline is runnable offline.
- **Database** (`data/social-team.sqlite`) — briefs create / retrieve / update;
  every brand keeps a history; **every agent run is stored in the `runs` table**
  and re-loaded when you open a brief, so output is retrievable per run.
- **Brand auto-fill** — type a known brand and the form prefills from its last
  brief.
- **Skills catalog** — the Claude skills relevant to social strategy, attachable
  as hard requirements injected into every downstream agent prompt.

### Running the pipeline

1. Fill the brief, **Save brief & build**.
2. In the runner, click **Run all agents** (or run agents individually). Independent
   agents run **in parallel** in dependency-respecting waves:
   `[research · brand-audit · competitor-audit · algorithm] → objective → strategy → big ideas → small ideas`.
3. Expand any agent to read its structured output. Re-open the brief anytime
   from **Recent briefs** to see stored runs.

### Demo vs live — output depth

- **Demo mode** (no Anthropic key): agents return **templated, brief-derived**
  output. It is structurally complete but *not* real analysis — it will read like
  a restatement of the brief. This is expected without a key.
- **Live mode** (add an Anthropic key in Settings ⚙): every agent runs on its
  assigned model with **extended thinking**, and the research/audit/algorithm/
  strategy agents also run **live web search** — so they investigate the brand,
  competitors and category rather than summarize the brief. A strong analyst
  directive forbids brief-restatement and demands mechanisms, specifics, numbers
  and exhaustive depth, with a large output budget. This is the deep, human-level
  output. Adding the key is the single biggest quality lever.
4. **Export deliverable** — pick `.pptx / .docx / .xlsx / .pdf` and **Generate &
   download**. The brief + all agent outputs compile into one branded file
   (zero-dependency OOXML/PDF generators in `exporters/`). Files are stored under
   `data/outputs/<briefId>/` and listed for re-download.

### Context files (per brief)

In the runner, **attach files of any extension** (drag-drop or browse) — brand
decks, guidelines, audits, spreadsheets, data. Text is extracted where possible
(`.txt/.md/.csv/.json/.html…` directly, Office `.docx/.pptx/.xlsx` via the
ZIP/XML reader, `.pdf` best-effort) and given to **every agent as ground truth**
on live runs. Images/binaries are stored and listed but contribute no text. Raw
files live under `data/context/<briefId>/`; extracted text is capped and stored
for injection. Extraction logic is in `agents/extract.js`.

### Live data sources (optional)

Agents run on the brief + Project Brain by default. Add credentials in Settings ⚙
to inject **real** signal into live agent runs:

- **Apify** — API token + the brief's **Social handles**. Actors auto-map per
  platform (Instagram, TikTok, YouTube, Facebook, LinkedIn, X) and scrape the
  brand's real profiles; each actor id is overridable in Settings.
- **Windsor.ai** — API key; pulls last-28-day metrics across every connected
  account (`connectors.windsor.ai/all`), summarized by source.
- **DataForSEO** — login + password for SERP / keyword presence.

To scrape, add handles on the brief (e.g. `instagram: levistacoffee`). Every source
is best-effort and skipped gracefully when absent. The running Node app calls these
REST APIs directly with tokens — it does **not** use the Claude-session MCP tools
(those live in Claude, not the app process).

## The 9-agent network

| # | Agent | Model | Status |
|---|-------|-------|--------|
| 1 | Form Creation | Sonnet 5 | **live** |
| 2 | Brand Researcher | Opus 5 | **live** |
| 3 | Setting the Objective | Sonnet 5 | **live** |
| 4 | Social Media Audit — Brand | Sonnet 5 | **live** |
| 5 | Social Media Audit — Competition | Sonnet 5 | **live** |
| 6 | Algorithm Understanding & Learning | Opus 5 | **live** |
| 7 | Build Platform-wise Strategy | Fable 5 | **live** |
| 8 | Build Big Ideas | Fable 5 | **live** |
| 9 | Build Smaller Ideas | Fable 5 | **live** |

Each agent is a module in `agents/` (e.g. `brandResearch.js`, `bigIdeas.js`)
built on `agents/framework.js`, which assembles the brief + prior outputs +
Project Brain, runs the assigned model, and falls back to a demo generator.

Model assignments live in `agents/claude.js` (`AGENT_MODELS`) and are the single
source of truth; each can be overridden per agent in **Settings**.

## Connections (Settings ⚙)

- **Anthropic API key** — enables live agents. Without it the network runs in
  demo mode. Stored in the app database (or set `ANTHROPIC_API_KEY`).
- **Project Brain** — global brand knowledge injected into every agent, for every
  brand. Paste text, or **upload files / a whole folder** from Settings ⚙
  (`+ Add files` / `+ Add folder`, any extension — text extracted from
  `.txt/.md/.csv/.json/.html`, `.docx/.pptx/.xlsx`, `.pdf`). Files land in the
  `brain/` folder; remove them from the same list. (Per-brief context files are a
  separate, brand-scoped feature on the brief form.)
- **Per-agent models** — override any agent's model.

## Layout

```
social-team/
├── server.js            HTTP API + static SPA (port 4800)
├── db.js                SQLite schema (settings, projects, runs, outputs)
├── agents/
│   ├── claude.js        Messages API client + per-agent model map + brain loader
│   ├── pipeline.js      9-agent registry (source of truth)
│   ├── skills.js        Skills catalog for the brief
│   ├── framework.js     Context assembly + runAgent (live/demo) + output schema
│   ├── brandResearch.js Agent 2 (Opus 5)
│   ├── objective.js     Agent 3 (Sonnet 5)
│   ├── auditBrand.js    Agent 4 (Sonnet 5)
│   ├── auditComp.js     Agent 5 (Sonnet 5)
│   ├── algorithm.js     Agent 6 (Opus 5)
│   ├── strategy.js      Agent 7 (Fable 5)
│   ├── bigIdeas.js      Agent 8 (Fable 5)
│   └── smallIdeas.js    Agent 9 (Fable 5)
│   └── report.js        Compiles brief + runs into the exporter block model
│   ├── data.js          Live data seam (Apify + DataForSEO + Windsor, graceful skip)
│   ├── context.js       Per-brief context file store + text injection
│   └── extract.js       Any-extension text extraction (text/office/pdf/binary)
├── exporters/           Zero-dep .pptx/.docx/.xlsx/.pdf + zip writer
├── public/              index.html · app.js · styles.css
├── brain/               drop brand documents here
└── data/                social-team.sqlite · outputs/&lt;briefId&gt;/
```

## Data sources (for agents 2–9, wired next)

The connected MCP tools are the intended data layer: **Apify** (social scraping,
competitor content, awareness/engagement/sentiment), **Windsor.ai** (connected
social page data), **Ahrefs / Semrush / DataForSEO** (SEO inputs), plus platform
algorithm research. Agents 2–9 read the brief + prior runs, call these sources,
and write their output back to the `runs` table.
