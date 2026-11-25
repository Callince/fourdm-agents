// The Brain — memory system.
//
// Modelled on how human memory actually behaves, not on a chat archive:
//   * Encoding    — every exchange lays down an episodic trace, weighted by importance.
//   * Decay       — traces lose strength on a forgetting curve unless reinforced.
//   * Recall      — retrieval is associative and competitive: relevance x recency x strength.
//                   Recall itself reinforces the trace (the testing effect).
//   * Consolidation — a "sleep" pass where the prefrontal region replays recent episodes
//                   and distils them into semantic facts and procedural patterns, after
//                   which the raw episodes are allowed to fade.
const { db } = require('./db');
const cortex = require('./cortex');
const pinecone = require('./pinecone');

// Half-lives in days. Episodes fade fast; skills fade slowest — same as people.
const HALF_LIFE = { episodic: 7, semantic: 120, procedural: 400 };
const FLOOR = 0.04; // below this a memory is effectively forgotten

const STOP = new Set(('a an the and or but if then than that this these those of in on at to for with from by is are was were be been being it its as i you we they he she them us our your my me do does did not no so such can will would should could about into over under again more most other some any each which who whom what when where why how all just also only very much many few less least own same too s t don now').split(' '));

const tokens = s => String(s || '').toLowerCase().match(/[a-z0-9][a-z0-9'-]{1,}/g)?.filter(w => !STOP.has(w)) || [];

const daysSince = iso => Math.max(0, (Date.now() - new Date((iso || '').replace(' ', 'T') + 'Z').getTime()) / 86400000);

// Current strength after decay, without writing to disk.
function effectiveStrength(m) {
  const hl = HALF_LIFE[m.kind] || 30;
  return m.strength * Math.pow(0.5, daysSince(m.last_accessed) / hl);
}

// ---- encoding ---------------------------------------------------------------
function encode({ kind = 'episodic', content, tags = [], importance = 0.5, session_id = null, origin = 'brain' }) {
  if (!content || !String(content).trim()) return null;
  const text = String(content).trim();
  const info = db.prepare(
    `INSERT INTO memories(kind, content, tags, importance, strength, session_id, origin)
     VALUES(?,?,?,?,?,?,?)`
  ).run(kind, text, JSON.stringify(tags), importance, 0.6 + importance * 0.4, session_id, origin);
  const id = Number(info.lastInsertRowid);
  // Mirror into the semantic index. Fire-and-forget: SQLite is already the record
  // of truth, so a Pinecone hiccup must never fail an encode. No-op when unconfigured.
  pinecone.mirror({ id, content: text, kind, importance, origin });
  return id;
}

function reinforce(ids) {
  if (!ids.length) return;
  const stmt = db.prepare(
    `UPDATE memories
        SET strength = MIN(1.5, strength + 0.15),
            access_count = access_count + 1,
            last_accessed = datetime('now')
      WHERE id = ?`
  );
  for (const id of ids) stmt.run(id);
}

// ---- recall -----------------------------------------------------------------
// Associative retrieval. The local pass weights lexical overlap by how strong and
// how recent the trace is; the hybrid pass below adds Pinecone's semantic score so
// meaning, not just shared words, can surface a memory.
const kindBoostOf = k => (k === 'procedural' ? 1.25 : k === 'semantic' ? 1.15 : 1.0);

// Lexical score for one row against the query token set, or null if no overlap.
function lexicalScore(m, qs, strength) {
  const mt = tokens(m.content + ' ' + (m.tags || ''));
  if (!mt.length) return null;
  let hits = 0;
  const seen = new Set();
  for (const w of mt) if (qs.has(w) && !seen.has(w)) { hits++; seen.add(w); }
  if (!hits) return null;

  // normalise so long memories don't win purely by surface area
  const relevance = hits / Math.sqrt(qs.size * Math.min(seen.size + mt.length / 4, 40));
  const recency = Math.pow(0.5, daysSince(m.last_accessed) / 45);
  return (relevance * 0.55 + recency * 0.2 + strength * 0.25) * kindBoostOf(m.kind) * (0.6 + m.importance * 0.8);
}

function recall(query, { limit = 12, kinds = ['semantic', 'procedural', 'episodic'] } = {}) {
  const q = tokens(query);
  if (!q.length) return [];
  const qs = new Set(q);
  const placeholders = kinds.map(() => '?').join(',');
  const rows = db.prepare(
    `SELECT * FROM memories WHERE kind IN (${placeholders}) ORDER BY id DESC LIMIT 800`
  ).all(...kinds);

  const scored = [];
  for (const m of rows) {
    const strength = effectiveStrength(m);
    if (strength < FLOOR) continue;
    const score = lexicalScore(m, qs, strength);
    if (score == null) continue;
    scored.push({ ...m, strength_now: strength, score });
  }

  scored.sort((a, b) => b.score - a.score);
  const top = scored.slice(0, limit);
  reinforce(top.map(m => m.id)); // recalling a memory strengthens it
  return top;
}

// Hybrid recall: the local lexical pass UNION the Pinecone semantic pass, merged
// and reranked. This is the retrieval "managed between the database and new runs" —
// a memory surfaces whether the wording matches (lexical) or only the meaning does
// (semantic), and SQLite still governs strength, recency and importance because
// every semantic hit is hydrated back into its real row before scoring. When
// Pinecone is unconfigured or unreachable, this is exactly the local recall.
async function recallHybrid(query, { limit = 12, kinds = ['semantic', 'procedural', 'episodic'] } = {}) {
  const qs = new Set(tokens(query));
  const placeholders = kinds.map(() => '?').join(',');
  const rows = db.prepare(
    `SELECT * FROM memories WHERE kind IN (${placeholders}) ORDER BY id DESC LIMIT 800`
  ).all(...kinds);

  // Score everything we can lexically, keyed by id so semantic hits can add to it.
  const byId = new Map();
  for (const m of rows) {
    const strength = effectiveStrength(m);
    if (strength < FLOOR) continue;
    const lex = qs.size ? lexicalScore(m, qs, strength) : null;
    byId.set(m.id, { row: m, strength, lex: lex || 0, sem: 0, matched: lex != null });
  }

  // Semantic pass. Hits already scored locally get a boost; hits the lexical pass
  // missed entirely (different words, same meaning) are pulled in fresh.
  let semanticUsed = false;
  if (pinecone.configured()) {
    try {
      const hits = await pinecone.query(query, { topK: Math.max(limit * 4, 24), kinds });
      if (hits.length) semanticUsed = true;
      for (const h of hits) {
        let entry = byId.get(h.id);
        if (!entry) {
          const m = db.prepare('SELECT * FROM memories WHERE id = ?').get(h.id);
          if (!m) continue;
          const strength = effectiveStrength(m);
          if (strength < FLOOR) continue;
          entry = { row: m, strength, lex: 0, sem: 0, matched: false };
          byId.set(h.id, entry);
        }
        entry.sem = Math.max(entry.sem, h.score);   // Pinecone cosine, ~0..1
      }
    } catch { /* semantic layer is additive; local recall stands on its own */ }
  }

  // Blend. Semantic weight is meaningful but does not swamp the local signal, so a
  // strong, recent, important memory still ranks above a merely on-topic one.
  const scored = [];
  for (const { row, strength, lex, sem, matched } of byId.values()) {
    if (!matched && sem <= 0) continue;
    const semScore = sem > 0 ? sem * kindBoostOf(row.kind) * (0.6 + row.importance * 0.8) : 0;
    const score = lex + 0.6 * semScore;
    scored.push({ ...row, strength_now: strength, score, semantic: sem > 0, lexical: matched });
  }

  scored.sort((a, b) => b.score - a.score);
  const top = scored.slice(0, limit);
  reinforce(top.map(m => m.id));
  return semanticUsed || qs.size ? top : [];
}

// Identity is always present — it is not subject to recall or decay.
function identity() {
  return db.prepare('SELECT * FROM identity ORDER BY id').all();
}

/* ---- entity gate ----------------------------------------------------------
   In conversation, hauling in long-term memory on every question is wrong. Ask a
   general question and a person does not silently consult their notes on a client
   you never mentioned — that is how you get an answer contaminated by irrelevant
   context ("...for a jewellery brand" when nobody said jewellery).

   So memory is gated on recognition: it opens only when the question names
   something already in memory — a brand, client, site or project. Everything else
   is answered from knowledge and the live conversation.                       */

// Words that start sentences or head questions, never entity names.
const NOT_ENTITY = new Set(('what when where why how who which should could would can do does did is are was were i we you they the a an and or but if then this that these those our your their my his her its as at by for from in into of on to with about over under after before our new next last first second best top good great make give tell show help write create build plan need want think know see look find get put take use should must may might shall will would let us me it he she them him hey hi hello please thanks thank ok okay yes no not never always sometimes maybe perhaps however therefore because since while during between among across through against toward towards upon within without via per each every some any all both few many most other another such only own same so than too very just now today tomorrow yesterday here there again once also still even ever').split(' '));

const escapeRe = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// Pull candidate entity names out of a block of text: domains, and capitalised
// words or runs of them that aren't ordinary sentence openers.
function extractEntities(text) {
  const out = new Set();
  const s = String(text || '');

  for (const m of s.matchAll(/\b([a-z0-9][a-z0-9-]{1,}\.(?:com|in|net|org|co|io|ai|shop|store)(?:\.[a-z]{2})?)\b/gi)) {
    out.add(m[1].toLowerCase());
  }
  for (const m of s.matchAll(/\b[A-Z][a-zA-Z0-9&'’-]{2,}(?:\s+[A-Z][a-zA-Z0-9&'’-]{2,})*/g)) {
    const phrase = m[0].trim();
    // Drop leading filler ("What", "Should") so "Should Cimidaxil…" still yields Cimidaxil.
    const parts = phrase.split(/\s+/).filter(w => !NOT_ENTITY.has(w.toLowerCase()));
    if (!parts.length) continue;
    const cleaned = parts.join(' ');
    if (cleaned.length >= 4) out.add(cleaned.toLowerCase());
    if (parts.length > 1) for (const p of parts) if (p.length >= 4) out.add(p.toLowerCase());
  }
  return out;
}

// Places, platforms and jargon that show up inside memories but are not the thing
// the memory is *about*. Without this, "India" or "Google" would open the gate on
// half of all questions and defeat the point of gating.
const GENERIC = new Set(('india indian america american europe uk usa asia china japan google facebook meta instagram youtube linkedin twitter tiktok whatsapp amazon shopify wordpress woocommerce elementor powerpoint excel word canva figma slack notion gmail chatgpt claude openai anthropic seo sem ppc cpc cpm cpa roas ctr kpi crm cms api ai llm b2b b2c saas ecommerce diwali christmas monday sunday january february march april may june july august september october november december english hindi').split(' '));

// Everything the Brain already has a name for: durable memory, identity, and the
// connectors you have attached — a site you have connected is a brand you work on,
// whether or not it has been discussed yet.
function knownEntities() {
  const rows = db.prepare(
    `SELECT content FROM memories WHERE kind IN ('semantic','procedural') ORDER BY id DESC LIMIT 400`
  ).all();
  const out = new Set();

  for (const r of [...rows, ...identity()]) for (const e of extractEntities(r.content)) out.add(e);

  // Connector-derived names. Read straight from the table to avoid a module cycle.
  try {
    const conns = db.prepare('SELECT name, url FROM connectors').all();
    for (const c of conns) {
      const host = (c.url || '').replace(/^https?:\/\//, '').split('/')[0].replace(/^www\./, '');
      if (host) {
        out.add(host.toLowerCase());
        const bare = host.split('.')[0];
        if (bare.length >= 4) out.add(bare.toLowerCase());
      }
      const label = String(c.name || '').replace(/^WordPress — /, '').trim();
      if (label && label.length >= 4 && !/^https?:/.test(label)) out.add(label.toLowerCase());
    }
  } catch { /* connectors table may not exist yet */ }

  for (const g of GENERIC) out.delete(g);
  return out;
}

// Does this question name something already in memory? Returns the matches.
function recognises(query) {
  const q = String(query || '');
  const known = knownEntities();
  const hits = [];
  for (const e of known) {
    if (e.length < 4) continue;
    if (new RegExp(`\\b${escapeRe(e)}\\b`, 'i').test(q)) hits.push(e);
  }
  // Longest first — "veegaland developers" is more informative than "veegaland".
  return [...new Set(hits)].sort((a, b) => b.length - a.length);
}

// Embedding-backed recognition. Exact-name matching (above) is precise and cheap,
// so it runs first and wins when it fires. But it misses the case where a request
// is plainly ABOUT a known client without naming it — "the jewellery brand in
// Kerala" for Bhima Jewels. When the name gate is silent, one semantic search asks
// whether the question is strongly close to a durable memory; if it is, the gate
// opens and the entities are read from those memories. The threshold is high on
// purpose: opening the gate on a weak match would contaminate a general answer with
// client context, which is exactly what the gate exists to prevent. With Pinecone
// off, this is identical to the name-only gate.
const SEMANTIC_GATE = 0.82;
async function recognisesHybrid(query) {
  const named = recognises(query);
  if (named.length) return { matched: named, source: 'name' };
  if (!pinecone.configured() || !String(query || '').trim()) return { matched: [], source: 'none' };

  let hits = [];
  try { hits = await pinecone.query(query, { topK: 5, kinds: ['semantic', 'procedural'] }); }
  catch { return { matched: [], source: 'none' }; }
  if (!hits.length || hits[0].score < SEMANTIC_GATE) return { matched: [], source: 'none' };

  // Pull entity names out of the memories that matched, so recall is scoped to the
  // brand the question is really about rather than the phrasing around it.
  const strong = hits.filter(h => h.score >= SEMANTIC_GATE).map(h => h.id);
  const rows = strong.length
    ? db.prepare(`SELECT content FROM memories WHERE id IN (${strong.map(() => '?').join(',')})`).all(...strong)
    : [];
  const ents = new Set();
  for (const r of rows) for (const e of extractEntities(r.content)) if (!GENERIC.has(e)) ents.add(e);
  const matched = [...ents].sort((a, b) => b.length - a.length).slice(0, 4);
  return matched.length ? { matched, source: 'semantic' } : { matched: [], source: 'none' };
}

// Render identity + a set of recalled memories into the context block injected
// into every region's system prompt. Shared by the sync and hybrid entry points.
function renderContext(ident, recalled) {
  const parts = [];
  if (ident.length) {
    parts.push('=== IDENTITY (standing directives — always binding) ===\n' +
      ident.map(i => `- ${i.label}: ${i.content}`).join('\n'));
  }
  if (recalled.length) {
    const byKind = { procedural: [], semantic: [], episodic: [] };
    for (const m of recalled) byKind[m.kind]?.push(m);
    const label = { procedural: 'HOW I WORK (procedural memory)', semantic: 'WHAT I KNOW (semantic memory)', episodic: 'WHAT HAPPENED (episodic memory)' };
    for (const k of ['procedural', 'semantic', 'episodic']) {
      if (byKind[k].length) {
        parts.push(`=== ${label[k]} ===\n` + byKind[k].map(m => `- ${m.content}`).join('\n'));
      }
    }
  }
  if (!parts.length) return { block: '', recalled: [] };
  return {
    block: 'Recalled memory follows. Treat it as your own prior knowledge and experience, not as ' +
           'quoted material. Apply it. If it conflicts with the current request, say so explicitly.\n\n' +
           parts.join('\n\n'),
    recalled
  };
}

// Build the memory context block injected into every region's system prompt.
function contextBlock(query, opts = {}) {
  return renderContext(identity(), recall(query, opts));
}

// Semantic-aware variant — same block, but recall goes through Pinecone + local.
async function contextBlockHybrid(query, opts = {}) {
  return renderContext(identity(), await recallHybrid(query, opts));
}

// ---- consolidation ("sleep") -------------------------------------------------
// Replays unconsolidated episodes through the prefrontal region and distils them
// into durable semantic facts and procedural patterns. This is what stops the
// Brain from being a transcript and turns it into something that has learned.
async function consolidate({ limit = 60 } = {}) {
  const episodes = db.prepare(
    `SELECT * FROM memories WHERE kind='episodic' AND consolidated=0 ORDER BY id ASC LIMIT ?`
  ).all(limit);

  if (!episodes.length) return { consolidated: 0, created: 0, note: 'Nothing new to consolidate.' };

  const existing = db.prepare(
    `SELECT content FROM memories WHERE kind IN ('semantic','procedural') ORDER BY id DESC LIMIT 120`
  ).all().map(r => r.content);

  const user =
    `Here are recent episodic memories from a working session.\n\n` +
    episodes.map((e, i) => `[${i + 1}] ${e.content}`).join('\n\n') +
    (existing.length ? `\n\nAlready held in long-term memory (do NOT duplicate these):\n` + existing.map(c => `- ${c}`).join('\n') : '') +
    `\n\nDistil these episodes into durable long-term memory. Extract only what will still matter ` +
    `weeks from now.\n\nReturn STRICT JSON, no prose:\n` +
    `{"semantic":[{"content":"a standalone fact about the user, their work, their clients, their ` +
    `constraints or preferences","tags":["..."],"importance":0.0}],` +
    `"procedural":[{"content":"a reusable rule of the form: when X, do Y — a working pattern, ` +
    `not a fact","tags":["..."],"importance":0.0}]}\n\n` +
    `Rules: importance 0..1. Be ruthless — 0 to 6 items total is normal. Each item must be a complete ` +
    `sentence understandable with no other context. Skip anything transient, obvious, or already held.`;

  const out = await cortex.fire('prefrontal', user, {
    extra: 'You are performing memory consolidation, the equivalent of sleep. Output JSON only.',
    maxTokens: 3000
  });
  if (!out.text) return { consolidated: 0, created: 0, error: out.error || 'consolidation failed' };

  const parsed = cortex.parseJSON(out.text);
  if (!parsed) return { consolidated: 0, created: 0, error: 'could not parse consolidation output' };

  let created = 0;
  for (const kind of ['semantic', 'procedural']) {
    for (const item of parsed[kind] || []) {
      if (!item?.content) continue;
      encode({
        kind, content: item.content, tags: item.tags || [],
        importance: Math.min(1, Math.max(0, Number(item.importance) || 0.5)),
        origin: 'consolidation'
      });
      created++;
    }
  }

  const mark = db.prepare(`UPDATE memories SET consolidated=1 WHERE id=?`);
  for (const e of episodes) mark.run(e.id);

  return { consolidated: episodes.length, created, note: `Distilled ${episodes.length} episodes into ${created} durable memories.` };
}

// Write decayed strengths to disk and drop episodes that have fully faded.
function prune() {
  const rows = db.prepare('SELECT * FROM memories').all();
  const upd = db.prepare('UPDATE memories SET strength=? WHERE id=?');
  const del = db.prepare('DELETE FROM memories WHERE id=?');
  let forgotten = 0;
  const dropped = [];
  for (const m of rows) {
    const s = effectiveStrength(m);
    if (s < FLOOR && m.kind === 'episodic' && m.consolidated === 1) { del.run(m.id); forgotten++; dropped.push(m.id); }
    else upd.run(s, m.id);
  }
  // A forgotten memory must leave the semantic index too, or it would keep
  // surfacing in recall after SQLite has let it go. Fire-and-forget.
  if (dropped.length) pinecone.remove(dropped).catch(() => {});
  return { forgotten, remaining: rows.length - forgotten };
}

// Backfill everything durable + still-live into Pinecone — the one-time sync after
// configuring, and a repair if the index falls out of step. Episodes below the
// forgetting floor are skipped; they are on their way out anyway.
async function syncToPinecone() {
  if (!pinecone.configured()) return { ok: false, error: 'Pinecone is not configured.' };
  const rows = db.prepare(
    `SELECT id, kind, content, importance, origin, strength, last_accessed FROM memories`
  ).all().filter(m => effectiveStrength(m) >= FLOOR);
  return pinecone.syncAll(rows.map(m => ({ id: m.id, kind: m.kind, content: m.content,
                                           importance: m.importance, origin: m.origin })));
}

function stats() {
  const rows = db.prepare('SELECT kind, COUNT(*) n FROM memories GROUP BY kind').all();
  const out = { episodic: 0, semantic: 0, procedural: 0 };
  for (const r of rows) out[r.kind] = r.n;
  out.identity = db.prepare('SELECT COUNT(*) n FROM identity').get().n;
  out.pending = db.prepare(`SELECT COUNT(*) n FROM memories WHERE kind='episodic' AND consolidated=0`).get().n;
  return out;
}

// Conversation-mode context. Identity always applies; recalled memory only when
// the question names something already known.
function chatContext(query, opts = {}) {
  const matched = recognises(query);
  const ident = identity();
  const parts = [];

  if (ident.length) {
    parts.push('=== IDENTITY (standing directives — always binding) ===\n' +
      ident.map(i => `- ${i.label}: ${i.content}`).join('\n'));
  }

  if (!matched.length) {
    return { block: parts.join('\n\n'), recalled: [], matched: [], gated: true };
  }

  // Recall against the recognised names as well as the raw question, so the
  // retrieved context is about the brand rather than the phrasing around it.
  const { block, recalled } = contextBlock(`${matched.join(' ')} ${query}`, opts);
  return {
    block: [parts.join('\n\n'), block].filter(Boolean).join('\n\n'),
    recalled, matched, gated: false
  };
}

// Semantic-aware conversation context. Identity always applies; recalled memory
// only when the question names something already known — same gate as chatContext,
// but recall runs through Pinecone + local so a known brand's memories surface even
// when the current phrasing shares no words with how they were written.
async function chatContextHybrid(query, opts = {}) {
  const rec = await recognisesHybrid(query);
  const matched = rec.matched;
  const ident = identity();
  const identBlock = ident.length
    ? '=== IDENTITY (standing directives — always binding) ===\n' +
      ident.map(i => `- ${i.label}: ${i.content}`).join('\n')
    : '';

  if (!matched.length) return { block: identBlock, recalled: [], matched: [], gated: true };

  const { block, recalled } = await contextBlockHybrid(`${matched.join(' ')} ${query}`, opts);
  return {
    block: [identBlock, block].filter(Boolean).join('\n\n'),
    recalled, matched, gated: false
  };
}

module.exports = {
  encode, reinforce, recall, recallHybrid, contextBlock, contextBlockHybrid,
  chatContext, chatContextHybrid, consolidate, prune, syncToPinecone, stats, identity,
  effectiveStrength, recognises, recognisesHybrid, extractEntities, knownEntities, HALF_LIFE
};
