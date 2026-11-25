// Asset audit — the CSS and JS files themselves, and the HTML against the W3C
// validator. The browser measures how assets behave; this reads what they ARE:
// minified or not, and whether the markup is valid.
const { request } = require('./net');
const { mapLimit } = require('./pool');

function minifiedStats(text) {
  const len = text.length;
  if (len < 1500) return { minified: null };
  const lines = text.split('\n').length;
  const ws = (text.match(/[ \t\n\r]/g) || []).length;
  const avgLine = Math.round(len / lines);
  const whitespacePct = Math.round(100 * ws / len);
  // Minifiers leave very long lines and very little whitespace. Either signal
  // alone is enough; a hand-written file has neither.
  return { minified: avgLine > 250 || (whitespacePct < 9 && avgLine > 80), avgLine, whitespacePct, lines };
}

async function auditFiles(pages, limit = 30) {
  const seen = new Set(), list = [];
  for (const p of pages.slice(0, 6)) {
    for (const r of p.requests || []) {
      if (!/^(Script|Stylesheet)$/.test(r.type || '') || r.status !== 200 || seen.has(r.url) || !/^https?:/.test(r.url)) continue;
      seen.add(r.url);
      list.push({ url: r.url, type: r.type === 'Script' ? 'js' : 'css', bytes: r.bytes || 0, encoding: r.encoding || '', cache: r.cache || '' });
    }
  }
  // Biggest first: those are the files where minification matters.
  list.sort((a, b) => b.bytes - a.bytes);
  const pick = list.slice(0, limit);
  await mapLimit(pick, 6, async a => {
    try {
      const r = await request(a.url, { timeout: 20000, maxBytes: 5e6 });
      Object.assign(a, minifiedStats(r.body || ''));
      a.sample = (r.body || '').slice(0, 3000);          // kept for the Builder's style profile
    } catch (e) { a.error = e.message; }
  });
  return pick;
}

/* The W3C Nu HTML Checker (validator.w3.org/nu) — the reference validator.
   It is a free public service, so this sends a handful of pages, one at a
   time, and treats an unavailable service as a data gap rather than a failure. */
async function validate(urls) {
  const out = [];
  for (const url of urls.slice(0, 4)) {
    try {
      const page = await request(url, { timeout: 20000, maxBytes: 3e6 });
      if (!/<html|<!doctype/i.test(page.body || '')) continue;
      const r = await request('https://validator.w3.org/nu/?out=json', {
        method: 'POST', body: page.body, as: 'json', timeout: 45000,
        headers: { 'Content-Type': 'text/html; charset=utf-8', Accept: 'application/json' }
      });
      if (r.json && Array.isArray(r.json.messages)) {
        out.push({ url, messages: r.json.messages.slice(0, 80).map(m => ({ type: m.type === 'error' ? 'error' : (m.subType || m.type), message: m.message, line: m.lastLine, extract: (m.extract || '').slice(0, 160) })) });
      }
      await new Promise(res => setTimeout(res, 1500));
    } catch (e) { out.push({ url, error: e.message, messages: [] }); }
  }
  return out;
}

module.exports = { auditFiles, validate, minifiedStats };
