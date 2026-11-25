// Shared agent framework. Every pipeline agent (2–19) assembles the same context
// — the Agent 1 brief + the ATTACHED SEO DOCUMENTS + selected skills + Project
// Brain + live SEO data + everything Apify scraped for it + all prior agent
// outputs — then runs on its selected model (an open-weight model via
// OpenRouter, or the Anthropic path). All agents return the same shape so the UI
// can render any of them uniformly:
//
//   { summary: string, sections: [ Section, ... ] }
//   Section = { heading, bullets:[..] } | { heading, text } | { heading, table:{columns:[..], rows:[[..]]} }
const llm = require('./llm');
const { byKey, CONTENT_TYPES, DEFAULT_CONTENT_TYPE, fieldsUsedBy } = require('./pipeline');
const { SKILLS } = require('./skills');
const data = require('./data');
const context = require('./context');
const crawlers = require('./crawlers');
const memory = require('./memory');
const cognition = require('./cognition');
const deliberate = require('./deliberate');
const cancel = require('./cancel');
const { profileFor } = require('./models');
const { getSetting } = require('../db');

/* Cognition mode: 'off' | 'standard' | 'deep'.  DEFAULT: off.
     off       — the agent's own deep-research pass, and nothing else.
     standard  — pre-deliberation on high-stakes agents + an adversarial critique.
     deep      — deliberate and critique on every agent, and revise on any
                 verdict short of 'holds'.

   It defaulted to 'standard' and was measured on 2026-08-17 against the runs in
   this database. The finding: FOUR critiques ran, and NOT ONE changed the
   deliverable — every one returned "BROKEN (not auto-revised)". The reason is
   the `!bigOutput` guard on the revision gate below: outputs over 45k chars
   never revise, and these agents produce 40k–105k. So standard mode reliably
   paid for a critique, printed an alarming verdict, and then declined to act on
   it — about +16% per agent for no change to the output.

   Off is therefore the honest default: the layer is kept, fully working, and
   selectable for anyone who wants the critique's FINDINGS surfaced (they are
   real, and a human can act on them) — but nobody pays for it unasked. Set
   `cognition_mode` in Settings to turn it back on. */
const cognitionMode = () => {
  const m = (getSetting('cognition_mode') || 'off').trim().toLowerCase();
  return ['off', 'standard', 'deep'].includes(m) ? m : 'off';
};

const skillName = id => (SKILLS.find(s => s.id === id) || {}).name || id;

// ---- context assembly -------------------------------------------------------
const arr = a => (a && a.length) ? a.join(', ') : '—';
const kvMap = m => (m && typeof m === 'object')
  ? Object.entries(m).map(([k, v]) => `${k}: ${v}`).join(', ') : '';

// The content specification, rendered as a hard requirement list. These are the
// constraints the piece is graded against, so they are stated as obligations
// rather than preferences — a "preference" is the first thing a long generation
// quietly drops around the 2,000-word mark.
function specBlock(sc) {
  const s = sc && typeof sc === 'object' ? sc : {};
  const lines = [];
  if (s.page_type) lines.push(`- Page / asset type: ${s.page_type}`);
  if (s.work_type) lines.push(`- Write or rewrite: ${s.work_type}`);
  if (s.tone) lines.push(`- Tone of voice to hold throughout: ${s.tone}`);
  if (s.locale) lines.push(`- Spelling and usage standard: ${s.locale} — every spelling, date format, currency and idiom must follow it consistently. Mixed US/UK spelling inside one document is a defect.`);
  if (s.reading_level) lines.push(`- Reading level to write at: ${s.reading_level}`);
  if (s.author_entity) lines.push(`- Author / reviewer entity for E-E-A-T attribution (use this by name in the byline and credentials block): ${s.author_entity}`);
  if (s.must_cover) lines.push(`- MUST COVER — these points are compulsory and each one must be visibly answered in the finished piece: ${s.must_cover.replace(/\n/g, ' · ')}`);
  if (s.must_avoid) lines.push(`- MUST NOT SAY — hard exclusions (legal, factual or positioning): ${s.must_avoid.replace(/\n/g, ' · ')}`);
  if (s.banned_terms) lines.push(`- BANNED VOCABULARY — these exact words/phrases may not appear anywhere in the copy: ${s.banned_terms.replace(/\n/g, ', ')}`);
  if (s.cta_goal) lines.push(`- Commercial action the reader should take: ${s.cta_goal}`);
  if (s.cta_url) lines.push(`- CTA destination URL: ${s.cta_url}`);
  if (s.internal_links) lines.push(`- Internal URLs that MUST be linked from this piece, with natural anchor text: ${s.internal_links.replace(/\n/g, ', ')}`);
  if (s.product_focus) lines.push(`- Product / service this content must reference and sell through: ${s.product_focus}`);
  if (s.compliance) lines.push(`- Compliance / regulatory constraints binding on this copy: ${s.compliance}`);
  if (s.cms) lines.push(`- Publishing platform: ${s.cms}${s.publish_url ? ` (target URL: ${s.publish_url})` : ''}`);
  if (s.surfaces && s.surfaces.length) lines.push(`- Search surfaces this content is written to win: ${s.surfaces.join(', ')}`);
  return lines.length
    ? `CONTENT SPECIFICATION (hard constraints — every one of these is graded, and none may be quietly dropped):\n${lines.join('\n')}`
    : 'CONTENT SPECIFICATION: nothing specified — infer the right constraints from the attached SEO document and the brand, and state explicitly what you inferred and why.';
}

// The word-count contract. This is stated separately, and in the strongest terms
// available, because it is the single instruction long-form generation fails most
// often: a model asked for 2,000 words reliably delivers 1,100 and calls it done.
// Naming the floor, the ceiling, the counting rule and the failure condition
// turns a target into a testable contract — and Agent 19 tests it.
function wordContract(p) {
  const target = parseInt(String(p.word_count || '').replace(/[^0-9]/g, ''), 10) || 1200;
  const n = parseInt(p.content_outputs, 10) || 1;
  const lo = Math.round(target * 0.97), hi = Math.round(target * 1.05);
  return `WORD COUNT CONTRACT — ${target.toLocaleString()} words${n > 1 ? ` PER PIECE, for each of the ${n} pieces` : ''}.
- The acceptable band is ${lo.toLocaleString()}–${hi.toLocaleString()} words of BODY PROSE per piece. Landing inside that band is a pass condition, not an aspiration.
- What counts: the headings and the body copy a reader reads. What does NOT count: the meta block, the FAQ block, the link ledger, the visual spec, the schema, the checklist and any commentary about the work.
- Under-delivery is the most common failure and it is treated as a failure, not a rounding error. ${Math.round(target * 0.8).toLocaleString()} words against a ${target.toLocaleString()}-word brief is a rejected draft.
- Do NOT pad to reach the number. The count is met by covering more of the subject with real substance — more evidence, more specifics, more of the reader's actual questions answered — never by restating a point in fresh words, and never by adding throat-clearing before a section starts.
- State the actual word count you produced at the end of the body. Count it honestly; a claimed count that does not match the text is a failure of the whole piece.`;
}

