// Location: every-country evidence, the verified AI reader, the gate, and
// reading the user's own words. Offline.
const test = require('node:test');
const assert = require('node:assert');
const L = require('../lib/locate');
const { verifyAnswer } = require('../lib/locator');
const GG = require('../lib/geogate');
const P = require('../lib/geoparse');
const db = require('../db');

const mk = (o = {}) => ({ id: 'instagram:x', platform: 'instagram', handle: 'x', name: 'X', followers: 20000, bio: '', posts: Array.from({ length: 8 }, (_, i) => ({ caption: o.caption || 'coffee time', location: i < (o.nloc || 0) ? o.loc : null })), ...o });
const IN = { geos: ['India'] }, KA = { geos: ['India'], regions: { India: [{ name: 'Karnataka', kind: 'state', state: 'Karnataka' }] } };

test('evidence for another country makes a creator "outside", not just unverified', () => {
  assert.strictEqual(L.locate(mk({ bio: 'London based barista 🇬🇧', loc: 'Shoreditch, London', nloc: 3 }), IN).match, 'outside');
  assert.strictEqual(L.locate(mk({ bio: 'Coffee | Bengaluru 🇮🇳', loc: 'Indiranagar, Bengaluru', nloc: 3 }), IN).match, 'confirmed');
  assert.strictEqual(L.locate(mk({ bio: 'coffee lover' }), IN).match, 'unverified');
  assert.strictEqual(L.locate(mk({ bio: 'collabs WhatsApp +91 98450 12345' }), IN).match, 'likely');
  assert.strictEqual(L.locate(mk({ ig_country: 'India', bio: '' }), IN).match, 'confirmed');
  assert.strictEqual(L.locate(mk({ ig_country: 'United Arab Emirates', bio: 'desi coffee' }), IN).match, 'outside');
  const kn = L.locate(mk({ bio: 'ಕನ್ನಡ ಕಾಫಿ', caption: 'ಇಂದು ಕಾಫಿ ಸಮಯ', ig_country: 'India' }), KA);
  assert.strictEqual(kn.state, null);   // script alone (1.5) is not enough to place a state
});

test('the AI reader is kept only when its quotes are in the creator\'s text', () => {
  const c = mk({ bio: 'Mysore girl living in Bengaluru ☕' });
  const ok = verifyAnswer(c, { country: 'India', state: 'Karnataka', city: 'Bengaluru', confidence: 'high', quotes: ['living in Bengaluru'] });
  assert.deepStrictEqual([ok.iso2, ok.state, ok.city], ['in', 'Karnataka', 'Bengaluru']);
  assert.ok(verifyAnswer(c, { country: 'India', state: 'Kerala', confidence: 'high', quotes: ['born and raised in Kochi'] }).rejected);
  const loc = L.locate({ ...c, llm_geo: ok }, KA);
  assert.strictEqual(loc.state, 'Karnataka'); assert.strictEqual(loc.region_match, 'in state');
});

test('the gate passes only creators in the user\'s geography', () => {
  const g = (geo) => GG.check({ geo }, KA);
  assert.strictEqual(g({ match: 'confirmed', market: 'India', state: 'Karnataka', region_match: 'in state' }).ok, true);
  assert.match(g({ match: 'confirmed', market: 'India', state: 'Maharashtra', region_match: 'elsewhere' }).reason, /Maharashtra/);
  assert.strictEqual(g({ match: 'likely', market: 'India', region_match: 'unknown' }).ok, false);
  assert.strictEqual(g({ match: 'outside', elsewhere: 'United Kingdom' }).ok, false);
  assert.strictEqual(GG.check({ geo: { match: 'unverified' } }, IN).ok, false);
  db.setSetting('geo_min', 'confirmed');
  assert.strictEqual(GG.check({ geo: { match: 'likely', market: 'India' } }, IN).ok, false);
  db.setSetting('geo_min', 'likely');
  assert.strictEqual(GG.check({ geo: { match: 'likely', market: 'India' } }, IN).ok, true);
});

test('the user\'s words become exact places', async () => {
  const r = await P.parse('South India');
  assert.deepStrictEqual(r.regions.India.map(x => x.name), ['Karnataka', 'Kerala', 'Tamil Nadu', 'Andhra Pradesh', 'Telangana']);
  assert.strictEqual((await P.parse('GCC')).geos.length, 6);
  const b = await P.parse('Bangalore and Pune');
  assert.deepStrictEqual(b.regions.India.map(x => `${x.name}/${x.state}`), ['Bengaluru/Karnataka', 'Pune/Maharashtra']);
  assert.deepStrictEqual((await P.parse('Texas & California')).regions['United States'].map(x => x.name), ['Texas', 'California']);
});
