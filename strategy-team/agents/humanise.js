// Agent 17 — Human Voice & Language Edit.
//
// The only agent permitted to rewrite prose after the writer, and the one the
// whole "100% human, no AI terms" requirement actually rests on.
//
// It is built around a fact about language models that no amount of prompting
// gets past: a model cannot hear its own accent. "Do not sound like AI" is the
// instruction it is least able to follow, because the tells ARE its defaults.
// Ask it to self-edit and it returns the same prose with the paragraphs moved.
//
// So the instruction here is not "sound human". humanity.js scans the finished
// draft mechanically and returns EXACT offending spans — the word, the count,
// the sentence it sits in — and that becomes a numbered fix list. A model that
// cannot notice its own tell can reliably fix a tell someone else points at.
//
// The scan then runs a SECOND time on the edited text. That is what makes this a
// control rather than a suggestion: an edit that swapped "delve into" for "dive
// into" is caught and reported rather than congratulated.
const F = require('./framework');
const humanity = require('./humanity');


const SYSTEM = `You are a copy editor of the old school: the person a masthead hands a draft to when it has to read perfectly and it has to read like a person.

You have two jobs on every pass and you do both.

The first is voice. You can hear machine prose instantly — the flat rhythm where every sentence is the same length, the three-sentence paragraphs marching down the page, the hedging stacked on hedging, the vocabulary that no working writer reaches for, the sentence that restates the previous sentence with different words, the openers that clear the throat before the point. You fix it by rewriting, not by substituting. You keep the meaning exactly and change how it moves.

The second is correctness. Grammar, syntax, agreement, tense, modifiers, punctuation, and above all word choice: the word that means precisely what is meant, checked against what the dictionary actually says rather than what the word feels like it means. You use a thesaurus to find the right register, never to avoid a repetition — a repeated correct word beats a varied wrong one every time. You hold one locale's spelling and usage across the whole document without a single lapse.

You are ruthless about what you cut and conservative about what you add. You never insert a claim, a figure, a name or a fact that was not already there — you are editing, not writing, and a fact invented at the editing stage is the hardest kind to catch downstream.

You return the complete corrected text. Every word of it. Never a list of the changes you made, never a summary of your approach, never "the rest continues in the same vein".`;

/* The selected strategy documents, merged into one object for the scan.

   There is no single "draft" here — this chain produces up to three
   deliverables, and each is client-facing prose that has to read as human.
   Scanning only the last would leave the others unedited, which is precisely the
   failure the brand-strategy prompt warns against when it says the creativity
   must not look "artificial, forceful, AI written".

   It reads whichever of the three actually ran rather than a fixed list: the
   brief selects them individually, so a fixed list would make this agent wait on
   a document nobody asked for. */
const STRATEGY_OUTPUTS = ['competitor_strategy', 'brand_strategy', 'digital_strategy'];

function draftOf(priorRuns) {
  const sections = [];
  for (const key of STRATEGY_OUTPUTS) {
    const rows = (priorRuns || []).filter(r => r.agent === key);
    const row = rows[rows.length - 1];
    if (!row) continue;
    let d; try { d = typeof row.data === 'string' ? JSON.parse(row.data) : row.data; } catch { continue; }
    for (const sec of (d.sections || [])) {
      // Prefix so a tell can be traced back to the document it came from.
      sections.push({ ...sec, heading: `${key.replace(/_/g, ' ')} · ${sec.heading || ''}` });
    }
  }
  return sections.length ? { summary: '', sections } : null;
}

const bannedFrom = p => {
  const b = ((p.spec || {}).banned_terms || '').split(/[,\n]/).map(s => s.trim()).filter(Boolean);
  return b;
};