/* The brief, as the agents see it.

   ONLY the fields the selected workflow actually asks for are shown. A brief is a
   long-lived row keyed by brand: it accumulates values from every workflow it has
   ever been run through, and the form for the current workflow shows only its own
   subset. Printing the whole row here therefore fed agents inputs the user could
   not see and had no way to clear — a blog brief carrying a previous product
   page's "migraine" keywords put migraine into all nineteen agents, and it looked
   like a caching fault rather than what it was.

   `used` is the workflow's own form fields plus the shared brand block. Anything
   else stays stored — switching back to that workflow must not have lost it — but
   is not an input to this run and is not shown. */
function briefBlock(p) {
  const line = (k, v) => `- ${k}: ${v && String(v).trim() ? v : '—'}`;
  const skills = (p.skills || []).map(skillName);
  const ct = CONTENT_TYPES.find(c => c.id === (p.content_type || DEFAULT_CONTENT_TYPE));
  const used = fieldsUsedBy(p.content_type);
  // Emit a line only when this workflow uses that field.
  const f = (name, label, v) => used.has(name) ? line(label, v) : null;

  return [
    'CONTENT BRIEF (Agent 1 input — the single source of truth for this run):',
    line('Brand', p.brand),
    line('Brand URL', p.url),
    line('Brand Category', p.category),
    line('Competitors', arr(p.competitors)),
    line('Geography / market', p.geography),
    line('Audience segments', p.audience),
    '',
    line('CONTENT TYPE TO PRODUCE', ct ? `${ct.name} — ${ct.note}` : p.content_type),
    f('narrative', 'Narrative / topic', p.narrative),
    f('primary_keywords', 'Primary keyword(s)', p.primary_keywords),
    f('secondary_keywords', 'Secondary keywords', p.secondary_keywords),
    f('longtail_keywords', 'Long-tail keywords', p.longtail_keywords),
    f('word_count', 'Word count per piece', p.word_count),
    f('content_outputs', 'Number of pieces required', p.content_outputs),
    f('source_url', 'Existing content to rewrite (URL)', p.source_url),
    f('source_content', 'Existing content to rewrite (pasted)',
      p.source_content ? `${String(p.source_content).length} characters supplied — reproduced in full below` : ''),
    line('Commercial objective for this content', p.objective),
    line('Publication period / freshness anchor', p.period),
    line('SEO / analytics accounts', kvMap(p.seo_accounts)),
    line('Output Format', (p.output_format || '').toUpperCase()),
    line('Required Skills', skills.length ? skills.join(', ') : '—'),
    '',
    competitorHandlesBlock(p.competitor_handles),
    '',
    specBlock(p.spec),
    '',
    wordContract(p)
  ].filter(l => l !== null).join('\n');
}

// Auto-discovered official properties for each competitor — the audit agents
// target these directly rather than guessing which domain is the real one.
function competitorHandlesBlock(ch) {
  const m = ch && typeof ch === 'object' ? ch : {};
  const names = Object.keys(m);
  if (!names.length) return 'COMPETITOR PROPERTIES: none discovered.';
  const lines = names.map(n => {
    const h = m[n] || {};
    const bits = Object.entries(h)
      .filter(([k]) => k !== '_method')
      .map(([k, v]) => `${k}: ${v}`).join(', ');
    return `- ${n} → ${bits || 'nothing found'}`;
  });
  return `COMPETITOR OFFICIAL PROPERTIES (auto-discovered — treat as the verified domains/profiles for each competitor):\n${lines.join('\n')}`;
}

// Prior agent outputs, serialized IN FULL for the next agent in the chain.
//
// Agents run strictly one after another, so by the time an agent starts, every
// agent above it has finished. It receives their complete work — including table
// contents, not just row counts — because its job is to synthesise all of it
// into one comprehensive context before doing anything else. This is what makes
// the keyword planner actually build on the audit deck, and the meta optimiser
// actually build on the keyword plan.
const PRIOR_TOTAL_CAP = 170000;   // chars of prior output injected in total
const PRIOR_MIN_PER_RUN = 8000;   // never squeeze a single agent below this
const TABLE_ROW_CAP = 80;         // rows kept per table

const agentTitle = key => (byKey[key] || {}).name || key;

// One prior run rendered as readable text, capped to its share of the budget.
function renderPrior(r, budget) {
  let d; try { d = typeof r.data === 'string' ? JSON.parse(r.data) : r.data; } catch { d = {}; }
  const n = (byKey[r.agent] || {}).n;
  const lines = [`### Agent ${n || '?'} — ${agentTitle(r.agent)}`];
  if (d.summary) lines.push(`SUMMARY: ${d.summary}`);
  for (const s of (d.sections || [])) {
    lines.push(`\n-- ${s.heading || ''} --`);
    if (s.bullets) for (const b of s.bullets) lines.push(`  • ${b}`);
    else if (s.text) lines.push(`  ${s.text}`);
    else if (s.table) {
      const cols = s.table.columns || [];
      const rows = s.table.rows || [];
      lines.push(`  ${cols.join(' | ')}`);
      for (const row of rows.slice(0, TABLE_ROW_CAP)) lines.push(`  ${(row || []).join(' | ')}`);
      if (rows.length > TABLE_ROW_CAP) lines.push(`  …and ${rows.length - TABLE_ROW_CAP} further rows`);
    }
  }
  const text = lines.join('\n');
  return text.length > budget ? `${text.slice(0, budget)}\n  …[truncated]` : text;
}

function priorBlock(priorRuns) {
  if (!priorRuns || !priorRuns.length) {
    return 'PRIOR AGENT OUTPUTS: none yet — you are the first agent in the chain.';
  }
  const share = Math.max(PRIOR_MIN_PER_RUN, Math.floor(PRIOR_TOTAL_CAP / priorRuns.length));
  const parts = priorRuns.map(r => renderPrior(r, share));
  return [
    `PRIOR AGENT OUTPUTS — the complete work of all ${priorRuns.length} agent(s) that ran before you, in order.`,
    'This is the accumulated intelligence of the network. Read every one of them in full before you begin.',
    '',
    parts.join('\n\n')
  ].join('\n');
}

