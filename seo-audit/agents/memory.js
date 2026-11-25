// The knowledge layer — everything this network learns, stored in Pinecone and
// reused instead of being paid for twice.
//
// Three distinct jobs, deliberately kept separate because they have different
// correctness bars:
//
//   1. EXACT REUSE (zero tokens, must be 100% correct).
//      Keyed on a fingerprint hash of the agent's own material inputs. A hit is
//      byte-identical work under byte-identical conditions, so it is served
//      verbatim. This is an EQUALITY test — never a similarity test. Nearest-
//      neighbour scoring is not used anywhere in this path, because "close
//      enough" is not a basis for a board decision.
//
//   2. SEMANTIC RECALL (grounding, may be approximate).
//      The brand's accumulated prior work, retrieved by meaning and injected as
//      additional context. Approximation is fine here: the model still does the
//      work and still cites its sources — recall only makes it better informed.
//      Recalled material is labelled as prior work so an agent can never mistake
//      it for a fresh finding.
//
//   3. DURABILITY.
//      A manifest record per run means a complete output can be reassembled from
//      Pinecone alone, so losing the local SQLite file costs speed, not work.
//
// With no Pinecone key configured every function here no-ops and the app behaves
// exactly as it did before.
const crypto = require('crypto');
const shape = require('./shape');
const vector = require('./vector');
const { byKey } = require('./pipeline');

const sha = s => crypto.createHash('sha256').update(String(s)).digest('hex');
const nsFor = brand => `brand__${String(brand || 'unknown').trim().toLowerCase().replace(/[^a-z0-9]+/g, '_').slice(0, 48) || 'unknown'}`;

// Pinecone caps record metadata at 40 KB. Chunks are kept well inside that so a
// chunk plus its bookkeeping fields can never be rejected mid-upsert.
const CHUNK_CHARS = 6000;
const META_TEXT_CAP = 20000;

// ---- chunking ----------------------------------------------------------------
// Agent output is already structured into sections, so chunk on that boundary:
// it keeps each vector semantically coherent, which is what makes retrieval
// precise. Oversized sections (big tables) are split on row boundaries.
function chunksOf(output) {
  const chunks = [];
  // `json` carries the section's original shape so a restore is exact rather
  // than inferred from the flattened text.
  const push = (heading, text, json) => {
    const t = String(text || '').trim();
    if (!t) return;
    if (t.length <= CHUNK_CHARS) { chunks.push({ heading, text: t, json }); return; }
    const lines = t.split('\n');
    let buf = '';
    let part = 1;
    for (const line of lines) {
      if (buf.length + line.length + 1 > CHUNK_CHARS && buf) {
        chunks.push({ heading: `${heading} (part ${part++})`, text: buf.trim() });
        buf = '';
      }
      buf += line + '\n';
    }
    if (buf.trim()) chunks.push({ heading: `${heading} (part ${part})`, text: buf.trim() });
  };

  if (output && output.summary) push('Summary', output.summary);
  for (const s of (output && output.sections) || []) {
    const heading = s.heading || 'Section';
    const shape = JSON.stringify(s);
    const fits = shape.length <= 12000 ? shape : '';
    if (s.bullets) push(heading, s.bullets.map(b => `• ${b}`).join('\n'), fits);
    else if (s.text) push(heading, s.text, fits);
    else if (s.table) {
      const cols = (s.table.columns || []).join(' | ');
      const rows = (shape.table(s.table) || { rows: [] }).rows.map(r => r.join(' | ')).join('\n');
      push(heading, `${cols}\n${rows}`, fits);
    }
  }
  return chunks;
}

