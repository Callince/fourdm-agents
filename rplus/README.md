# R+ AI

An agentic network that builds a Reddit reach-and-engagement strategy for a brand
— from a category study, through a mechanism-level decode of the platform, to a
dated daily execution chart a team can work from.

Runs at **http://localhost:4900**. Zero external dependencies; Node 22.5+.

It is wired exactly like its siblings in `~/AIAgents` (`performance-team`,
`content-team`): one brief, a strictly sequential chain of deep-research agents,
a SQLite database that never re-runs the same inputs twice, per-agent model
choice, and a single exported deliverable.

---

## The chain

One brief in, five agents in order, each reading the complete output of every
agent above it. A sixth, optional agent audits the result.

| # | Agent | Produces |
|---|-------|----------|
| 1 | **Brand Understanding & Category Study** | The brand and its category across the digital ecosystem and specifically on Reddit: audience behaviour, competitor activity, the consumer story, global and Indian trends, future trends, and the analytics the strategy is measured against. |
| 2 | **Reddit Algorithm — Deep Research** | A mechanism-level decode of every ranking surface, the signals that move them, the suppression layer, the paid layer, a two-year change log, and what all of it means for *this* brand. |
| 3 | **Do's & Don'ts on Reddit** | What the brand may and may not do, organic and in-organic, each with the mechanism behind it and the consequence of getting it wrong. |
| 4 | **Reach & Engagement Strategy** | The strategy — reach, engagement, community, share of voice and sentiment — split cleanly between organic and in-organic growth, costed against the stated budget. |
| 5 | **Daily Workflow Execution Map** | The strategy as a dated daily chart across the brief's own period: workflow line item, time frame, objective, frequency, content peg, KPI. |
| QA | **Fact & Source Verifier** *(optional)* | An adversarial pass on a different model. Audits every factual and quantitative claim for source and date, verifies every named community exists, and rewrites the deliverable accordingly. |

**The chain is a gate, not a suggestion.** An agent refuses to start until every
agent above it has finished output for this brief. Running with a hole in the
context is worse than waiting — the whole point is that each agent reasons over
the complete work before it.

---

## The brief

Exactly the fields the specification asks for:

- **Brand Name** (required), **Brand Category**, **Brand URL**
- **Competitors** — every agent benchmarks against these
- **Period for strategy build-up** — a start and end date; the length is computed
  and the execution map is built to cover exactly that window
- **Objective of the campaign**
- **Budgets for the in-organic push** — the strategy prices its paid half against
  this and shows the arithmetic
- Plus, optionally: geography, output format, attached skills, and context files
  of any extension (text is extracted and given to every agent as ground truth).

**Reddit presence is filled in for you.** As soon as a brand and category are
entered, the app looks up where the brand, its competitors and the category
actually live on Reddit — real community names with real subscriber counts — and
those are the only community names the agents are permitted to treat as verified.

---

## Cost and run time, before you spend anything

Each agent offers the same five OpenRouter models. Next to every one, the app
shows **what running that agent on that model costs** and **how long it takes**:

- The **estimate** is that agent's own measured token shape (in `agents/pipeline.js`)
  priced against the model's published rate (read from OpenRouter's live catalogue
  and recorded in `agents/models.js`).
- Once the app has completed runs of its own, the **measured median** replaces the
  estimate — both for cost and for wall-clock — so the numbers get more honest the
  more it is used.
- The runner header shows the price and duration of the **whole chain** on the
  models currently selected, and Run all confirms before it starts.
- Every completed run records what it actually cost, from the token counts the
  provider reports.

## Watching an agent work

A deep-research agent runs for minutes. Two things are shown while it does:

- **The agent's declared workflow** — the numbered list from the specification. It
  is the same array that is injected into the agent's prompt, so the checklist on
  screen and the work being done cannot drift apart.
- **A live work log** — the run's real steps with their durations: sources read,
  communities scraped, characters generated, continuations stitched.

Press **Stop** at any point and the model call in flight is destroyed.

---

## The model roster

Five open-weight models, all reachable through one OpenRouter key. Prices are
USD per million tokens, read from OpenRouter's catalogue on 2026-09-03.