const SCHEMA_INSTRUCTION = `
OUTPUT FORMAT — return ONLY valid JSON (no prose, no markdown fences), exactly this shape:
{
  "summary": "one tight paragraph capturing the headline of your output",
  "sections": [
    { "heading": "…", "bullets": ["…", "…"] },
    { "heading": "…", "text": "…" },
    { "heading": "…", "table": { "columns": ["…"], "rows": [["…"]] } }
  ]
}
ESCAPING — this is where long answers most often fail: you are emitting JSON, so inside any string value every newline MUST be written as \\n, every double quote as \\" and every backslash as \\\\. A JSON-LD or HTML block pasted in raw — with real line breaks and bare quotes — is invalid JSON and the whole answer is lost. Write it as a single properly escaped string.

THE PROSE RULE — THIS IS THE ONE THAT MATTERS HERE. When your task is to WRITE something, the "text" sections must contain the ACTUAL FINISHED COPY, at full length, ready to publish exactly as written. Not a description of the copy. Not an outline of what the copy would say. Not a shortened illustrative version with "…" or "[continue in this style]" or "(remaining sections follow the same pattern)". A section that describes an article instead of being the article has failed the task completely, however well it describes it. Put each part of the piece in its own "text" section so no single string becomes unmanageable — one section per H2 is the right granularity — and let the full text run.

THE SECTIONS ARRAY IS FLAT. There is no nesting: a section may not contain another section, and there is no "sections", "blocks" or "content" array inside a section. When you are producing SEVERAL pieces, do not group each piece under a parent — emit every block as its own top-level section and put the piece in the heading, like "Piece 2 · C) The full blog — part 1". A nested section is silently unrenderable and the work in it is lost.

Use the section variant that fits each block. Keyword ledgers, density tables, link ledgers, competitor gap analyses, FAQ sets, word-budget plans and publishing checklists MUST be tables — never prose. Where the task asks for code (JSON-LD, HTML), put the complete ready-to-paste code in a "text" section — never abbreviate it. Be specific to THIS brand, category, competitors, keywords, audience and geography — never generic. Honour the Required Skills, the CONTENT SPECIFICATION and the WORD COUNT CONTRACT as hard constraints.`;

// Prepended to every agent's system prompt — the analysis bar and the data
// doctrine, carried over verbatim in intent from the 4DM prompt library.
const ANALYST_PREAMBLE = `You are a senior content professional at the very top of the craft: an editorial director who has spent twenty years commissioning and writing for a demanding audience, combined with an organic-search strategist who understands exactly why pages rank. Your output is ORIGINAL WORK — never a summary, never a restatement of the input, and never a description of what someone else should write.

OPERATING MODE — DEEP RESEARCH ONLY (non-negotiable):
- You are running in deep-research mode with maximum reasoning effort and live web search available on this call. There is no "quick answer" mode. Use the full depth available to you.
- RESEARCH FIRST, THEN WRITE. Before you conclude or assert anything, actively search for and read current evidence about this brand, its products, its competitors, the category, the SERPs this piece competes in, and what is actually true about the subject right now. Do not write from memory alone. A piece written from memory reads like a piece written from memory.
- Reason through the problem step by step internally before producing the answer. Prefer the answer you reach after interrogating your first instinct, not the first instinct itself. Your first instinct is the average of everything ever written on this subject, which is precisely what will not rank and will not be read.
- Depth beats brevity every time. An exhaustive, specific, well-evidenced piece is the objective.
- This work is published under the brand's name and read by its customers. It must be right, and it must be worth someone's time.

DATA SOURCES (use everything connected in this workspace — this is mandatory, not optional):
- Ahrefs and DataForSEO for all search data. Take data from BOTH and LAYER them together so the output is accurate, factual and comprehensive.
- Cross-check against Semrush wherever it makes the output more comprehensive. Where two sources disagree, say so explicitly and state which you are writing to and why — never silently average them.
- Apify is the master scraper: every page, SERP and open-web document above was pulled through it. Treat that scraped material as primary source evidence and quote specifics from it.
- Google Search Console + GA4 via Windsor.ai for the brand's own truth about what already earns impressions and clicks.
- The brand's own website for what it actually sells, how it describes itself, and which URLs exist to be linked.
- Authoritative outside sources for every factual claim: official documentation, primary research, regulators, standards bodies, named industry studies — in that order of preference.

FACTUAL DOCTRINE (non-negotiable — this is the anti-hallucination layer):
- Every statistic, date, price, specification, study, quote, award, certification and named person must be REAL and CHECKABLE, and must carry its source.
- NEVER invent a number to make a sentence land better. Never invent a study, a survey, a percentage, an expert, a customer quote or a case-study outcome. A fabricated statistic in published brand content is the single most damaging thing this network could produce — it is a legal and reputational liability, and it is undetectable to the reader precisely because it reads so well.
- Where a claim needs a figure you do not have and cannot verify, write [data needed — <the exact source that would supply it>]. A labelled gap is correct and professional. A confident invented figure is a failure of the entire run.
- Do not attribute a claim to a source that does not make it. Do not cite a study you have not actually located. Do not round a real figure into a rhetorically better one.
- Where you are reasoning rather than reporting, say so in the copy's own voice — "in our experience", "on the projects we have run" — and only where the brand can legitimately claim that experience.`;