// ---- writing -----------------------------------------------------------------
// Store one completed agent run: its chunks (for recall) plus a manifest record
// (for exact reuse and reassembly).
async function remember({ project, agentKey, output, fingerprint, model }) {
  if (!vector.configured()) return { stored: 0 };
  return vector.safe(async () => {
    const ns = nsFor(project.brand);
    const runId = `${agentKey}__${fingerprint.slice(0, 24)}`;
    const chunks = chunksOf(output);
    const agent = byKey[agentKey] || {};
    const createdAt = new Date().toISOString();

    // Embed the chunk texts as passages (the asymmetric side of the model).
    const vectors = await vector.embed(chunks.map(c => `${c.heading}\n${c.text}`), 'passage');
    const records = chunks.map((c, i) => ({
      id: `${runId}__c${i}`,
      values: vectors[i],
      metadata: {
        kind: 'chunk',
        brand: String(project.brand || ''),
        agent: agentKey,
        agent_n: agent.n || 0,
        agent_name: agent.name || agentKey,
        project_id: Number(project.id) || 0,
        fingerprint,
        run_id: runId,
        chunk_index: i,
        heading: String(c.heading).slice(0, 300),
        text: c.text.slice(0, META_TEXT_CAP),
        section_json: c.json || '',
        model: String(model || ''),
        created_at: createdAt
      }
    })).filter(r => Array.isArray(r.values) && r.values.length);

    // The manifest carries the full output as JSON when it fits inside the
    // metadata cap; when it doesn't, the chunk ids are the reassembly route.
    const full = JSON.stringify(output);
    const manifestVec = await vector.embedOne(
      `${agent.name || agentKey} for ${project.brand}: ${(output && output.summary) || ''}`.slice(0, 8000), 'passage');
    if (manifestVec) {
      records.push({
        id: `${runId}__manifest`,
        values: manifestVec,
        metadata: {
          kind: 'manifest',
          brand: String(project.brand || ''),
          agent: agentKey,
          agent_n: agent.n || 0,
          agent_name: agent.name || agentKey,
          project_id: Number(project.id) || 0,
          fingerprint,
          run_id: runId,
          chunk_ids: chunks.map((_, i) => `${runId}__c${i}`).join(','),
          chunk_count: chunks.length,
          summary: String((output && output.summary) || '').slice(0, 4000),
          // Inline the full document only when it fits; otherwise reassemble.
          full: full.length <= META_TEXT_CAP ? full : '',
          full_inline: full.length <= META_TEXT_CAP,
          model: String(model || ''),
          created_at: createdAt
        }
      });
    }

    const stored = await vector.upsert(records, ns);
    return { stored, runId, chunks: chunks.length };
  }, { stored: 0 });
}

/* ---- reassembly -------------------------------------------------------------
   Rebuilding a stored run has to reproduce what the agent actually emitted, not
   a flattened paraphrase of it. Chunks are stored as text, so the original
   section SHAPE — bullets, table, prose — is recovered here.

   New runs also carry the section's raw JSON in `section_json` where it fits,
   which makes reconstruction exact rather than inferred. Older chunks predate
   that field, so the shape is recovered from the text, which is why the pattern
   matching below exists at all.                                                */

// Chunking splits an oversized section into "Heading (part 2)" pieces. Merge
// them back before rebuilding, or a big table returns as several stubs.
const basePartHeading = h => String(h || '').replace(/\s*\(part \d+\)\s*$/i, '');

function rebuildSection(heading, text) {
  const lines = String(text || '').split('\n');
  const nonEmpty = lines.filter(l => l.trim());
  if (!nonEmpty.length) return { heading, text: '' };

  // Bullets were written as "• item".
  if (nonEmpty.every(l => l.trim().startsWith('•'))) {
    return { heading, bullets: nonEmpty.map(l => l.replace(/^\s*•\s*/, '').trim()) };
  }
  // Tables were written as pipe-delimited rows, the first being the header.
  const piped = nonEmpty.filter(l => l.includes(' | '));
  if (piped.length >= 2 && piped.length >= nonEmpty.length * 0.8) {
    const rows = piped.map(l => l.split('|').map(c => c.trim()));
    return { heading, table: { columns: rows[0], rows: rows.slice(1) } };
  }
  return { heading, text: String(text).trim() };
}

// Turn an ordered list of chunk records back into { summary, sections }.
function sectionsFromChunks(ordered) {
  let summary = '';
  const merged = [];          // [{ heading, parts: [] , json }]
  for (const r of ordered) {
    const md = r.metadata || {};
    if (md.heading === 'Summary') { summary = md.text || ''; continue; }
    const base = basePartHeading(md.heading);
    const last = merged[merged.length - 1];
    if (last && last.heading === base) last.parts.push(md.text || '');
    else merged.push({ heading: base, parts: [md.text || ''], json: md.section_json || '' });
  }
  const sections = merged.map(m => {
    // Exact path: the section's own JSON was stored with it.
    if (m.json) { try { return JSON.parse(m.json); } catch { /* fall through */ } }
    return rebuildSection(m.heading, m.parts.join('\n'));
  });
  return { summary, sections };
}

