// The Brain — cognition pipeline.
//
// Every prompt runs the same loop a person runs:
//   1. PERCEIVE   take in the request, pull working memory + associative recall
//   2. DELIBERATE fire the specialist regions (in parallel, like actual cortex)
//   3. JUDGE      prefrontal weighs the signals and commits to an answer
//   4. ENCODE     lay down an episodic trace for later consolidation
//
// Four modes, mirroring fast/slow thinking. Mode is chosen automatically from the
// shape of the request unless the caller forces one.
const { db, getSetting } = require('./db');
const cortex = require('./cortex');
const memory = require('./memory');
const traits = require('./traits');
const mcp = require('./mcp');
const skills = require('./skills');
const learning = require('./learning');
const knowledge = require('./knowledge');
const documents = require('./documents');
const cognition = require('./cognition');
const fastpath = require('./fastpath');
const refine = require('./refine');
const router = require('./router');

const MODES = {
  reflex:     { regions: [],                                        judge: false, label: 'Reflex — single pass, no deliberation' },
  focused:    { regions: ['analytical'],                            judge: true,  label: 'Focused — one specialist + executive review' },
  deliberate: { regions: ['analytical', 'associative', 'creative'], judge: true,  label: 'Deliberate — full cortex + executive synthesis' },
  deep:       { regions: ['analytical', 'associative', 'creative'], judge: true,  critique: true, label: 'Deep — deliberate, then self-critique and revise' },
  // The heaviest tier, reserved for genuinely large deliverables. It replaces the
  // single deliberation with decompose → per-section fan-out → integrate, then
  // runs the same bounded critique loop over the whole. Many model calls, so it
  // is only ever chosen for tasks that plainly warrant it.
  comprehensive: { regions: ['analytical', 'associative', 'creative'], judge: true, critique: true, decompose: true,
                   label: 'Comprehensive — decompose, build each part, integrate, then critique' }
};

// Heuristic mode selection. Cheap on purpose: spending an LLM call to decide how
// to spend LLM calls is the wrong trade at this scale.
function classify(text) {
  const t = String(text || '').toLowerCase();
  const words = t.split(/\s+/).filter(Boolean).length;

  // Comprehensive is deliberately hard to trigger: a genuine large-deliverable
  // noun, or a very long brief. Everything a "plan"/"strategy" keyword would
  // catch stays on the deep path — decompose+fan-out is only worth its many
  // calls when the output is a multi-part document, not a considered answer.
  if (/\b(content cluster|topic cluster|12[- ]?month|twelve[- ]?month|annual (plan|strategy)|go[- ]?to[- ]?market|full audit|comprehensive (audit|plan|strategy)|site audit|white ?paper|business plan|pitch deck|strategy deck|multi[- ]?section|end[- ]?to[- ]?end (plan|strategy))\b/.test(t)
      || words > 250) return 'comprehensive';

  if (/\b(strategy|architect|plan|design|decide|trade[- ]?off|should i|which approach|roadmap|pitch|proposal|restructure)\b/.test(t)
      || words > 120) return 'deep';
  if (/\b(analy[sz]e|compare|evaluate|why|calculate|forecast|budget|risk|review|critique|debug|diagnose)\b/.test(t)
      || words > 40) return 'deliberate';
  if (/\b(write|draft|rewrite|summar|explain|outline|list|brainstorm|idea)\b/.test(t)
      || words > 12) return 'focused';
  return 'reflex';
}

const workingMemory = (sessionId, n = 8) =>
  db.prepare('SELECT role, content FROM turns WHERE session_id=? ORDER BY id DESC LIMIT ?')
    .all(sessionId, n).reverse();

function transcript(turns) {
  if (!turns.length) return '';
  return '=== WORKING MEMORY (recent turns in this session) ===\n' +
    turns.map(t => `${t.role === 'user' ? 'User' : 'Brain'}: ${t.content.slice(0, 1200)}`).join('\n\n');
}

// Importance heuristic — what deserves to survive the night.
function importanceOf(prompt, answer) {
  const t = (prompt + ' ' + answer).toLowerCase();
  let s = 0.4;
  if (/\b(always|never|prefer|rule|must|policy|standard|going forward|from now on)\b/.test(t)) s += 0.3;
  if (/\b(client|brand|budget|deadline|team|goal|target|kpi|revenue)\b/.test(t)) s += 0.15;
  if (prompt.length > 400) s += 0.1;
  return Math.min(1, s);
}

/* ---- shared evidence gathering -------------------------------------------
   Given a question and the tools available across connectors, let the executive
   decide what real data it needs, fetch it, and return it as evidence. Shared by
   both chat and the full execute workflow — a question deserves facts whether it
   arrives as a brief or as a message.                                        */
// Cheap pre-check for chat: is this a question where live data could plausibly
// change the answer? Spending a full executive call to decide "no tools" costs
// ~15s on every casual message, which is the wrong trade in conversation.
// A named brand, or language about live/measurable facts, opens the door.
function needsEvidence(text, matched = []) {
  if (matched.length) return true;
  // Anything that turns on the state of the world rather than on craft. The
  // planner still decides whether to actually call anything — this gate only
  // decides whether it is worth asking the question.
  return /\b(rank|ranking|ranks|traffic|volume|keyword|backlink|competitor|competitors|serp|spend|budget spent|cpc|cpm|roas|impressions|clicks|conversions|price|pricing|stock|inventory|revenue|sales|current|currently|latest|today|this month|last month|this year|recent|recently|trend|trending|audit|crawl|scrape|scrap|search for|look up|find out|check|data on|numbers on|how many|how much|who is|what is|whats|compare|versus|vs|benchmark|market share|launched|announced|news|review|reviews|best|top \d|leading|industry|landscape)\b/i.test(String(text));
}

// Most SEO and ads tools silently default to the United States. For anyone not
// working that market every call comes back describing the wrong country, and the
// answer looks authoritative while being about the wrong place entirely.
// The absolute backstop on any one region — reached only when its call is
// genuinely dead, never merely slow. A region that is still thinking is given
// the time it needs: the executive does not synthesise until every region has
// come back. fire() already caps each HTTP call at 300s and resolves with an
// error rather than hanging, so this sits just above that ceiling — the call's
// own real error wins the race, and the only thing this guards against is the
// pathological case of a request that neither returns nor times out.
function regionDeadline() {
  const v = Number(getSetting('region_deadline_ms'));
  return Number.isFinite(v) && v >= 15000 ? v : 330000;
}

// When to reassure the user that a slow region is still working. This does NOT
// cut anything off — it only changes the status line so a long think reads as
// "thinking hard", not "hung". Kept below the backstop by construction.
function softDeadline() {
  const v = Number(getSetting('region_soft_ms'));
  const soft = Number.isFinite(v) && v >= 5000 ? v : 60000;
  return Math.min(soft, regionDeadline() - 5000);
}

function marketDirective() {
  const country = (getSetting('market_country') || 'India').trim();
  const language = (getSetting('market_language') || 'English').trim();
  return `\n\n=== MARKET (applies to every tool call) ===\n` +
    `Unless the question explicitly names a different market, every location, country, market or ` +
    `region parameter must be set to ${country}, and every language parameter to ${language}. ` +
    `These tools default to the United States when a location is omitted — that default is wrong ` +
    `here and produces data about the wrong country. Set it explicitly on every call. Where a tool ` +
    `wants a location code rather than a name, use the correct code for ${country}.`;
}

