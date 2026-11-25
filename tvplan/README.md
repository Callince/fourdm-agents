# TV Planner — India TV + Digital Media Planning Platform

Built from *India-TV-Digital-Planning-Platform-Architecture-v2.docx* (30 August 2026).

**Stage 1 of 6 is built and running.** `http://localhost:4870`

---

## The stage plan

The document's own phasing, resequenced into stages that each ship something usable
on their own. Nothing waits for BARC.

| Stage | What it is | Ships | Blocking dependency |
|---|---|---|---|
| **1 · Channel universe, taxonomy, geography** ✅ | The 918-channel permitted register, TRAI's pay/FTA/bouquet layer, Doordarshan, Free Dish carriage, the four-way taxonomy crosswalk, language normalisation, the 36-row state map with coverage classes and the anti-apportionment guard. D-1 collection starts here. | The most accurate machine-readable map of the Indian TV channel universe that free official data supports. Saleable on its own. | None. All sources are free and public. |
| **2 · Programming, FPC and descriptors** | Seven-day rolling capture hardened across platforms, title normalisation, the thirteen-week Fixed Point Chart engine with per-slot stability scores, change detection, the special-events calendar, descriptor sourcing, labelled target-group inference. | A Fixed Point Chart *better* than a broadcaster-supplied one, because it reports how fixed a slot actually was. | Nothing — Stage 1 already accumulates the input. |
| **3 · Digital collection and the in-house models** | YouTube/Meta/X/PR collection, the show-to-digital curation graph, the reach build-up curve, organic-versus-paid separation, artificial amplification detection, the Indic NLP pipeline and aspect-based sentiment. | Near-real-time reach, engagement, paid/organic split and amplification flags, with aspect-level sentiment. | Meta PPCA and Google Trends alpha applications (months of lead time — start in Stage 1). The labelled Indic corpus. A Google licence for cross-content-owner aggregation. |
| **4 · Currency vault, frozen baseline and optimiser** | Per-tenant vault with its own keys, YUMI/RLD/SpotTrek intake, the frozen four-week baseline with variance flags, the seasonal index, the fair usage policy engine, the deterministic optimiser, the resumption runbook. | A planner that works on a tenant's own BARC licence, works during the blackout, and handles resumption without silently changing a delivered plan. | **Written confirmation from BARC on bring-your-own-licence.** Start now. |
| **5 · Agents and the plan builder** | Nine agent roles under Temporal, model routing with a licence gate in CI, six-layer validators, scoring agents with a calibrated gold set, the plan builder and four export formats. | The automatic plan builder. | Stages 2, 3 and 4. |
| **6 · Multi-tenant GA** | Tenant onboarding, roles, the signed audit log, per-tenant inference routing for data residency, billing. | A multi-tenant commercial product. | Stage 5. |

Two items on the critical path are **not engineering work** and should start immediately:
the BARC written confirmation, and hiring the curation lead.

---

## What Stage 1 does

```
./service.sh install     # run as a launchd service on port 4870
node server.js           # or run it directly
node audit.js            # 68 self-checks, no network required
```

Then press **Run ingest** in the console, or:

```bash
node -e "require('./pipeline.js').run({log:console.log})"
```

### Verified against live sources, 30 August 2026

| Source | Result | As on |
|---|---|---|
| MIB Broadcast Seva register | 918 permitted, 471 cancelled, 1,736 MSOs, 66 DSNG | live |
| TRAI MRP | 342 pay channels with genre, language, MRP, SD/HD | 30.06.2026 |
| TRAI FTA | 569 free-to-air channels | 30.06.2026 |
| TRAI Bouquet | 203 bouquets, 2,848 memberships (96% resolved) | 23.07.2026 |
| Prasar Bharati | 35 Doordarshan satellite channels | 22.05.2026 |
| DD Free Dish | 158 LCN slots, 72 resolved | 11.10.2024 — **688 days stale** |
| JioTV D-1 | 39,682 airings across 1,190 channels in 11s | yesterday |

The whole ingest runs in **14 seconds** at ~110 MB RSS.

---

## Design decisions worth knowing

