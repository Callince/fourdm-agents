# HireAI — Agentic Talent Acquisition

An agentic hiring network for recruitment firms, hiring agencies, talent acquisition
teams, CHROs and leadership teams. One mandate goes in; a researched, sourced,
validated, benchmarked and scored shortlist comes out — as .pptx, .docx, .xlsx,
.pdf or CSV.

Wired exactly like `seo-team` and `performance-team`: zero external dependencies,
Node's built-in SQLite, a settings page, per-agent open-source model selection
through OpenRouter, Apify as the crawler, a Project Brain, per-mandate context
files, a no-rerun cache, and a chain that cannot run with a hole in it.

A dashboard-first SaaS console: sidebar navigation, hero metrics, hand-built SVG
charts, a filterable shortlist with a candidate drawer, live weight sliders, the
JD as a document, the competitor bench as a table, and exports in four formats.
Light and dark.

- **Runs at** http://localhost:4860
- **Start it** `node server.js`, or double-click `Start HireAI.command`
- **Keep it always-on** `./service.sh install` (launchd; `./service.sh status|logs|restart|uninstall`)

---

## The chain

Seven agents. Agent 1 is the form. Agents 2–7 run strictly one at a time, top to
bottom — each reads the complete finished output of every agent above it,
synthesises it into one context, then does its own work.

| # | Agent | What it does |
|---|-------|--------------|
| 1 | **Mandate Creation** | Captures the hiring mandate and feeds every downstream prompt. |
| 2 | **Background Research** | The employer as the market sees it, the talent competitor set, category HR reality, employee-level data, compensation reality, and a quantified talent-availability model. |
| 3 | **The Super CHRO** | A master CHRO devises the hiring strategy: role re-specification, target personas, EVP and pitch, sourcing plan, pipeline maths, comp strategy, selection design, scorecard spec, diversity strategy, 90-day plan. |
| 4 | **The Talent Churner** | Churns the pool from real crawled LinkedIn profiles plus the wider digital ecosystem and any licensed portals, and returns a named, evidenced, ranked long-list mapped to the personas. |
| 5 | **The Social Validator** | A beyond-the-resume read from public professional signal: verifiable achievements, knowledge communities, publishing, engagement — and what it implies on the job. |
| 6 | **Competitor's Eye** | Profiles who holds this role at each talent competitor — education, designation, calibre, tenure — and estimates their salary structures, then benchmarks the shortlist against that bench. |
| 7 | **The Scorer** | The leadership panel: a weighted balanced scorecard per candidate over all prior evidence, with a total, a band, a rank and the explicit reasoning behind each. |

### The loop

The app is built around a recruiter's actual rhythm rather than a single search:

1. **Start a search** — the landing screen is your **client book**: every company
   you have worked a mandate for, with the roles, how many were sourced and
   shortlisted, and how many reports exist.
2. **Pick a client** and it **asks before it fills anything** — showing exactly
   what would carry over from their last mandate. **Autofill from this mandate**
   copies the lot into a *new* mandate (the old one is never overwritten);
   **Start fresh for this client** keeps only the company's own details — name,
   website, industry, size, stage — and leaves every role-specific field blank.
   Or start a **new client** from nothing.
3. **Run the chain**, pausing where the brief and the market disagree.
4. **Generate the report.** The mandate is closed out, a summary states what was
   stored, and the app **resets to the client book** for the next search.

Nothing is discarded by starting again. Every agent's full output, the sourced
pool, the shortlist with its scorecards and reasoning, the JD, the market
benchmark and every generated file stay in the database against that client, and
re-open unchanged. Closing a mandate out changes nothing except its label —
a completed mandate still opens, re-scores and re-exports.

### The console

