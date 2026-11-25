# SEO Audit Team

An agent network that runs a full SEO audit for a brand — and measures the uplift
between two dates.

**http://localhost:4890** · always-on launchd service · zero npm dependencies
(Node 22.5+ built-ins only).

---

## What it is

Nineteen agents, run one at a time, top to bottom. Each reads the finished output
of every agent above it before doing its own work, so the deep dives genuinely
build on the top-line audit rather than repeating it.

Every agent runs on an **open-source model**, chosen for the job it does.

| # | Agent | Job profile | Runs when |
|---|---|---|---|
| 1 | **Form Builder** | intake | always |
| 2 | **Context Reader** — category & brand | research | always |
| 3 | **Algo Master** — Google ranking systems | research | always |
| 4 | **The Auditor** — top-line findings | synthesis | always |
| 5 | Algorithm Alignment Audit | research | tick-box |
| 6 | Keyword Audit | structured | tick-box |
| 7 | Keyword Listing / SERP Position Audit | structured | tick-box |
| 8 | Meta Data Audit | structured | tick-box |
| 9 | Image & Media Audit | structured | tick-box |
| 10 | Technical Audit | code | tick-box |
| 11 | Schema Audit | code | tick-box |
| 12 | Blog Audit | structured | tick-box |
| 13 | On-Page Audit | synthesis | tick-box |
| 14 | Off-Page / Backlink Audit | structured | tick-box |
| 15 | Site Structure & Page-Juice Transfer | code | tick-box |
| 16 | AI Optimisation & GMB Audit | research | tick-box |
| 17 | Google Merchant Listing Strategy | structured | tick-box |
| 18 | **Fix Register & Execution Workflow** | synthesis | always |
| 19 | Fact & Source Verifier | adversarial | on demand |

Agents 1–4 and 18 always run. Agents 5–17 are the thirteen audit types on the
form: **an agent whose box is not ticked takes no part in the run at all** — it
is not run and then discarded, it is removed from the dependency graph, so a
three-audit brief resolves a chain of eight agents rather than eighteen. The
runner shows the excluded ones greyed and labelled *not in scope*, and the cost
estimate reflects only what will actually run.

## The thing that makes it an audit

Every other app in this family plans forward. This one measures a window that has
already happened, so `agents/periods.js` does three things nothing else here does:

- **Resolves the window.** The four date fields become concrete validated ranges.
  A range typed backwards, an end date in the future, a comparative audit with one
  period missing — each is corrected or flagged, and the agent is *told* what was
  assumed rather than the brief being rejected.
- **Measures both periods.** Ahrefs metric / DR / referring-domain history,
  DataForSEO historical rank overviews, and Search Console for the exact dates.
- **Computes the movement in code.** The previous → current → delta → GREEN/RED
  column arrives already correct, and the model's job is to explain it, not to
  subtract. A model handed two tables will occasionally subtract them wrongly and
  then reason confidently from the wrong number.

Every prompt in the network is bound by the resulting time contract: a figure with
no window attached is not a finding, and a current value used as a proxy for a
historical one has to say so.

## Models — read live from OpenRouter, no id hardcoded

**No model id is written down anywhere in this app.** `agents/catalogue.js` reads
`https://openrouter.ai/api/v1/models` — a public endpoint, so the picker works
before any key is pasted — and builds the roster from it:

- **Open source** means the model publishes a `hugging_face_id`, i.e. its weights
  are actually released. That is a property of the model, not a guess from its
  vendor prefix, so a new open-weight lab is included automatically and a closed
  model from an otherwise-open vendor is correctly excluded.
- **Eligible** means open-weight, reasoning-capable, text-producing, priced, and
  carrying **200k+ context** — below that a late-chain agent silently truncates
  its own evidence, since the framework injects ~170k chars of prior output plus
  ~70k of scraped assets plus ~120k of attached files before it writes a word.
- Today that is **56 models out of the 425 on OpenRouter**. It refreshes in the
  background at start-up, every 12 hours, and on demand from Settings.

**Each agent's default is computed, not chosen by hand.** Every agent declares a
`profile` for the job it actually does, and the catalogue scores each model
against it using context window, output ceiling, price and the published
Artificial Analysis benchmarks (intelligence, coding, agentic):

| profile | what it needs |
|---|---|
| `synthesis` | reads every prior agent in full and reconciles it — largest context, highest measured intelligence |
| `structured` | emits 40-row tables repeatedly without losing the schema — output ceiling, structured-output support |
| `code` | ready-to-paste JSON-LD, CSS, redirect rules — the coding index |
| `research` | long open-web reads with live search on every call — agentic + intelligence |
| `intake` | a short, precise validation pass — speed and cost, not depth |
| `adversarial` | checks other models' work — must be a different mind |

