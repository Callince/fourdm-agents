'use strict';
// Language normalisation to ISO 639-1 / 639-3.
//
// The live Broadcast Seva register carries 177 distinct free-text language
// strings built from 38 distinct tokens, including the ministry's persistent
// misspelling "All Indian Scheduled langauge" (461 rows) and the genuine
// multi-value token "Multi-lingual". TRAI's list adds its own strings and
// records Bengali and Bangla as separate values.
//
// Two things follow. A language field is MULTI-VALUED, so it is stored as rows
// rather than a column. And a catch-all like "All Indian Scheduled language" is
// not a language: it is flagged as a catch-all so nothing downstream counts it
// as a 23rd language or claims a channel broadcasts in Santali because a
// blanket permission string said so.

// The 22 languages of the Eighth Schedule, plus what the registers actually use.
const LANGS = [
  ['as', 'asm', 'Assamese', true], ['bn', 'ben', 'Bengali', true], [null, 'brx', 'Bodo', true],
  [null, 'doi', 'Dogri', true], ['gu', 'guj', 'Gujarati', true], ['hi', 'hin', 'Hindi', true],
  ['kn', 'kan', 'Kannada', true], ['ks', 'kas', 'Kashmiri', true], [null, 'kok', 'Konkani', true],
  [null, 'mai', 'Maithili', true], ['ml', 'mal', 'Malayalam', true], [null, 'mni', 'Manipuri', true],
  ['mr', 'mar', 'Marathi', true], ['ne', 'nep', 'Nepali', true], ['or', 'ori', 'Odia', true],
  ['pa', 'pan', 'Punjabi', true], ['sa', 'san', 'Sanskrit', true], [null, 'sat', 'Santali', true],
  ['sd', 'snd', 'Sindhi', true], ['ta', 'tam', 'Tamil', true], ['te', 'tel', 'Telugu', true],
  ['ur', 'urd', 'Urdu', true],
  ['en', 'eng', 'English', false],
  [null, 'bho', 'Bhojpuri', false], [null, 'gbm', 'Garhwali', false], [null, 'kfy', 'Kumaoni', false],
  [null, 'kha', 'Khasi', false], [null, 'nag', 'Nagamese', false], [null, 'raj', 'Rajasthani', false],
  [null, 'tcy', 'Tulu', false], [null, 'hne', 'Chhattisgarhi', false], [null, 'awa', 'Awadhi', false],
  ['fr', 'fra', 'French', false], ['de', 'deu', 'German', false], ['it', 'ita', 'Italian', false],
  ['pt', 'por', 'Portuguese', false], ['ru', 'rus', 'Russian', false], ['es', 'spa', 'Spanish', false],
  ['ar', 'ara', 'Arabic', false], ['zh', 'zho', 'Chinese', false], ['ja', 'jpn', 'Japanese', false],
  ['ko', 'kor', 'Korean', false],
];

// Every spelling seen in the live registers, mapped to a canonical 639-3 code.
const ALIASES = new Map(Object.entries({
  'oriya': 'ori', 'odiya': 'ori', 'odia': 'ori',
  'bangla': 'ben', 'bengoli': 'ben',
  'bojpuri': 'bho', 'bhojpuri': 'bho', 'bhojpuri (dialect)': 'bho',
  'santhali': 'sat', 'santali': 'sat', 'santhal': 'sat',
  'manipuri': 'mni', 'meitei': 'mni', 'meiteilon': 'mni',
  'nagamis': 'nag', 'nagamese': 'nag',
  'kashmiri': 'kas', 'koshur': 'kas',
  'punjabi': 'pan', 'panjabi': 'pan',
  'garhwali': 'gbm', 'gadwali': 'gbm',
  'kumaoni': 'kfy', 'kumauni': 'kfy',
  'sanskrit': 'san', 'samskrit': 'san',
  'tamil': 'tam', 'thamizh': 'tam',
  'urdu': 'urd',
  'english': 'eng', 'englisgh': 'eng',
  'hindi': 'hin', 'hindhi': 'hin',
}));