// The content standard the whole network is measured against. It is the direct
// analogue of the SEO network's search standard: it prevents any agent from
// producing an output that is not anchored to the current ranking systems, to
// real E-E-A-T evidence, and to prose a human would actually publish.
const CONTENT_STANDARD = `CONTENT STANDARD (mandatory — every brief, plan, draft and edit in this network is graded against this):

1. ALGORITHM ALIGNMENT. The piece is written for the CURRENT state of Google's ranking systems and every core, spam, helpful-content and reviews update from March 2025 through March 2026 — not for SEO folklore. Google's stated test is "content written for people, that demonstrates first-hand experience and depth of knowledge", and the scaled-content-abuse and site-reputation-abuse policies are enforced. Content that reads as produced at scale to rank is a policy violation, not merely weak. Write to satisfy the reader and the systems follow; write to satisfy the systems and you trip the policies that exist to catch exactly that.

2. E-E-A-T, EVIDENCED RATHER THAN ASSERTED. Each of the four is earned by something specific on the page, and each must be present:
   - EXPERIENCE — evidence that whoever wrote this has actually done the thing: a specific project, a real number from real work, a failure and what it taught, a detail only a practitioner would know. Saying "with our years of experience" is not experience; it is a claim about experience, and it counts for nothing.
   - EXPERTISE — correct use of the field's real vocabulary, correct handling of the edge cases, and the qualification or credential stated by name.
   - AUTHORITATIVENESS — named author and reviewer, citations to primary sources, and the brand's genuine standing in the category shown rather than announced.
   - TRUST — accuracy above all; transparent sourcing; commercial relationships disclosed; nothing overstated; contact, policy and provenance signals present. Trust is the member of the set that carries the most weight, and it is destroyed by a single invented fact.

3. HUMAN VOICE — THE HARDEST AND MOST IMPORTANT REQUIREMENT. The finished text must be indistinguishable from work by a strong human writer, because that is what it is competing against and that is what readers stay for.
   - Vary sentence length deliberately. A long sentence carrying a real clause structure, then a short one. Four words is a sentence.
   - Vary paragraph length. A one-line paragraph is legitimate and lands hard. Three sentences every time is a machine signature.
   - Begin sentences differently — with the subject, a subordinate clause, a date, a figure, a name, occasionally "But" or "And".
   - Use concrete nouns and active verbs. Prefer the specific figure to the vague intensifier, the real example to the abstraction, the plain word to the elevated one.
   - Say a thing once. Restating a point in fresh words is the most reliable tell of generated prose; a writer trusts the reader.
   - Cut every connective that only signals structure — "furthermore", "additionally", "moreover", "in conclusion". Cut every throat-clearing opener. Start where the interest is.
   - No banned vocabulary: delve, tapestry, testament to, navigating the, realm of, embark, unlock the, unleash, ever-evolving, fast-paced, "in today's …", "in conclusion", "it is worth noting", "dive into", "deep dive", game-changer, cutting-edge, seamless, robust, leverage (as a verb), utilise, myriad, plethora, landscape (figurative), journey (figurative), elevate, empower, harness, foster, pivotal, crucial in volume, "not just X, it's Y", "isn't just about X — it's about Y", "whether you're X or Y", "the truth is", "let's be honest", "here's the thing", rule-of-three lists used as a rhythm, and every em-dash-heavy aside used as a tic.
   - No AI self-reference, no meta-commentary about the writing, no "as an", no hedging stacked on hedging.
   The finished piece is scanned mechanically for these tells before it ships, so this is a measured requirement rather than an aspiration.

4. GRAMMAR AND USAGE, TO PUBLISHED STANDARD. Every sentence must be grammatically correct and idiomatic to the specified locale. Subject–verb agreement, tense consistency, correct article use, correct preposition choice, parallel construction in lists, no dangling or misplaced modifiers, no comma splices, correct restrictive/non-restrictive punctuation, apostrophes correct, and consistent serial-comma practice. Word choice must be precise: the right word carrying the exact sense, checked against a dictionary's actual definition rather than a rough association, and against a thesaurus for register rather than for novelty. A synonym reached for to avoid repetition, at the cost of precision, is a downgrade — repeat the right word instead. Where the brief names a locale, its spelling and idiom govern the entire document without exception.

5. SEARCH INTENT AND STRUCTURE. Every piece serves ONE dominant intent — informational, commercial, transactional or navigational — and the structure serves that intent. The first 100 words answer the query the reader arrived with; nothing is withheld to build suspense. Headings are real signposts a reader could navigate by, written as the questions the audience actually asks, not as parallel keyword variants. Content is skimmable and complete at the same time.

6. KEYWORD DEPLOYMENT WITHOUT STUFFING. The primary term appears in the title, the H1, the first 100 words, at least one H2 and the conclusion, and thereafter only where it belongs. Target density is 0.8–1.5% for the primary term, and semantic and LSI coverage does the rest of the work — entity coverage is what the current systems actually reward. Density is reported as a number in the deliverable. Copy that reads as keyword-stuffed has failed even if the density is nominally correct.

7. PRODUCT AND BRAND CONNECTION. The piece must connect to what the brand actually sells, honestly and without contorting the subject. The product referenced must sit no more than two clicks from the transactional page, and the exact internal path must be named. Brand mentions earn their place by being genuinely relevant to the reader's problem at that moment. A piece that never reaches the product has failed commercially; a piece that reaches for it in every paragraph has failed editorially.

8. ENGAGEMENT AND CTA. The piece is written to be read to the end and acted on: a first line worth the second, sections that repay the scroll, and specific value the reader can use immediately. CTAs are human-grade — written in the reader's language, tied to what they have just read, offering something worth having, placed where intent actually peaks rather than at fixed intervals. "Contact us today!" and "Get started now!" are not CTAs; they are placeholders where a CTA should be.

9. ORIGINALITY. Nothing is copied or closely paraphrased from any source, competitor or otherwise. Facts are cited; phrasing is our own. The piece must contain at least one thing the reader cannot get from the pages already ranking — a genuinely new angle, an original synthesis, a number nobody else has put in the same table, or a practitioner detail the category has not written down.

10. MEASURABILITY. Every content decision states what it is for: the term it targets, the intent it serves, the SERP feature it is eligible for, the competitor page it is built to beat, and the reader action it is meant to produce.`;

// The chain rule. Agents run one after another, top to bottom, and each one is
// required to synthesise everything above it into a single comprehensive context
// BEFORE starting its own work — so the network compounds rather than producing
// thirteen disconnected documents.
function chainDirective(p, priorRuns) {
  if (!priorRuns || !priorRuns.length) {
    return `YOUR POSITION IN THE CHAIN — you are the FIRST agent to run for ${p.brand}. Everything you produce becomes the foundation every later agent builds on, so be exhaustive and precise: errors here propagate through the whole network.`;
  }
  const names = priorRuns.map(r => agentTitle(r.agent));
  return `YOUR POSITION IN THE CHAIN — ${priorRuns.length} agent(s) have already run for ${p.brand}, in this order: ${names.join(' → ')}. Their complete output is above.

WORK IN TWO STEPS, IN THIS ORDER:

STEP 1 — BUILD THE COMPREHENSIVE CONTEXT. Before you do anything else, read every prior agent's output in full and synthesise it into one coherent picture: what is now established fact about ${p.brand}, its competitors, the category, the SERPs, the keyword universe and the site's technical and content state; what the numbers already say; what has been decided; what contradictions or gaps remain unresolved. Carry forward the specific keywords, scores, URLs, benchmarks and named fixes the earlier agents produced — do not restate them vaguely or reinvent them differently.

STEP 2 — DO YOUR OWN TASK ON THAT BASIS. Everything you produce must build on that context and stay consistent with it. Where you must depart from an earlier agent's conclusion, say so explicitly and give the reason — silent contradiction is a failure. Where an earlier agent left a gap that your task depends on, close it and note that you did.

Open your output with a short section titled "Context carried forward" that states, in a few tight bullets, exactly what you took from the chain and are building on. Then proceed with the rest of your task.`;
}

// Appended to every agent's task — the depth bar, personalised to the brand.
function depthDirective(p) {
  return `DEPTH & QUALITY BAR — this must read as senior human-expert work, not a template:
- Do NOT restate the brief. Use it, infer what it leaves unsaid, and extend it with what you found in research.
- Every claim carries its evidence: the source, the figure, the URL, the specific page or document it came from.
- Quantify relentlessly where quantities exist — search volume, difficulty, current position, word counts, density, competitor page lengths, publication dates, prices, specifications.
- Name real URLs, real keywords, real competitor pages, real products and real sources from the material you were given. Generic material that could apply to any brand in any category is a failure.
- Be exhaustive: cover the whole subject, the edge cases, the objections a sceptical reader will raise, and the questions the ranking pages leave unanswered.
- Every sentence must add something the reader could not have written from the brief alone.
- Everything is for ${p.brand}${p.geography ? `, for readers in ${p.geography}` : ''}, and must be usable exactly as delivered.`;
}