async function gather({ question, framing = '', context, fire, onProgress, budget = 4 }) {
  // Filtered, cached menu — the query's slice, ~7k tokens instead of ~30k.
  const { menu, tools } = mcp.toolMenu(`${question} ${framing}`);
  if (!tools.length) return { evidence: '', toolCalls: [], signals: [] };

  onProgress(22, `Checking sources — ${tools.length} tools relevant`);

  const pick = await fire('prefrontal',
    `THE QUESTION:\n${question}${framing}\n\n=== TOOLS AVAILABLE ===\n${menu}\n\n` +
    `Decide what real data would materially change or strengthen your answer, and fetch it.\n\n` +
    `You are not limited to the SEO and ads APIs. You can read the open web — search it, open a ` +
    `specific page and read what it actually says, look at a competitor's site, check what a brand ` +
    `is currently claiming or pricing. Reach for that whenever the answer depends on how the world ` +
    `is right now rather than on judgement: current rankings, real search volumes for the right ` +
    `market, what a page or competitor actually says, live prices, actual spend, recent changes.\n\n` +
    `Your training data has a cutoff and this question may not. If the answer turns on something ` +
    `that could have changed, look rather than recall — a confident answer from stale memory is ` +
    `the failure mode that costs the most here.\n\n` +
    `Call nothing when the question is genuinely one of craft, judgement or settled knowledge — an ` +
    `unnecessary call costs money and adds noise, and "how should I think about X" needs no lookup. ` +
    `Prefer one well-aimed call over three scattered ones.\n\n` +
    marketDirective() + `\n\n` +
    `Return STRICT JSON only:\n{"calls":[{"index":0,"arguments":{...},"why":"one line"}]}\n` +
    `Use {"calls":[]} for none. Maximum ${budget} calls. Arguments must match the tool schema exactly.`,
    2000);

  const plan = cortex.parseJSON(pick.text || '');
  const chosen = (plan?.calls || []).slice(0, budget);
  const toolCalls = [];

  for (const [n, c] of chosen.entries()) {
    const t = tools[Number(c.index)];
    if (!t) continue;
    onProgress(26 + n * 5, `${t.connector} → ${t.name}`);
    const t0 = Date.now();
    // Apify's crawler is asynchronous — a plain call returns a run id and an
    // empty dataset. It has its own start/wait/fetch path in knowledge.js.
    const res = t.name === 'apify--rag-web-browser'
      ? await knowledge.crawlWeb(c.arguments?.query || question, (_, m) => onProgress(null, m))
      : await mcp.callTool(t.connectorId, t.name, c.arguments || {});
    toolCalls.push({
      connector: t.connector, tool: t.name, why: c.why || '', args: c.arguments || {},
      ms: Date.now() - t0,
      error: res.error || (res.isError ? res.text : null),
      text: res.error ? null : res.text
    });
  }

  let evidence = '';
  const good = toolCalls.filter(c => c.text);
  if (good.length) {
    evidence = '\n\n=== EVIDENCE RETRIEVED (real data — prefer it over assumption, and say where a ' +
      'number came from) ===\n' +
      good.map(c => `--- ${c.connector} / ${c.tool} ---\n${String(c.text).slice(0, 6000)}`).join('\n\n');
  }
  const failed = toolCalls.filter(c => c.error);
  if (failed.length) {
    evidence += '\n\n=== TOOLS THAT FAILED (do not invent what they would have returned) ===\n' +
      failed.map(c => `- ${c.connector}/${c.tool}: ${c.error}`).join('\n');
  }

  return {
    evidence, toolCalls,
    signals: chosen.length ? [{ ...pick, name: 'Prefrontal Cortex (source selection)' }] : []
  };
}

/* ---- deliberation lenses --------------------------------------------------
   Firing every region on the identical prompt produces four attempts at the
   same answer, and since these models share most of their training data those
   attempts correlate heavily. Averaging correlated guesses adds confidence
   without adding accuracy, which is the failure mode this whole architecture is
   supposed to avoid.

   So each region is given genuinely different work on the same question. What
   comes back are complementary layers — what we know, what follows, what is
   being missed — rather than four votes. The executive then builds one answer
   out of the layers instead of picking a winner.                            */
const LENS = {
  associative:
    'YOUR LAYER — WHAT IS ALREADY KNOWN.\n' +
    'Surface the context: relevant precedent, what this connects to, how this kind of question ' +
    'usually turns out, what the recalled memory and evidence actually establish. Range wide and ' +
    'fast. Do not write the final answer and do not polish — you are handing the executive raw ' +
    'material it would otherwise have to dig up. Say plainly when you are recalling a general ' +
    'pattern versus something specific to this account.',

  analytical:
    'YOUR LAYER — WHAT FOLLOWS.\n' +
    'Reason it through rigorously. What does the evidence actually support, and where does it stop ' +
    'supporting anything? Check the logic, the causality, the arithmetic, the constraints. If a ' +
    'figure is quoted, is it the right figure for this market and this period? Name any step where ' +
    'the obvious conclusion does not survive scrutiny. Show the reasoning, not a verdict.',

  creative:
    'YOUR LAYER — WHAT IS BEING MISSED.\n' +
    'Attack the framing. What is the question assuming that may not hold? What angle would a very ' +
    'good practitioner take that the obvious answer misses? Where is the blind spot — the thing ' +
    'that will look obvious in hindsight? If the straightforward answer is genuinely right, say so ' +
    'in one line rather than inventing a contrarian take; forced novelty is worse than none.'
};


/* ---- confidence ----------------------------------------------------------
   The regions are not independent minds — they share training data, so when
   they all agree that agreement is weak evidence. When they genuinely diverge,
   though, that divergence is real signal about where the answer is soft, and
   throwing it away is what makes a system sound equally certain about a figure
   it retrieved and one it recalled from nowhere.

   The judge appends a machine-readable block, which is stripped from the prose
   before the user ever sees it and kept in the trace instead.               */
const CONFIDENCE_ASK =
  '\n\nAfter your answer, on a new line, append exactly this block and nothing after it:\n' +
  '<<<CONFIDENCE>>>\n' +
  '{"unverified":["any claim you asserted without retrieved evidence behind it"],' +
  '"disagreements":["where the signals materially conflicted and how you resolved it"]}\n\n' +
  'The confidence LEVEL is computed from how much the regions diverged and whether the answer ' +
  'was grounded in retrieved data — you do not set it, so do not argue for it. Just list, ' +
  'honestly, what rests on nothing and where the accounts clashed. If a figure was not ' +
  'retrieved, say so in the answer itself in plain professional language. Never mention this block.';

function splitConfidence(text) {
  if (!text) return { answer: text, confidence: null };
  const i = text.lastIndexOf('<<<CONFIDENCE>>>');
  if (i === -1) return { answer: text, confidence: null };

  const answer = text.slice(0, i).trimEnd();
  const parsed = cortex.parseJSON(text.slice(i + 16));
  if (!parsed) return { answer, confidence: null };

  const arr = v => Array.isArray(v) ? v.filter(x => typeof x === 'string' && x.trim()).slice(0, 6) : [];
  return {
    answer,
    confidence: {
      unverified: arr(parsed.unverified),
      disagreements: arr(parsed.disagreements)
    }
  };
}

// The spec's core metacognition move: confidence is COMPUTED from how much the
// regions diverged and whether the answer was grounded — never taken from the
// model's own say-so, because self-reported confidence is uncorrelated with
// correctness (Fleming 2010). The model's job is only to name the unverified
// claims and the clashes; this turns those into a level.
function finalizeConfidence(confidence, { signals = [], toolCalls = [], degraded = false } = {}) {
  const c = confidence || { unverified: [], disagreements: [] };
  const regionCount = signals.filter(s => s.text && s.region !== 'prefrontal' && !s.timedOut).length;
  const grounded = (toolCalls || []).some(t => t.text && !t.error);
  const computed = cognition.confidenceFromSeparation({
    regionCount,
    disagreements: (c.disagreements || []).length,
    unverified: (c.unverified || []).length,
    grounded,
    degraded: !!degraded
  });
  return { level: computed.level, score: computed.score, computed: true,
           unverified: c.unverified || [], disagreements: c.disagreements || [] };
}