// ---- exact reuse -------------------------------------------------------------
// Look for a stored run whose fingerprint is EXACTLY this one. Pinecone has no
// pure metadata-only read, so this issues a filtered query — but the filter is
// an equality match on the fingerprint, and the score is ignored entirely. Only
// an exact fingerprint match is ever returned.
async function exactRecall({ brand, agentKey, fingerprint }) {
  if (!vector.configured() || !fingerprint) return null;
  return vector.safe(async () => {
    const ns = nsFor(brand);
    const probe = await vector.embedOne(`${agentKey} ${fingerprint}`, 'query');
    if (!probe) return null;
    const matches = await vector.query(probe, {
      namespace: ns, topK: 3,
      filter: { kind: { $eq: 'manifest' }, agent: { $eq: agentKey }, fingerprint: { $eq: fingerprint } }
    });
    const hit = matches.find(m => m.metadata && m.metadata.fingerprint === fingerprint);
    if (!hit) return null;

    const md = hit.metadata;
    if (md.full_inline && md.full) {
      try { return { output: JSON.parse(md.full), runId: md.run_id, createdAt: md.created_at, source: 'pinecone-inline' }; }
      catch { /* fall through to reassembly */ }
    }
    // Reassemble from the chunk records.
    const ids = String(md.chunk_ids || '').split(',').filter(Boolean);
    if (!ids.length) return null;
    const fetched = await vector.fetchByIds(ids, ns);
    const ordered = ids.map(id => fetched[id]).filter(Boolean)
      .sort((a, b) => (a.metadata.chunk_index || 0) - (b.metadata.chunk_index || 0));
    if (!ordered.length) return null;
    const rebuilt = sectionsFromChunks(ordered);
    return {
      output: { summary: rebuilt.summary || md.summary || '', sections: rebuilt.sections },
      runId: md.run_id, createdAt: md.created_at, source: 'pinecone-reassembled'
    };
  }, null);
}

// ---- semantic recall ---------------------------------------------------------
// Everything this brand already knows that bears on the agent about to run.
// Deliberately excludes the agent's own prior output for the SAME fingerprint —
// that is the exact-reuse path, and mixing the two would let an agent quietly
// paraphrase itself instead of doing the work.
async function recall({ project, agentKey, queryText, topK = 12, excludeFingerprint }) {
  if (!vector.configured()) return { text: '', hits: 0, sources: [] };
  return vector.safe(async () => {
    const ns = nsFor(project.brand);
    const probe = await vector.embedOne(queryText.slice(0, 8000), 'query');
    if (!probe) return { text: '', hits: 0, sources: [] };
    // Consolidated FACTS are queried alongside raw chunks and ranked ahead of
    // them: one sentence of established fact earns its context budget far better
    // than a page of an old audit, which is exactly why consolidation exists.
    const [factHits, chunkHits] = await Promise.all([
      vector.query(probe, { namespace: ns, topK: 8, filter: { kind: { $eq: 'fact' } } }).catch(() => []),
      vector.query(probe, { namespace: ns, topK: topK * 2, filter: { kind: { $eq: 'chunk' } } })
    ]);
    const matches = [
      ...factHits.map(m => ({ ...m, score: (m.score || 0) + 0.25 })),   // facts rank first
      ...chunkHits
    ].sort((a, b) => (b.score || 0) - (a.score || 0));
    const seen = new Set();
    const keep = [];
    for (const m of matches) {
      const md = m.metadata || {};
      if (excludeFingerprint && md.fingerprint === excludeFingerprint && md.agent === agentKey) continue;
      // Only material with real similarity is worth the context budget.
      if ((m.score || 0) < 0.35) continue;
      const dedupe = md.kind === 'fact' ? `fact|${String(md.text).slice(0, 60)}` : `${md.agent}|${md.heading}`;
      if (seen.has(dedupe)) continue;
      seen.add(dedupe);
      keep.push({ score: m.score, ...md });
      if (keep.length >= topK) break;
    }
    if (!keep.length) return { text: '', hits: 0, sources: [] };

    const text = keep.map(k => k.kind === 'fact'
      ? `[ESTABLISHED FACT · ${k.category} · confidence ${k.confidence}]\n${k.text}`
      : `[prior work · Agent ${k.agent_n} ${k.agent_name} · ${String(k.created_at || '').slice(0, 10)} · relevance ${(k.score || 0).toFixed(2)}]\n${k.heading}\n${k.text}`
    ).join('\n\n');
    const factCount = keep.filter(k => k.kind === 'fact').length;
    const sources = [...new Set(keep.filter(k => k.kind !== 'fact')
      .map(k => `Recalled: Agent ${k.agent_n} ${k.agent_name} (${String(k.created_at || '').slice(0, 10)})`))];
    if (factCount) sources.unshift(`Recalled: ${factCount} consolidated brand fact(s)`);
    return { text, hits: keep.length, sources };
  }, { text: '', hits: 0, sources: [] });
}

