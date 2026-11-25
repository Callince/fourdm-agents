'use strict';
// The four-way taxonomy crosswalk.
//
// There is no single national genre standard. Four incompatible taxonomies are
// in simultaneous use, and modelling the crosswalk explicitly on day one is much
// cheaper than retrofitting it:
//
//   MIB      2 values  — a regulatory flag, not a genre. Covers all 918 channels.
//   TRAI     9 values  — CANONICAL. Official, machine-readable, legally grounded.
//   BARC    12 broad   — the analytical layer, and the only taxonomy that reaches
//                        programme level. Licensed, so it lives per tenant.
//   Platform n values  — per-platform attribute. Never merged into canonical.

const MIB = ['News and Current Affairs', 'Non-News'];

const TRAI_GENRES = ['GEC', 'Movies', 'News', 'Sports', 'Kids', 'Infotainment', 'Music', 'Devotional', 'Miscellaneous'];

const BARC_GENRES = [
  'GEC', 'Movies', 'News', 'Business News', 'Music', 'Kids', 'Youth',
  'Infotainment', 'Sports', 'Devotional', 'Lifestyle', 'Others',
];

// TRAI's reported-genre strings are close to its own nine but not identical.
const TRAI_ALIASES = new Map(Object.entries({
  'gec': 'GEC', 'general entertainment': 'GEC', 'general entertainment channel': 'GEC',
  'movies': 'Movies', 'movie': 'Movies', 'films': 'Movies',
  'news': 'News', 'news and current affairs': 'News', 'business news': 'News',
  'sports': 'Sports', 'sport': 'Sports',
  'kids': 'Kids', 'children': 'Kids',
  'infotainment': 'Infotainment', 'lifestyle': 'Infotainment', 'knowledge': 'Infotainment',
  'music': 'Music',
  'devotional': 'Devotional', 'religious': 'Devotional', 'spiritual': 'Devotional',
  'miscellaneous': 'Miscellaneous', 'others': 'Miscellaneous', 'other': 'Miscellaneous',
}));

function normaliseTrai(raw) {
  const k = String(raw || '').toLowerCase().replace(/\s+/g, ' ').trim();
  if (!k) return { genre: null, confidence: 0, raw };
  if (TRAI_ALIASES.has(k)) return { genre: TRAI_ALIASES.get(k), confidence: 1, raw };
  for (const [alias, g] of TRAI_ALIASES) {
    if (k.includes(alias)) return { genre: g, confidence: 0.7, raw };
  }
  return { genre: null, confidence: 0, raw };
}

// MIB's binary is held as a separate regulatory flag, never merged into genre.
function normaliseMib(raw) {
  const k = String(raw || '').toLowerCase();
  if (!k) return null;
  if (/non[\s-]*news/.test(k)) return 'Non-News';
  if (/news/.test(k)) return 'News and Current Affairs';
  return null;
}

// ---------------------------------------------------------------------------
// BARC's own channel classification rules, replicated so that channels OUTSIDE
// the rated universe can be classified on the same basis as channels inside it.
// Source: BARC Policy for Genre and Language Classification, effective Mar 2024.
//
// The measurement day runs 0600 to 2600 hours. Hysteresis of five percentage
// points applies around every threshold so a channel does not oscillate between
// genres quarter to quarter.
// ---------------------------------------------------------------------------

const HYSTERESIS_PP = 5;
const PRIME_START = 18 * 60, PRIME_END = 23 * 60;   // 1800-2300 for the GEC fallback
const MOVIES_MIN_HOURS_PER_QUARTER = 273;
const GEC_FALLBACK_MIN_PRIME_HOURS = 45.5;

/**
 * @param {object} o
 *   mib_category         'News and Current Affairs' | 'Non-News'
 *   shares               { GEC: 0.42, Movies: 0.31, ... } share of measurement-day airtime
 *   news_share           share of airtime that is news content
 *   business_news_share  share of news airtime that is business content
 *   movie_hours_quarter  hours of movies aired in the quarter
 *   prime_gec_hours_quarter  hours of GEC content in the 1800-2300 window
 *   current_genre        the genre held last quarter, for hysteresis
 */
