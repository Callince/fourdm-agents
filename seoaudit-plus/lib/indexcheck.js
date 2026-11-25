// Which pages does Google hold? Search Console or URL Inspection answer it directly. Without them,
// a page that ranks is proven indexed, and the rest are sampled with a site: query for that exact URL.
// site: can miss a page, so a miss is reported as "not found", never as "not indexed"; an error is unknown.
const normUrl = u => { try { const x = new URL(u); return `${x.hostname.replace(/^www\./, '').toLowerCase()}${decodeURI(x.pathname).replace(/\/+$/, '').toLowerCase()}`; } catch { return String(u || '').toLowerCase(); } };

// Home first, then shallow pages, taking turns across site sections so one section cannot fill the sample.
function pick(pages, max) {
  const bySection = new Map();
  for (const p of [...pages].sort((a, b) => (a.depth ?? 9) - (b.depth ?? 9))) {
    let sec = ''; try { sec = new URL(p.url).pathname.split('/')[1] || ''; } catch { /* */ }
    (bySection.get(sec) || bySection.set(sec, []).get(sec)).push(p.url);
  }
  const out = [], lists = [...bySection.values()];
  for (let i = 0; out.length < max && lists.some(l => l.length > i); i++) for (const l of lists) if (l[i] && out.length < max) out.push(l[i]);
  return out;
}

// live(jobs) → pages in the same order, each {organic:[{url,title}]} or {error}.
async function check({ pages, rankedUrls = [], live, max = 60 }) {
  const known = new Set(rankedUrls.map(normUrl));
  const proven = pages.filter(p => known.has(normUrl(p.url))), rest = pages.filter(p => !known.has(normUrl(p.url)));
  const urls = pick(rest, max), res = new Map();
  const ask = async list => { const got = await live(list.map(u => ({ keyword: `site:${u.replace(/^https?:\/\/(www\.)?/, '').replace(/\/+$/, '')}`, device: 'desktop', depth: 10 }))).catch(() => []); list.forEach((u, i) => { if (got[i] && !got[i].error) res.set(u, got[i]); }); };
  await ask(urls);
  const failed = urls.filter(u => !res.has(u));
  if (failed.length) await ask(failed);
  const not_found = [], titles = {}; let found = 0, unknown = 0, address_hidden = 0;
  for (const u of urls) {
    const s = res.get(u);
    if (!s) { unknown++; continue; }
    // Google's redirect can hide the path, leaving the site or part of the address. This query only returns pages under
    // this URL, so that is a result for it, counted apart because the exact page cannot be confirmed.
    const orgs = s.organic || [], want = normUrl(u), hit = orgs.find(o => normUrl(o.url) === want);
    const hidden = orgs.some(o => { const n = normUrl(o.url); return n !== want && (want + '/').startsWith(n + '/'); });
    if (hit) { found++; if (hit.title) titles[u] = hit.title; } else if (hidden) { found++; address_hidden++; } else not_found.push(u);
  }
  return { method: 'ranking evidence + site: query for the exact URL', indexable: pages.length, proven_by_rankings: proven.length, checked: urls.length, found, address_hidden, not_found, unknown, titles };
}

// Google showing a different headline from the page's <title>. Truncation and an added brand are not rewrites.
const words = s => String(s || '').toLowerCase().replace(/(\.\.\.|…)/g, ' ').split(/[^\p{L}\p{N}]+/u).filter(w => w.length > 2);
function titleRewritten(pageTitle, shown) {
  const a = new Set(words(pageTitle)), b = words(shown);
  if (a.size < 2 || b.length < 2) return false;
  return b.filter(w => a.has(w)).length / b.length < 0.5;
}

module.exports = { check, pick, normUrl, titleRewritten };