| Model | Context | Max output | Price (in / out) | Role |
|-------|---------|-----------|------------------|------|
| DeepSeek V4 Pro | 1.05M | 384k | $1.04 / $2.08 | Default for four of the five agents |
| MiniMax M3 | 1.05M | 512k | $0.30 / $1.20 | Cheapest and quickest |
| GLM-5.3 | 1.31M | 131k | $1.40 / $4.40 | Verifier default — a different lab from the agents it audits |
| Qwen3.8 Max | 1.00M | 131k | $2.00 / $6.00 | Strongest multilingual knowledge |
| Kimi K3 | 1.05M | 944k | $3.00 / $15.00 | Strategy default — best at holding a constraint over a long generation |

Claude Opus 5 is offered last in every dropdown so the Anthropic path stays
usable; nothing defaults to it.

Every call runs with live web search (`:online` on the open path, server-side
`web_search` on the Anthropic path).

Reasoning effort and the output ceiling are set **per agent**, in
`agents/pipeline.js`. The five specified agents DERIVE their output and run at
`effort: high` with a 48k ceiling. The **verifier ADJUDICATES claims that are
already written**, which is a checking task rather than a deriving one, and it
runs at `effort: medium` with a 24k ceiling.

That distinction was measured, not assumed. Before it was made, a verifier run
took **27.4 minutes** — 4.5x its own estimate and 1.8x the slowest strategy
agent — and emitted 45,794 output tokens for a document of only about 12k
tokens. The other ~33k were reasoning tokens: the model deliberating at maximum
effort over "does this claim carry a named source and a date", 94 times. Its
claims ledger and edit array were also uncapped, so they grew to 45 rows and 63
edits and filled the ceiling they were given.

---

## Connections

Everything except the OpenRouter key is optional, and the app says plainly what
it cannot do without each one rather than degrading silently.