/* ---- adversarial verification (brain-engine stage 10) --------------------
   A SEPARATE, hostile responder — never the executive reviewing itself, because
   self-review does not improve with ability (Stanovich & West on myside bias) —
   tries to break the finished answer. One call, capped low, and GATED so it only
   fires on high-stakes committed answers. It attaches falsifiers and a challenge
   to the trace; it deliberately does NOT rewrite the answer, because an unchecked
   falsifier is a flag to act on, not a fix (the spec's whole point). Purely
   additive: the answer, the mode and the routing are untouched.              */
async function adversarialVerify(answer, question) {
  const out = await cortex.fire('creative',
    `THE ANSWER UNDER REVIEW:\n${String(answer).slice(0, 6000)}\n\n` +
    `THE QUESTION IT ANSWERS:\n${String(question).slice(0, 1500)}\n\n` +
    `You are the challenger. You did not write this and you are not rewarded for agreeing. ` +
    `Attack it.\n\nReturn STRICT JSON only, no prose, no fence:\n` +
    `At most 3 falsifiers, each one sentence. Keep it tight so the JSON is complete.\n\n` +
    `{"falsifiers":[{"claim":"a load-bearing claim the answer depends on",` +
    `"breakingObservation":"the specific checkable observation that would prove that claim wrong"}],` +
    `"strongestChallenge":"the single strongest reason this answer is wrong, one tight paragraph",` +
    `"verdict":"holds|shaky|broken"}`,
    { maxTokens: 2000, systemOverride:
      'You are an adversarial reviewer whose only job is to find where an answer is wrong, ' +
      'overconfident, or resting on an unverified assumption. Do not be balanced and do not ' +
      'restate the answer. Where a claim would break under a specific observation, name that ' +
      'observation precisely. Output raw JSON only.' });

  const parsed = cortex.parseJSON(out.text || '');
  if (!parsed) return null;
  const falsifiers = (Array.isArray(parsed.falsifiers) ? parsed.falsifiers : [])
    .filter(f => f && f.breakingObservation).slice(0, 5)
    .map(f => ({ claim: String(f.claim || '').slice(0, 220),
                 breakingObservation: String(f.breakingObservation || '').slice(0, 320) }));
  return {
    falsifiers,
    challenge: String(parsed.strongestChallenge || '').slice(0, 800),
    verdict: ['holds', 'shaky', 'broken'].includes(parsed.verdict) ? parsed.verdict : 'shaky',
    model: out.model,
    // survived stays false — falsifiers are generated here, not checked. Faithful.
    survived: false
  };
}

/* ---- small helpers for the heavy path ------------------------------------ */

// Models often wrap JSON in a ```json fence despite being told not to.
const stripFence = s => String(s || '').replace(/```(?:json)?/gi, '').trim();

// Run an async fn over items with a concurrency cap, preserving order. The
// fan-out below could be a plain Promise.all, but a strategy deck with eight
// sections would fire eight prefrontal calls at once and trip provider rate
// limits; a small cap keeps it parallel without the 429s.
async function mapCapped(items, cap, fn) {
  const out = new Array(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i], i);
    }
  };
  await Promise.all(Array.from({ length: Math.min(cap, items.length) }, worker));
  return out;
}

/* ---- generate → critique → revise, bounded -------------------------------
   The single best-documented lift over single-shot output: have a separate
   critic attack the draft, then revise against it — and repeat, because the
   revision introduces its own weaknesses that one pass never sees. The critic
   ends each round with a machine-readable verdict so a genuinely clean draft
   stops the loop early instead of being needlessly rewritten; the round cap
   stops it from spiralling. The critic is the creative region (a different
   model and a hostile role) so this is not the author grading itself.        */
async function critiqueReviseLoop({ question, answer, confidence, fire, onProgress = () => {},
                                    maxRounds = 2, register = '', lens = '', baseProgress = 78 }) {
  const rounds = [];
  for (let i = 0; i < maxRounds; i++) {
    onProgress(baseProgress + i * 5, `Self-critique — round ${i + 1} of up to ${maxRounds}`);

    const crit = await fire('creative',
      `A composite mind produced the answer below. Attack it. What is weak, wrong, unsupported, ` +
      `internally inconsistent, missing, or too safe? Where does it read like an assistant rather ` +
      `than a person who owns this? Check it against what the question actually asks.${lens}\n\n` +
      `Be specific and brief — bullets only, no preamble. If a point is genuinely good, do not ` +
      `manufacture criticism of it.\n\n` +
      `End with exactly one final line, nothing after it: "VERDICT: SHIP" if nothing material is ` +
      `left to fix, or "VERDICT: REVISE" if something material remains.\n\n` +
      `QUESTION:\n${question}\n\nANSWER:\n${answer}`, 1800);

    if (!crit.text) break;
    rounds.push({ ...crit, name: `Creative Cortex (critique ${i + 1})` });

    // A clean verdict ends the loop — no revision call, no wasted tokens.
    if (/VERDICT:\s*SHIP\b/i.test(crit.text)) {
      rounds.push({ region: 'creative', name: `Critic (verdict, round ${i + 1})`, model: 'verdict',
        text: `Nothing material left to fix after round ${i + 1} — shipping the current draft.` });
      break;
    }

    const rev = await fire('prefrontal',
      `QUESTION:\n${question}\n\nYOUR DRAFT:\n${answer}\n\nCRITIQUE:\n${crit.text}\n\n` +
      `Revise. Accept the critique where it is right and ignore it where it is not — you are the ` +
      `executive, not a rubber stamp. Remove anything invented. Output only the final reply.` +
      register + CONFIDENCE_ASK, 6000);

    if (!rev.text) break;                       // keep the last good answer
    const split = splitConfidence(rev.text);
    answer = split.answer;
    confidence = split.confidence || confidence;
    rounds.push({ ...rev, name: `Prefrontal Cortex (revision ${i + 1})` });
  }
  return { answer, confidence, rounds };
}

/* ---- decompose → fan out → integrate -------------------------------------
   One reasoning pass cannot hold a whole strategy deck, a full audit or a
   content cluster in its head at once — it flattens the hard parts to keep the
   scope manageable. So for tasks flagged genuinely large, the executive first
   splits the work into focused, non-overlapping sections; each section is then
   reasoned and drafted independently with only its own context (fan-out), and a
   final pass stitches them into one coherent deliverable (reduce). This is the
   fan-out/reduce a person does by hand across separate deliverables, made a
   single pass. If the task does not actually split (the model returns one
   section), this returns null and the caller falls back to the normal path —
   so nothing routine ever pays for machinery it does not need.               */
async function decomposeBuild({ question, evidence = '', fire, onProgress = () => {}, register = '' }) {
  onProgress(44, 'Decomposing the task into sections');
  const planCall = await fire('prefrontal',
    `Break the task below into 2–6 focused, non-overlapping sections that TOGETHER cover it fully. ` +
    `Each section must be something a specialist can draft on its own. Do not pad — fewer, larger ` +
    `sections beat many thin ones, and if the task genuinely does not divide, return a single section.\n\n` +
    `TASK:\n${question}${evidence}\n\n` +
    `Return STRICT JSON only, no prose, no fence:\n` +
    `{"sections":[{"title":"short section name","focus":"what this section must cover and deliver, 1–2 sentences"}]}`,
    1500);

  let sections = [];
  try { sections = (JSON.parse(stripFence(planCall.text)).sections || []); } catch { sections = []; }
  sections = sections.filter(s => s && s.title).slice(0, 6);
  if (sections.length < 2) return null;         // does not decompose — use the normal path

  // Fan out: each section is reasoned then drafted, in parallel with a cap.
  const built = await mapCapped(sections, 3, async (sec, i) => {
    onProgress(48 + Math.round((i / sections.length) * 20),
      `Building section ${i + 1}/${sections.length}: ${sec.title}`);
    const reason = await fire('analytical',
      `You are drafting ONE section of a larger deliverable — do not attempt the whole task.\n\n` +
      `SECTION: ${sec.title}\nTHIS SECTION MUST COVER: ${sec.focus}\n\n` +
      `THE OVERALL TASK (for context only):\n${question}${evidence}\n\n` +
      `Reason out what this section needs: the key points, the right structure, and any figures that ` +
      `must be grounded rather than guessed. Flag anything that cannot be determined without data you ` +
      `do not have.`, 2500);
    const draft = await fire('prefrontal',
      `Write the "${sec.title}" section of the deliverable. It must cover: ${sec.focus}\n\n` +
      `REASONING TO BUILD ON:\n${reason.text || '(none — reason it through yourself)'}\n\n` +
      `Write the section content only — publishable, to a standard you would put your name on. No ` +
      `section number, no meta-commentary, just the content.`, 3200);
    return { title: sec.title, focus: sec.focus, text: draft.text || '', reason: reason.text || '',
             error: draft.error || reason.error || null };
  });

  const good = built.filter(b => b.text);
  if (!good.length) return null;                // fan-out produced nothing usable — fall back

  onProgress(70, 'Integrating the sections into one deliverable');
  const integrated = await fire('prefrontal',
    `Below are the drafted sections of one deliverable, built independently. Integrate them into a ` +
    `single coherent piece: remove overlap and repetition, add the connective tissue between sections, ` +
    `enforce one consistent voice and a single through-line, and order them the way the finished work ` +
    `should read. Do not drop substance — this is a stitch-and-tighten pass, not a summary.\n\n` +
    `THE TASK:\n${question}\n\nTHE SECTIONS:\n` +
    good.map(b => `## ${b.title}\n${b.text}`).join('\n\n') +
    register + CONFIDENCE_ASK, 8000);

  if (!integrated.text) return null;
  const split = splitConfidence(integrated.text);
  return {
    answer: split.answer,
    confidence: split.confidence,
    sections: built,
    signals: [
      { ...planCall, region: 'prefrontal', name: 'Prefrontal Cortex (decompose)' },
      ...built.map((b, i) => ({ region: 'prefrontal', model: 'section',
        name: `Section: ${b.title}`, text: b.text, error: b.error })),
      { ...integrated, region: 'prefrontal', name: 'Prefrontal Cortex (integration)' }
    ]
  };
}