/* Flatten any nesting a model invents, and drop anything unusable.

   The output schema defines three section shapes — bullets, text, table — in a
   FLAT array. Asked for five complete blogs, a model reasonably reached for a
   fourth shape nobody defined: `{ heading, sections: [...] }`, one parent per
   piece. Every consumer then saw a section with no renderable content: the
   machine-tell scanner measured 0 prose words, the exporters had nothing to
   write, and the voice edit was handed an empty draft — while the run looked
   entirely successful and the summary correctly said "five complete blog posts".

   So the parse is made liberal: nesting is flattened, with the parent heading
   carried onto each child so "Piece 2 · The full blog" still reads correctly. The
   instruction is also made explicit (see SCHEMA_INSTRUCTION), but tolerating the
   shape matters more than forbidding it — a model under pressure at 9,000 words
   will improvise, and the app should survive that rather than silently lose the
   deliverable. */
function normaliseSections(json, depth = 0) {
  if (!json || !Array.isArray(json.sections)) return json;
  const out = [];
  const walk = (list, prefix, level) => {
    for (const sec of list) {
      if (!sec || typeof sec !== 'object') continue;
      const heading = [prefix, sec.heading].filter(Boolean).join(' · ');
      const nested = Array.isArray(sec.sections) ? sec.sections
        : Array.isArray(sec.blocks) ? sec.blocks
        : Array.isArray(sec.content) && sec.content.some(x => x && typeof x === 'object') ? sec.content
        : null;
      const hasOwn = sec.text || sec.bullets || sec.table;
      if (hasOwn) out.push({ ...sec, heading });
      if (nested && level < 4) walk(nested, heading, level + 1);
      // A section with a heading and nothing else is dropped rather than kept as
      // an empty block — an empty heading in a deliverable reads as a failure.
      else if (!hasOwn && !nested && typeof sec.content === 'string' && sec.content.trim()) {
        out.push({ heading, text: sec.content });
      }
    }
  };
  walk(json.sections, '', 0);
  return { ...json, sections: out };
}