**Provenance is a foreign key, not a comment.** Every ingested row names the snapshot
it came from; every snapshot records the source's own stated as-on date, its SHA-256
and its byte count. An auditor's job is to reproduce a number, and a cell that cannot
say where it came from cannot be reproduced.

**No screen shows a number without its as-of date.** This sounds like a UI detail. It
is the single feature that keeps the platform credible with an auditor.

**The guards are visible.** "The policy engine blocks derived figures from external
artefacts" is a claim, and a claim you cannot watch fire is a claim you do not have.
The **Guardrails** page runs all five against live data on every load: anti-apportionment,
geography whitelist, scope/no-derivation, provenance, and the metric registry.

**A channel is "permitted" only when the register says so.** A channel named by a TRAI
list that cannot be matched to a register row is held as `unverified`, never promoted.
Inflating the permitted universe with unmatched names is the exact failure this stage
exists to prevent — 111 channels currently sit there and they are curation work.

**Titles and times only, from platform endpoints.** Programme titles and times are bare
facts. Synopses, episode descriptions, cast lists and artwork are original expression,
so the D-1 collector drops those fields at parse time and never writes them. Descriptors
come from broadcaster-supplied or licensed metadata on a separate path.

**A gap is recorded, not inferred.** Every capture writes a `capture_log` row per platform
whether it succeeded or not, so a missing day appears with a reason rather than as an
absence of rows that reads like a quiet night.

**Carriage is versioned by fiscal year, never a boolean.** The FY27 cycle alone saw 14
channels added, 29 removed and 7 LCN moves effective 1 April 2026.

---

## Corrections to the architecture document, found by building it

1. **The four hidden Broadcast Seva columns carry no data.** The satellite table's header
   HTML-comments out address, date of permission, validity and annual fee. As at 30 August
   2026 the live rows do not carry them either — every row has exactly the ten visible
   columns. Nothing should be built on those four fields until MIB confirms them.
2. **`ddfreedish.gov.in` does not resolve** (NXDOMAIN). The working path is Prasar
   Bharati's own Free Dish page at `prasarbharati.gov.in/free-dish/`.
3. **The published Free Dish lineup is 688 days old** — dated 11.10.2024, not merely
   "stale". It carries a real text layer and parses; the *auction notices* are the
   scanned documents needing OCR.
4. **The register's text is double-encoded UTF-8.** An en dash arrives as three mangled
   characters. Repaired at parse time.
5. **The TRAI XLSX files need cell-reference-aware parsing.** The broadcaster column is
   blank on continuation rows; a positional parser reads those rows shifted one column
   left and silently mislabels every channel on them.
6. **The Doordarshan page's footnote names channels too** — an HD availability list, the
   spelling variant "DD Odiya", and "DD Podhigai" (renamed to DD Tamil w.e.f. 19.01.2024).
   A naive parse reads 37 channels where the page states 35.
7. **The Broadcast Seva page is ~310 MB of base64 asset blob** between two small islands
   of real tables. Streaming is mandatory; a DOM parse is not viable.

---

## Layout

```
server.js          zero-dep HTTP server + read models
pipeline.js        the ingest, in dependency order
reconcile.js       the verification gate — 8 checks, each explained or open
audit.js           68 self-checks, no network
db.js              schema. Commons plane only; no currency table lives here
lib/
  net.js           fetch with an offline pause that distinguishes a dead host
                   from a dead connection
  zipx.js          minimal ZIP reader over zlib
  xlsx.js          XLSX reader honouring cell references
  htmltable.js     streaming table extractor for the 312 MB register
  pdftext.js       PDF text layer via ToUnicode CMap
domain/
  geography.js     36 states, coverage classes, the anti-apportionment guard
  taxonomy.js      four-way crosswalk + BARC's classification rules replicated
  language.js      ISO 639 normalisation over 177 free-text strings
  carriage.js      the composite proxy
  resolve.js       entity resolution
ingest/            broadcastseva · trai · prasar · freedish
epg/d1.js          D-1 capture and coverage
query/engine.js    provenance stamping, the metric registry, the scope gate
public/            the console
```

## Open items carried from the document

