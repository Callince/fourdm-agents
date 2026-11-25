// Competitor campaign tracking — what each competitor has actually been running
// in the audit window, read from the two public ad libraries:
//
//   • Meta Ad Library via apify/facebook-ads-scraper (official Apify actor,
//     36k users; supports an absolute "newer than" date, which is exactly what a
//     60–90 day competitor window needs).
//   • Google Ads Transparency Center via scrapesage/google-ads-transparency-
//     scraper (takes exact domains + a date range; the more-used alternative is
//     rated 1.9 stars).
//
// Everything the agents are told about a competitor's activity — counts, format
// mix, platforms, CTAs, landing-page stage, offer mentions, how long ads have
// run — is COMPUTED HERE from the scraped ads. The model interprets it; it does
// not count it. Public ad libraries do not disclose spend (outside the EU and
// political ads), so nothing here pretends to; the agents are told so.
const apify = require('./apify');
const { getSetting } = require('../db');

const META_ACTOR = () => getSetting('apify_actor_meta_ads') || 'apify/facebook-ads-scraper';
const GOOGLE_ACTOR = () => getSetting('apify_actor_google_ads') || 'scrapesage/google-ads-transparency-scraper';

// Tolerant field access — community actors rename fields between versions, and
// an unrecognised field must stay null rather than become 0.
const pick = (o, ...names) => {
  for (const n of names) {
    const parts = n.split('.');
    let v = o;
    for (const p of parts) v = v == null ? undefined : v[p];
    if (v !== undefined && v !== null && v !== '') return v;
  }
  return null;
};
const toDate = v => {
  if (v == null) return null;
  const n = Number(v);
  const d = Number.isFinite(n) && n > 1e9 ? new Date(n < 1e12 ? n * 1000 : n) : new Date(String(v));
  return isNaN(d) ? null : d.toISOString().slice(0, 10);
};
const days = (a, b) => (a && b) ? Math.max(0, Math.round((new Date(b) - new Date(a)) / 86400000)) : null;
const today = () => new Date().toISOString().slice(0, 10);
const norm = s => String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
const hostOf = u => { try { return new URL(/^https?:/i.test(u) ? u : `https://${u}`).hostname.replace(/^www\./, ''); } catch { return ''; } };

// ---- landing-page stage ------------------------------------------------------
// Where an ad sends people says which funnel stage it is buying for. The
// classification is deliberately simple and shown to the user as such.
function landingStage(url) {
  const u = String(url || '').toLowerCase();
  if (!u) return 'unknown';
  if (/(checkout|cart|buy|book|booking|order|shop\/|product|pricing|price|offer|deal|emi|test-?ride|demo|enquir|inquir|contact|quote|lead|form|register|signup|sign-up|apply|lp\/|landing)/.test(u)) return 'BOFL';
  if (/(compare|vs|review|feature|spec|model|range|collection|category|catalog|solutions)/.test(u)) return 'MOFL';
  if (/(blog|guide|learn|story|stories|about|news|video|watch|article|how-to|tips)/.test(u)) return 'TOFL';
  try { const p = new URL(u).pathname; if (p === '/' || p === '') return 'TOFL'; } catch { /* ignore */ }
  return 'MOFL';
}

const OFFER = /(\d+\s?%|₹\s?\d|rs\.?\s?\d|\$\s?\d|off\b|discount|sale\b|free\b|emi\b|cashback|offer|limited|bonus|save\b|deal\b|coupon)/i;
const STOP = new Set('the a an and or of to for in on with your you our we is are be at by from this that it as now get more new all best just can will has have its into out up what when how why who make see'.split(' '));

function themes(texts, n = 12) {
  const counts = {};
  for (const t of texts) {
    const words = norm(t).split(' ').filter(w => w.length > 2 && !STOP.has(w) && !/^\d+$/.test(w));
    const seen = new Set();
    for (let i = 0; i < words.length; i++) {
      for (const g of [words[i], i + 1 < words.length ? `${words[i]} ${words[i + 1]}` : null]) {
        if (!g || seen.has(g)) continue;
        seen.add(g); counts[g] = (counts[g] || 0) + 1;
      }
    }
  }
  return Object.entries(counts).filter(([, c]) => c >= 2).sort((a, b) => b[1] - a[1]).slice(0, n)
    .map(([term, count]) => ({ term, ads: count }));
}
const tally = arr => {
  const o = {};
  for (const v of arr) if (v) o[v] = (o[v] || 0) + 1;
  return Object.entries(o).sort((a, b) => b[1] - a[1]).map(([k, v]) => ({ key: k, count: v }));
};