// Serve an answer from the System-1 cache: record the turn so the conversation
// continues, but do NOT re-encode an episode (this memory already exists from the
// original run) and do NOT re-run any model. This is the whole point of the fast
// path — a familiar, non-live request skips the chain entirely.
function cacheReturn(sessionId, prompt, probe, t0) {
  const row = probe.cacheHit;
  const score = row.confidence;
  const level = score == null ? 'medium' : score >= 0.66 ? 'high' : score >= 0.4 ? 'medium' : 'low';
  const trace = {
    mode: 'cache', label: 'Fast path — served from semantic cache', ms: Date.now() - t0,
    cached: { id: row.id, scope: row.scope, similarity: Number((probe.similarity || 0).toFixed(3)),
              sourceMode: row.mode, storedAt: row.created_at },
    confidence: { level, score, computed: true, unverified: [], disagreements: [] },
    matched: row.scope && row.scope !== 'general' ? [row.scope] : []
  };
  db.prepare('INSERT INTO turns(session_id, role, content, mode) VALUES(?,?,?,?)').run(sessionId, 'user', prompt, 'cache');
  const turnRow = db.prepare('INSERT INTO turns(session_id, role, content, mode, trace) VALUES(?,?,?,?,?)')
    .run(sessionId, 'brain', row.answer, 'cache', JSON.stringify(trace));
  trace.turnId = Number(turnRow.lastInsertRowid);
  return { answer: row.answer, trace };
}