| View | What it holds |
|------|---------------|
| **Start a search** | The client book — every company, their roles, and what was produced for them |
| **Dashboard** | Chain progress, hero metrics, top candidates, band mix, scorecard profile, score distribution, pipeline funnel, social-validation gauges, employer mix, compensation benchmark |
| **The Mandate** | The full brief, auto-discovery of company pages, talent-source tick-boxes, contact-lookup opt-in, methods, context files |
| **Agent Network** | The runner — per-agent model choice, Run / ReRun / Stop, live progress, full output inline |
| **Shortlist** | Three tabs — shortlisted, everything scraped, not put forward. Search, filter, click any row for the full drawer |
| **Brief vs Reality** | Every gap between your mandate and the market — from the agents and from the app's own checks — as accept / edit / reject cards that write back to the brief. Blocking and high findings interrupt the run instead of waiting here |
| **Balanced Scorecard** | Weight sliders with live re-ranking, and the 1/3/5 anchors The Scorer applied |
| **Job Description** | The Super CHRO's JD: responsibilities, skills, salary benchmark, SWOT, where-to-look, and the sourcing SOP |
| **Market & Competitors** | Category demand, JD alignment, salary band with your budget marked, and who holds this role at each competitor |
| **Reports** | .pptx / .docx / .xlsx / .pdf plus the shortlist CSV |

Charts follow a validated data-viz palette: one sequential hue for magnitude, an
ordinal ramp for bands, and categorical colour capped at the three slots that
clear the colour-blind separation floors — every mark carrying a direct label.

### Two lists, two pages

**All Talent Sourced** and **Shortlist** are separate pages in the sidebar,
because they answer different questions at different moments — "how deep is this
market?" and "who do I call?".

- **All Talent Sourced** — every profile the crawler retrieved, with the search
  pass that surfaced each one, filterable by put-forward / screened-out / search,
  and downloadable in full as CSV. It also charts where the pool came from and
  what share of it the agent put forward.
- **Shortlist** — only the people put forward, fully assessed: score, band,
  contact, bench fit, and the full drawer.

Keeping them separate makes the agent's judgement auditable. If the pool holds 90
people and the shortlist holds 12, the other 78 are right there with their
profile links — so disagreeing with an omission is a conversation about evidence
rather than an argument with a black box.

Both lists reach the deliverables: the xlsx carries an **All talent sourced**
sheet alongside the shortlist, and each has its own CSV.

If a mandate was sourced before the pool was kept, the page says so plainly
rather than presenting a reconstructed list as a complete one — those rows are
flagged `reconstructed` and the banner tells you to ReRun the Churner to get the
real pool.

### Brief vs Reality

Every agent checks the mandate against what it actually found in the market, and
records each gap as a **proposed change to a named mandate field** — not a
paragraph of commentary that dies where it was written.

**The app checks the critical ones itself.** Asking a model to raise gaps works
most of the time, and "most of the time" is not good enough for the findings that
decide whether a search can succeed. So `agents/detect.js` runs deterministic
checks over the structured numbers the agents produce:

| Check | Fires when | Severity |
|---|---|---|
| Compensation | Budget below the category median | ≥20% below → blocking · ≥10% → high · else medium |
| Pool depth | Fewer profiles found than the shortlist needs | below target → blocking · below 2× → high |
| Experience band | Under 35% of the found pool sits inside your band | under 12% → blocking |
| Locations | Under half the qualified pool is in your named cities | under 25% → high |
| Shortlist shortfall | Pool was deep enough but the brief cut it down | under half the target → high |

Money is parsed across notations — `45-60 LPA`, `₹58L`, `58,00,000`, `$120k`,
`1.2 Cr` — and proposals come back in the notation the market uses, rounded to a
step that reads naturally in it.

**The run stops to ask you.** When a `blocking` or `high` finding appears
mid-chain, the run **pauses between agents** and a decision prompt opens: the gap
drawn as a bar, the reason, the evidence, the quantified consequence, and the
proposed value in an editable box. Nothing continues until you decide, and
whatever you decide is applied before the next agent starts — so the rest of the
run works from the corrected brief rather than producing a careful answer to the
wrong question. `medium` and `low` findings never interrupt; they wait in the
Brief vs Reality view.

You can Accept, edit-then-accept, Keep my brief, Decide later, or Stop the run.
A paused run never waits on you forever — it times out after 30 minutes.

You accept, edit-and-accept, or reject each one. Accepting **writes the value
into the brief**, which changes the mandate's cache fingerprint, which means
every agent below it re-runs against the corrected version instead of serving a
stored answer built on the old assumption. The app tells you which agents that
affects.

