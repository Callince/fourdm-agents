// Performance measurement — Google's numbers, gathered fast.
//
// With a PageSpeed Insights key, every page is measured on Google's servers
// (mobile and desktop, eight calls at once) and comes back with CrUX field data
// — what real Chrome users experienced. Nothing runs on this machine, so it
// costs no CPU and does not slow the browser tests running beside it.
//
// Without a key (Google's keyless quota is exhausted) the same Lighthouse
// engine runs locally, two at a time, on the most important pages. Same
// report shape, labelled "Lighthouse (local)", and no field data.
const config = require('./config');
const psi = require('./psi');
const lighthouse = require('./lighthouse');
const { mapLimit } = require('./pool');

const hostOf = u => { try { return new URL(u).hostname.replace(/^www\./, ''); } catch { return u; } };

// Local Lighthouse runs go one at a time, whatever the PSI concurrency.
let localQueue = Promise.resolve();
function runLocal(url, strategy) {
  const p = localQueue.then(() => lighthouse.run(url, strategy));
  localQueue = p.catch(() => {});
  return p;
}

async function measure({ brandUrls, competitorUrls = [], onLog = () => {}, localPages = 4 }) {
  const usePsi = !!config.get('psi_key');
  const out = { brand: [], competitors: {}, source: usePsi ? 'Google PageSpeed Insights' : lighthouse.available() ? 'Lighthouse (local)' : 'none', errors: [] };
  if (out.source === 'none') { out.errors.push('No PageSpeed key and Lighthouse is not installed'); return out; }
  const jobs = [];
  const brand = usePsi ? brandUrls : brandUrls.slice(0, localPages);
  for (const u of brand) for (const s of ['mobile', 'desktop']) jobs.push({ u, s, brand: true });
  for (const u of competitorUrls) for (const s of usePsi ? ['mobile', 'desktop'] : ['mobile']) jobs.push({ u, s, brand: false });
  onLog(`Performance: ${jobs.length} ${out.source} runs (${brand.length} brand pages × mobile + desktop${competitorUrls.length ? `, ${competitorUrls.length} competitor home pages` : ''})`);
  let pageSpeedDown = false;
  // Google-side runs cost this machine nothing, so eight go at once; local
  // Lighthouse runs one at a time so it does not starve the browser tests.
  await mapLimit(jobs, usePsi ? 8 : 1, async j => {
    let r = null;
    if (usePsi && !pageSpeedDown) {
      try { r = await psi.run(j.u, j.s); }
      catch (e) {
        if (e.cancelled) throw e;
        if (/quota|key/i.test(e.message)) pageSpeedDown = true;
        out.errors.push(`${j.s} ${j.u}: ${e.message}`);
      }
    }
    // No result, or Google's servers were refused (bot walls often block
    // Google's data centres but not an ordinary connection): measure locally,
    // keeping Google's real-user field data.
    if ((!r || r.labError) && lighthouse.available()) {
      try {
        const local = await runLocal(j.u, j.s);
        if (local && local.scores.performance != null) {
          if (r) Object.assign(local, { fieldUrl: r.fieldUrl, fieldOrigin: r.fieldOrigin, note: `Google's servers could not test this page (${r.labError}); lab numbers measured locally` });
          r = local;
        }
      } catch (e) { if (e.cancelled) throw e; out.errors.push(`Lighthouse ${j.s} ${j.u}: ${e.message}`); }
    }
    if (!r) return;
    if (j.brand) out.brand.push(r);
    else (out.competitors[j.u] = out.competitors[j.u] || {})[j.s] = r;
    const field = r.fieldOrigin && r.fieldOrigin.LCP ? `real-user LCP ${r.fieldOrigin.LCP.p75} ms` : '';
    onLog(`${r.source} ${j.s} ${hostOf(j.u)}${new URL(j.u).pathname}: ` + (r.scores.performance == null
      ? `no lab result — ${r.labError || 'the test did not complete'}${field ? `; ${field}` : ''}`
      : `performance ${r.scores.performance}, LCP ${Math.round(r.lab.LCP || 0)} ms${field ? `, ${field}` : ''}`));
  });
  return out;
}

module.exports = { measure };