async function think({ sessionId, prompt, mode = 'auto', attachments = [], onProgress = () => {} }) {
  let chosen = mode === 'auto' ? classify(prompt) : mode;
  const t0 = Date.now();

  // Affect as control signal — pressure inferred from the request. It does not
  // add a model call; it annotates the run and now genuinely steers routing.
  const affect = cognition.initialAffect({ text: prompt });

  // ---- SYSTEM 1 — fast path + escalation gate ------------------------------
  // One cheap semantic probe (no LLM call) decides two things at once: can this be
  // answered from the fast-path cache right now, and how NOVEL is it. A hit returns
  // instantly, skipping the whole chain — this is where "speed like Claude" comes
  // from, by not racing the models at all for familiar work. A miss is exactly the
  // old behaviour. Skipped when a mode is forced or a file is attached (the answer
  // then depends on material the cache does not key on).
  const probe = (mode === 'auto' && attachments.length === 0)
    ? await fastpath.probe(prompt)
    : { cacheHit: null, novelty: 0, similarity: 0, scope: 'general', canCache: false };

  if (probe.cacheHit) {
    onProgress(100, 'Answered from fast-path cache');
    return cacheReturn(sessionId, prompt, probe, t0);
  }

  // Learned router (thalamus analog): the keyword classifier is only the prior —
  // the embedding router refines it from how genuinely-similar past requests were
  // actually handled, and overrides only when the neighbours are close and agree.
  // No override, or Pinecone off, leaves the keyword choice untouched.
  let routeInfo = null;
  if (mode === 'auto') {
    routeInfo = await router.route(prompt, chosen);
    chosen = routeInfo.tier;
  }

  // Novelty becomes uncertainty: an unfamiliar request literally raises the arousal
  // that widens deliberation. Emotion as a control signal, not decoration.
  affect.uncertainty = Math.max(affect.uncertainty, probe.novelty);

  // Escalation gate (anterior cingulate analog): a genuinely novel request earns a
  // deeper path than the keyword router assigned. Cheap — it runs on the probe's
  // embedding distance plus affect, no extra model call.
  let escalated = null;
  const words = prompt.trim().split(/\s+/).filter(Boolean).length;
  if (mode === 'auto' && probe.novelty >= fastpath.noveltyEscalate() && words > 4) {
    if (chosen === 'reflex') { chosen = 'focused'; escalated = 'reflex→focused'; }
    else if (chosen === 'focused') { chosen = 'deliberate'; escalated = 'focused→deliberate'; }
  }

  const plan = MODES[chosen] || MODES.deliberate;
  const policy = cognition.affectPolicy(affect);

  // ---- 1. PERCEIVE ----------------------------------------------------------
  // Long-term memory is gated: it opens only when the question names a brand,
  // client or site already known. General questions are answered without it, the
  // way a person does not consult client notes to explain how CPC works.
  onProgress(8, 'Reading the question');
  const { block: memBlock, recalled, matched, gated } =
    await memory.chatContextHybrid(prompt, { limit: traits.recallLimit() });
  const wm = transcript(workingMemory(sessionId));

  // Brand lessons apply the moment a known brand is named, even in chat — that
  // is exactly when past corrections about that client matter.
  const activeSkills = skills.selectedNames();
  const { block: lessonsBlock, applied: lessonsApplied } =
    learning.lessonBlock({ entities: matched, skills: activeSkills });

  // Selected skills belong in conversation too. A method that governs how the
  // operator does this work does not stop applying because the question arrived
  // as a message rather than a brief.
  const methods = skills.promptBlock();

  // Attached files are the primary material when present — they go first,
  // because a question about a document should be answered from the document
  // rather than from something vaguely similar recalled from memory.
  const filesBlock = documents.promptBlock(attachments);
  if (filesBlock) {
    onProgress(6, `Reading ${attachments.length} attached file${attachments.length === 1 ? '' : 's'}`);
  }

  let context = [filesBlock, memBlock, wm, lessonsBlock, methods].filter(Boolean).join('\n\n');

  if (!gated && matched.length) onProgress(12, `Recognised ${matched[0]} — pulling what I know`);

  // Rebound after the knowledge base lands so every region sees the research.
  let fire = (region, p, maxTokens = 3000) =>
    cortex.fire(region, p, { extra: context, maxTokens: traits.tokenBudget(maxTokens) });

  // ---- 1b. KNOWLEDGE BASE ---------------------------------------------------
  // Research first, then think. With a file attached, research what the file is
  // ABOUT — a document should be assessed against live external context, not
  // read in isolation. Without a file, research the question itself.
  let kb = null;
  if (chosen !== 'reflex' && knowledge.enabled()) {
    if (filesBlock) {
      onProgress(8, 'Researching the attached content');
      const q = await documents.researchQuery(attachments).catch(() => null);
      if (q) kb = await knowledge.build(q, { onProgress }).catch(() => null);
    } else if (knowledge.worthResearching(prompt)) {
      kb = await knowledge.build(prompt, { onProgress });
    }
  }
  const kbBlock = kb?.block || '';
  if (kbBlock) {
    context = [context, kbBlock].filter(Boolean).join('\n\n');
  }

  // ---- 1b′. STANDARDISE INPUT (OSS utility model) ---------------------------
  // Compress the assembled context (memory + research + lessons) into a dense,
  // standard briefing on the small OSS utility model, so every region reasons over
  // the same high-signal input. Gated by size and skipped for reflex and for
  // attachment runs — a routine reply pays nothing, and an attached file's
  // specifics are never summarised away. Failure falls back to the raw context.
  let inputRefine = null;
  if (chosen !== 'reflex' && !plan.decompose && !attachments.length) {
    try {
      const std = await refine.standardize(context, prompt, { onProgress });
      if (std.compressed) {
        context = std.context;
        inputRefine = { from: std.from, to: std.to, model: std.model, ms: std.ms };
      }
    } catch { /* standardisation is a pre-processing aid; never block on it */ }
  }

  // Rebind after the knowledge base lands and the context is standardised, so
  // every region sees the final prepared input.
  fire = (region, p, maxTokens = 3000) =>
    cortex.fire(region, p, { extra: context, maxTokens: traits.tokenBudget(maxTokens) });

  // ---- 1c. GATHER -----------------------------------------------------------
  // A targeted top-up for anything the brief did not cover. Reflex is meant to
  // be instant, so it never reaches for tools at all.
  let evidence = '', toolCalls = [], gatherSignals = [];
  if (chosen !== 'reflex' && !kbBlock && needsEvidence(prompt, matched)) {
    const g = await gather({ question: prompt, context, fire, onProgress, budget: 3 });
    evidence = g.evidence; toolCalls = g.toolCalls; gatherSignals = g.signals;
  }

  // ---- 2. DELIBERATE --------------------------------------------------------
  // The regions run concurrently, so the wait is the slowest one — which means a
  // single slow model sets the speed of the whole system regardless of how fast
  // the others are. A reasoning model emitting a long chain of thought can take
  // several minutes while its neighbours finish in thirty seconds.
  //
  // The rule here is that no region's output is sacrificed for speed: a model
  // that is still thinking is GIVEN the time it needs, and the executive does not
  // synthesise until every region has come back. What we refuse to do is wait on
  // a call that is genuinely dead — so each region has two marks. At the soft
  // mark the status line reassures that it is still working; only at the hard
  // backstop (which sits above fire()'s own 300s HTTP ceiling, so a real error
  // returns first) is a region finally recorded as lost. A fast failure —
  // anything that errors or comes back empty quickly, a transient 429 or a
  // dropped connection — is retried once, because losing a region's voice to a
  // blip is exactly what "secure every output" is meant to prevent.
  let signals = [...gatherSignals];
  // Comprehensive replaces this single parallel deliberation with its own
  // decompose → per-section reasoning below, so the global regions do not fire
  // here — that reasoning happens once per section instead.
  if (plan.regions.length && !plan.decompose) {
    const total = plan.regions.length;
    let done = 0;
    onProgress(42, `Thinking it through — ${total} region${total > 1 ? 's' : ''} in parallel`);

    const fireOnce = r => fire(r, `THE QUESTION:\n${prompt}${evidence}\n\n${LENS[r] || ''}`);

    // fire() resolves with { error } on a failed call rather than throwing, and a
    // quick failure comes back well inside the soft mark — so a single retry
    // costs little and recovers the common transient case without ever hammering
    // a slow-but-working region (which has not errored, so is never retried).
    const fireGuarded = async r => {
      let out = await fireOnce(r);
      if ((out.error || !out.text)) {
        onProgress(42 + Math.round(done / total * 14),
          `${cortex.REGIONS[r]?.name || r} hit a snag — retrying so its input isn't lost`);
        const retry = await fireOnce(r);
        if (retry.text) out = retry;                       // keep the better of the two
      }
      return out;
    };

    const fired = await Promise.all(plan.regions.map(async r => {
      const t0 = Date.now();
      const name = cortex.REGIONS[r]?.name || r;

      // Reassure, do not cut: if a region passes the soft mark it is still in
      // flight and will be waited on — the status line just stops looking stuck.
      const softNotice = setTimeout(() => {
        onProgress(42 + Math.round(done / total * 14),
          `${name} is thinking longer — giving it the time it needs`);
      }, softDeadline());

      const res = await Promise.race([
        fireGuarded(r),
        new Promise(resolve =>
          setTimeout(() => resolve({ __late: true }), regionDeadline()))
      ]);
      clearTimeout(softNotice);

      done++;
      const secs = ((Date.now() - t0) / 1000).toFixed(0);

      if (res.__late) {
        // Only reached if a call neither returned nor hit its own HTTP timeout —
        // a genuinely dead request. It is still billed; we simply stop waiting.
        onProgress(42 + Math.round(done / total * 14),
          `${name} did not respond in ${Math.round(regionDeadline() / 1000)}s — proceeding without it`);
        return { region: r, name, model: cortex.REGIONS[r]?.model, ms: Date.now() - t0,
                 error: `did not respond within ${Math.round(regionDeadline() / 1000)}s`, timedOut: true };
      }

      onProgress(42 + Math.round(done / total * 14), `${name} in — ${secs}s (${done}/${total})`);
      return res;
    }));

    signals = [...signals, ...fired];
  }
  const live = signals.filter(s => s.text && s.region !== 'prefrontal');

  // ---- 3. JUDGE -------------------------------------------------------------
  onProgress(60, plan.judge ? 'Prefrontal cortex synthesising' : 'Responding');
  let answer, judgeCall, degraded = null, confidence = null;

  // This is conversation, not a report. The craft standard already bans the
  // assistant register; this adds the shape of speech — answer first, no headings
  // on a two-line reply, no bullet lists where a sentence would do.
  const CHAT_REGISTER =
    `\n\n=== THIS IS A CONVERSATION ===\n` +
    `You are talking, not filing a document. Reply the way a sharp colleague replies in a message: ` +
    `answer the actual question first, at the length it deserves — two lines if two lines will do. ` +
    `No headings, no bullet lists, and no bold-labelled sections unless the content genuinely needs ` +
    `structure. Do not restate the question, do not open with a preamble, and do not close with a ` +
    `summary of what you just said.\n\n` +
    `=== FETCH REQUESTS ARE NOT QUESTIONS ===\n` +
    `When the request is to get data — reviews, listings, prices, posts, rankings — deliver the ` +
    `data. Do not ask which listing to target, which URL to use, or whether to proceed: the ` +
    `research has already run and its results are above. Pick the most likely subject, say in one ` +
    `line which one you used, and give the data.\n\n` +
    `Never describe what you are about to do, what you could do, or the steps you took. No "I will ` +
    `now scrape", no "here is my approach", no offering options. The operator wants the finished ` +
    `data, not a proposal to go and get it.\n\n` +
    `Only ask a question when the request is genuinely ambiguous between two real subjects AND the ` +
    `research came back empty — and even then, give whatever was found first.`;

  // Comprehensive: decompose → build each section → integrate, in place of the
  // single synthesis. If the task does not actually split, decomposeBuild returns
  // null and we fall straight through to the normal judge below — so a request
  // that tripped the comprehensive trigger but is really one idea still gets a
  // clean answer, just without the machinery.
  if (plan.decompose) {
    const dec = await decomposeBuild({ question: prompt, evidence, fire, onProgress, register: CHAT_REGISTER });
    if (dec && dec.answer) {
      answer = dec.answer;
      confidence = dec.confidence;
      signals = [...signals, ...dec.signals];
    } else {
      onProgress(58, 'Task did not split — answering as one piece');
    }
  }

  if (!answer && !plan.judge) {
    // Reflex: associative region answers alone, no executive review.
    judgeCall = await fire('associative', `${prompt}${evidence}${CHAT_REGISTER}`, 2000);
    answer = judgeCall.text;
    signals = [...signals, judgeCall];
  } else if (!answer) {
    const signalBlock = live.length
      ? live.map(s => `--- SIGNAL FROM ${s.name.toUpperCase()} (${s.model}) ---\n${s.text}`).join('\n\n')
      : '(No specialist regions responded — reason from what you know and the conversation alone.)';

    const judgePrompt =
      `THE USER ASKED:\n${prompt}${evidence}\n\n${signalBlock}\n\n` +
      `Each layer above did different work: one surfaced what is known, one reasoned out what ` +
      `follows, one attacked the framing. Build ONE answer out of all of them — this is a ` +
      `composite, not a vote. Take the context from the first, the rigour from the second, the ` +
      `blind spot from the third, and carry each into the reply where it earns its place.\n\n` +
      `Where they conflict, resolve it and commit; do not present both sides and let the reader ` +
      `pick. Where a layer is weak or padded, drop it silently. Where evidence was retrieved, ` +
      `ground the answer in it and say where a figure came from. Where it was not, do not manufacture ` +
      `precision — an honest "I would need to pull that" beats an invented number, and this is the ` +
      `one thing that must never slip.\n\n` +
      `Answer the question they actually asked, not the one that is easiest to answer well. ` +
      `Never mention your regions or this process.` +
      CHAT_REGISTER + CONFIDENCE_ASK;

    judgeCall = await fire('prefrontal', judgePrompt, 6000);
    ({ answer, confidence } = splitConfidence(judgeCall.text));

    // If the prefrontal region is unavailable (billing limit, outage), promote a
    // stand-in executive rather than discarding specialist work that succeeded.
    // This is always surfaced in the trace — a degraded answer must never look
    // like a normal one.
    if (!answer && live.length) {
      const acting = await cortex.fire('creative', judgePrompt, {
        extra: context, maxTokens: traits.tokenBudget(6000),
        systemOverride: cortex.systemFor('prefrontal') +
          '\n\nNOTE: You are standing in as executive because the prefrontal region is unavailable. ' +
          'Adopt the executive role fully — judge and commit, do not diverge.'
      });
      if (acting.text) {
        ({ answer, confidence } = splitConfidence(acting.text));
        degraded = `Prefrontal cortex unavailable (${judgeCall.error}). ${cortex.REGIONS.creative.model} acted as executive.`;
        signals.push({ ...acting, region: 'prefrontal', name: 'Creative Cortex (acting executive)' });
      }
    }
  }

  // ---- bounded critique → revise loop (deep and comprehensive) -------------
  // The generate → critique → revise lift, run over whatever the judge or the
  // integration produced. Expected value of control still gates it: if the
  // accounts already converge strongly there is little for an adversarial pass
  // to find, so the loop is skipped and the reason recorded. Otherwise it runs
  // up to two rounds, stopping early the moment the critic has nothing material
  // left. The critic is the creative region — a different model, a hostile role
  // — so the author is never grading its own work.
  if (plan.critique && answer) {
    const interim = finalizeConfidence(confidence, { signals, toolCalls, degraded });
    if (interim.score >= 0.85) {
      confidence = confidence || { unverified: [], disagreements: [] };
      signals.push({ region: 'prefrontal', name: 'Executive (EVC)', model: 'computed',
        text: `Skipped the critique loop: confidence ${Math.round(interim.score * 100)}% — the ` +
              `accounts already converge, so a critique pass is not worth its cost.` });
    } else {
      const loop = await critiqueReviseLoop({
        question: prompt, answer, confidence, fire, onProgress,
        maxRounds: 2, register: CHAT_REGISTER, baseProgress: 78
      });
      answer = loop.answer;
      confidence = loop.confidence;
      signals.push(...loop.rounds);
    }
  }

  if (!answer) {
    const why = signals.map(s => s.error).filter(Boolean)[0] || judgeCall?.error || 'no region responded';
    throw new Error(`The Brain could not think: ${why}. Check your API keys in Settings.`);
  }

  // ---- 4. ENCODE ------------------------------------------------------------
  onProgress(92, 'Encoding episodic memory');

  // Losing regions to the deadline changes what the answer actually is. If every
  // layer was dropped this is a single model talking, not a deliberation, and
  // presenting it identically would be the most dishonest thing the app could do.
  const lost = signals.filter(s => s.timedOut);
  if (lost.length && !degraded) {
    const names = lost.map(s => s.name).join(', ');
    degraded = lost.length >= plan.regions.length
      ? `No region's call completed — every one failed or was still unreturned at the ` +
        `${Math.round(regionDeadline() / 1000)}s backstop (${names}). This is the executive alone, ` +
        `not a deliberation, and should be read as such.`
      : `${names} could not be secured — the call failed or did not return even after a retry, ` +
        `so this region did not contribute to the deliberation.`;
  }

  // Confidence from evidence separation, not the model's say-so; and a check
  // that the answer did not wander off the question (goal neglect).
  confidence = finalizeConfidence(confidence, { signals, toolCalls, degraded });
  const drift = cognition.goalDrift(answer, `${prompt} ${matched.join(' ')}`);

  // Adversarial verify — one gated call, only on high-stakes committed answers.
  // Wrapped so a failure here can never affect the answer the user already has.
  let verification = null;
  if (cognition.worthVerifying({ mode: chosen, pressure: affect.pressure, matched, confidenceScore: confidence?.score })) {
    onProgress(94, 'Adversarial check — trying to break the answer');
    try { verification = await adversarialVerify(answer, prompt); } catch { /* additive only */ }
  }

  const trace = {
    mode: chosen, label: plan.label, ms: Date.now() - t0, degraded, verification,
    memoryGated: gated, matched, toolCalls, confidence,
    drift: drift.drifted ? drift : null,
    affect: { pressure: Number(affect.pressure.toFixed(2)), mode: affect.mode,
              uncertainty: Number(affect.uncertainty.toFixed(2)),
              warnings: affect.mode === 'habitual' ? policy.warnings : [] },
    routing: { novelty: Number(probe.novelty.toFixed(2)), escalated, scope: probe.scope,
               learned: routeInfo ? { source: routeInfo.source, tier: routeInfo.tier,
                                       confidence: routeInfo.confidence, neighbours: routeInfo.neighbours } : null },
    inputRefine,
    lessons: lessonsApplied, attachments: attachments.length,
    knowledge: kb ? { id: kb.id, subject: kb.subject, angles: kb.angles, sources: kb.sources,
                      ms: kb.ms, cached: !!kb.cached, skipped: kb.skipped } : null,
    recalled: recalled.map(m => ({ id: m.id, kind: m.kind, content: m.content, score: Number(m.score.toFixed(3)) })),
    signals: signals.map(s => ({ region: s.region, name: s.name, model: s.model, ms: s.ms, error: s.error, timedOut: !!s.timedOut, text: s.text }))
  };

  db.prepare('INSERT INTO turns(session_id, role, content, mode) VALUES(?,?,?,?)').run(sessionId, 'user', prompt, chosen);
  const turnRow = db.prepare('INSERT INTO turns(session_id, role, content, mode, trace) VALUES(?,?,?,?,?)')
    .run(sessionId, 'brain', answer, chosen, JSON.stringify(trace));
  trace.turnId = Number(turnRow.lastInsertRowid);   // the handle a rating attaches to

  memory.encode({
    kind: 'episodic',
    content: `User asked: ${prompt.slice(0, 600)}\nBrain concluded: ${answer.slice(0, 900)}`,
    importance: importanceOf(prompt, answer),
    session_id: sessionId
  });

  // Promote this System-2 result into the System-1 cache — but only if it passed
  // the quality bar (confident, not degraded, not broken on verify) and is not a
  // live-data answer. This is consolidation in miniature: effortful reasoning that
  // succeeded gets compiled down to automaticity, so the next near-identical ask is
  // instant. Fire-and-forget; never blocks the response.
  if (!attachments.length) {
    try {
      fastpath.store({
        query: prompt, answer, scope: matched[0] || 'general', mode: chosen,
        confidenceScore: confidence?.score, degraded: !!degraded, verdict: verification?.verdict
      });
    } catch { /* caching is a bonus; never let it touch the answer */ }
  }

  // Teach the router: this request was handled at this tier with this quality. Over
  // time the nearest-neighbour vote learns which requests actually need the slow
  // path — the reward/learning loop, off the response path.
  try {
    router.learn({ query: prompt, tier: chosen, quality: confidence?.score, degraded: !!degraded });
  } catch { /* learning is a bonus; never let it touch the answer */ }

  onProgress(100, 'Done');
  return { answer, trace };
}