**The assignment is load-balanced across vendors.** Scored purely on merit, one
lab's current flagship wins nearly every profile, which would put the whole audit
behind one provider and waste a 56-model roster. So reuse is *penalised* rather
than forbidden, inside a quality floor (only models within 18% of the best for
that profile are eligible at all). A genuinely better model still wins where the
gap is real; ties break toward diversity. A typical run spreads **nine distinct
models across five vendors**. The Fact & Source Verifier is additionally barred
from the vendors running the top-line audit and the fix register — a critic from
the same lab shares the same blind spots and mostly agrees.

Each dropdown is ordered by fit **for that agent**, best first, with the vendor,
the benchmark scores, the context window and the per-run cost on every option.
Claude Sonnet 5 and Opus 5 sit at the bottom of every list as a manual choice;
nothing selects them automatically. **Reset every agent to the recommended
model** in Settings clears all overrides.

> An override is only stored when it differs from the recommendation, so an agent
> you have not deliberately pinned keeps tracking the best available model as the
> catalogue moves. Overrides are also validated against that agent's own option
> list — a guard against a real bug where a rendering fault made every dropdown
> show only the Anthropic group, and one Save silently moved all nineteen agents
> onto one closed model.

## Latency

A nineteen-agent audit is dominated by waiting, so the app is built to remove
waiting rather than to look busy. Five things do the work:

**Agents are ordered by dependency, not by number.** The chain used to run one
agent at a time on the reasoning that each should see everything above it — a
stronger rule than the graph requires. Seven of the deep dives consume only the
top-line audit and have no relationship to each other. Layered properly, 18
agents become **7 waves**, two of them 7 and 5 agents wide, run 4 at a time.
Every agent still waits for everything it declared it consumes; what it loses is
the output of unrelated siblings it never read. The Fix Register at the end still
receives all of them.

**Each agent's context is gathered in parallel.** The connector snapshot, the
period measurement, the Apify crawl and the knowledge-base recall are independent
and were awaited one after another — an agent waited for the *sum* of four
networks. Now it waits for the slowest.

**The window is measured once, not nineteen times.** `gatherPeriods` re-pulled
the same Ahrefs and DataForSEO history for every agent. It is now cached per
brief in memory and in the database, and shared through single-flight so
concurrent agents join one fetch instead of starting nineteen.

**Each agent is handed only the connector blocks its job reads.** The snapshot
runs to ~170k chars — a 700-keyword universe, a 120-row link gap, backlink
tables — and all of it went to every agent: roughly 40k tokens of prompt to
process at maximum reasoning effort before a word is written. Blocks are now
topic-tagged and selected per agent, which is **~48% less connector prompt across
a full audit** (~390k fewer input tokens). The agents that genuinely synthesise
across everything — the top-line audit, the fix register, the verifier — still
get all of it, and anything unfamiliar falls back to a capped headline slice
rather than to nothing.

> Measured on one agent, same model and brief, before and after: the Form Builder
> went from still searching at 8 minutes on the full 171k snapshot to writing at
> 1m 43s on its 24k slice.

**Web search only where it can change the answer.** OpenRouter's plugin searches
and fetches *before* the model emits a token. That is worth paying for the
category read, the algorithm ledger, link prospecting and merchant policy. It is
pure waiting for the eight agents whose entire evidence base is already in the
prompt — the meta ledger, image inventory and JSON-LD scraped by Apify, the
keyword universe, the crawl graph, the Search Console figures. Those agents audit
a site; they do not research a topic. All of them still run at maximum reasoning
effort. Search depth is a dial in Settings (`web_results`, default 3).

Two further conveniences: the connector snapshot is **warmed in the background
the moment a brief is saved**, so a run that starts a minute later starts warm;
and every shared fetch is **single-flight**, which is what makes concurrency safe
— without it a wave of seven agents would start seven identical ten-minute
gathers and earn a rate-limit.

## Watching a run

A nineteen-agent chain runs for the better part of an hour, so the app reports
what is happening rather than showing a bar:

- **Every log line names the model and its clock** — `GLM 5.3 Flash · connector
  data in — 6 sources, 115k of figures · 1m 12s`.
- **A heartbeat during generation**, replacing itself rather than stacking:
  `searching the web and reasoning — nothing written yet`, then
  `writing — about 2,064 words so far · 5m 00s`. It reports the volume that has
  actually streamed back, not a synthetic percentage.