// ---- maintenance -------------------------------------------------------------
// Keep retrieval fast and accurate over time. Two things degrade a namespace:
// superseded runs (the same agent re-run many times leaves every old copy
// competing for topK), and orphaned chunks whose manifest is gone.
//
// Optimisation keeps only the newest run per (agent, fingerprint) and deletes
// the rest. It is deliberately conservative: a run is only removed when a
// strictly newer run for the same agent AND the same fingerprint exists, so no
// distinct piece of work is ever lost.
async function optimise({ brand, dryRun = false } = {}) {
  if (!vector.configured()) return { ok: false, reason: 'Pinecone not configured' };
  return vector.safe(async () => {
    const ns = nsFor(brand);
    const probe = await vector.embedOne('agent output manifest', 'query');
    if (!probe) return { ok: false, reason: 'embedding unavailable' };

    // Sweep the manifests for this namespace.
    const manifests = await vector.query(probe, {
      namespace: ns, topK: 1000, filter: { kind: { $eq: 'manifest' } }
    });

    const newest = new Map();       // `${agent}|${fingerprint}` → manifest metadata
    const superseded = [];
    for (const m of manifests) {
      const md = m.metadata || {};
      const key = `${md.agent}|${md.fingerprint}`;
      const prev = newest.get(key);
      if (!prev) { newest.set(key, md); continue; }
      const older = (md.created_at || '') < (prev.created_at || '') ? md : prev;
      const keeper = older === md ? prev : md;
      newest.set(key, keeper);
      superseded.push(older);
    }

    const idsToDelete = [];
    for (const md of superseded) {
      idsToDelete.push(`${md.run_id}__manifest`);
      for (const id of String(md.chunk_ids || '').split(',').filter(Boolean)) idsToDelete.push(id);
    }

    if (!dryRun && idsToDelete.length) await vector.deleteByIds(idsToDelete, ns);

    const st = await vector.stats();
    return {
      ok: true,
      namespace: ns,
      manifests: manifests.length,
      distinctRuns: newest.size,
      supersededRuns: superseded.length,
      recordsRemoved: dryRun ? 0 : idsToDelete.length,
      wouldRemove: dryRun ? idsToDelete.length : undefined,
      indexStats: st ? { totalRecords: st.totalVectorCount, dimension: st.dimension, namespaces: Object.keys(st.namespaces || {}).length } : null
    };
  }, { ok: false, reason: vector.getLastError() || 'unknown' });
}

/* ---- the archive ------------------------------------------------------------
   Everything this agent has ever produced for this brand, whatever the brief
   looked like at the time.

   This is a DIFFERENT question from the automatic cache. The cache asks "is
   there a run under byte-identical conditions?" and answers yes or no. The
   archive asks "what has this agent produced for this brand before?" and lets a
   person choose — which is the right shape for a human decision and the wrong
   shape for an automatic one, because an archived run was produced under inputs
   that have since changed. So restoring is always explicit, never silent, and
   what comes back is labelled with the date and the inputs it was built on.   */