function classifyChannel(o) {
  const reasons = [];
  const mib = normaliseMib(o.mib_category);

  if (mib === 'News and Current Affairs') {
    const news = num(o.news_share);
    if (news >= threshold(0.5, o.current_genre, ['News', 'Business News'])) {
      const biz = num(o.business_news_share);
      if (biz >= 0.25) {
        reasons.push('MIB-categorised news, news content ' + pct(news) + ' (>=50%), business content ' + pct(biz) + ' (>=25%)');
        return { genre: 'Business News', confidence: 'rule', reasons };
      }
      reasons.push('MIB-categorised news and news content ' + pct(news) + ' (>=50%)');
      return { genre: 'News', confidence: 'rule', reasons };
    }
    reasons.push('MIB-categorised news but news content only ' + pct(news) + ' (<50%)');
  }

  const shares = o.shares || {};
  let top = null, topShare = 0;
  for (const [g, v] of Object.entries(shares)) if (num(v) > topShare) { top = g; topShare = num(v); }

  if (top && topShare >= threshold(0.5, o.current_genre, [top])) {
    if (top === 'Movies' && num(o.movie_hours_quarter) < MOVIES_MIN_HOURS_PER_QUARTER) {
      reasons.push('Movies share ' + pct(topShare) + ' but only ' + num(o.movie_hours_quarter) + 'h in the quarter (<' + MOVIES_MIN_HOURS_PER_QUARTER + 'h)');
    } else {
      reasons.push(top + ' share ' + pct(topShare) + ' (>=50%)');
      if (top === 'Movies') reasons.push('Movie hours ' + num(o.movie_hours_quarter) + 'h (>=' + MOVIES_MIN_HOURS_PER_QUARTER + 'h)');
      return { genre: top, confidence: 'rule', reasons };
    }
  } else if (top) {
    reasons.push('Highest share is ' + top + ' at ' + pct(topShare) + ', below the 50% threshold');
  }

  const primeHours = num(o.prime_gec_hours_quarter);
  if (primeHours >= GEC_FALLBACK_MIN_PRIME_HOURS) {
    reasons.push('Fails the 50% test but airs ' + primeHours + 'h of GEC content in the 1800-2300 prime window (>=' + GEC_FALLBACK_MIN_PRIME_HOURS + 'h)');
    return { genre: 'GEC', confidence: 'rule', reasons };
  }

  reasons.push('No genre reaches 50% and the prime GEC fallback is not met');
  return { genre: 'Others', confidence: 'rule', reasons };
}

// Hysteresis: a channel already holding a genre keeps it until it falls five
// percentage points BELOW the threshold, so it does not flip on noise.
function threshold(base, currentGenre, holdsFor) {
  if (currentGenre && holdsFor.includes(currentGenre)) return base - HYSTERESIS_PP / 100;
  return base;
}

function num(v) { const n = Number(v); return Number.isFinite(n) ? n : 0; }
function pct(v) { return (num(v) * 100).toFixed(1) + '%'; }

// A channel's genre across all four taxonomies, each labelled with its source
// so nothing downstream can silently treat one as another.
function crosswalk(ch) {
  return {
    mib: { value: ch.mib_category || null, source: 'Broadcast Seva register', kind: 'regulatory flag' },
    trai: { value: ch.trai_genre || null, source: 'TRAI MRP list', kind: 'canonical genre', note: ch.trai_genre ? null : 'TRAI genre covers pay channels only' },
    barc: { value: ch.barc_genre || null, source: 'BARC (tenant licence)', kind: 'analytical', note: ch.barc_genre ? null : 'Requires a tenant BARC licence; not held in the commons' },
    platform: ch.platform_genres || {},
  };
}

module.exports = {
  MIB, TRAI_GENRES, BARC_GENRES,
  normaliseTrai, normaliseMib, classifyChannel, crosswalk,
  HYSTERESIS_PP, MOVIES_MIN_HOURS_PER_QUARTER, GEC_FALLBACK_MIN_PRIME_HOURS, PRIME_START, PRIME_END,
};
