// Google Business listings + Google Merchant Center / Shopping — brand vs competitors.
//
// Five independent sources, each named on what it produced (a source that is not
// available is reported as "not measured", never estimated):
//   1. visibility(): local-pack and product-carousel share in the Google results pages
//      the rankings stage already fetched (tracked keywords × cities) — free, every run;
//   2. DataForSEO Business Data — each brand's Google Business listing per city:
//      claimed or not, rating, review count, categories, website, phone, hours, photos;
//   3. DataForSEO Merchant (Google Shopping) — who sells each brand's products on
//      Google Shopping, at what price, with what rating;
//   4. probe/places.py (Selenium, browser user agent, explicit waits, human pace) — the
//      CURRENT public state of each listing on Google Maps and of Google Shopping;
//   5. the brand's own Business Profile / Merchant Center through a Google sign-in
//      (lib/google.js) — Google's own issues, replies and disapprovals.
// The site's own markup (LocalBusiness on dealer pages, Product/Offer on product pages)
// comes from the Scrapy crawl and is read in lib/audits.js.
const keys = require('./keys');
const probe = require('./probe');
const { cached } = require('./http');
const DAY = 864e5;
const sleep = ms => new Promise(r => setTimeout(r, ms));
const sameDomain = (x, d) => x && (x === d || x.endsWith('.' + d));
const wordRe = n => new RegExp(`(^|[^a-z0-9])${String(n).toLowerCase().replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}($|[^a-z0-9])`);

// ---- 1. visibility in the fetched results pages ---------------------------------------------------
function visibility(serps, domains, names = {}) {
  const pages = [];
  for (const [kw, s] of Object.entries(serps || {})) {
    if (kw.startsWith('__')) continue;
    for (const [city, els] of Object.entries(s.byCity || {})) pages.push({ kw, city, els: els || [] });
  }
  const withLocal = pages.filter(p => p.els.some(e => e.type === 'local_pack'));
  const withProducts = pages.filter(p => p.els.some(e => e.sellers && e.sellers.length));
  const by = {};
  for (const d of domains) {
    const nm = (names[d] || [d.split('.')[0]]).filter(n => n && n.length >= 3);
    const inLocal = withLocal.filter(p => p.els.some(e => e.type === 'local_pack' && (sameDomain(e.domain, d) || nm.some(n => wordRe(n).test(String(e.title || '').toLowerCase())))));
    let prodHits = 0, prodSlots = 0;
    const prodPages = withProducts.filter(p => {
      const e = p.els.find(x => x.sellers && x.sellers.length);
      const k = e.sellers.filter(sl => nm.some(n => wordRe(n).test(sl))).length;
      prodHits += k; prodSlots += e.sellers.length;
      return k > 0;
    });
    by[d] = {
      local_pack_pages: inLocal.length, local_pack_share: withLocal.length ? Math.round(inLocal.length / withLocal.length * 1000) / 10 : null,
      product_pages: prodPages.length, product_share: withProducts.length ? Math.round(prodPages.length / withProducts.length * 1000) / 10 : null,
      product_slot_share: prodSlots ? Math.round(prodHits / prodSlots * 1000) / 10 : null,
      local_examples: inLocal.slice(0, 5).map(p => `${p.kw} (${p.city})`), product_examples: prodPages.slice(0, 5).map(p => `${p.kw} (${p.city})`)
    };
  }
  return { pages: pages.length, local_pack_pages: withLocal.length, product_pages: withProducts.length, by, source: 'Google results pages fetched for the tracked keywords (DataForSEO live SERPs)' };
}