- Written confirmation from BARC on the bring-your-own-licence model — blocks Stage 4.
- Whether Google will license cross-content-owner YouTube aggregation — shapes Stage 3.
- Each tenant's actual reportable market list from their own YUMI installation, since the
  Haryana–HP–J&K group appears in BARC's panel design but not its published market list,
  and Ladakh's treatment is undetermined.
- Whether TRAI's DPO performance report annexures capture channel-level carriage.
- Whether Kantar or Fifty5Blue holds the India TGI licence after the February 2026 carve-out.
- Retest Tata Play and Airtel Xstream from Indian egress. Both are unreachable from here.

---

## Programme layer (built 13 September 2026)

A slice through Stages 2–5, built on request: a complete programme chart for every
channel, and an agent that assesses any programme.

### Programme charts

JioTV's guide serves **seven days back and seven days forward** — not the "1 to 2 days"
the architecture document assumed — so one capture gives a full fifteen-day chart.

- **593,396 airings across 1,193 channels × 15 days** in 2 min 39 s, zero failed requests.
- 32,275 real programmes. 464 placeholder titles (a film listed only as "Movie", a news
  hour listed as "News") and 104 filler slots are kept out of assessment.
- Every figure is computed in code from the chart: **primary slot** (where fresh episodes
  premiere, not where re-runs pile up), **fresh-episode share** versus library re-runs,
  prime-time share, weekly airtime, episode range.
- Observed rows (already aired) and announced rows (future, may change) are never mixed;
  announced days are replaced on every capture.
- Titles, times, genre, category, episode number and language only. Synopses, cast lists
  and artwork are present in the payload and deliberately never read.
- **Daily capture now runs inside the server** — shortly after start, then every six
  hours — and backfills any missed day still inside the seven-day window.

### The assessment agent

One structured Claude call per programme (`claude-opus-5`, adaptive thinking, server-side
refusal fallback), over an evidence pack built by code. It answers: content, audience
type, audience scale, TV ratings, digital performance, and brand/category fit.

| Evidence | Source | Needs |
|---|---|---|
| Schedule facts | the chart | nothing |
| Channel facts | MIB register, TRAI, Free Dish, carriage | nothing |
| What the show is | Wikipedia, relevance-checked against title and channel | nothing |
| Press and web | Google search via Apify | Apify token |
| Digital | YouTube Data API, else YouTube via Apify — per content owner, never summed | YouTube key or Apify token |
| TV ratings | your own YUMI export, uploaded under **TV ratings** | the upload |

Validators run on every result and send it to review if any fails:
- **every number must already exist in the evidence** — the model quotes, never computes;
- every citation must point at a real evidence item;
- no ratings without uploaded currency, no digital reading without digital evidence;
- the target group can only be one of BARC's fair-usage cuts (schema-enforced);
- surrogate alcohol/tobacco and real-money gaming cannot be recommended.

Results are cached by evidence fingerprint, so re-assessing unchanged evidence is free.
Batches are capped at 25 programmes with a cost estimate shown before they run.

### Keys

TV Planner reads **Settings → shared store (`~/.config/fourdm/connectors.json`) → env**.
It does not copy keys from the other apps. With no keys, charts, facts, Wikipedia
grounding and the ratings upload all work; assessments need an Anthropic key.

### Found and fixed while building this

1. **Ownership transfer.** Between 30 Aug and 13 Sep the register moved every Times Network
   channel from Bennett Coleman to Times Horizon Private Limited (new CIN). The old rows
   stayed "permitted", double-counting 14 channels. The ingest now marks them
   `transferred` and moves carriage, bouquet and programme links to the new owner.
2. **TRAI mislabelled a file.** `Bouquet_02092026.xlsx` contains the MRP list as on
   31.08.2026. Files are now classified by content; the newer MRP and FTA lists are in use.
3. **A new Free Dish lineup** (as on 05-06-2026) exists — 100 days old, not 688. It uses two
   subset fonts with clashing glyph codes, so the PDF reader now decodes per page and per
   font. 157 slots, 109 resolved, versioned FY27 alongside FY25.
4. **Bouquets were versioned by fetch date**, so a re-read doubled every membership and the
   carriage score with it. Now versioned by the file's own date.
5. Zero-row parses of bouquets and Free Dish were being recorded as `ok`. They now fail loudly.

`node audit.js` → **91 checks**.
