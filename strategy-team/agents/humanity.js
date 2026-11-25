// The de-AI layer: a DETERMINISTIC detector for machine-written prose.
//
// Why this is code and not a prompt. "Do not sound like AI" is the single
// instruction a language model is least able to follow, because the tells are
// its own defaults — it cannot see them from the inside any more than an accent
// is audible to its owner. Asking the writer nicely produces text that still
// opens with "In today's fast-paced landscape", still hedges every claim, still
// lands every paragraph on three sentences, and still reaches for "delve",
// "robust" and "seamless". Every model in the roster does this, and the ones
// that do it least still do it enough to fail a human reader.
//
// So the check is mechanical and runs at zero token cost over the finished
// draft. It returns EXACT offending spans — the word, the sentence it sits in,
// the section it came from — and those spans are handed to the editing agent as
// a numbered fix list. A model that cannot notice its own tell can absolutely
// fix a tell someone else points at, which is the whole design.
//
// The detector runs twice: once on the writer's draft to build the fix list, and
// again on the edited text to confirm the fixes actually landed. The second run
// is what makes this a control rather than a suggestion — a rewrite that swapped
// "delve into" for "dive into" is caught rather than congratulated.

// ---- 1. LEXICAL TELLS -------------------------------------------------------
//
// Words and phrases whose frequency in LLM output is wildly out of proportion to
// their frequency in human writing. Grouped by why they are a tell, because the
// fix differs: a thesaurus swap fixes a vocabulary tell, but a "not just X, it's
// Y" construction has to be rewritten as a sentence.
//
// `w` entries match on word boundaries. Severity: 3 = unmistakable machine tell,
// 2 = strong, 1 = suspicious in volume. Some of these are perfectly good English
// words — "crucial", "significant" — which is exactly why they are scored by
// DENSITY below rather than banned outright at first sight.
const LEXICON = [
  // --- the unmistakable ones. One occurrence is one too many. ---
  { w: 'delve',           s: 3, why: 'The single most recognised LLM word. Never use it.' },
  { w: 'delving',         s: 3, why: 'As above.' },
  { w: 'tapestry',        s: 3, why: 'Machine metaphor. No human writes "a rich tapestry of".' },
  { w: 'testament to',    s: 3, why: 'Machine cliché for "proves" or "shows".' },
  { w: 'navigating the',  s: 3, why: '"Navigating the landscape/complexities" is pure LLM filler.' },
  { w: 'in the realm of', s: 3, why: 'Say "in" or name the field.' },
  { w: 'realm of',        s: 3, why: 'As above.' },
  { w: 'embark on',       s: 3, why: 'Machine grandiosity for "start".' },
  { w: 'embark upon',     s: 3, why: 'As above.' },
  { w: 'unlock the',      s: 3, why: '"Unlock the potential/power of" — marketing-bot phrasing.' },
  { w: 'unleash',         s: 3, why: 'As above.' },
  { w: 'ever-evolving',   s: 3, why: 'Machine filler adjective.' },
  { w: 'ever-changing',   s: 3, why: 'As above.' },
  { w: 'fast-paced',      s: 3, why: '"In today\'s fast-paced world" is the canonical AI opener.' },
  { w: 'in today\'s',     s: 3, why: 'Canonical AI opener. Delete and start with the actual point.' },
  { w: 'in conclusion',   s: 3, why: 'Nobody writes this outside a school essay. Just conclude.' },
  { w: 'it is worth noting', s: 3, why: 'If it were worth noting you would have noted it.' },
  { w: 'it\'s worth noting', s: 3, why: 'As above.' },
  { w: 'it is important to note', s: 3, why: 'As above.' },
  { w: 'dive into',       s: 3, why: 'Machine transition. So is "let\'s dive in".' },
  { w: 'deep dive',       s: 3, why: 'As above.' },
  { w: 'game-changer',    s: 3, why: 'Dead metaphor, heavily over-produced by models.' },
  { w: 'game changer',    s: 3, why: 'As above.' },
  { w: 'best-in-class',   s: 3, why: 'Unfalsifiable brochure claim. Say what it does.' },
  { w: 'cutting-edge',    s: 3, why: 'As above.' },
  { w: 'state-of-the-art', s: 3, why: 'As above.' },
  { w: 'the world of',    s: 3, why: '"The world of X" — filler. Just say X.' },
  { w: 'when it comes to', s: 3, why: 'Machine transition. Rewrite the sentence to start with the subject.' },
  { w: 'that being said', s: 3, why: 'Machine hinge. Use "but" or start a new sentence.' },
  { w: 'at the end of the day', s: 3, why: 'Filler.' },
  { w: 'a myriad of',     s: 3, why: '"Myriad" takes no "of", and either way it is machine vocabulary.' },
  { w: 'plethora',        s: 3, why: 'Machine vocabulary. Say "many" or give the number.' },
  { w: 'multifaceted',    s: 3, why: 'Machine adjective.' },
  { w: 'holistic',        s: 3, why: 'Machine adjective, unless it is genuinely a term of art here.' },
  { w: 'paradigm shift',  s: 3, why: 'Dead metaphor.' },
  { w: 'synergy',         s: 3, why: 'Consultancy filler.' },
  { w: 'synergies',       s: 3, why: 'As above.' },
  { w: 'as an ai',        s: 3, why: 'Model self-reference has leaked into the draft. Remove entirely.' },
  { w: 'language model',  s: 3, why: 'Model self-reference. Remove.' },
  { w: 'i cannot',        s: 3, why: 'Assistant voice has leaked into the copy.' },
  { w: 'certainly!',      s: 3, why: 'Assistant voice. Remove.' },
  { w: 'let\'s explore',  s: 3, why: 'Assistant voice.' },
  { w: 'let us explore',  s: 3, why: 'Assistant voice.' },
  { w: 'in this article, we will', s: 3, why: 'Never announce the article inside the article.' },
  { w: 'this article will', s: 3, why: 'As above.' },
  { w: 'this blog will',  s: 3, why: 'As above.' },
  { w: 'we will explore', s: 3, why: 'As above.' },

  // --- strong tells. Occasional use is survivable; repetition is not. ---
  { w: 'leverage',        s: 2, why: 'Say "use". Reserve "leverage" for finance.' },
  { w: 'leveraging',      s: 2, why: 'As above.' },
  { w: 'harness',         s: 2, why: 'Say "use".' },
  { w: 'harnessing',      s: 2, why: 'As above.' },
  { w: 'utilise',         s: 2, why: 'Say "use".' },
  { w: 'utilize',         s: 2, why: 'Say "use".' },
  { w: 'seamless',        s: 2, why: 'Over-produced. Say what actually happens without friction.' },
  { w: 'seamlessly',      s: 2, why: 'As above.' },
  { w: 'robust',          s: 2, why: 'Over-produced adjective. Say what makes it strong.' },
  { w: 'elevate',         s: 2, why: 'Marketing-bot verb. Say "improve" and by how much.' },
  { w: 'elevating',       s: 2, why: 'As above.' },
  { w: 'streamline',      s: 2, why: 'Over-produced. Name the step being removed.' },
  { w: 'empower',         s: 2, why: 'Over-produced. Say what the reader can now do.' },
  { w: 'transformative',  s: 2, why: 'Unfalsifiable. Give the change and the number.' },
  { w: 'revolutionise',   s: 2, why: 'As above.' },
  { w: 'revolutionize',   s: 2, why: 'As above.' },
  { w: 'unparalleled',    s: 2, why: 'Unfalsifiable superlative.' },
  { w: 'unwavering',      s: 2, why: 'Brochure adjective.' },
  { w: 'meticulous',      s: 2, why: 'Brochure adjective.' },
  { w: 'meticulously',    s: 2, why: 'As above.' },
  { w: 'bespoke',         s: 2, why: 'Over-produced unless the trade genuinely uses it.' },
  { w: 'curated',         s: 2, why: 'Over-produced outside museums.' },
  { w: 'vibrant',         s: 2, why: 'Over-produced adjective.' },
  { w: 'pivotal',         s: 2, why: 'Over-produced. Say why it matters.' },
  { w: 'crucial',         s: 2, why: 'Over-produced intensifier.' },
  { w: 'vital',           s: 2, why: 'Over-produced intensifier.' },
  { w: 'paramount',       s: 2, why: 'Over-produced intensifier.' },
  { w: 'underscore',      s: 2, why: 'Machine verb for "shows".' },
  { w: 'underscores',     s: 2, why: 'As above.' },
  { w: 'showcasing',      s: 2, why: 'Machine verb. Say "showing" or name the thing.' },
  { w: 'boasts',          s: 2, why: 'Brochure verb. Say "has".' },
  { w: 'nestled',         s: 2, why: 'Travel-brochure verb.' },
  { w: 'treasure trove',  s: 2, why: 'Dead metaphor.' },
  { w: 'landscape of',    s: 2, why: '"The X landscape" — filler noun.' },
  { w: 'in the ever',     s: 2, why: 'Start of "in the ever-evolving landscape of".' },
  { w: 'furthermore',     s: 2, why: 'Machine connective. Use "and", or start a new sentence.' },
  { w: 'moreover',        s: 2, why: 'As above.' },
  { w: 'additionally',    s: 2, why: 'As above.' },
  { w: 'consequently',    s: 2, why: 'Machine connective. Use "so".' },
  { w: 'nevertheless',    s: 2, why: 'Machine connective. Use "but" or "even so".' },
  { w: 'notably',         s: 2, why: 'Machine connective.' },
  { w: 'importantly',     s: 2, why: 'Machine connective.' },
  { w: 'ultimately',      s: 2, why: 'Machine connective.' },
  { w: 'essentially',     s: 2, why: 'Machine hedge.' },
  { w: 'fundamentally',   s: 2, why: 'Machine hedge.' },
  { w: 'arguably',        s: 2, why: 'Machine hedge.' },
  { w: 'aims to',         s: 2, why: 'Hedge. Say what it does.' },
  { w: 'seeks to',        s: 2, why: 'As above.' },
  { w: 'serves as',       s: 2, why: 'Machine copula. Say "is".' },
  { w: 'plays a role',    s: 2, why: 'Say what it actually does.' },
  { w: 'plays a crucial role', s: 3, why: 'Canonical machine sentence. Rewrite entirely.' },
  { w: 'plays a vital role', s: 3, why: 'As above.' },
  { w: 'a wide range of', s: 2, why: 'Filler. Give the range.' },
  { w: 'a variety of',    s: 2, why: 'Filler. Name them or give the number.' },
  { w: 'various',         s: 1, why: 'Vague. Name them.' },
  { w: 'numerous',        s: 1, why: 'Vague. Give the number.' },
  { w: 'significant',     s: 1, why: 'Vague intensifier. Give the figure.' },
  { w: 'comprehensive',   s: 1, why: 'Self-praise. Let the content be comprehensive.' },
  { w: 'cater to',        s: 1, why: 'Over-produced.' },
  { w: 'ensure',          s: 1, why: 'Over-produced in volume.' },
  { w: 'enhance',         s: 1, why: 'Over-produced. Say "improve" and quantify.' },
  { w: 'facilitate',      s: 1, why: 'Say "help" or name the action.' },
  { w: 'optimal',         s: 1, why: 'Over-produced unless it is a measured optimum.' },
  { w: 'key',             s: 1, why: 'Over-produced as an adjective ("key factor", "key benefit").' }
];