Agents are also told what has already been settled: an accepted change is stated
as final so nobody re-litigates it, a rejected one is stated as the user's
decision to live with the constraint, and anything still open is flagged so the
agent works to the brief as written while noting what would change.

Findings that name no editable field are kept as advisory notes — visible, but
never auto-applied. An agent cannot rewrite arbitrary state.

### The editable balanced scorecard

The Super CHRO proposes the criteria and weights against category norms. You can
change any weight, and **the whole shortlist re-ranks instantly** — no model call,
no tokens, no waiting.

That works because of one deliberate split: **the model judges, the app
calculates.** The Scorer only ever emits a 1–5 per criterion with its evidence.
Every weighted value, total, band and rank is derived by the application from
those judgements and the live weights. So a weight change is arithmetic, and two
candidates with the same number can never land in different bands.

Competitor's Eye owns one criterion outright — its 1–5 fit against the competitor
bench folds into the same scorecard.

### Contact details

Email and phone are looked up **after** sourcing, by a six-pass cascade. Each
pass only sees the people the previous ones could not resolve, so the cheap
high-confidence sources get first refusal and the expensive ones are only paid
for on the remainder:

1. `harvestapi/linkedin-profile-scraper` in email-search mode — same actor that
   produced the profile, so it is the cheapest first look
2. `crustapi/linkedin-profile-scraper-email-finder` — resolves the company's mail
   domain and finds the person on it. Converts most of the remainder, because the
   usual failure in pass 1 is "no email published", not "no such person"
3. `bounceverify/linkedin-profile-email-finder` — real-time verification, bills
   only on a hit
4. `pequod-labs/linkedin-profile-verified-email` — the last LinkedIn-side attempt
5. `crustapi/email-finder-verifier` — name + company, no LinkedIn URL needed, for
   people sourced from elsewhere
6. `ryanclinton/person-enrichment-lookup` — People Data Labs, the only path that
   returns a **phone**, and it needs your own PDL key

It is billable, so it is off by default — turn it on per mandate.

**Pattern-derived emails** are a separate opt-in. Those are built from the
company's known address format and checked, rather than found published. They are
good leads, not guarantees, so they are labelled `pattern` everywhere they
appear. Leave the toggle off if you only want confirmed addresses.

No agent can write a contact detail. There is no field for one in any prompt and
the schema forbids it, because a plausible fabricated email is worse than an
empty one: a recruiter will actually send to it.

### Why the chain can't break

An agent refuses to start until every agent above it has a finished output for
this mandate. `Run all` halts at the first failure and marks everything below it
"waiting" rather than running on an incomplete context. Fix or ReRun that agent
and press Run all again — it resumes from there and serves everything already
done straight from the database.

---

## The candidate ledger

Four agents touch the same people. If each emitted its own list, nothing would
line up — names drift, spellings differ, and the final scorecard ends up ranking
people the sourcing agent never surfaced.

So every agent writes into **one ledger** (`candidates` table), matched on a
stable identity key: the profile URL when there is one, otherwise a normalised
name + company. The Churner creates rows, the Validator adds the beyond-resume
read, Competitor's Eye adds the market benchmark, the Scorer adds the scorecard
and the rank. The UI's Shortlist panel, the CSV and the exported report all read
that one object.

Late discoveries are still admitted — as new rows, never as silent duplicates of
an existing person.

---

## Talent sources

Apify is the crawler for everything. Every actor id is overridable in Settings
(`apify_actor_<key>`), so you can swap in your own.

| Source | Actor | Used by |
|--------|-------|---------|
| LinkedIn people search | `harvestapi/linkedin-profile-search` | Churner, Competitor's Eye |
| LinkedIn profile detail | `harvestapi/linkedin-profile-scraper` | Churner |
| LinkedIn posts | `harvestapi/linkedin-profile-posts` | Social Validator |
| LinkedIn comments | `harvestapi/linkedin-profile-comments` | Social Validator |
| Naukri / NaukriGulf | `memo23/naukri-scraper` | Background Research, Churner, Competitor's Eye |
| Open web | `apify/rag-web-browser` | all |
| Search results | `apify/google-search-scraper` | Background Research, Churner |
| Site crawl | `apify/website-content-crawler` | Background Research, Competitor's Eye |