// Strings that are NOT a language. Recorded as a catch-all with the raw text kept.
const CATCHALL = [
  [/all\s+indian\s+scheduled\s+lang\w*/i, 'all_indian_scheduled'],
  [/all\s+other\s+indian\s+scheduled\s+lang\w*/i, 'all_indian_scheduled'],
  [/all\s+(other\s+)?scheduled\s+lang\w*/i, 'all_indian_scheduled'],
  [/multi[\s-]*lingual/i, 'multilingual'],
  [/^multiple$/i, 'multilingual'],
  [/^(na|n\/a|nil|none|-)$/i, 'unstated'],
  [/^other(s)?$/i, 'other'],
  [/regional/i, 'regional'],
];

const byCode = new Map();
const byName = new Map();
for (const [c1, c3, name, scheduled] of LANGS) {
  const rec = { iso639_1: c1, iso639_3: c3, name, scheduled };
  byCode.set(c3, rec);
  if (c1) byCode.set(c1, rec);
  byName.set(name.toLowerCase(), rec);
}

function key(s) { return String(s || '').toLowerCase().replace(/\s+/g, ' ').trim(); }

/**
 * Parse one free-text language field into structured rows.
 * Returns { langs: [{iso639_1, iso639_3, name, scheduled}], catchalls: [...],
 *           unresolved: [...], raw }
 */
function parse(raw) {
  const out = { langs: [], catchalls: [], unresolved: [], raw: String(raw || '') };
  if (!out.raw.trim()) return out;

  // Split on separators, but only on " and " when it is not inside a catch-all
  // phrase, because "all other Indian scheduled languages" must stay whole.
  let text = out.raw;
  for (const [re, kind] of CATCHALL) {
    const m = re.exec(text);
    if (m) {
      if (!out.catchalls.some((c) => c.kind === kind)) out.catchalls.push({ kind, text: m[0] });
      text = text.replace(re, ' , ');
    }
  }

  const seen = new Set();
  for (const part of text.split(/[,;/&+]|\band\b|\bor\b/i)) {
    const k = key(part).replace(/^(and|or)\s+/, '').replace(/\s*languages?$/, '').replace(/[.()]/g, '').trim();
    if (!k) continue;
    const code = ALIASES.get(k) || (byName.has(k) ? byName.get(k).iso639_3 : null) || (byCode.has(k) ? byCode.get(k).iso639_3 : null);
    if (code) {
      if (!seen.has(code)) { seen.add(code); out.langs.push(byCode.get(code)); }
    } else if (!/^(all|other|indian|scheduled|dialects?|etc)$/.test(k)) {
      out.unresolved.push(part.trim());
    }
  }
  return out;
}

// BARC's own language rule, replicated so channels outside the rated universe are
// classified on the same basis: a channel takes a language when over 50% of its
// content is in it; failing that, a region's main language when over 50% of its
// viewership comes from that region; Hindi additionally requires over 50% of
// viewership from HSM; otherwise "Multiple".
function classifyChannelLanguage(o) {
  const reasons = [];
  const shares = o.content_share_by_language || {};
  for (const [lang, share] of Object.entries(shares)) {
    if (Number(share) > 0.5) {
      if (key(lang) === 'hindi' || key(lang) === 'hin') {
        const hsm = Number(o.hsm_viewership_share || 0);
        if (hsm > 0.5) { reasons.push('Hindi content ' + pct(share) + ' and HSM viewership ' + pct(hsm) + ' (>50%)'); return { language: 'Hindi', reasons }; }
        reasons.push('Hindi content ' + pct(share) + ' but HSM viewership only ' + pct(hsm) + ' (<=50%)');
        continue;
      }
      reasons.push(lang + ' content ' + pct(share) + ' (>50%)');
      return { language: lang, reasons };
    }
  }
  const regions = o.viewership_share_by_region || {};
  for (const [region, share] of Object.entries(regions)) {
    if (Number(share) > 0.5 && o.region_main_language && o.region_main_language[region]) {
      reasons.push('No content language above 50%; ' + pct(share) + ' of viewership from ' + region);
      return { language: o.region_main_language[region], reasons };
    }
  }
  reasons.push('No content language above 50% and no region above 50% of viewership');
  return { language: 'Multiple', reasons };
}

function pct(v) { return (Number(v) * 100).toFixed(1) + '%'; }
function get(code) { return byCode.get(String(code || '').toLowerCase()) || null; }
function all() { return LANGS.map(([c1, c3, name, sch]) => ({ iso639_1: c1, iso639_3: c3, name, scheduled: sch })); }

module.exports = { parse, get, all, classifyChannelLanguage, LANGS };