// ---- Meta Ad Library -----------------------------------------------------------
function normMeta(i) {
  const snap = i.snapshot || {};
  const cards = Array.isArray(snap.cards) ? snap.cards : [];
  const body = pick(i, 'snapshot.body.text', 'snapshot.body', 'adText', 'ad_creative_body', 'body', 'text')
    || (cards[0] && (cards[0].body || cards[0].title)) || '';
  const link = pick(i, 'snapshot.link_url', 'linkUrl', 'link_url', 'ad_creative_link_url')
    || (cards[0] && cards[0].link_url) || '';
  const start = toDate(pick(i, 'startDate', 'start_date', 'startDateFormatted', 'ad_delivery_start_time'));
  const end = toDate(pick(i, 'endDate', 'end_date', 'endDateFormatted', 'ad_delivery_stop_time'));
  const active = pick(i, 'isActive', 'is_active', 'active');
  const plat = pick(i, 'publisherPlatform', 'publisher_platform', 'publisherPlatforms', 'platforms');
  return {
    id: String(pick(i, 'adArchiveID', 'ad_archive_id', 'adArchiveId', 'id') || ''),
    page: String(pick(i, 'pageName', 'page_name', 'snapshot.page_name', 'advertiser') || ''),
    body: String(body || '').replace(/\s+/g, ' ').slice(0, 600),
    title: String(pick(i, 'snapshot.title', 'title') || '').slice(0, 160),
    cta: String(pick(i, 'snapshot.cta_text', 'ctaText', 'cta_text', 'cta') || ''),
    link: String(link || ''),
    format: String(pick(i, 'snapshot.display_format', 'displayFormat', 'display_format', 'mediaType') ||
      (snap.videos && snap.videos.length ? 'VIDEO' : (cards.length > 1 ? 'CAROUSEL' : 'IMAGE'))).toUpperCase(),
    platforms: Array.isArray(plat) ? plat.map(String) : (plat ? String(plat).split(/[,;]\s*/) : []),
    start, end, active: active == null ? (end ? end >= today() : null) : !!active
  };
}

async function metaAds(name, { country = 'IN', from, limit = 40 } = {}) {
  const q = encodeURIComponent(name);
  const url = `https://www.facebook.com/ads/library/?active_status=all&ad_type=all&country=${country}&q=${q}&search_type=keyword_unordered&media_type=all`;
  const r = await apify.runSync(META_ACTOR(), {
    startUrls: [{ url }], resultsLimit: limit, ...(from ? { onlyAdsNewerThan: from } : {}), isDetailsPerAd: false
  }, 300000);
  if (!r.ok) return { ok: false, error: r.error, ads: [] };
  const all = r.items.map(normMeta).filter(a => a.id || a.body);
  // A keyword search returns every ad that MENTIONS the name. Keep the ads the
  // competitor itself ran; report how many were someone else's.
  const n = norm(name).split(' ').filter(t => t.length >= 3);
  const own = all.filter(a => n.length && n.every(t => norm(a.page).includes(t)));
  return { ok: true, ads: own.length ? own : all, matchedToPage: own.length, returned: all.length };
}

// ---- Google Ads Transparency -----------------------------------------------------
function normGoogle(i) {
  const first = toDate(pick(i, 'firstShown', 'first_shown', 'firstShownDate', 'startDate', 'start_date'));
  const last = toDate(pick(i, 'lastShown', 'last_shown', 'lastShownDate', 'endDate', 'end_date'));
  return {
    id: String(pick(i, 'creativeId', 'creative_id', 'id') || ''),
    advertiser: String(pick(i, 'advertiserName', 'advertiser_name', 'advertiser') || ''),
    format: String(pick(i, 'format', 'adFormat', 'ad_format', 'type') || '').toUpperCase(),
    platforms: [].concat(pick(i, 'platforms', 'platform', 'surfaces') || []).map(String),
    text: String(pick(i, 'text', 'headline', 'title', 'description', 'adText') || '').replace(/\s+/g, ' ').slice(0, 400),
    link: String(pick(i, 'landingUrl', 'landing_url', 'url', 'destinationUrl', 'link') || ''),
    first, last,
    days: days(first, last || today())
  };
}

async function googleAds(domain, { region = 'IN', from, to, limit = 40 } = {}) {
  const host = hostOf(domain);
  if (!host) return { ok: false, error: 'no domain', ads: [] };
  const r = await apify.runSync(GOOGLE_ACTOR(), {
    domains: [host], region, resultType: 'ads', maxAdsPerSearch: limit,
    ...(from ? { startDate: from } : {}), ...(to ? { endDate: to } : {}),
    proxyConfiguration: { useApifyProxy: true, apifyProxyGroups: ['RESIDENTIAL'] }
  }, 300000);
  if (!r.ok) return { ok: false, error: r.error, ads: [] };
  return { ok: true, ads: r.items.map(normGoogle).filter(a => a.id || a.text || a.format) };
}