The LinkedIn search is driven by real filters mapped from the mandate — job
titles, current companies (by LinkedIn company URL), locations, seniority level,
years of experience, function, company headcount, recent job-changers. The
Churner runs four complementary passes (ideal profile, competitor bench,
adjacent pool, recent job-changers) because one query never surfaces the whole
pool.

**Job portals are read for talent-market intelligence, not vacancies** — who
competes for this profile, at what experience band, for what money, on which
skills. Only portals you tick on the mandate are ever used; the agents are told
explicitly which ones you do *not* have so they never plan around a seat you
don't hold.

### No Apify token?

The agents still run — but with no crawler they cannot retrieve real profiles,
so they are instructed to **refuse to name candidates** and instead give you the
precise pool definition (target companies, titles, seniority, locations,
estimated pool size per segment) and the exact searches to run. A fabricated
candidate is the worst failure this system could produce, so it is designed to be
structurally impossible rather than discouraged.

---

## Models

Every agent runs at the deep-research bar — maximum reasoning effort plus live
web search on every call. One roster, closest match first, defaulting to index 0:

1. DeepSeek-R1 (671B MoE) — default
2. Kimi K2 (1T MoE)
3. Qwen3-235B-A22B
4. GLM-4.6 (355B MoE)
5. Llama 4 Maverick (400B MoE)

All five run through one OpenRouter key. The Anthropic equivalent (Claude Opus 5)
is offered last on every dropdown so that provider path stays usable. Prompts are
budgeted against each model's *real* context and output limits, read live from
the OpenRouter catalogue — the roster spans 64k to 1M context, so one fixed
prompt size would break half of it.

Set models per agent in Settings or from the dropdown on each runner row.

---

## Fairness, by construction

Every agent prompt carries a hard constraint block:

- Assess only job-relevant, publicly available professional evidence.
- Never infer, score or comment on age, gender, marital or family status,
  caste, religion, ethnicity, national origin, disability, health, sexual
  orientation or political affiliation — and never use a name, photo or school
  as a proxy for any of them.
- No private accounts, private groups, or anything not published professionally.
- Diversity goals are met by widening the pool and removing biased criteria,
  never by scoring an individual on a protected characteristic.
- Every claim about a named person must be traceable to a supplied source, and
  labelled VERIFIED / CORROBORATED / INFERRED with a confidence.

The Super CHRO is also required to flag any requirement in *your* mandate that is
discriminatory or a poor predictor of performance, and to propose the
job-relevant criterion that should replace it.

---

## Run time and work done

Every agent run is timed and its work is counted, so a run can be accounted for
afterwards and the next one can be estimated before it starts.

**While it runs**, each agent row shows elapsed time against an estimate —
`⏱ 1m 30s elapsed · ~4m 20s left` — and the chain header counts down the whole
sequence. Deep research with live crawling takes minutes; a bare spinner on a
nine-minute job reads as a hang, so the number is always on screen.

**Afterwards**, each row shows what the agent actually did:

> `⏱ 8m 38s · 61 profiles · 11 LinkedIn searches · 4 web searches · 14 pages crawled · 40 job postings · 7 tables · 88 rows · continued past the token ceiling`

A cached agent says so plainly — `⚡ served from the database · no tokens, no
crawl` — because "0s" would read as a suspiciously fast run rather than a
database hit.

**The dashboard's Work done panel** totals it for the mandate: total runtime,
profiles sourced, searches run, pages crawled, job postings read, tables and rows
produced, and a bar chart of time per agent with cached runs greyed.

### Where the estimate comes from

The median of **your own last 12 live runs** of that agent, not a number written
into the code — the same agent, on your hardware, with your model, is the only
honest predictor. A median rather than a mean, so one pathological run doesn't
skew the next estimate. Before there is any history a per-agent baseline is used
and labelled as such: *"typical for this agent — no history yet"*.

Phase timings are recorded too (market signal, crawling, assembling context, deep
research, continuation, retry), because "it took nine minutes" is not actionable
on its own — "seven of those nine were crawling" is.

## When the network drops

