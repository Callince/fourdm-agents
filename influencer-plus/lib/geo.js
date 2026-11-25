// Markets. ISO2, the languages creators there post in, the DataForSEO location
// code (2000 + ISO numeric), the currency, and a creator-cost market index
// (US = 1.00) used by the fee benchmark. The index is a stated, editable
// assumption (Settings → Rate card), not a measured price.
const MARKETS = [
  ['United States', 'us', 840, ['en', 'es'], 'USD', 1.0, ['usa', 'america', 'us']],
  ['United Kingdom', 'gb', 826, ['en'], 'GBP', 0.9, ['uk', 'britain', 'england', 'london']],
  ['Canada', 'ca', 124, ['en', 'fr'], 'CAD', 0.85, []],
  ['Australia', 'au', 36, ['en'], 'AUD', 0.9, []],
  ['New Zealand', 'nz', 554, ['en'], 'NZD', 0.8, []],
  ['Ireland', 'ie', 372, ['en'], 'EUR', 0.85, []],
  ['Germany', 'de', 276, ['de', 'en'], 'EUR', 0.85, ['deutschland']],
  ['France', 'fr', 250, ['fr'], 'EUR', 0.8, []],
  ['Netherlands', 'nl', 528, ['nl', 'en'], 'EUR', 0.85, ['holland']],
  ['Spain', 'es', 724, ['es'], 'EUR', 0.65, ['españa']],
  ['Italy', 'it', 380, ['it'], 'EUR', 0.7, ['italia']],
  ['Sweden', 'se', 752, ['sv', 'en'], 'SEK', 0.9, []],
  ['Poland', 'pl', 616, ['pl'], 'PLN', 0.5, []],
  ['Turkey', 'tr', 792, ['tr'], 'TRY', 0.4, ['türkiye', 'turkiye']],
  ['United Arab Emirates', 'ae', 784, ['en', 'ar'], 'AED', 0.85, ['uae', 'dubai', 'abu dhabi', 'emirates']],
  ['Saudi Arabia', 'sa', 682, ['ar', 'en'], 'SAR', 0.8, ['saudi', 'ksa', 'riyadh', 'jeddah']],
  ['Qatar', 'qa', 634, ['ar', 'en'], 'QAR', 0.85, ['doha']],
  ['Kuwait', 'kw', 414, ['ar', 'en'], 'KWD', 0.75, []],
  ['Bahrain', 'bh', 48, ['ar', 'en'], 'BHD', 0.7, []],
  ['Oman', 'om', 512, ['ar', 'en'], 'OMR', 0.65, ['muscat']],
  ['Egypt', 'eg', 818, ['ar', 'en'], 'EGP', 0.2, ['cairo']],
  ['India', 'in', 356, ['en', 'hi'], 'INR', 0.25, ['bharat', 'mumbai', 'delhi', 'bangalore', 'bengaluru']],
  ['Pakistan', 'pk', 586, ['ur', 'en'], 'PKR', 0.15, ['karachi', 'lahore']],
  ['Bangladesh', 'bd', 50, ['bn', 'en'], 'BDT', 0.15, ['dhaka']],
  ['Sri Lanka', 'lk', 144, ['si', 'en'], 'LKR', 0.15, ['colombo']],
  ['Singapore', 'sg', 702, ['en', 'zh'], 'SGD', 0.8, []],
  ['Malaysia', 'my', 458, ['ms', 'en'], 'MYR', 0.35, ['kuala lumpur']],
  ['Indonesia', 'id', 360, ['id'], 'IDR', 0.25, ['jakarta']],
  ['Thailand', 'th', 764, ['th'], 'THB', 0.3, ['bangkok']],
  ['Philippines', 'ph', 608, ['en', 'tl'], 'PHP', 0.25, ['manila']],
  ['Vietnam', 'vn', 704, ['vi'], 'VND', 0.25, ['hanoi', 'saigon']],
  ['Japan', 'jp', 392, ['ja'], 'JPY', 0.85, ['tokyo']],
  ['South Korea', 'kr', 410, ['ko'], 'KRW', 0.75, ['korea', 'seoul']],
  ['Brazil', 'br', 76, ['pt'], 'BRL', 0.4, ['brasil']],
  ['Mexico', 'mx', 484, ['es'], 'MXN', 0.4, ['méxico']],
  ['Argentina', 'ar', 32, ['es'], 'ARS', 0.3, []],
  ['Colombia', 'co', 170, ['es'], 'COP', 0.35, ['bogota']],
  ['Chile', 'cl', 152, ['es'], 'CLP', 0.4, ['santiago']],
  ['South Africa', 'za', 710, ['en'], 'ZAR', 0.35, ['johannesburg', 'cape town']],
  ['Nigeria', 'ng', 566, ['en'], 'NGN', 0.2, ['lagos']],
  ['Kenya', 'ke', 404, ['en', 'sw'], 'KES', 0.2, ['nairobi']]
].map(([name, iso2, num, langs, currency, cost, alias]) => ({ name, iso2, dfs: 2000 + num, langs, currency, cost, alias }));

function market(geo) {
  const g = String(geo || '').toLowerCase().trim();
  if (!g) return null;
  return MARKETS.find(m => m.name.toLowerCase() === g || m.iso2 === g)
    || MARKETS.find(m => m.alias.includes(g) || g.includes(m.name.toLowerCase()))
    || MARKETS.find(m => m.alias.some(a => g.includes(a))) || null;
}

// Words that place a profile in a market: the country name, its aliases and
// main cities. Used on bios, post locations and captions (evidence, counted).
function placeWords(m) { return [m.name.toLowerCase(), ...m.alias].filter(w => w.length >= 3); }

module.exports = { MARKETS, market, placeWords };