// ---- the computed profile for one advertiser ------------------------------------
function profileMeta(ads, { to } = {}) {
  const end = to || today();
  const withRun = ads.map(a => ({ ...a, runDays: days(a.start, a.end && a.end < end ? a.end : end) }));
  const texts = ads.map(a => `${a.title} ${a.body}`);
  return {
    ads: ads.length,
    active: ads.filter(a => a.active === true).length,
    formats: tally(ads.map(a => a.format)),
    platforms: tally(ads.flatMap(a => a.platforms.map(p => p.toUpperCase()))),
    ctas: tally(ads.map(a => a.cta)).slice(0, 8),
    stages: tally(ads.map(a => landingStage(a.link))),
    landingHosts: tally(ads.map(a => hostOf(a.link))).slice(0, 6),
    offerShare: ads.length ? Math.round((ads.filter(a => OFFER.test(`${a.title} ${a.body}`)).length / ads.length) * 100) : 0,
    themes: themes(texts),
    // Long-running ads are the closest public proxy for "this is working":
    // advertisers stop paying for what does not convert.
    longestRunning: withRun.filter(a => a.runDays != null).sort((a, b) => b.runDays - a.runDays).slice(0, 5)
      .map(a => ({ days: a.runDays, format: a.format, cta: a.cta, stage: landingStage(a.link), copy: (a.title || a.body).slice(0, 140), link: a.link })),
    newInWindow: ads.filter(a => a.start).length,
    firstSeen: ads.map(a => a.start).filter(Boolean).sort()[0] || null,
    lastSeen: ads.map(a => a.start).filter(Boolean).sort().slice(-1)[0] || null
  };
}
function profileGoogle(ads) {
  return {
    ads: ads.length,
    formats: tally(ads.map(a => a.format)),
    platforms: tally(ads.flatMap(a => a.platforms.map(p => p.toUpperCase()))),
    stages: tally(ads.map(a => landingStage(a.link))),
    themes: themes(ads.map(a => a.text)),
    longestRunning: ads.filter(a => a.days != null).sort((a, b) => b.days - a.days).slice(0, 5)
      .map(a => ({ days: a.days, format: a.format, copy: a.text.slice(0, 140), link: a.link }))
  };
}

// Everything for the brand and each competitor. entities: [{ name, url }]
async function scan(entities, { country = 'IN', from, to }, progress = () => {}) {
  const out = {};
  const diagnostics = [];
  if (!apify.configured()) {
    diagnostics.push({ source: 'Competitor ad libraries', ok: false, error: 'No Apify token — Meta Ad Library and Google Ads Transparency cannot be read.' });
    return { entities: out, diagnostics };
  }
  // Sequential per entity, both libraries in parallel within it: seven entities
  // x two actors at once trips Apify's concurrency limit on smaller plans.
  for (const e of entities) {
    progress(`Ad libraries · ${e.name}…`);
    const [m, g] = await Promise.all([
      metaAds(e.name, { country, from }),
      e.url ? googleAds(e.url, { region: country, from, to }) : Promise.resolve({ ok: false, error: 'no URL given', ads: [] })
    ]);
    out[e.name] = {
      role: e.role, url: e.url || '',
      meta: m.ok ? { ...profileMeta(m.ads, { to }), matchedToPage: m.matchedToPage, returned: m.returned } : null,
      google: g.ok ? profileGoogle(g.ads) : null
    };
    diagnostics.push(m.ok
      ? { source: `Meta Ad Library · ${e.name}`, ok: true, rows: m.ads.length, note: m.matchedToPage ? `${m.matchedToPage} of ${m.returned} matched to ${e.name}'s own page` : `none matched to a page named ${e.name}; showing all ${m.returned} keyword matches` }
      : { source: `Meta Ad Library · ${e.name}`, ok: false, error: m.error });
    diagnostics.push(g.ok
      ? { source: `Google Ads Transparency · ${e.name}`, ok: true, rows: g.ads.length }
      : { source: `Google Ads Transparency · ${e.name}`, ok: false, error: g.error });
  }
  return { entities: out, diagnostics };
}

module.exports = { scan, metaAds, googleAds, profileMeta, profileGoogle, landingStage, themes, META_ACTOR, GOOGLE_ACTOR };