Losing wifi mid-run used to kill the agent and throw away everything it had
already paid for. Now a network failure is a **pause, not an error**:

1. The run stops where it is and shows **No Network Found. Connect to Wifi**,
   with the reassurance that it is paused rather than cancelled.
2. It waits **up to 180 seconds**, polling every 5s for the connection.
3. The moment it returns, the call is retried and the run **carries on exactly
   where it was** — the outage never counts against the retry budget.
4. Only if it is still gone after three minutes does the agent stop, and every
   agent that finished before it is already saved. Reconnect, press Run, and the
   chain resumes from that point.

The distinction that makes this safe is classifying the error properly. `ENOTFOUND`,
`ECONNREFUSED`, `EAI_AGAIN`, `ENETUNREACH` and friends are outages. An HTTP 429,
a 402 for credits or a 500 from the provider are **not** — those fail fast on
their own retry path, because waiting three minutes for a billing error helps
nobody. Connectivity itself is probed two ways (a raw TCP connect to a resolver
IP, which needs no DNS, and a DNS lookup) since those fail independently.

Pressing Stop cancels the wait immediately — nobody should sit through three
minutes of polling to abandon a run.

## Speed and cost

- **Nothing re-runs by default.** Every agent output is fingerprinted against the
  mandate inputs + attached context + Project Brain + the selected model. An
  identical fingerprint serves the stored result instantly — no model call, no
  tokens, no crawl spend. `ReRun` forces a fresh call; the `Force re-run` toggle
  applies it to the whole chain.
- **Crawls are memoized** per (mandate, updated_at, agent) and hard-capped by a
  per-agent budget, so a run never re-crawls and can never run away.
- **The crawl runs in parallel.** Site crawls, competitor sites, job-portal
  queries, open-web research and the SERP are independent of each other, so they
  run as concurrent pools (capped, because Apify rate-limits) rather than a
  queue. Crawling is the largest share of an agent's wall clock, and this is
  where most of it was going.
- **Connections are pooled and kept alive** to OpenRouter, Anthropic and Apify. A
  single run makes dozens of calls to the same few hosts; a fresh TLS handshake
  on each one is pure latency.
- **Every generation is streamed**, so a long answer keeps bytes flowing and can
  never die on an idle timeout — and whatever arrived is kept.
- **Truncated output is continued, not restarted.** These agents emit very large
  candidate tables; regenerating from zero just truncates in the same place.
- **Stop is real.** It aborts the model call and every crawl in flight.

---

## Data on disk

```
hireai/
  server.js            REST API + static SPA
  db.js                SQLite schema (mandates, runs, candidates, outputs, context_files)
  agents/
    pipeline.js        the 7-agent registry
    framework.js       shared runner: context assembly, fairness + hiring standards, chain rule
    ledger.js          the candidate ledger
    talent.js          LinkedIn / portal / open-web sourcing
    crawlers.js        per-agent crawl plans and budgets
    llm.js             OpenRouter + Anthropic, streaming, retry, continuation
    models.js          the 5-model roster
    modelinfo.js       real per-model context limits
    discover.js        auto-discovery of company + competitor pages
    report.js          deliverable assembly
    <agent>.js         one file per agent
  exporters/           pptx | docx | xlsx | pdf
  brain/Project Brain/ global knowledge every agent reads
  data/                hireai.sqlite, context files, generated outputs
  public/              the SPA
```

## Self-test

`node audit.js` exercises every agent end to end except the model call: the
registry, prompt assembly for all six agents, that each payload schema matches
the sink that consumes it, that the assembled prompt fits every model in the
roster, the scorecard arithmetic, field resolution, every detector, network error
classification, and all four exporters. 55 checks; it exits non-zero on failure.

## Note on iCloud

This folder lives on the Desktop, which iCloud evicts from. An evicted file is
0 blocks on disk; Node then fails on it with `EAGAIN` ("Unknown system error -11")
when it requires a module or writes an export, and static requests hang forever.

`./service.sh` now materialises every source and data file before each start, so
the service heals itself. If you hit it outside the service, run:

```bash
./service.sh materialise
```

The permanent fix is to right-click the `hireai` folder in Finder and choose
**Keep Downloaded**.