- **Two clocks**: one on each agent row, ticking while it runs and holding its
  final duration afterwards, and one for the whole audit in the runner header.
- **The finish line is the receipt** — `finished in 6m 22s, $0.04, 58,747 in /
  16,986 out tokens`, and the whole-audit summary names the three slowest agents
  and the models they were on.

## Connectors (Settings)

Required by the brief:

| Connector | What it gives the audit |
|---|---|
| **OpenRouter key** | every agent |
| **Anthropic key** | the alternate path — selectable per agent, never automatic |
| **DataForSEO** — login + API key | keyword demand, rankings, SERPs, backlinks, Lighthouse, **historical rank overviews** |
| **Ahrefs** — login, password, API key | DR, backlinks, organic keywords, **metric / DR / refdomain history** (only the API key authenticates) |
| **Semrush** — API key | the reconciliation layer |
| **Apify** — API key | the master scraper: crawls, raw HTML, SERPs, open-web research |
| **Project Brain** — folder upload | brand knowledge injected into every agent |

Optional, and each closes a real gap:

- **Windsor.ai** (Search Console + GA4) — the *only* source of real impressions,
  clicks and CTR for the audit window. Without it, blog CTR, AI-Overview traffic
  effects and true branded/non-branded splits come back as `[data needed]` rather
  than as estimates dressed up as measurements.
- **WordPress** application password — reads themes, plugins, media and meta from
  the backend instead of inferring them from rendered HTML. Read-only.
- **Pinecone** — the knowledge base. Every completed run is stored; an identical
  re-run is served from it with no model call, and last quarter's audit becomes
  grounding for this one.

## Cost control

- **Nothing is re-run on unchanged inputs.** Every run is fingerprinted against
  the brief fields that agent actually reads, its dependencies' outputs, the
  Project Brain, the attached files and the model. An identical fingerprint is
  served from SQLite (and then Pinecone) with no model call.
- **The window is part of every fingerprint.** The same brand over a different
  period is a different audit, and serving the old result for it would be the
  worst cache hit this app could produce.
- **The audit scope is not.** Ticking one more audit adds an agent; it does not
  invalidate the technical audit that already ran.
- **The chain is priced before it starts**, naming every model it is about to
  spend on, and the estimate is shown in the work log. The ceiling (`max_chain_usd`, default $3) is advisory: an over-budget run
  says so loudly and finishes, because a half-paid-for chain that delivers nothing
  costs more than a finished one.

## Running it

```bash
./service.sh install    # load + start (auto-starts at login)
./service.sh restart    # after editing the code
./service.sh status     # loaded? healthy?
./service.sh logs       # tail the service log
./service.sh stop
./service.sh uninstall
```

Or double-click **Start SEO Audit.command**. It also appears on the apps
dashboard at http://localhost:4700.

## Layout

```
db.js                 SQLite schema — briefs, runs, outputs, context files, connector cache
boot.js               iCloud warm-up, then start (see the comment at the top)
server.js             REST API, job registry, agent runners, export
agents/
  pipeline.js         the 19-agent registry — order, dependencies, scope gating
  catalogue.js        the live OpenRouter open-weight roster + per-profile scoring
  models.js           the computed per-agent assignment and the dropdowns
  llm.js              OpenRouter + Anthropic clients, streaming, JSON repair, cost meter
  framework.js        the shared runner: context assembly, standards, deliberation, confidence
  periods.js          the time windows and the historical measurement layer
  deps.js             the scope-aware dependency graph
  data.js             Ahrefs / DataForSEO / Semrush / Windsor / WordPress connectors
  keywords.js         the keyword universe builder
  audit.js            the backlink universe + on-page inventory builders
  crawlers.js         Apify — the per-agent crawl plans
  form.js … verify.js one file per agent
exporters/            docx · pptx · xlsx · pdf, written by hand (no dependencies)
public/               the SPA
brain/                the Project Brain folder
data/                 the database, uploads and generated files (not in git)
```

## Notes

- **Live-only.** With no usable key for a selected model, an agent reports a clear,
  fixable reason instead of emitting placeholder output.
- **Nothing is fabricated.** Where a real metric is unavailable the agents write
  `[data needed]` with what would supply it. A labelled gap is correct; an
  invented exact figure is a failure.
- **Confidence is computed, never claimed.** Each agent reports a confidence
  derived from evidence separation — whether live data grounded it, whether the
  window could actually be measured, how far the tools disagreed, and whether the
  adversarial critic broke anything — not from the model's own view of itself.