| Connection | What it unlocks | Required? |
|---|---|---|
| **OpenRouter API key** | Runs every agent. | **Yes** |
| **Reddit app (id + secret)** | Reads Reddit itself: real subscriber counts, post scores, and where a conversation concentrates. Free — create a **script**-type app at [reddit.com/prefs/apps](https://www.reddit.com/prefs/apps). | Strongly recommended |
| **Apify token** | Crawls the brand's site, Reddit's help/policy/advertiser documentation, and the open-web practitioner evidence. Can also read Reddit instead of a Reddit app. | Recommended |
| **DataForSEO** (Login name + API key) | Which Reddit threads rank in Google for the category — a large share of Reddit reach arrives that way — plus category search demand. | Optional |
| **Ahrefs** (Login name + password + API key) | The search side of Reddit reach, with authority attached. See below. | Optional |
| **Windsor.ai** | The brand's own connected analytics. | Optional |
| **Anthropic key** | Only if you switch an agent to Claude Opus 5. | Optional |

> **Why the Reddit app matters.** Reddit now returns `403 Blocked` to every
> unauthenticated read of its public JSON. Without credentials the app cannot
> measure a single community, and any claim about a subreddit's size would be the
> model's recollection rather than a measurement. The app therefore does not guess
> — it tells you the lookup is off and how to turn it on.

Each connector has a **Save & test** button. A saved key proves nothing: the
failure worth catching is a website sign-in password pasted where an API key
belongs, which looks configured and returns 401 on the first real run half an
hour later. Each test saves what is typed and makes one real authenticated call.

### DataForSEO — Login name and API key

Both are on the DataForSEO dashboard under **API Access**. The Login name is your
account email; the API key is the separate **API password** shown there, *not*
your website sign-in password — using the latter is the usual cause of a 401.
`login:key`, or the base64 token from their cURL example, can be pasted into the
key box and will be split correctly.

### Ahrefs — why an SEO tool is in a Reddit app

A large share of Reddit's reach is not on Reddit. People search Google, land on a
five-year-old thread and read it — which is why "best X reddit" is one of the
most-typed patterns in most categories. A Reddit strategy that only counts
subscribers is measuring the smaller half of the platform.

Ahrefs answers four things nothing else here can:

1. **A community's search footprint.** `site-explorer/metrics` in prefix mode
   against `reddit.com/r/<name>` returns that subreddit's organic traffic and
   ranking keyword count. A 40k-member community pulling 200k visits a month from
   Google is a bigger opportunity than a 400k-member one pulling none — and no
   other source in this app can see that.
2. **The evergreen threads** inside a community that are still earning search
   traffic — the assets a strategy can target, add to, or aim to be cited in.
3. **How much of the category SERP Reddit already holds**, with DR and traffic per
   result.
4. **Whether Reddit already links to the brand** — the `reddit.com` row in the
   brand's referring domains. Existing links mean existing conversation, and that
   is the cheapest thing a strategy can build on.

**Three fields, one of which authenticates.** Ahrefs API v3 takes a bearer token
and nothing else, so the **API key** (Account settings → API keys) is what makes
the calls. The **Login name** and **Password** sign in to the Ahrefs web app,
carry no API rights, and are stored against the workspace for reference — the app
says so in Settings rather than implying they do something they do not.

---

## Never running the same thing twice

Every agent output is stored against the brand with a fingerprint of its inputs:
the brief, the discovered communities (by name — a subreddit gaining forty
subscribers overnight must not invalidate five agents), the attached context, the
Project Brain and the selected model.

- **Run** serves the stored result when that fingerprint is unchanged — no model
  call, no tokens, no cost.
- **ReRun** always regenerates.
- Change any input, or the model, and the affected agents become runnable again.

---

## Quality passes

- **✓ Verify & clean output** — runs the Fact & Source Verifier on an independent
  model, then applies its edit ledger: unverifiable claims are removed and
  unsourced ones relabelled `Directional:`. The moderated version becomes what you
  see and export. Originals are preserved as earlier revisions, so it is reversible.
- **✨ Sharpen to the bar** — an independent judge scores each agent on an 11-point
  rubric and a bounded rewrite loop lifts the weak dimensions. Accuracy and
  real-data are gates the score can never buy past.

---

## Export

`.docx`, `.pptx`, `.xlsx` or `.pdf`, built from the brief, the verified community
table and every agent's output. Agents are numbered 1–5 in the document exactly as
the specification numbers them.

---

## Running it

The app is installed as a launchd service and stays live across logins:

```bash
cd ~/AIAgents/rplus
./service.sh status      # is it up?
./service.sh restart     # after editing the code
./service.sh logs        # tail the log
```

Or run it directly:

```bash
cd ~/AIAgents/rplus && node server.js
```

It also appears on the apps dashboard at http://localhost:4700, and the fleet
watchdog health-checks it every two minutes.

---

## Layout

```
server.js              REST API, job registry with the step log, chain gate, cache, export
db.js                  SQLite — briefs, runs (with measured cost + elapsed), outputs, context files
agents/
  pipeline.js          The agent registry: roles, declared workflows, token shapes, time estimates
  models.js            The five OpenRouter models, their prices, and per-agent cost/time
  modelinfo.js         Real context and output limits, read from OpenRouter's catalogue
  llm.js               OpenRouter + Anthropic clients, streaming, retry, usage capture, JSON repair
  framework.js         Shared runner: context assembly, budget fitting, the chain rule, the doctrine
  reddit.js            Authenticated Reddit API client
  ahrefs.js            Ahrefs API v3 — subreddit search footprints, SERPs, Reddit→brand links
  discover.js          Automatic community discovery for the brief
  data.js              Live data: Reddit, Apify, DataForSEO, Ahrefs, Windsor.ai
  crawlers.js          Per-agent crawl plans
  brand.js  algorithm.js  rules.js  strategy.js  execution.js  verify.js
  report.js            Runs → deliverable blocks; applies the verifier's edits
  context.js  extract.js  fsx.js  cancel.js  sharpen.js  skills.js
exporters/             docx · pptx · xlsx · pdf · zip
public/                index.html · app.js · styles.css
brain/                 Project Brain — brand knowledge every agent adheres to
```
