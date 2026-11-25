// The LOCATE stage: where every measured creator is based, before anything is
// shortlisted. Three passes, each only for creators the previous one left unclear:
//   1. code: every signal on the profile scored for every country (lib/locate.js);
//   2. Instagram's own record — "Account based in" from the About section
//      (Apify profile scraper add-on; capped, cached per creator, Settings switch);
//   3. the AI location reader: reads bio, links, post locations and captions and
//      must QUOTE the words it relies on. Code keeps an answer only if every
//      quote is really in the creator's text and the place exists (GeoNames);
//      travel posts are not residence.
// Then the code score is computed again with the verified answers.
const C = require('./connectors');
const G = require('./geo');
const R = require('./regions');
const L = require('./locate');
const llm = require('./llm');
const models = require('./models');
const db = require('../db');

const norm = s => String(s || '').toLowerCase().normalize('NFKC').replace(/\s+/g, ' ').trim();

function verifyAnswer(c, x) {
  if (!x || !x.country || x.confidence === 'none') return null;
  const hay = norm([c.name, c.handle, c.bio, c.address, c.external_url, ...(c.links || []), ...(c.posts || []).slice(0, 15).flatMap(p => [p.caption, p.location])].filter(Boolean).join(' \n '));
  const quotes = (x.quotes || []).map(q => String(q).trim()).filter(q => q.length >= 3 && hay.includes(norm(q)));
  if (!quotes.length) return { rejected: 'quote not found in the creator\'s text' };
  const m = G.market(x.country);
  const iso2 = m ? m.iso2 : `other:${String(x.country).trim()}`;
  let state = null, city = null;
  if (m && (x.state || x.city)) {
    const rc = x.city ? R.resolve(m.name, x.city) : null, rs = x.state ? R.resolve(m.name, x.state) : null;
    state = (rs && rs.state) || (rc && rc.state) || null; city = rc && rc.kind === 'city' ? rc.name : null;
  }
  const conf = ['high', 'medium', 'low'].includes(x.confidence) ? x.confidence : 'low';
  return { iso2, country: m ? m.name : String(x.country), state, city, confidence: conf, quotes: quotes.slice(0, 3), why: String(x.why || '').slice(0, 200) };
}

async function readBatch(batch, brief) {
  const ev = batch.map(c => ({ id: c.id, name: c.name, handle: c.handle, platform: c.platform, bio: String(c.bio || '').slice(0, 500), website: c.external_url || (c.links || [])[0] || null,
    post_locations: [...new Set((c.posts || []).map(p => p.location).filter(Boolean))].slice(0, 8), captions: (c.posts || []).slice(0, 8).map(p => String(p.caption || '').slice(0, 220)) }));
  const r = await llm.runAgent('locator', models.assignment().locator,
    'You work out where a social-media creator LIVES or is BASED, only from the evidence given. Travel posts and one-off events are not residence. A city or country in a hashtag alone is weak. Never guess from the name or the language alone. JSON only.',
    `The campaign targets: ${(brief.geos || []).map(g => { const pl = ((brief.regions || {})[g] || []).map(x => x.name); return pl.length ? `${g} (${pl.join(', ')})` : g; }).join('; ')}. Judge each creator on the evidence even if it points elsewhere.\n\nCREATORS: ${JSON.stringify(ev)}\n\n` +
    'Return {"creators":[{"id":"<as given>","country":"country name or empty","state":"state / province / emirate or empty","city":"city or empty","confidence":"high (they say where they live/are based, or the profile states it) | medium (several posts/bio point there) | low (one weak hint) | none","quotes":["exact words copied from the evidence that support this"],"why":"one line"}]}',
    { maxTokens: 450 * batch.length + 400, effort: 'low', timeoutMs: 150000, temperature: 0 });
  const list = (r.data || {}).creators || [];
  const out = new Map();
  for (const x of list) { const c = batch.find(b => b.id === x.id || b.handle === String(x.id || '').replace(/^.*:/, '').replace(/^@/, '').toLowerCase()); if (c && !out.has(c.id)) out.set(c.id, x); }
  if (out.size < batch.length && list.length === batch.length) batch.forEach((b, i) => { if (!out.has(b.id)) out.set(b.id, list[i]); });
  return out;
}