// Structural constructions — these need a sentence rewrite, not a word swap.
const CONSTRUCTIONS = [
  { re: /\bit'?s not (just|only) [^.,;]{2,60},? it'?s\b/gi, s: 3,
    why: '"It\'s not just X, it\'s Y" — the most over-produced LLM sentence shape. Rewrite as a plain statement.' },
  { re: /\bnot only [^.,;]{2,60},? but also\b/gi, s: 3,
    why: '"Not only X but also Y" — machine construction. Split into two sentences or use "and".' },
  { re: /\bwhether you'?re [^.,;]{2,60} or\b/gi, s: 3,
    why: '"Whether you\'re X or Y" — machine audience-hedge opener. Address one reader.' },
  { re: /\bfrom [^.,;]{2,40} to [^.,;]{2,40}, /gi, s: 2,
    why: '"From X to Y, ..." — machine scene-setting opener. Start with the point.' },
  { re: /\bmore than just\b/gi, s: 3,
    why: '"More than just X" — machine construction.' },
  { re: /\bin an era (where|of)\b/gi, s: 3,
    why: '"In an era where..." — machine opener.' },
  { re: /\bas we (move|look) (forward|ahead|into)\b/gi, s: 3,
    why: 'Machine closer.' },
  { re: /\bthe key (is|to) (understanding|remember)/gi, s: 2,
    why: 'Machine summarising tic.' },
  { re: /\bby (understanding|leveraging|embracing) [^.,;]{2,60}, you can\b/gi, s: 3,
    why: '"By doing X, you can Y" — machine payoff sentence.' },
  { re: /\bremember,? (that )?\b/gi, s: 2,
    why: 'Assistant voice addressing the reader as a student.' },
  { re: /\bhere'?s (the thing|what|why|how)\b/gi, s: 2,
    why: 'Blog-bot hook. Cut it and make the point.' },
  { re: /\bthink of it (as|like)\b/gi, s: 2,
    why: 'Machine analogy scaffold.' },
  { re: /\bthe short answer is\b/gi, s: 2,
    why: 'Assistant voice.' },
  { re: /\blet'?s (take a look|break (it|this) down|get started)\b/gi, s: 3,
    why: 'Assistant voice.' },
  // Emoji and decorative bullets in body copy read as generated content.
  { re: /[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/gu, s: 2,
    why: 'Emoji in body copy. Remove unless the brand voice explicitly uses them.' },
  // The "🔑 Key Takeaways" / "✨" style headers models add unprompted.
  { re: /\bkey takeaways?\b/gi, s: 2,
    why: '"Key takeaways" box is a machine-content signature. Fold the substance into the prose.' }
];

// ---- 2. TEXT EXTRACTION -----------------------------------------------------
//
// The agent output is the standard { summary, sections[] } shape. Only PROSE is
// judged: a table of keyword volumes is not meant to read like a person, and
// scoring it would drown the real findings. Headings are judged separately for
// the parallel-structure tell.
function proseOf(output) {
  const out = { prose: [], headings: [], tables: 0 };
  if (!output || !Array.isArray(output.sections)) return out;
  for (const s of output.sections) {
    if (s.heading) out.headings.push(String(s.heading));
    if (s.text) out.prose.push({ heading: s.heading || '', text: String(s.text) });
    else if (Array.isArray(s.bullets)) out.prose.push({ heading: s.heading || '', text: s.bullets.join('\n') });
    else if (s.table) out.tables++;
  }
  return out;
}

const allText = output => proseOf(output).prose.map(p => p.text).join('\n\n');

// Word count over prose only, with markdown/HTML stripped — this is the number
// the brief's word count is enforced against, so it has to mean what a client
// means by it: words a reader reads.
function wordCount(text) {
  return String(text || '')
    .replace(/<[^>]+>/g, ' ')
    .replace(/https?:\/\/\S+/g, ' ')
    .replace(/[#*_`>|]/g, ' ')
    .split(/\s+/)
    .filter(w => /[a-z0-9]/i.test(w))
    .length;
}

// Split into sentences without a dependency. Abbreviations are protected first
// so "Dr. Rao said" is not read as two sentences — otherwise the rhythm stats
// below are computed on fragments and every draft looks staccato.
const ABBR = /\b(mr|mrs|ms|dr|prof|sr|jr|st|vs|etc|e\.g|i\.e|inc|ltd|co|no|fig|approx|est)\./gi;
function sentences(text) {
  const guarded = String(text || '').replace(ABBR, m => m.replace('.', ''));
  return guarded
    .split(/(?<=[.!?])[\s\n]+(?=[A-Z0-9"'“])/)
    .map(s => s.replace(//g, '.').trim())
    .filter(s => s.length > 1);
}

// ---- 3. RHYTHM ---------------------------------------------------------------
//
// The most reliable statistical tell, and the one no word list catches. Human
// prose varies sentence length constantly — a 4-word sentence lands after a
// 34-word one. Models converge on a narrow band, typically 15–22 words, and hold
// it for a whole article. The measure is the coefficient of variation of
// sentence length: human feature writing sits around 0.55–0.75, generated prose
// commonly falls under 0.40.
function rhythm(text) {
  const lens = sentences(text).map(s => s.split(/\s+/).filter(Boolean).length).filter(n => n > 0);
  if (lens.length < 6) return { n: lens.length, mean: 0, cv: 1, short: 0, long: 0, enough: false };
  const mean = lens.reduce((a, b) => a + b, 0) / lens.length;
  const sd = Math.sqrt(lens.reduce((a, b) => a + (b - mean) ** 2, 0) / lens.length);
  return {
    n: lens.length,
    mean: Math.round(mean * 10) / 10,
    cv: Math.round((sd / (mean || 1)) * 1000) / 1000,
    short: lens.filter(n => n <= 6).length,     // deliberate short sentences
    long: lens.filter(n => n >= 30).length,     // deliberate long ones
    enough: true
  };
}

// Paragraph uniformity — the "every paragraph is exactly three sentences" tic.
function paragraphShape(text) {
  const paras = String(text || '').split(/\n{2,}/).map(p => p.trim()).filter(p => p.length > 40);
  if (paras.length < 4) return { n: paras.length, uniform: false, mode: 0, modeShare: 0 };
  const counts = paras.map(p => sentences(p).length);
  const freq = {};
  for (const c of counts) freq[c] = (freq[c] || 0) + 1;
  const [mode, hits] = Object.entries(freq).sort((a, b) => b[1] - a[1])[0];
  const share = hits / counts.length;
  return { n: paras.length, uniform: share >= 0.6, mode: Number(mode), modeShare: Math.round(share * 100) };
}

// Heading parallelism — models write "Understanding X / Choosing Y / Maximising
// Z" because the pattern is cheap. A human writes to the section's content.
function headingShape(headings) {
  const hs = (headings || []).filter(h => h && h.length > 3);
  if (hs.length < 4) return { n: hs.length, parallel: false, share: 0, pattern: '' };
  const firstWord = h => (h.trim().split(/\s+/)[0] || '').toLowerCase().replace(/[^a-z]/g, '');
  const ing = hs.filter(h => /ing$/.test(firstWord(h))).length;
  const how = hs.filter(h => /^how\b/i.test(h.trim())).length;
  const share = Math.max(ing, how) / hs.length;
  return {
    n: hs.length, parallel: share >= 0.5, share: Math.round(share * 100),
    pattern: ing >= how ? 'gerund-initial ("Understanding…", "Choosing…")' : '"How to…" repeated'
  };
}

// ---- 4. THE SCAN -------------------------------------------------------------
const escapeRe = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// Find every lexical hit, with the sentence it sits in so the fix is actionable.
function lexicalHits(prose, extraBanned = []) {
  const hits = [];
  const extras = (extraBanned || [])
    .map(w => String(w || '').trim().toLowerCase())
    .filter(Boolean)
    .map(w => ({ w, s: 3, why: 'On the brief\'s banned-terms list — this brand never uses this word.' }));

  for (const { heading, text } of prose) {
    const sents = sentences(text);
    for (const entry of [...LEXICON, ...extras]) {
      // \b fails on entries containing an apostrophe or hyphen at the edge, so
      // the boundary is asserted with a lookaround on word characters instead.
      const re = new RegExp(`(?<![a-z0-9])${escapeRe(entry.w)}(?![a-z0-9])`, 'gi');
      const found = text.match(re);
      if (!found) continue;
      const where = sents.find(s => re.test(s) || new RegExp(escapeRe(entry.w), 'i').test(s)) || '';
      hits.push({
        kind: 'lexical', term: entry.w, count: found.length, severity: entry.s,
        why: entry.why, section: heading,
        example: where.slice(0, 220)
      });
    }
    for (const c of CONSTRUCTIONS) {
      const found = text.match(c.re);
      if (!found) continue;
      const where = sents.find(s => { c.re.lastIndex = 0; return c.re.test(s); }) || found[0];
      hits.push({
        kind: 'construction', term: String(found[0]).slice(0, 60), count: found.length,
        severity: c.s, why: c.why, section: heading, example: String(where).slice(0, 220)
      });
    }
  }
  // Merge the same term across sections into one finding with a total count —
  // twelve separate rows for "leverage" is a worse fix list than one row saying
  // it appears twelve times.
  const merged = new Map();
  for (const h of hits) {
    const k = `${h.kind}:${h.term.toLowerCase()}`;
    const prev = merged.get(k);
    if (prev) { prev.count += h.count; prev.sections.add(h.section); }
    else merged.set(k, { ...h, sections: new Set([h.section]) });
  }
  return [...merged.values()]
    .map(h => ({ ...h, sections: [...h.sections].filter(Boolean).slice(0, 6) }))
    .sort((a, b) => (b.severity * b.count) - (a.severity * a.count));
}

/* Score the draft 0–100, where 100 is "reads as written by a person".

   The score is a deduction from 100 rather than a sum of positives, because
   sounding human is the default state of good prose and every tell is damage
   done to it. The weights were set so that a draft with a handful of severity-1
   words still passes (those are real English words), while any severity-3 tell,
   or flat rhythm, drops it below the 85 threshold the editor is held to. */
function score({ hits, rhythmStats, paras, headings, words }) {
  let penalty = 0;
  const notes = [];

  // Lexical damage, normalised per 1,000 words so a 3,000-word piece is not
  // punished simply for being long.
  const per1k = words > 0 ? 1000 / words : 1;
  const lexPenalty = hits.reduce((a, h) => a + (h.severity ** 2) * h.count, 0) * per1k * 0.9;
  penalty += Math.min(55, lexPenalty);
  if (lexPenalty > 4) notes.push(`Machine vocabulary: ${hits.reduce((a, h) => a + h.count, 0)} flagged terms across ${hits.length} distinct tells.`);

  // Rhythm.
  if (rhythmStats.enough) {
    if (rhythmStats.cv < 0.30) { penalty += 22; notes.push(`Sentence rhythm is mechanical (variation ${rhythmStats.cv}; human writing sits near 0.6). Every sentence is roughly ${rhythmStats.mean} words.`); }
    else if (rhythmStats.cv < 0.42) { penalty += 12; notes.push(`Sentence rhythm is flat (variation ${rhythmStats.cv}; target above 0.55).`); }
    else if (rhythmStats.cv < 0.52) { penalty += 5; notes.push(`Sentence rhythm is slightly even (variation ${rhythmStats.cv}).`); }
    if (rhythmStats.short === 0 && rhythmStats.n > 25) { penalty += 6; notes.push('Not one short sentence in the whole piece. People write short sentences for emphasis.'); }
  }

  // Paragraph uniformity.
  if (paras.uniform) { penalty += 9; notes.push(`${paras.modeShare}% of paragraphs are exactly ${paras.mode} sentences long — a machine signature.`); }

  // Heading parallelism.
  if (headings.parallel) { penalty += 7; notes.push(`${headings.share}% of headings follow the same pattern: ${headings.pattern}.`); }

  const value = Math.max(0, Math.round(100 - penalty));
  return { value, notes };
}

// The public entry point. Returns everything the editing agent needs, and
// everything the UI needs to show why.
function analyse(output, opts = {}) {
  const { prose, headings, tables } = proseOf(output);
  const text = prose.map(p => p.text).join('\n\n');
  const words = wordCount(text);
  const hits = lexicalHits(prose, opts.bannedTerms);
  const rhythmStats = rhythm(text);
  const paras = paragraphShape(text);
  const heads = headingShape(headings);
  const { value, notes } = score({ hits, rhythmStats, paras, headings: heads, words });

  return {
    score: value,
    pass: value >= (opts.threshold || 85),
    words, tables,
    rhythm: rhythmStats,
    paragraphs: paras,
    headings: heads,
    hits,
    notes,
    // Severity-3 findings are the ones that must be zero before the piece ships.
    blocking: hits.filter(h => h.severity === 3)
  };
}

/* Render the analysis as the fix list handed to the editing agent.

   Deliberately imperative and specific. "Make it sound more human" produces a
   reshuffle; "the word 'delve' appears 4 times, here is one of the sentences,
   rewrite each occurrence" produces a fix. */
function fixList(a, opts = {}) {
  if (!a || (a.pass && !a.hits.length)) {
    return 'MACHINE-TELL SCAN: the draft is clean — no lexical tells, and the rhythm and structure read as human. Preserve that while you edit; do not introduce any of the banned vocabulary.';
  }
  const lines = [
    `MACHINE-TELL SCAN — the draft scored ${a.score}/100 for reading as human-written (${opts.threshold || 85} is the pass mark, and this piece must ship at or above it).`,
    `Measured over ${a.words.toLocaleString()} words of prose.`,
    '',
    'THESE ARE MECHANICAL FINDINGS FROM A DETERMINISTIC SCAN OF YOUR OWN TEXT, NOT OPINIONS. Every one of them must be fixed. Fixing a tell means rewriting the sentence so the idea survives and the tell does not — never swapping one flagged word for another flagged word, and never simply deleting the sentence and losing the point it made.',
    ''
  ];

  if (a.hits.length) {
    lines.push('1. VOCABULARY AND CONSTRUCTIONS TO REMOVE — every occurrence:');
    for (const h of a.hits.slice(0, 60)) {
      const mark = h.severity === 3 ? 'MUST FIX' : h.severity === 2 ? 'fix' : 'reduce';
      lines.push(`   • "${h.term}" — ${h.count}× [${mark}]. ${h.why}`);
      if (h.example) lines.push(`     seen in: "${h.example}"`);
    }
    if (a.hits.length > 60) lines.push(`   • …and ${a.hits.length - 60} further flagged terms — apply the same treatment throughout.`);
    lines.push('');
  }

  if (a.notes.length) {
    lines.push('2. STRUCTURAL FINDINGS:');
    for (const n of a.notes) lines.push(`   • ${n}`);
    lines.push('');
  }

  lines.push('3. HOW TO FIX THE RHYTHM (this is what separates human copy from generated copy):');
  lines.push('   • Vary sentence length deliberately. Follow a long, clause-heavy sentence with a short one. Four words is a sentence.');
  lines.push('   • Vary paragraph length too — a one-sentence paragraph is legitimate and lands harder than a padded three.');
  lines.push('   • Let sentences begin differently: with the subject, with a subordinate clause, with a date, with a number, with "But".');
  lines.push('   • Prefer the concrete noun to the abstract one, the active verb to the nominalisation, and the specific figure to the vague intensifier.');
  lines.push('   • Cut every connective that only signals structure ("furthermore", "additionally", "in conclusion"). The logic should carry the reader, not the signposts.');
  lines.push('   • Say things once. A model restates its own point; a writer trusts the reader.');
  lines.push('');
  lines.push('Return the COMPLETE corrected text, not a list of the changes you made.');
  return lines.join('\n');
}

module.exports = {
  analyse, fixList, wordCount, sentences, rhythm, proseOf, allText,
  LEXICON, CONSTRUCTIONS
};
