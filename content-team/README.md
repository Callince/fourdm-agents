# Content - Team

An agentic content network built on the finished architecture of **SEO - Team**, running the **Content grouping** of the [4DM Prompt Studio library](https://ai.fourdm.services/library?category=content) as a single chained pipeline instead of eight disconnected copy-paste prompts.

Zero external dependencies. Node 22.5+ (uses `node:sqlite`). Runs at **http://localhost:4830**.

```bash
node server.js
```

---

## What it is for

One brief, one attached SEO document, one finished piece of content that is ready to publish: at the contracted word count, factually sourced, aligned to the current ranking systems, scored against E-E-A-T, and written so that a reader cannot tell it was not typed by a person.

That last requirement is the hard one, and most of the design below exists to serve it.

## The process flow

Nineteen agents are defined. **Twelve run for any given brief** — the eleven shared agents plus the one writer the brief's content type selects. They run **strictly one at a time, top to bottom**, and each receives the complete output of every agent above it and is required to synthesise it into a comprehensive context *before* doing its own work.

| # | Agent | What it is for |
|---|-------|----------------|
| 1 | Form Creation | the brief, and the attached SEO documents |
| 2 | SEO Brief Decode | reads the attachment line by line and turns it into the binding specification; becomes the domain expert |
| 3 | Brand, Product & Voice Decode | what the brand is, what it sells, what it can legitimately claim, and precisely how it sounds |
| 4 | Algorithm & E-E-A-T Standard | how Google currently ranks content, converted into the rubric this piece is graded on |
| 5 | Deep Research Dossier | every fact the content will stand on, each one sourced — the anti-hallucination layer |
| 6 | SERP & Competitor Content Gap | reads the pages that currently rank and names where each is beatable |
| 7 | Keyword & Entity Map | terms, volumes, entities and the density plan, decided as numbers before a word is written |
| 8 | Content Architecture & CTA Plan | the skeleton, the per-section word budget, the link ledger, the CTA ladder |
| **9–16** | **The eight writers** | **one runs — see below** |
| 17 | Human Voice & Language Edit | the de-AI pass, plus grammar, dictionary and thesaurus |
| 18 | Fact, E-E-A-T & Algorithm Verification | a numbered fix list — it reports, it never rewrites |
| 19 | Final Content Pack | applies the fixes, lands the word count, ships |

## The eight writers — one workflow, one agent, one form

Each prompt in the library's Content group is its own agent, carrying **its own prompt and its own form** — the same fields that prompt's own library page renders, no more and no less.

| Agent | Library prompt | Its form asks for |
|---|---|---|
| Blog Writer | `content-blog` | narrative, primary keyword(s), word count (1200), number of outputs |
| Blog Rewriter | `content-blog-rewrite` | the blog to rewrite, target keyword(s), word count (1500), rewrites |
| Cluster Blogs | `content-cluster` | main narrative, primary + secondary keywords, words per blog (800), number of blogs (5) |
| Home & Website Page | `content-home` | page to write, work/rework, narrative, primary keywords, word count (1500) |
| Category Page | `content-category` | narrative, primary + secondary + long-tail keywords, word count (1500), pages |
| Product Page | `content-product` | as above |
| Landing / Hub Page | `content-landing` | as above |
| Informative Page | `content-informative` | as above |

They are **siblings, not a sequence**. All eight consume the same eight agents above and all produce the same product, `draft`, so everything downstream is written once. Picking a content type selects exactly one of them; the other seven are neither run nor shown.

Their shared body — the persona, the nine-point knowledge list, the sixteen content requirements — lives in `agents/writerCore.js`, because on the library those parts are word-for-word identical and eight hand-copied duplicates would drift apart on the first edit. What genuinely differs per workflow stays in that workflow's own module.

## How "100% human, no AI terms" is actually enforced

Not by asking. A model cannot hear its own accent — the tells *are* its defaults, so "do not sound like AI" is the instruction it is least able to follow, and self-editing returns the same prose with the paragraphs moved.

So `agents/humanity.js` is a **deterministic scanner**, running at zero token cost over the finished draft:

- a lexicon of machine tells, scored by severity — *delve, tapestry, testament to, in today's, seamless, robust, leverage,* the "not just X, it's Y" construction, and the rest
- rhythm analysis — sentence-length variance, paragraph uniformity, opener repetition
- structural tells — parallel headings, three-sentence paragraphs, rule-of-three lists

It returns **exact offending spans** — the word, the count, the sentence it sits in — and those become a numbered fix list for Agent 17. A model that cannot notice its own tell can reliably fix a tell someone else points at.

Then it **runs a second time on the edited text**. That is what makes it a control rather than a suggestion: an edit that swapped "delve into" for "dive into" is caught and reported, not congratulated. Anything still flagged as must-fix is handed to Agent 19 to remove before shipping.

## How the word count is actually enforced

A model asked for 2,000 words delivers 1,100 and stops, because nothing told it how the 2,000 were to be spent. So:

1. `framework.js` states a **contract** — the band, the counting rule, and the failure condition — in every agent's prompt.
2. **Agent 8** budgets every section individually, and the budgets must sum to the target.
3. Every writer is told, explicitly, that it is writing and not planning: no `…`, no "(continues in this style)", one output section per H2 so no single string becomes unmanageable.
4. **Agent 17** is told not to shorten, and the scanner reports it if it did.
5. **Agent 18** counts the delivered prose section by section against the budget. A shortfall is a BLOCKER.
6. **Agent 19** closes the shortfall with substance, in the sections Agent 18 named.

## Where the facts come from

Fabrication is separated from composition on purpose. A model asked to write 2,000 words *and* get every fact right will trade the second for the first, invisibly: the sentence needs a number, none is to hand, and a plausible one appears.

**Agent 5** therefore gathers and sources every fact *before* anyone is under pressure to make a paragraph land, and the writers are restricted to that dossier. **Agent 18** then traces every factual claim in the finished draft back to it; anything that traces to nothing is a BLOCKER regardless of how reasonable it reads.

Where a figure genuinely is not available, the answer is `[data needed — source]`. A labelled gap is professional; a confident invented figure is the single most damaging thing this network could produce.

## Models

Open-weight first, one per frontier lab, every one running at maximum reasoning effort with live web research. See the rationale in `agents/models.js` — including the five tests each model has to clear, and why the fifth (prose) is judged on length adherence, voice range, restraint and instruction literalism under length rather than on any public benchmark.

The default is **split by role**, which is the part that matters:

- **analysis agents** → the cheapest frontier model that can hold the chain (DeepSeek V4 Pro)
- **the writers, the voice edit and the final pack** → the roster's best writer (Kimi K3, open-weight)

Ten of the twelve agents in a run produce tables and findings, where the cheap models are genuinely equivalent. Two produce the thing the client reads. Saving forty cents there to ship copy that sounds generated is a false economy.

Every agent still has its own dropdown with the price beside each option.

## Connectors

**Apify is the master scraper** — the SERPs, the ranking pages, the brand's own site, the competitor content and the open-web research all come through it. Layered with **Ahrefs + DataForSEO**, cross-checked against **Semrush**, with **Search Console + GA4 via Windsor.ai** for the brand's own truth.

When first-party data is missing, `data.sourceHealth()` flips the run into substitution mode and `data.reconcile()` merges each shared quantity by an explicit rule, with the doctrine injected into every agent's prompt so a modelled estimate is never presented as a measurement.

Configured ≠ working: **Settings → Test all connections** probes every API for real.

## Everything inherited from SEO - Team

Unchanged, and worth knowing about:

- **Individual agent runs.** `agents/deps.js` derives the dependency graph from each agent's `consumes`/`produces` — never hand-maintained. Running one agent resolves its full prerequisite closure, serves what is current from cache, and runs only what is missing or stale.
- **Variant resolution.** The one extension: eight writers produce `draft`, so `draft` has no single static producer. Every function in `deps.js` takes a `{ contentType }` context and resolves the slot against the brief.
- **No-rerun caching.** Each agent is fingerprinted only against the brief fields it actually reads, *plus a hash of every dependency's output* — so an upstream change invalidates exactly what is downstream of it and nothing else.
- **Pinecone knowledge base.** Per-brand namespaces; exact reuse is an equality match on the fingerprint, semantic recall is separate and used only as labelled grounding. Archived runs can be restored with no model call.
- **Cognition layer.** Pre-deliberation and adversarial critique by a *different* model from the writer. High-stakes here means the research dossier, the writers, the verification and the final pack. Off by default; `cognition_mode` in Settings.
- **Exporters.** `.docx` / `.pptx` / `.xlsx` / `.pdf`, zero-dependency.

## Service

```bash
./service.sh install
```

Runs it as an always-on launchd service (`com.fourdm.content-team`) on port 4830, like Social Team and Performance Team. Registered in `~/Desktop/.claude/launch.json` as `content-team`.