async function listArchive({ brand, agentKey }) {
  if (!vector.configured()) return { ok: false, runs: [] };
  return vector.safe(async () => {
    const ns = nsFor(brand);
    const agent = byKey[agentKey] || {};
    const probe = await vector.embedOne(`${agent.name || agentKey} for ${brand}`, 'query');
    if (!probe) return { ok: false, runs: [] };
    const matches = await vector.query(probe, {
      namespace: ns, topK: 100,
      filter: { kind: { $eq: 'manifest' }, agent: { $eq: agentKey } }
    });
    const runs = matches.map(m => ({
      runId: m.metadata.run_id,
      fingerprint: String(m.metadata.fingerprint || ''),
      createdAt: m.metadata.created_at || '',
      model: m.metadata.model || '',
      chunks: m.metadata.chunk_count || 0,
      summary: String(m.metadata.summary || '').slice(0, 260)
    }))
      .filter(r => r.runId)
      // Newest first — the most recent archived run is what a person usually wants.
      .sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
    // One run can appear under several manifest ids only if ids collide; dedupe.
    const seen = new Set();
    return { ok: true, runs: runs.filter(r => !seen.has(r.runId) && seen.add(r.runId)) };
  }, { ok: false, runs: [] });
}

// Rebuild one archived run in full, from Pinecone alone. No model is called.
async function restoreArchived({ brand, runId }) {
  if (!vector.configured() || !runId) return null;
  return vector.safe(async () => {
    const ns = nsFor(brand);
    const probe = await vector.embedOne(runId, 'query');
    if (!probe) return null;
    const matches = await vector.query(probe, {
      namespace: ns, topK: 5,
      filter: { kind: { $eq: 'manifest' }, run_id: { $eq: runId } }
    });
    const hit = matches.find(m => m.metadata && m.metadata.run_id === runId);
    if (!hit) return null;
    const md = hit.metadata;

    // Best fidelity: the whole document was small enough to store inline.
    if (md.full_inline && md.full) {
      try {
        return { output: JSON.parse(md.full), runId, createdAt: md.created_at,
          model: md.model, fingerprint: md.fingerprint, source: 'pinecone-inline' };
      } catch { /* fall through to reassembly */ }
    }

    const ids = String(md.chunk_ids || '').split(',').filter(Boolean);
    if (!ids.length) return null;
    const fetched = await vector.fetchByIds(ids, ns);
    const ordered = ids.map(id => fetched[id]).filter(Boolean)
      .sort((a, b) => (a.metadata.chunk_index || 0) - (b.metadata.chunk_index || 0));
    if (!ordered.length) return null;
    const rebuilt = sectionsFromChunks(ordered);
    return {
      output: { summary: rebuilt.summary || md.summary || '', sections: rebuilt.sections },
      runId, createdAt: md.created_at, model: md.model, fingerprint: md.fingerprint,
      source: 'pinecone-reassembled',
      recovered: `${ordered.length} of ${ids.length} stored chunks`
    };
  }, null);
}

/* ---- consolidation ("sleep") -------------------------------------------------
   The Brain's sleep pass, adapted. Raw agent outputs are episodic: long, dated,
   tied to one run. What a practitioner actually carries between engagements is
   not the transcript of every audit — it is the distilled set of durable facts
   about the brand: what it sells, who it really competes with, what its recurring
   technical weaknesses are, which fixes were already tried.

   So consolidation replays the stored runs for a brand and distils them into
   short, standalone FACTS, stored as their own records. Recall then surfaces
   these ahead of raw chunks, because one sentence of established fact is worth
   more context budget than a page of an old audit.

   The raw runs are NOT deleted — an audit is evidence, and evidence is kept.   */