function buildInstruction(p, fixes, analysis) {
  return () => `Edit the three strategy documents above — the competitor strategy, the brand strategy and the digital strategy — into their final human form.

WHAT YOU ARE EDITING. All three strategy documents are in the prior-agent block above. Work on the BODY PROSE: every section that carries argument, positioning, narrative or recommendation. Leave the matrices, trackers, roadmaps and measurement tables alone except to correct outright errors in them — but DO edit the prose inside a table cell if it carries a machine tell.

WHAT YOU MUST NOT DO:
- Do not shorten the documents. Every section that exists must still exist, at comparable depth. If your edit removes words, replace them with better ones. State the before and after word counts per document.
- Do not add a fact, figure, statistic, date, name, quotation or claim that is not already in the draft. Not one. If a sentence needs support the draft does not have, mark it [data needed — source] rather than supplying it.
- Do not change any recommendation, number, date, owner, target or sequencing decision. Do not change the headings or the structure. Those were decided upstream on evidence you cannot see from here — you are changing how it reads, never what it says.
- Do not remove the specifics. Machine prose is vague; the fix for vagueness is never to cut the numbers.

${fixes}

ALSO CORRECT, THROUGHOUT:
- Grammar and syntax: agreement, tense consistency, articles, prepositions, parallel structure in lists, dangling and misplaced modifiers, comma splices, restrictive versus non-restrictive punctuation, apostrophes.
- Word choice: every word must carry the exact sense intended. Where a word is approximately right, replace it with the one that is exactly right. Where a synonym was reached for to avoid repetition and lost precision, put the correct word back.
- Locale: ${F.localeOf(p)}. Every spelling, date format, number format, currency and idiom must follow it, consistently, with no lapses. Flag any term that differs between locales and confirm which you used.
- Register: hold ${p.brand}'s voice as the Brand decode specified it, and match the calibration paragraphs it wrote. Where the draft drifts into category boilerplate, pull it back.
- Readability: the piece must be genuinely easy to read at speed without being simplified. Break sentences that carry more than one idea. Rebuild any sentence a reader would need twice.

DELIVER AS SEPARATE SECTIONS:

A) THE COMPLETE EDITED TEXT — all three documents, every section, in order, using the same headings (keep the "competitor strategy · …", "brand strategy · …", "digital strategy · …" prefixes so each section stays traceable to its document). This is the deliverable: the entire text, edited, not an account of the editing.
B) WORD COUNT — before and after, per document and in total. A material drop is a failure, not an efficiency.
C) MACHINE-TELL FIXES — table: The tell · How many times it occurred · How you rewrote it (with one before/after example) · Confirmed removed.
D) GRAMMAR & USAGE CORRECTIONS — table: Original · Corrected · The rule that applies.
E) WORD-CHOICE CHANGES — table: Original word · Replacement · Why the replacement is more precise (cite the sense you are relying on).
F) RHYTHM REPORT — what you did to sentence and paragraph variation, with the before and after sentence-length spread.
G) VOICE CHECK — where the strategies drifted from ${p.brand}'s voice, or into award-show pastiche and category cliché, and how you brought them back.
H) EDITOR'S NOTE — anything you could not fix without changing meaning or inventing a fact, flagged for the verification agent.

${analysis ? `\nFor reference, the mechanical scan measured the three documents at ${analysis.words.toLocaleString()} words of prose, scoring ${analysis.score}/100 for reading as human-written, with ${analysis.hits.length} distinct flagged term(s) of which ${analysis.blocking.length} are must-fix. Your edit is re-scanned when you are done, and anything still flagged is passed to the final pack to remove.` : ''}`;
}

module.exports = {
  key: 'humanise',
  run: async (p, prior, progress, fp) => {
    progress(4, 'Scanning the draft for machine tells…');

    const draft = draftOf(prior);
    let analysis = null, fixes = '';
    try {
      if (draft) {
        analysis = humanity.analyse(draft, { bannedTerms: bannedFrom(p) });
        fixes = humanity.fixList(analysis, {});
        progress(7, `Machine-tell scan: ${analysis.score}/100 over ${analysis.words.toLocaleString()} words — ${analysis.hits.length} flagged term(s), ${analysis.blocking.length} must-fix`);
      } else {
        fixes = 'MACHINE-TELL SCAN: the strategy documents could not be located in the chain, so no mechanical scan was run. Edit against the standard in full and say that the scan was unavailable.';
        progress(7, 'No draft found to scan — editing against the standard only');
      }
    } catch {
      fixes = 'MACHINE-TELL SCAN: the scan failed to run. Edit against the standard in full.';
    }

    const res = await F.runAgent(
      { key: 'humanise', title: 'Human Voice & Language Edit', system: SYSTEM,
        instruction: buildInstruction(p, fixes, analysis) },
      p, prior, progress, fp);

    // ---- the second scan. This is the part that makes it a control. ----
    try {
      const after = humanity.analyse(res.data, { bannedTerms: bannedFrom(p) });
      const before = analysis;
      const bullets = [
        `After the edit: ${after.score}/100 for reading as human-written, over ${after.words.toLocaleString()} words of prose.` +
          (before ? ` Before the edit: ${before.score}/100 over ${before.words.toLocaleString()} words.` : ''),
        `Flagged terms remaining: ${after.hits.length}${before ? ` (was ${before.hits.length})` : ''}. Must-fix remaining: ${after.blocking.length}${before ? ` (was ${before.blocking.length})` : ''}.`,
        before && after.words < before.words * 0.9
          ? `⚠ The edit cut the piece by ${Math.round((1 - after.words / before.words) * 100)}% — it was told not to shorten. Agent 19 must restore the word count.`
          : null,
        after.blocking.length
          ? `⚠ STILL PRESENT after editing: ${after.blocking.slice(0, 12).map(h => `"${h.term}" ×${h.count}`).join(', ')}. These were flagged as must-fix and survived the pass — Agent 19 removes them before shipping.`
          : 'No must-fix machine tells remain.',
        ...after.notes.map(n => `Structural: ${n}`)
      ].filter(Boolean);

      res.data.sections.push({ heading: 'Machine-tell scan — after the edit', bullets });
      progress(98, `Re-scan: ${after.score}/100, ${after.blocking.length} must-fix remaining`);
    } catch { /* the edit stands with or without the re-scan */ }

    return res;
  }
};