// ---- DataForSEO (task-based endpoints need the task id, which dfs.post does not return) -------------
async function dfsCall(method, endpoint, body) {
  const c = keys.dfsCreds(); if (!c) throw new Error('DataForSEO is not configured');
  const auth = Buffer.from(`${c.login}:${c.password}`).toString('base64');
  for (let i = 0; i < 3; i++) {
    try {
      const r = await fetch(`https://api.dataforseo.com${endpoint}`, { method, headers: { Authorization: `Basic ${auth}`, 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(120000) });
      const j = await r.json().catch(() => null);
      if (!j) { if (r.status >= 500 || r.status === 429) { await sleep(2000 * (i + 1)); continue; } throw new Error(`DataForSEO ${endpoint}: HTTP ${r.status}`); }
      if (j.status_code !== 20000) throw new Error(`DataForSEO: ${j.status_message}`);
      try { require('./connectors').spend.dfs += Number(j.cost) || 0; } catch { /* metering only */ }
      return j;
    } catch (e) { if (i === 2 || /DataForSEO:/.test(e.message)) throw e; await sleep(2000 * (i + 1)); }
  }
  throw new Error(`DataForSEO ${endpoint}: unavailable`);
}
async function businessInfo(name, location) {
  return cached('dfs-gbp', [name, location], DAY, async () => {
    const j = await dfsCall('POST', '/v3/business_data/google/my_business_info/live', [{ keyword: name, location_name: location, language_code: 'en' }]);
    const t = (j.tasks || [])[0] || {};
    if (t.status_code === 40102) return { found: false };          // "No Search Results" is an answer, not an error
    if (t.status_code && t.status_code >= 40000) throw new Error(t.status_message);
    const it = (((t.result || [])[0] || {}).items || [])[0];
    if (!it) return { found: false };
    return { found: true, title: it.title, category: it.category || '', additional_categories: it.additional_categories || [], claimed: it.is_claimed ?? null,
      rating: it.rating ? it.rating.value : null, reviews: it.rating ? it.rating.votes_count : null, website: it.url || '', domain: it.domain || '', phone: it.phone || '',
      address: it.address || '', hours: !!(it.work_time && it.work_time.work_hours && it.work_time.work_hours.timetable), photos: it.total_photos ?? null,
      description: !!it.description, attributes: ((it.attributes || {}).available_attributes ? Object.values(it.attributes.available_attributes).flat().length : 0), cid: it.cid || '' };
  });
}
async function shoppingProducts(query, locationCode, cancel) {
  return cached('dfs-shop', [query, locationCode], DAY, async () => {
    const post = await dfsCall('POST', '/v3/merchant/google/products/task_post', [{ keyword: query, location_code: locationCode, language_code: 'en', depth: 40, priority: 2 }]);
    const id = ((post.tasks || [])[0] || {}).id;
    if (!id) throw new Error('DataForSEO did not accept the Shopping task');
    // High-priority tasks finish in ~1 min; polled every 10 s for up to 6 min.
    for (let i = 0; i < 36 && !(cancel && cancel.cancelled); i++) {
      await sleep(10000);
      const g = await dfsCall('GET', `/v3/merchant/google/products/task_get/advanced/${id}`);
      const t = (g.tasks || [])[0] || {};
      if (t.status_code === 20000) {
        const items = (((t.result || [])[0] || {}).items || []).filter(x => /shopping/.test(x.type || ''));
        return items.slice(0, 40).map(x => ({ title: String(x.title || '').slice(0, 140), seller: String(x.seller || x.shop_name || '').toLowerCase(), price: x.price ?? null, currency: x.currency || '',
          rating: x.product_rating ? x.product_rating.value : null, reviews: x.product_rating ? x.product_rating.votes_count : (x.reviews_count ?? null), ad: /paid/.test(x.type || '') }));
      }
      if (t.status_code && t.status_code >= 40000 && ![40601, 40602].includes(t.status_code)) throw new Error(t.status_message);
    }
    throw new Error('DataForSEO Shopping task did not finish in 6 minutes');
  });
}

// ---- collect: brand + competitors, all sources in parallel, during the crawl ----------------------
async function collect({ project, domain, competitors, cities, locationCode, dir, say = () => {}, cancel, places = true, maxCities = 2 }) {
  const seenD = new Set();
  const K = require('./keywords');
  const brands = [{ name: project.brand, domain }, ...(competitors || []).filter(c => c.domain).map(c => ({ name: c.name, domain: c.domain }))].filter(b => !seenD.has(b.domain) && seenD.add(b.domain))
    .map(b => { const words = K.distinctiveName(b.name, { domain: b.domain, category: project.category, seeds: project.seeds || [] }).raw; return { ...b, words, query: words.join(' ') || b.name }; });
  const ownSite = (h, d) => { const x = String(h || '').replace(/^www\./, ''); return x && (x === d || x.endsWith(`.${d}`)); };
  const DEALER = /\b(dealer|dealers|distributor|authori[sz]ed|service cent(er|re)|reseller|agency|traders?|enterprises?|motors? pvt)\b/i;
  const hasName = (t, words) => words.some(w => wordRe(w).test(String(t || '').toLowerCase()));
  // A listing counts as the brand's only when it is provably so. The first Maps match for a name can be
  // a dealer or an unrelated business (Jawa's competitor "Yamaha" returned one Delhi dealer's 4.9 rating).
  const verify = (r, b) => {
    if (!r.found) return r;
    const site = r.domain || (() => { try { return new URL(r.website).hostname; } catch { return ''; } })();
    if (ownSite(site, b.domain)) return { ...r, attributed: 'website matches' };
    if (hasName(r.title, b.words) && !DEALER.test(r.title) && !site) return { ...r, attributed: 'name matches, no website' };
    if (hasName(r.title, b.words) && !DEALER.test(r.title)) return { ...r, attributed: 'name matches, other website' };
    return { found: false, not_brand: { title: r.title, website: site, why: DEALER.test(r.title || '') ? 'a dealer or reseller' : 'a different business' } };
  };
  const cat = String(project.category || '').split(/[,;]/)[0].trim();
  const cityList = (cities || []).slice(0, Math.max(1, maxCities));
  const out = { brands: brands.map(b => b.domain), names: Object.fromEntries(brands.map(b => [b.domain, b.name])), words: Object.fromEntries(brands.map(b => [b.domain, b.words])), listings: {}, shopping: {}, live: {}, notes: [] };
  const C = require('./connectors');
  const dfsOk = C.available().dfs;
  const tasks = [];
  if (dfsOk) {
    say(`Google Business listings: ${brands.length} brands × ${cityList.length} cities (DataForSEO Business Data)…`);
    tasks.push(Promise.all(brands.flatMap(b => cityList.map(async city => {
      try { const r = verify(await businessInfo(b.query, city), b); (out.listings[b.domain] = out.listings[b.domain] || []).push({ city: city.split(',')[0], ...r, source: 'DataForSEO Business Data' }); }
      catch (e) { (out.listings[b.domain] = out.listings[b.domain] || []).push({ city: city.split(',')[0], error: String(e.message).slice(0, 120) }); }
    }))));
    say(`Google Shopping: products for ${brands.length} brands (DataForSEO Merchant)…`);
    tasks.push(Promise.all(brands.map(async b => {
      try {
        // The brand's own products only: "Kshetra … Oil" returned 20W40 engine oil, counted as its products.
        const items = await shoppingProducts(b.query, locationCode, cancel);
        out.shopping[b.domain] = { query: b.query, items, brand_items: items.filter(i => hasName(i.title, b.words)), source: 'DataForSEO Merchant (Google Shopping)' };
      }
      catch (e) { out.shopping[b.domain] = { error: String(e.message).slice(0, 140) }; }
    })));
  } else out.notes.push('DataForSEO is not configured — listing and Shopping facts come from the browser check only.');
  if (places) {
    const city = (cityList[0] || '').split(',')[0];
    const jobs = brands.flatMap(b => [{ kind: 'maps', who: b.name, domain: b.domain, query: `${b.query} ${city}`.trim() }, { kind: 'shopping', who: b.name, domain: b.domain, query: b.query }]);
    say(`Checking the live Google Maps listing and Google Shopping for ${brands.length} brands in a real browser (one page every ~20 s)…`);
    tasks.push(probe.places(jobs, dir, { cancel, onLine: l => l.progress && l.progress % 4 === 0 && say(`Browser check ${l.progress}/${l.of}…`) }).then(r => {
      out.live = { status: r.status || {}, results: r.results || [], source: 'Selenium (Chrome, browser user agent) — current public Google pages' };
      if (r.status && r.status.blocked) say(`Browser check stopped: Google showed a block page at "${r.status.blocked_at}" — the probe never works around one; the API sources stand.`);
    }).catch(e => { out.live = { error: e.message }; }));
  }
  await Promise.all(tasks);
  return out;
}

module.exports = { visibility, collect, businessInfo, shoppingProducts };