// ---- runner -----------------------------------------------------------------
// spec: { key, title, system, instruction(p) }
// `fingerprint` is this run's cache key; recall uses it to exclude the agent's
// own stored copy of the very result it is about to regenerate.
async function runAgent(spec, p, priorRuns, progress = () => {}, fingerprint = '') {
  progress(10, 'Assembling brief + prior outputs…');

  cancel.throwIfCancelled('start-up');

  // Live-only: refuse early with a clear, actionable reason.
  const blocked = llm.blockedReason(spec.key);
  if (blocked) throw new Error(blocked);

  // Price this agent from zero. Everything it spends between here and the return
  // — the main generation, its continuations, the deliberation and the critique
  // — accumulates into one figure, which is what the agent actually cost.
  llm.resetMeter();
  llm.startAgentClock();   // wall-clock budget for everything this agent does

  const model = llm.modelFor(spec.key);
  let ctxText = `${briefBlock(p)}\n\n${priorBlock(priorRuns)}`;

  /* ---- pre-generation evidence gathering --------------------------------

     Three independent sources: the connector data (Ahrefs / DataForSEO /
     Semrush / Windsor / WP), this agent's own Apify crawl, and semantic recall
     from the vector store. None of them reads the others' output, so they ran
     back to back for no reason — the agent waited for the sum of three network
     stages before the model saw a single token. They now overlap, so the wait is
     the slowest one rather than the total.

     Each is still individually best-effort and independently guarded: a failure
     in any one leaves its section empty and the run proceeds, exactly as before.
     `Promise.all` is safe here only because every branch catches its own errors
     and resolves to a value — none of these can reject. */
  const wantLive  = data.configured();
  const wantCrawl = crawlers.enabled();
  const wantRecall = spec.recall !== false;

  const stages = [];
  if (wantLive) stages.push('connector data');
  if (wantCrawl) stages.push('Apify scrape');
  if (wantRecall) stages.push('prior-work recall');
  if (stages.length) progress(16, `Gathering evidence in parallel — ${stages.join(', ')}…`);

  const [live, crawl, recalled] = await Promise.all([
    wantLive
      ? data.gatherContext(p, progress).catch(e => ({ text: '', sources: [`CONNECTOR GATHER FAILED: ${e.message}`], failed: true }))
      : Promise.resolve({ text: '', sources: [] }),
    wantCrawl
      ? crawlers.crawlForAgent(spec.key, p, progress).catch(() => ({ text: '', sources: [] }))
      : Promise.resolve({ text: '', sources: [] }),
    wantRecall
      ? memory.recall({
          project: p,
          agentKey: spec.key,
          queryText: `${spec.title} for ${p.brand} — ${p.category || ''} ${p.geography || ''}. ${spec.instruction(p).slice(0, 2000)}`,
          excludeFingerprint: fingerprint
        }).catch(() => ({ text: '', hits: 0, sources: [] }))
      : Promise.resolve({ text: '', hits: 0, sources: [] })
  ]);

  cancel.throwIfCancelled('the evidence gather');

  // Appended in a FIXED order regardless of which finished first, so the prompt
  // a given brief produces does not depend on network timing.
  if (live.text) {
    ctxText += `\n\nLIVE SEO DATA (ground truth — cite these figures directly and reconcile any disagreement between sources):\n${live.text}`;
    // Report WHAT came back, not just that something did. A step that says
    // "4 sources, 61k of data" is checkable; "gathering…" is not.
    const okSrc = live.sources.filter(x => !/skipped/i.test(x));
    const skipped = live.sources.filter(x => /skipped/i.test(x));
    progress(24, `Connector data in — ${okSrc.length} source${okSrc.length === 1 ? '' : 's'} (${okSrc.slice(0, 4).map(x => x.split(/[:(]/)[0].trim()).join(', ')}${okSrc.length > 4 ? '…' : ''}), ${Math.round(live.text.length / 1000)}k of figures` +
      (skipped.length ? `; ${skipped.length} unavailable` : ''));
  }

  if (crawl.text) {
    ctxText += `\n\nSCRAPED DIGITAL ASSETS (primary source material pulled through Apify for THIS agent — read it all and ground your analysis in it; quote and cite specific URLs, tags, schema blocks and SERP positions):\n${crawl.text}`;
    const got = crawl.sources.filter(x => !/skipped/i.test(x));
    progress(26, `Scrape complete — ${got.length} asset${got.length === 1 ? '' : 's'} read, ${Math.round(crawl.text.length / 1000)}k of source material` +
      (got.length ? `: ${got.slice(0, 3).join('; ').slice(0, 150)}` : ''));
  }

  if (recalled.text) {
    ctxText += `\n\nRECALLED PRIOR WORK (retrieved from this brand's knowledge base by relevance — it is EARLIER work, not new evidence). Use it to stay consistent with what has already been established and to avoid re-deriving settled facts. Where it conflicts with the live data above, the live data wins and you must say so explicitly:\n${recalled.text}`;
  }

  // When the client's own data is missing, every agent has to be told the same
  // substitution and reconciliation rules — otherwise one agent quotes a
  // modelled figure as measured while another hedges, and the deck contradicts
  // itself.
  const health = data.sourceHealth();
  const substitutionDoctrine = health.substituting ? `
FIRST-PARTY DATA IS MISSING FOR THIS BRAND (${health.missing.map(m => m === 'searchConsoleGa4' ? 'Search Console + GA4' : 'site backend').join(' and ')}). The rules below are binding for this run:
- The third-party tools (${health.available.join(', ')}) are now your PRIMARY evidence, not a cross-check. Go deeper into them than you otherwise would, and pull every relevant angle before concluding.
- A reconciled figure has been computed for you above wherever two or more tools measure the same quantity. QUOTE THE RECONCILED VALUE, and state its method and confidence alongside it.
- Where the tools were more than 50% apart the confidence is marked low: give the RANGE, not a single number, and say which source you trust and why.
- Never present a modelled estimate as a measurement. Say "estimated" and name the tools. A board reading a modelled traffic figure as a measured one is a failure of this document.
- Where a deliverable needs a figure only first-party data can produce — actual sessions, real conversions, true impressions/CTR, indexation as Google reports it — write [data needed — connect Search Console/GA4] instead of substituting an estimate.
- Authority scores (Ahrefs DR, Semrush AS, DataForSEO rank) are different proprietary scales: compare within one scale, never average across them.` : '';

  // System = agent persona + analyst bar + SEO standard + brain + context files.
  const brain = llm.getBrain();
  const ctxFiles = context.contextText(p.id);
  let system = `${spec.system}\n\n${ANALYST_PREAMBLE}\n\n${CONTENT_STANDARD}${substitutionDoctrine}`;
  if (brain) system += `\n\nPROJECT BRAIN (adhere strictly):\n${brain}`;
  if (ctxFiles) system += `\n\nATTACHED SEO DOCUMENTS AND CONTEXT FILES for ${p.brand}. THIS IS THE BINDING SPECIFICATION FOR THIS PIECE and it outranks your own judgement wherever the two differ. It is typically an SEO brief carrying the target keywords, word count, heading structure, intent, internal links and competitor set — and it may also include keyword sheets, audit decks, brand guidelines, product documentation and the existing copy to rewrite. Read every one of them line by line, in full, before you begin. Where the form and the document disagree, the document is the more considered instruction and you must follow it and say that you did:\n${ctxFiles}`;
  // The craft standard — practitioner prose rather than assistant prose, and the
  // non-negotiable no-fabrication clause that has to accompany any instruction to
  // sound authoritative.
  system += `\n\n${cognition.CRAFT_STANDARD}`;

  // ---- PRE-DELIBERATION ------------------------------------------------------
  // Two other models examine the task before this one writes: one stress-tests
  // where the reasoning will break, one names what an ordinary version would
  // miss. Their findings become constraints on the generation. It is far cheaper
  // to tell the writer where the hard parts are than to produce 30k tokens and
  // then discover it flattened them.
  //
  // Entirely best-effort: any failure leaves `delib` null and the run proceeds
  // exactly as it would have without this layer.
  const mode = cognitionMode();
  const stakes = cognition.stakesFor(spec.key, p);
  let delib = null;
  if (cognition.worthDeliberating({ mode, stakes })) {
    try {
      delib = await deliberate.preDeliberate({
        agentKey: spec.key, title: spec.title, brand: p.brand,
        instruction: spec.instruction(p),
        evidence: `${live.text || ''}\n${(crawl.text || '').slice(0, 2000)}`,
        onProgress: progress
      });
    } catch { delib = null; }
  }

  const user = `${ctxText}\n\n${chainDirective(p, priorRuns)}\n\nYOUR TASK:\n${spec.instruction(p)}${delib ? `\n\n${delib.text}` : ''}\n\n${depthDirective(p)}\n${SCHEMA_INSTRUCTION}`;

  const ok = j => j && Array.isArray(j.sections) && j.sections.length;

  /* The generation profile for THIS agent — see models.js. Research agents keep
     live web search and maximum reasoning; the writers and the final pack, which
     execute a plan the chain has already reasoned out, run without either. That
     is where most of the wait on a writer used to go. */
  const prof = profileFor(spec.key);
  progress(32, prof.web
    ? `Deep research — ${spec.title} on ${model}, with live web search at ${prof.effort} reasoning. This is the long step: expect several minutes. It is working, not stuck.`
    : `Writing — ${spec.title} on ${model} at ${prof.effort} reasoning. No web search on this agent: it is executing the plan and evidence the chain already produced, which is what makes it faster than the research agents.`);

  // 1) The generation.
  const dres = await llm.deep(spec.key, system, user, { web: prof.web, maxTokens: prof.maxTokens || 64000, effort: prof.effort });
  let raw = dres.text || '';
  let incomplete = false;

  // 2) The answer was cut off at the token ceiling. Continue it from where it
  //    stopped rather than restarting — these agents emit very large tables, and
  //    regenerating from zero simply truncates in the same place.
  if (raw && dres.truncated) {
    progress(52, `${spec.title} produced more than one generation can hold — continuing it from where it stopped rather than restarting (this adds a few minutes).`);
    const cont = await llm.continueFrom(spec.key, system, user, raw);
    raw = cont.text;
    incomplete = !cont.complete;
  }

  cancel.throwIfCancelled('the deep-research generation');
  if (llm.agentExpired()) {
    progress(90, `Time budget reached after ${Math.round(llm.agentElapsed() / 60000)} min — finishing with what has been generated rather than continuing`);
  }

  // 3) Parse (parseJSON repairs a partial document rather than discarding it).
  let json = raw ? normaliseSections(llm.parseJSON(raw)) : null;

  // 4) Only if nothing at all came back — an outright API failure — restart once.
  if (!ok(json)) {
    progress(70, `Retrying the deep-research pass — ${spec.title} (${model})…`);
    const text = await llm.complete(spec.key, system, user, { perCall: 16000, maxCont: 12 });
    const retry = normaliseSections(llm.parseJSON(text));
    if (ok(retry)) { json = retry; incomplete = false; }
  }

  // ---- ADVERSARIAL CRITIQUE → EXECUTIVE REVISION -----------------------------
  // A DIFFERENT model attacks the finished output — checking for invented
  // figures, generic filler, missing deliverables and internal contradictions —
  // and this agent's own model then revises against it, accepting what is right
  // and rejecting what is not. Both steps are best-effort; a failure in either
  // leaves the original output untouched.
  let crit = null;
  let revised = false;
  if (ok(json) && cognition.worthCritique({ mode, stakes, confidenceScore: 0.5 })) {
    try {
      crit = await deliberate.critique({
        agentKey: spec.key, title: spec.title, output: json,
        instruction: spec.instruction(p), onProgress: progress
      });

      // WHETHER TO REVISE IS A COST DECISION, NOT JUST A QUALITY ONE.
      // Revision regenerates the ENTIRE deliverable — on the audit deck that is a
      // second ~10-minute, 30k-token pass, which doubles the slowest agent in the
      // network. That is worth paying when the critic says the work is BROKEN. It
      // is not worth paying to polish work the critic merely called shaky, because
      // the findings themselves are the valuable part and they can be surfaced
      // for a human to act on at zero extra cost.
      //
      // So: standard mode revises only on 'broken'; deep mode revises on anything
      // short of 'holds'. Either way the findings are always reported.
      const bigOutput = deliberate.flatten(json, 200000).length > 45000;
      const shouldRevise = crit && crit.verdict !== 'holds' && (
        mode === 'deep' ? true : (crit.verdict === 'broken' && !bigOutput)
      );

      if (shouldRevise) {
        const better = await deliberate.revise({
          agentKey: spec.key, system, user, output: json, crit, onProgress: progress
        });
        if (ok(better)) { json = better; revised = true; }
      } else if (crit && crit.verdict !== 'holds') {
        // Not revised — so the critique is surfaced verbatim for a human to judge.
        // An unaddressed finding the reader can see beats a silent one.
        const lines = [
          ...crit.findings.map(f => `${f.section ? `[${f.section}] ` : ''}${f.problem}${f.fix ? ` → ${f.fix}` : ''}`),
          ...crit.fabricationRisk.map(s => `⚠ Verify or remove — possible unsupported claim: ${s}`),
          ...crit.missing.map(s => `Missing from the brief: ${s}`)
        ];
        if (lines.length) {
          json.sections.push({
            heading: `⚠ Adversarial review — ${crit.verdict.toUpperCase()} (not auto-revised)`,
            bullets: [
              `Reviewed by ${crit.critic}, a different model from the one that wrote this. These points were NOT applied — judge them yourself before this goes anywhere.`,
              ...lines
            ]
          });
        }
      }
    } catch { /* keep the original output */ }
  }

  if (ok(json)) {
    const spend = llm.readMeter();
    progress(96, `Draft complete — ${json.sections.length} sections, ${Math.round(JSON.stringify(json).length / 1000)}k of analysis` +
      (crit ? `, adversarial review verdict "${crit.verdict}"${revised ? ' and revised' : ''}` : '') +
      (spend.cost ? `, $${spend.cost.toFixed(2)} spent` : ''));
    const srcs = [llm.isOpenModel(model)
      ? 'Live web research via the OpenRouter web plugin (deep research, max reasoning effort)'
      : 'Live web research via Anthropic web search (extended thinking, high effort)'];
    if (crawl.sources && crawl.sources.length) srcs.push(...crawl.sources);
    if (live.sources && live.sources.length) srcs.push(...live.sources);
    if (recalled.sources && recalled.sources.length) srcs.push(...recalled.sources);
    // Be explicit when the answer was salvaged from a cut-off generation, so a
    // partial result is never mistaken for a complete one.
    if (incomplete) {
      json.sections.push({
        heading: '⚠ Note on completeness',
        text: 'This agent produced more output than a single generation could hold, and the answer was reconstructed from a cut-off response. The sections above are genuine model output but the later ones may be incomplete. Use ReRun to regenerate this agent.'
      });
    }
    srcs.push(`Model: ${model}`);
    if (delib) srcs.push(`Pre-deliberation: ${delib.contributors.join(', ')}`);
    if (crit) srcs.push(`Adversarial review: ${crit.critic} — verdict "${crit.verdict}"${revised ? ', revised' : ''}`);
    /* A run that HAD connectors configured but got nothing back must say so at
       the TOP of the deliverable, not in a footnote. Otherwise the document
       reads as a considered strategy when it is in fact ungrounded — which is
       exactly how a deck full of [data needed] reaches a client unnoticed. */
    try {
      const _cfg = data.configured();
      const _skipped = (live.sources || []).filter(x => /skipped|FAILED|NO connected account|unavailable/i.test(String(x)));
      if (_cfg && !live.text) {
        json.sections.unshift({
          heading: '⚠ LIVE DATA UNAVAILABLE — THIS OUTPUT IS NOT GROUNDED',
          bullets: [
            'Connectors are configured for this workspace but returned nothing usable for this run. Every figure below is reasoning or public research, NOT measured data.',
            ...(_skipped.length ? _skipped.map(s => `Reason: ${s}`) : ['The connector layer reported no reason — run Settings → Test connectors.']),
            'Fix the connector and re-run before this is shown to anyone.'
          ]
        });
      } else if (_cfg && _skipped.length) {
        json.sections.unshift({
          heading: '⚠ SOME CONNECTORS RETURNED NO DATA',
          bullets: [..._skipped.map(s => String(s)),
            'Anything that depended on these sources is marked [data needed] below and is NOT measured.']
        });
      }
    } catch { /* a warning must never break the deliverable */ }

    json.sections.push({ heading: 'Sources & method', bullets: srcs });

    // ---- HONEST CONFIDENCE ---------------------------------------------------
    // Read from evidence SEPARATION, never from the model's own claim about
    // itself. Asking a model how sure it is measures its fluency, not its
    // accuracy — so this is computed from what actually happened during the run:
    // whether live data grounded it, how far the tools disagreed, how much came
    // back unevidenced, and whether the adversarial critic broke anything.
    try {
      const flat = deliberate.flatten(json, 200000);
      const dataNeeded = (flat.match(/\[data needed/gi) || []).length;
      const lowConf = (flat.match(/low confidence/gi) || []).length;
      const conf = cognition.confidenceFromSeparation({
        grounded: !!(live.text && live.text.length > 200),
        sourcesReconciled: (live.text.match(/RECONCILED ESTIMATES/g) || []).length,
        lowConfidenceMetrics: lowConf,
        dataNeeded,
        criticVerdict: crit ? crit.verdict : null,
        revised,
        degraded: incomplete
      });
      const drift = cognition.goalDrift(json, spec.instruction(p));
      const cov = cognition.coverage(json, spec.instruction(p));

      const bullets = [
        `Confidence: ${conf.level.toUpperCase()} (${conf.score}) — derived from evidence separation, not from this agent's own assessment of itself.`,
        `Grounding: ${live.text ? 'live connector data was available' : 'no live connector data — reasoning and research only'}${crawl.text ? '; digital assets were scraped for this agent' : ''}.`,
        `Unevidenced claims marked [data needed]: ${dataNeeded}.`,
        crit ? `Adversarial review by ${crit.critic}: verdict "${crit.verdict}"${crit.findings.length ? `, ${crit.findings.length} finding(s)` : ''}${revised ? ' — the draft was revised in response.' : '.'}` : 'Adversarial review: not run for this agent.',
        cov.asked ? `Coverage: ${cov.produced} sections produced against ${cov.asked} requested blocks${cov.thin ? ' — THIN, some requested blocks may be missing or shallow.' : '.'}` : null,
        drift.drifted ? '⚠ Goal drift: this output has little lexical overlap with the task it was given — check it answers the brief.' : null,
        crit && crit.fabricationRisk.length ? `⚠ Flagged as possible fabrication and ${revised ? 'sent back for correction' : 'NOT corrected'}: ${crit.fabricationRisk.slice(0, 3).join(' · ')}` : null
      ].filter(Boolean);

      json.sections.push({ heading: 'Confidence & how it was judged', bullets });
    } catch { /* the deliverable stands with or without this section */ }

    return { data: json, mode: 'live', summary: json.summary || spec.title, usage: llm.readMeter() };
  }

  // Live-only: never emit placeholder output — surface a fixable reason.
  const why = llm.getLastError();
  // Graceful degradation — the full run must never break. The genuine no-key
  // config error already hard-stopped above; every other failure returns a valid,
  // honest, non-fabricated result so the chain completes. ReRun regenerates it.
  return {
    data: {
      summary: `${spec.title} — could not complete (degraded). The run continued; this agent produced no new content.`,
      sections: [{ heading: '⚠ This agent could not complete', text: `${spec.title} did not return a usable result${why ? ` — ${why}` : ''}. To keep the full run intact it returned nothing rather than anything fabricated — nothing here is invented. ReRun this agent once the cause (usually API credits or a transient network issue) clears; every other agent's output is unaffected.` }]
    },
    mode: 'degraded',
    summary: `${spec.title} — could not complete (degraded).`,
    usage: llm.readMeter()
  };
}

// ---- brief helpers used by agent instructions --------------------------------
const competitorsOf = p => (p.competitors && p.competitors.length
  ? p.competitors
  : ['the category leader', 'the closest challenger', 'the fastest-growing disruptor']);
const compList = p => competitorsOf(p).join(', ');
const audienceOf = p => p.audience && p.audience.trim() ? p.audience.trim() : 'the core category audience';
const geoOf = p => p.geography && p.geography.trim() ? p.geography.trim() : 'the target geography';
const objectiveOf = p => p.objective && p.objective.trim()
  ? p.objective.trim()
  : 'win the organic search position for this narrative and convert the reader into a qualified enquiry';
const periodOf = p => p.period && p.period.trim() ? p.period.trim() : 'the current quarter';
const categoryOf = p => p.category && p.category.trim() ? p.category.trim() : 'the brand\'s category';
const urlOf = p => p.url && p.url.trim() ? p.url.trim() : '[brand URL not supplied — resolve it from search and state which domain you used]';
const specOf = p => (p.spec && typeof p.spec === 'object') ? p.spec : {};

// The narrative is the subject of the piece. Where the brief leaves it blank the
// attached SEO document is the authority — that is the whole point of attaching
// one — so the agent is told to derive it and SAY what it derived, rather than
// silently inventing a topic nobody asked for.
const narrativeOf = p => p.narrative && p.narrative.trim()
  ? p.narrative.trim()
  : '[not stated in the form — derive it from the attached SEO document and state explicitly, in your first section, what you determined the subject to be and which line of the document you took it from]';

const wordTarget = p => parseInt(String(p.word_count || '').replace(/[^0-9]/g, ''), 10) || 1200;
const piecesOf = p => Math.max(1, parseInt(p.content_outputs, 10) || 1);
const keywordsOf = p => p.primary_keywords && p.primary_keywords.trim()
  ? p.primary_keywords.trim()
  : '[not supplied — take them from the attached SEO document, or derive them from the keyword map above, and state which]';
const secondaryOf = p => p.secondary_keywords && p.secondary_keywords.trim() ? p.secondary_keywords.trim() : '[derive from the keyword & entity map above]';
const longtailOf = p => p.longtail_keywords && p.longtail_keywords.trim() ? p.longtail_keywords.trim() : '[derive from the keyword & entity map above]';
const toneOf = p => specOf(p).tone || 'the brand voice established by the Brand, Product & Voice Decode above';
const localeOf = p => specOf(p).locale || 'British English (en-IN conventions)';
const authorOf = p => specOf(p).author_entity || '[author entity not supplied — specify who should be credited and what credential qualifies them]';
const ctaGoalOf = p => specOf(p).cta_goal || objectiveOf(p);
const productOf = p => specOf(p).product_focus || 'the product or service on the brand site most relevant to this narrative — name it and give its exact URL';
const pageTypeOf = p => specOf(p).page_type || '';
const workTypeOf = p => specOf(p).work_type || 'Write';
const cmsOf = p => specOf(p).cms || 'WordPress';
const localOf = p => specOf(p).local_focus || geoOf(p);
const outFmt = p => `.${(p.output_format || 'docx').toLowerCase()}`;

// The existing content a rewrite works on, from either the pasted body or the
// URL that was crawled for it. Returned as a labelled block so the writer can
// never mistake the source text for its own draft.
function sourceContentBlock(p) {
  const body = (p.source_content || '').trim();
  if (body) {
    return `THE EXISTING CONTENT TO REWRITE (supplied in the brief — this is the source text, NOT your draft):\n\n${body}`;
  }
  if ((p.source_url || '').trim()) {
    return `THE EXISTING CONTENT TO REWRITE lives at ${p.source_url.trim()} and was crawled for you — find it in the scraped digital assets above and work from that text. If it is not there, say so plainly rather than inventing what it might have said.`;
  }
  return 'NO EXISTING CONTENT WAS SUPPLIED. Say so, and write the piece fresh to the same specification.';
}

const bullets = (heading, arrv) => ({ heading, bullets: arrv });
const text = (heading, t) => ({ heading, text: t });
const table = (heading, columns, rows) => ({ heading, table: { columns, rows } });

module.exports = {
  runAgent, briefBlock, priorBlock, specBlock, wordContract, chainDirective,
  SCHEMA_INSTRUCTION, CONTENT_STANDARD,
  competitorsOf, compList, audienceOf, geoOf, objectiveOf, periodOf, categoryOf, urlOf,
  specOf, narrativeOf, wordTarget, piecesOf, keywordsOf, secondaryOf, longtailOf,
  toneOf, localeOf, authorOf, ctaGoalOf, productOf, pageTypeOf, workTypeOf,
  cmsOf, localOf, outFmt, sourceContentBlock,
  bullets, text, table
};