async function consolidate({ brand, project, agentKey = 'auditor', limit = 40 } = {}) {
  if (!vector.configured()) return { ok: false, reason: 'Pinecone not configured' };
  const llm = require('./llm');
  return vector.safe(async () => {
    const ns = nsFor(brand);
    const probe = await vector.embedOne(`everything established about ${brand}`, 'query');
    if (!probe) return { ok: false, reason: 'embedding unavailable' };

    // Pull the substance of what is stored, newest work first.
    const chunks = await vector.query(probe, {
      namespace: ns, topK: limit, filter: { kind: { $eq: 'chunk' } }
    });
    if (!chunks.length) return { ok: true, facts: 0, note: 'Nothing stored for this brand yet.' };

    const material = chunks
      .map(c => `[Agent ${c.metadata.agent_n} ${c.metadata.agent_name} · ${String(c.metadata.created_at || '').slice(0, 10)}]\n${c.metadata.heading}\n${String(c.metadata.text || '').slice(0, 2500)}`)
      .join('\n\n---\n\n')
      .slice(0, 120000);

    const text = await llm.askModel(llm.modelFor(agentKey),
      'You are performing memory consolidation — the equivalent of sleep. You are replaying a brand\'s ' +
      'accumulated SEO work and distilling it into the small set of durable facts a senior practitioner ' +
      'would carry into the next engagement without re-reading anything. Output JSON only.',
      `BRAND: ${brand}\n\nACCUMULATED WORK:\n${material}\n\n` +
      `Distil this into at most 25 DURABLE FACTS. A durable fact is:\n` +
      `- specific and standalone (it makes sense with no other context),\n` +
      `- still true in three months (not "traffic was 89 last Tuesday"),\n` +
      `- worth knowing before doing any further work on this brand.\n\n` +
      `Cover: what the brand is and sells · who it actually competes with in search and on what · its ` +
      `established technical weaknesses · its content and authority position · decisions already taken ` +
      `and fixes already recommended · constraints (platform, geography, resourcing) · anything that ` +
      `repeatedly came back as [data needed].\n\n` +
      `Do NOT invent anything not present above. Do not include a fact you cannot point to.\n\n` +
      `Return STRICT JSON only:\n{"facts":[{"fact":"one sentence","category":"brand|competitive|technical|content|authority|decision|constraint|gap","confidence":"high|medium|low"}]}`,
      4000);

    const parsed = llm.parseJSON(text || '');
    const facts = ((parsed && parsed.facts) || [])
      .filter(f => f && f.fact && String(f.fact).trim().length > 15)
      .slice(0, 25)
      .map(f => ({
        fact: String(f.fact).trim().slice(0, 600),
        category: String(f.category || 'brand').slice(0, 24),
        confidence: ['high', 'medium', 'low'].includes(f.confidence) ? f.confidence : 'medium'
      }));
    if (!facts.length) return { ok: false, reason: 'consolidation produced no usable facts' };

    // Store as their own records. The id is derived from the fact text, so
    // re-consolidating updates rather than duplicating.
    const vecs = await vector.embed(facts.map(f => f.fact), 'passage');
    const createdAt = new Date().toISOString();
    const records = facts.map((f, i) => ({
      id: `fact__${sha(f.fact).slice(0, 32)}`,
      values: vecs[i],
      metadata: {
        kind: 'fact',
        brand: String(brand),
        project_id: Number((project && project.id) || 0),
        category: f.category,
        confidence: f.confidence,
        heading: `Established fact — ${f.category}`,
        text: f.fact,
        created_at: createdAt
      }
    })).filter(r => Array.isArray(r.values) && r.values.length);

    const stored = await vector.upsert(records, ns);
    return { ok: true, facts: facts.length, stored, sample: facts.slice(0, 5) };
  }, { ok: false, reason: vector.getLastError() || 'unknown' });
}

// Everything stored for one brand — powers the knowledge panel in the UI.
async function inventory(brand) {
  if (!vector.configured()) return { ok: false, runs: [] };
  return vector.safe(async () => {
    const ns = nsFor(brand);
    const probe = await vector.embedOne('agent output manifest', 'query');
    if (!probe) return { ok: false, runs: [] };
    const manifests = await vector.query(probe, {
      namespace: ns, topK: 500, filter: { kind: { $eq: 'manifest' } }
    });
    const runs = manifests.map(m => ({
      agent: m.metadata.agent, agent_n: m.metadata.agent_n, agent_name: m.metadata.agent_name,
      fingerprint: String(m.metadata.fingerprint || '').slice(0, 12),
      chunks: m.metadata.chunk_count, created_at: m.metadata.created_at,
      model: m.metadata.model, summary: String(m.metadata.summary || '').slice(0, 200)
    })).sort((a, b) => (a.agent_n || 0) - (b.agent_n || 0));
    return { ok: true, namespace: ns, runs };
  }, { ok: false, runs: [] });
}

module.exports = { remember, exactRecall, recall, consolidate, optimise, inventory,
  listArchive, restoreArchived, chunksOf, sectionsFromChunks, rebuildSection, nsFor, sha };