/* ============================================================================
   EXECUTE — the full expert workflow.
   ============================================================================
   `think` is conversation. `execute` is doing the work, and it follows the
   sequence a senior practitioner actually follows rather than answering on
   first pass:

     1 RECALL     everything the Brain already knows that bears on this
     2 ORIENT     what is the real question, and what would mastery look like
     3 DELIBERATE the three specialist regions work the problem in parallel
     4 DRAFT      the executive produces the work
     5 CRITIQUE   would the best in this field actually ship this
     6 FINALISE   revise to publishable standard
     7 ENCODE     lay down memory

   Roughly 7 model calls. It is slow on purpose — the whole point is that it
   does not shortcut to an answer.
============================================================================ */
async function execute({ sessionId, brief, attachments = [], onProgress = () => {} }) {
  const t0 = Date.now();
  const task = (brief.task || '').trim();
  if (!task) throw new Error('Nothing to execute — the task field is empty.');

  const signals = [];
  const push = (s, label) => { if (s) signals.push({ ...s, name: label || s.name }); };

  // ---- 1. RECALL ------------------------------------------------------------
  onProgress(6, 'Recalling — everything I already know about this');
  const query = [brief.persona, task].filter(Boolean).join(' ');
  // Recall breadth is set by the memoryDepth trait (4 memories → 24).
  const { block: memBlock, recalled } = await memory.contextBlockHybrid(query, { limit: traits.recallLimit() });
  const wm = transcript(workingMemory(sessionId, 6));
  const context = [memBlock, wm].filter(Boolean).join('\n\n');

  // Every region below is fired with the brief baked into its system prompt.
  // Token budgets scale with the rigour trait.
  // Selected skills are the operator's own playbook for this kind of work, so
  // they ride alongside recalled memory in every region's context.
  const methods = skills.promptBlock();

  // Everything the operator has corrected before, for these brands and these
  // methods. This is the part that makes the system improve with use rather
  // than repeat the same mistake at the same confidence forever.
  const activeSkills = skills.selectedNames();
  // extractEntities returns a Set. It has to become an array here or two things
  // break: lessonBlock maps over it, and JSON.stringify turns a Set into {} —
  // so the trace would record no entities and ratings would carry none either.
  const briefEntities = [...memory.extractEntities(query)];
  const { block: lessonsBlock, applied: lessonsApplied } =
    learning.lessonBlock({ entities: briefEntities, skills: activeSkills });
  if (lessonsApplied.length) {
    onProgress(9, `Applying ${lessonsApplied.length} lesson${lessonsApplied.length === 1 ? '' : 's'} from past feedback`);
  }

  // Attached files are primary material — they lead the context so the work is
  // built from what the operator actually handed over, not from something merely
  // similar recalled from memory.
  const filesBlock = documents.promptBlock(attachments);
  if (filesBlock) onProgress(7, `Reading ${attachments.length} attached file${attachments.length === 1 ? '' : 's'}`);

  // Two research passes, both before the regions think. One on the task itself,
  // one on what the attached files are ABOUT — a deck about a competitor should
  // pull that competitor's live position, not just be read in isolation.
  let kb = null, kbFiles = null;
  if (knowledge.enabled()) {
    if (filesBlock) {
      onProgress(9, 'Researching the attached content');
      const q = await documents.researchQuery(attachments).catch(() => null);
      if (q) kbFiles = await knowledge.build(q, { onProgress }).catch(() => null);
    }
    if (knowledge.worthResearching(task)) kb = await knowledge.build(task, { onProgress });
  }

  const fullContext = [filesBlock, context, methods, lessonsBlock,
                       kbFiles?.block || '', kb?.block || ''].filter(Boolean).join('\n\n');

  const fire = (region, prompt, maxTokens = 4000) =>
    cortex.fire(region, prompt, {
      extra: fullContext, maxTokens: traits.tokenBudget(maxTokens),
      systemOverride: cortex.systemFor(region, brief)
    });

  // ---- 2. ORIENT ------------------------------------------------------------
  onProgress(16, 'Orienting — what is actually being asked here');
  const orient = await fire('prefrontal',
    `THE WORK:\n${task}\n\n` +
    `Before doing any of it, orient. In under 250 words:\n` +
    `1. What is the real question behind this request? State it plainly if it differs from what was asked.\n` +
    `2. What would the best practitioner in this field consider that a competent one would miss?\n` +
    `3. What would make this work fail — the specific failure mode, not a generic risk.\n` +
    `4. What do you already know from memory that bears on it?\n\n` +
    `This is your own orientation. Be blunt.`, 1800);
  push(orient, 'Prefrontal Cortex (orientation)');

  const framing = orient.text
    ? `\n\n=== YOUR ORIENTATION ON THIS WORK ===\n${orient.text}`
    : '';

  // ---- 2b. GATHER -----------------------------------------------------------
  // If connectors are attached, the Brain decides what real data it needs and
  // fetches it before reasoning. This is the difference between an informed
  // opinion and a confident guess.
  let evidence = '';
  const toolCalls = [];
  const { menu, tools } = mcp.toolMenu(`${task} ${framing}`);

  if (tools.length) {
    onProgress(22, `Gathering — ${tools.length} relevant tools`);

    const pick = await fire('prefrontal',
      `THE WORK:\n${task}${framing}\n\n=== TOOLS AVAILABLE ===\n${menu}\n\n` +
      `Which of these would materially improve the work? Choose only tools whose output you would ` +
      `actually use — an unnecessary call costs time and money and adds noise. Choosing none is a ` +
      `valid answer if the work is judgement rather than data.\n\n` +
      `Return STRICT JSON only:\n` +
      `{"calls":[{"index":0,"arguments":{...},"why":"one line"}]}\n\n` +
      `Maximum 4 calls. Arguments must match the tool's parameter schema exactly.`, 2000);
    push(pick, 'Prefrontal Cortex (tool selection)');

    const plan = cortex.parseJSON(pick.text || '');
    const chosen = (plan?.calls || []).slice(0, 4);

    for (const [n, c] of chosen.entries()) {
      const t = tools[Number(c.index)];
      if (!t) continue;
      onProgress(24 + n * 4, `Calling ${t.connector} / ${t.name}`);
      const t0c = Date.now();
      const res = await mcp.callTool(t.connectorId, t.name, c.arguments || {});
      toolCalls.push({
        connector: t.connector, tool: t.name, why: c.why || '',
        args: c.arguments || {}, ms: Date.now() - t0c,
        error: res.error || (res.isError ? res.text : null),
        text: res.error ? null : res.text
      });
    }

    const good = toolCalls.filter(c => c.text);
    if (good.length) {
      evidence = '\n\n=== EVIDENCE RETRIEVED (real data — prefer it over assumption) ===\n' +
        good.map(c => `--- ${c.connector} / ${c.tool} ---\n${String(c.text).slice(0, 6000)}`).join('\n\n');
    }
    const failed = toolCalls.filter(c => c.error);
    if (failed.length) {
      evidence += '\n\n=== TOOLS THAT FAILED (do not invent what they would have returned) ===\n' +
        failed.map(c => `- ${c.connector}/${c.tool}: ${c.error}`).join('\n');
    }
  }

  // ---- 3. DELIBERATE --------------------------------------------------------
  onProgress(32, 'Working the problem — three regions in parallel');
  const [analytical, associative, creative] = await Promise.all([
    fire('analytical',
      `THE WORK:\n${task}${framing}${evidence}\n\n` +
      `Work this rigorously. Structure, constraints, sequencing, numbers where they matter, and the ` +
      `logic that has to hold for this to succeed. Name what would have to be true. Flag what cannot ` +
      `be determined without data you do not have.`, 4000),
    fire('associative',
      `THE WORK:\n${task}${framing}${evidence}\n\n` +
      `Bring everything that bears on this: how this is actually done by people who do it well, what ` +
      `precedent exists, what adjacent fields have already solved, what the standard playbook is and ` +
      `where it breaks. Substance over structure.`, 4000),
    fire('creative',
      `THE WORK:\n${task}${framing}${evidence}\n\n` +
      `Find what everyone else will miss. The reframe, the angle nobody pitched, the assumption ` +
      `underneath the request that deserves challenging. At least one genuinely non-obvious move.`, 3000)
  ]);
  push(analytical); push(associative); push(creative);

  const live = [analytical, associative, creative].filter(s => s.text);
  if (!live.length && !orient.text) {
    throw new Error(`No region responded: ${[analytical, associative, creative].map(s => s.error).filter(Boolean)[0] || 'unknown error'}`);
  }

  const signalBlock = live.length
    ? live.map(s => `--- ${s.name.toUpperCase()} ---\n${s.text}`).join('\n\n')
    : '(No specialist input available — work from your orientation and memory.)';

  // ---- 4. DRAFT -------------------------------------------------------------
  onProgress(56, 'Producing the work');
  const draft = await fire('prefrontal',
    `THE WORK:\n${task}${framing}${evidence}\n\n${signalBlock}\n\n` +
    `Now do the work itself. This is the deliverable, not a plan for it and not a description of it — ` +
    `produce the actual thing that was asked for, complete and to the standard you would put your name ` +
    `on. Use the regions' input where it is right and discard it where it is not. Do not mention the ` +
    `regions, this process, or yourself.`, 8000);
  push(draft, 'Prefrontal Cortex (draft)');

  if (!draft.text) throw new Error(`Could not produce the work: ${draft.error || 'no response'}`);

  // ---- 5-6. CRITIQUE → FINALISE (bounded loop) ------------------------------
  // The deliverable is critiqued and revised up to twice, stopping early the
  // moment the critic has nothing material left. The lens is the demanding-
  // practitioner standard this workflow has always used; the loop just lets a
  // second pass catch what a revision introduces, instead of shipping the first
  // revision blind. The critic is the creative region — a different model in a
  // hostile role — so the executive is never grading its own work.
  onProgress(76, 'Critique — would the best in this field ship this');
  let final = draft.text, confidence = null;
  const EXECUTE_LENS =
    ` Judge it as the most demanding practitioner in this field would, someone embarrassed to ship ` +
    `anything less than excellent: where is it generic, asserted without being earned, missing what a ` +
    `master would include, hedged instead of committed, or carrying invented specifics presented as fact?`;
  const loop = await critiqueReviseLoop({
    question: task, answer: draft.text, confidence: null, fire, onProgress,
    maxRounds: 2, register: '', lens: EXECUTE_LENS, baseProgress: 80
  });
  loop.rounds.forEach(r => push(r, r.name));
  if (loop.answer) { final = loop.answer; confidence = loop.confidence; }

  // ---- 7. ENCODE ------------------------------------------------------------
  onProgress(96, 'Encoding what was learned');
  confidence = finalizeConfidence(confidence, { signals, toolCalls, degraded: false });
  const drift = cognition.goalDrift(final, `${task} ${briefEntities.join(' ')}`);

  // Adversarial verify — the flagship workflow always earns the one extra call.
  // Try/catch keeps a verify failure from ever touching the finished work.
  let verification = null;
  if (cognition.worthVerifying({ mode: 'execute', matched: briefEntities, confidenceScore: confidence?.score })) {
    onProgress(97, 'Adversarial check — trying to break the work');
    try { verification = await adversarialVerify(final, task); } catch { /* additive only */ }
  }

  const trace = {
    mode: 'execute', label: 'Execute — full expert workflow', ms: Date.now() - t0,
    degraded: null, toolCalls, skills: activeSkills, confidence, verification,
    drift: drift.drifted ? drift : null,
    entities: briefEntities, lessons: lessonsApplied, attachments: attachments.length,
    knowledge: kb ? { id: kb.id, subject: kb.subject, angles: kb.angles, sources: kb.sources,
                      ms: kb.ms, cached: !!kb.cached, skipped: kb.skipped } : null,
    contentResearch: kbFiles ? { subject: kbFiles.subject, sources: kbFiles.sources,
                                 skipped: kbFiles.skipped } : null,
    recalled: recalled.map(m => ({ id: m.id, kind: m.kind, content: m.content, score: Number(m.score.toFixed(3)) })),
    signals: signals.map(s => ({ region: s.region, name: s.name, model: s.model, ms: s.ms, error: s.error, text: s.text }))
  };

  db.prepare('INSERT INTO turns(session_id, role, content, mode) VALUES(?,?,?,?)').run(sessionId, 'user', task, 'execute');
  const turnRow = db.prepare('INSERT INTO turns(session_id, role, content, mode, trace) VALUES(?,?,?,?,?)')
    .run(sessionId, 'brain', final, 'execute', JSON.stringify(trace));
  trace.turnId = Number(turnRow.lastInsertRowid);   // the handle a rating attaches to

  memory.encode({
    kind: 'episodic',
    content: `Executed as "${(brief.persona || 'expert').slice(0, 90)}": ${task.slice(0, 500)}\nDelivered: ${final.slice(0, 900)}`,
    importance: 0.8,
    session_id: sessionId
  });

  onProgress(100, 'Done');
  return { answer: final, trace };
}

module.exports = { think, execute, MODES, classify };