async function run(profiles, brief, { runId, cancel, say }) {
  const live = profiles.filter(c => (c.followers || 0) >= 1000 && !c.private);
  const stats = { profiles: profiles.length, checked: live.length, ig_about: 0, ig_about_found: 0, read: 0, verified: 0, rejected: 0 };
  // 1. code pass
  for (const c of profiles) c.loc = L.locate(c, brief);
  // 2. Instagram's own "Account based in" for unclear Instagram creators
  const igUnclear = live.filter(c => c.platform === 'instagram' && !c.ig_country && L.needsReader(c.loc, brief) && c.loc.match !== 'outside');
  const cap = Number(db.getSetting('ig_about_cap') || 150);
  if (db.getSetting('ig_about') !== 'off' && igUnclear.length && C.available().apify && !(cancel && cancel.cancelled)) {
    const pick = igUnclear.sort((a, b) => (b.followers || 0) - (a.followers || 0)).slice(0, cap);
    say(`Location: asking Instagram where ${pick.length} creators' accounts are based ("About this account")`);
    try {
      const rows = await C.apifyRun('apify/instagram-profile-scraper', { usernames: pick.map(c => c.handle), includeAboutSection: true }, { runId, what: 'Instagram "account based in" (About section)', limit: pick.length + 5, cancel, capMs: 420000 });
      stats.ig_about = pick.length;
      for (const x of rows || []) { const c = pick.find(p => p.handle === String(x.username || '').toLowerCase()); const country = x.about && (x.about.country || x.about.accountBasedIn); if (c && country) { c.ig_country = country; stats.ig_about_found++; } }
      db.saveCreators(pick.filter(c => c.ig_country).map(c => ({ ...c, loc: undefined })));
    } catch (e) { say(`⚠ Instagram About section: ${e.message.slice(0, 140)}`); }
    for (const c of igUnclear) c.loc = L.locate(c, brief);
  }
  // 3. AI location reader for whoever is still unclear
  const unclear = live.filter(c => !c.llm_geo && L.needsReader(c.loc, brief) && c.loc.match !== 'outside').slice(0, Number(db.getSetting('locator_cap') || 400));
  if (unclear.length && (C.available().openrouter || C.available().anthropic) && !(cancel && cancel.cancelled)) {
    say(`Location: the AI reader checks ${unclear.length} creators whose location is not yet clear`);
    const batches = []; for (let i = 0; i < unclear.length; i += 8) batches.push(unclear.slice(i, i + 8));
    let next = 0;
    const worker = async () => { while (next < batches.length && !(cancel && cancel.cancelled)) { const b = batches[next++]; try { const got = await readBatch(b, brief); for (const c of b) { const v = verifyAnswer(c, got.get(c.id)); stats.read++; if (v && !v.rejected) { c.llm_geo = v; stats.verified++; } else if (v && v.rejected) stats.rejected++; } } catch (e) { say(`⚠ location reader batch: ${e.message.slice(0, 120)}`); } } };
    await Promise.all(Array.from({ length: Math.min(10, batches.length) }, worker));
    for (const c of unclear) c.loc = L.locate(c, brief);
  }
  const T = k => profiles.filter(c => c.loc.match === k).length;
  Object.assign(stats, { confirmed: T('confirmed'), likely: T('likely'), unverified: T('unverified'), outside: T('outside'),
    states_placed: profiles.filter(c => c.loc.state).length, in_region: profiles.filter(c => /^in /.test(c.loc.region_match || '')).length, elsewhere_region: profiles.filter(c => c.loc.region_match === 'elsewhere').length });
  say(`Location: ${stats.confirmed} confirmed and ${stats.likely} likely in your markets · ${stats.outside} based elsewhere · ${stats.unverified} unverified${Object.keys(brief.regions || {}).length ? ` · ${stats.in_region} in your states/cities, ${stats.elsewhere_region} in other states` : ''} (AI reader: ${stats.verified} verified answers, ${stats.rejected} rejected for unsupported quotes)`);
  return stats;
}

module.exports = { run, verifyAnswer };
