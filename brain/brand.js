// The Brain — brand extraction.
//
// Pulls a brand's real visual identity off its own website rather than asking
// the user to type hex codes, then has Opus 4.8 turn the raw evidence into a
// document design system.
//
// The split is the same one used for document conversion, for the same reason:
//
//   deterministic code   fetches the site and its stylesheets and extracts what
//                        is verifiably there — declared colours and their
//                        frequency, font stacks, logo URLs, meta theme colour.
//
//   Claude Opus 4.8      reads that evidence and makes the design judgement:
//                        which colour is genuinely the brand's, which is
//                        incidental UI chrome, what pairs legibly on paper,
//                        which typeface has a safe document equivalent.
//
// Colours are never invented. If the site yields nothing usable the kit falls
// back to a neutral corporate palette and says so, rather than guessing.
const https = require('https');
const http = require('http');
const { db } = require('./db');
const cortex = require('./cortex');

db.exec(`
  CREATE TABLE IF NOT EXISTS brand_kits (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    name        TEXT NOT NULL,
    source_url  TEXT,
    theme       TEXT NOT NULL,     -- JSON design system
    evidence    TEXT,              -- JSON: what was actually scraped
    logo_data   TEXT,              -- base64 image
    logo_mime   TEXT,
    created_at  TEXT DEFAULT (datetime('now'))
  );
`);

/* ---- fetching ------------------------------------------------------------ */

function fetchUrl(url, { binary = false, redirects = 4 } = {}) {
  return new Promise(resolve => {
    let u;
    try { u = new URL(url); } catch { return resolve(null); }
    const lib = u.protocol === 'https:' ? https : http;
    const req = lib.get({
      hostname: u.hostname, port: u.port, path: u.pathname + u.search,
      headers: {
        // Some sites serve a stripped page to unknown agents; a normal browser
        // UA gets the real markup and the real stylesheet links.
        'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126 Safari/537.36',
        'Accept': binary ? 'image/*' : 'text/html,text/css,*/*'
      },
      timeout: 20000
    }, res => {
      if ([301, 302, 303, 307, 308].includes(res.statusCode) && res.headers.location && redirects > 0) {
        res.resume();
        return resolve(fetchUrl(new URL(res.headers.location, url).href, { binary, redirects: redirects - 1 }));
      }
      if (res.statusCode !== 200) { res.resume(); return resolve(null); }
      const chunks = [];
      let size = 0;
      res.on('data', c => { size += c.length; if (size < 4e6) chunks.push(c); });
      res.on('end', () => resolve({
        body: binary ? Buffer.concat(chunks) : Buffer.concat(chunks).toString('utf8'),
        contentType: res.headers['content-type'] || ''
      }));
    });
    req.on('error', () => resolve(null));
    req.on('timeout', () => { req.destroy(); resolve(null); });
  });
}

/* ---- extraction ---------------------------------------------------------- */

const NEUTRAL = /^(#?(fff(fff)?|000(000)?|f{3,6}|0{3,6}|e{3,6}|ccc(ccc)?|ddd(ddd)?|eee(eee)?|aaa(aaa)?|888(888)?|666(666)?|333(333)?|999(999)?))$/i;

function normHex(h) {
  h = h.replace('#', '').toLowerCase();
  if (h.length === 3) h = h.split('').map(c => c + c).join('');
  return h.length === 6 ? `#${h}` : null;
}

// Grey/near-grey and near-white/near-black are page furniture, not brand.
function isBrandworthy(hex) {
  const r = parseInt(hex.slice(1, 3), 16), g = parseInt(hex.slice(3, 5), 16), b = parseInt(hex.slice(5, 7), 16);
  const max = Math.max(r, g, b), min = Math.min(r, g, b);
  const lum = (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;
  const sat = max === 0 ? 0 : (max - min) / max;
  return sat > 0.18 && lum > 0.06 && lum < 0.94;
}

function extractColours(css) {
  const counts = new Map();
  for (const m of css.matchAll(/#([0-9a-f]{3}|[0-9a-f]{6})\b/gi)) {
    const hex = normHex(m[0]);
    if (!hex || NEUTRAL.test(hex.slice(1))) continue;
    counts.set(hex, (counts.get(hex) || 0) + 1);
  }
  for (const m of css.matchAll(/rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)/gi)) {
    const hex = '#' + [m[1], m[2], m[3]].map(n => (+n).toString(16).padStart(2, '0')).join('');
    if (NEUTRAL.test(hex.slice(1))) continue;
    counts.set(hex, (counts.get(hex) || 0) + 1);
  }
  return [...counts.entries()]
    .filter(([hex]) => isBrandworthy(hex))
    .sort((a, b) => b[1] - a[1])
    .slice(0, 14)
    .map(([hex, n]) => ({ hex, occurrences: n }));
}

function extractFonts(css) {
  const counts = new Map();
  for (const m of css.matchAll(/font-family\s*:\s*([^;}]+)/gi)) {
    for (const raw of m[1].split(',')) {
      const f = raw.trim().replace(/^["']|["']$/g, '');
      // Drop CSS variables (unresolved at this layer), generic families, and the
      // icon fonts every theme ships — "WooCommerce", "star", "dashicons" are
      // glyph sets, not the brand's typeface.
      if (!f) continue;
      if (/^var\(/i.test(f)) continue;
      if (/^(inherit|initial|unset|revert|sans-serif|serif|monospace|cursive|fantasy|system-ui|-apple-system|BlinkMacSystemFont|ui-\w+)$/i.test(f)) continue;
      if (/(icon|glyph|dashicon|fontawesome|font awesome|woocommerce|elementor|star|swiper|slick|material)/i.test(f)) continue;
      if (f.length < 3 || f.length > 40) continue;
      counts.set(f, (counts.get(f) || 0) + 1);
    }
  }
  return [...counts.entries()].sort((a, b) => b[1] - a[1]).slice(0, 8).map(([f, n]) => ({ family: f, occurrences: n }));
}

function extractLogos(html, base) {
  const out = [];
  const push = u => { try { if (u) out.push(new URL(u, base).href); } catch {} };
  for (const re of [
    /<meta[^>]+property=["']og:image["'][^>]+content=["']([^"']+)/i,
    /<meta[^>]+content=["']([^"']+)["'][^>]+property=["']og:image["']/i,
    /<link[^>]+rel=["'][^"']*apple-touch-icon[^"']*["'][^>]+href=["']([^"']+)/i,
    /<link[^>]+rel=["'][^"']*icon[^"']*["'][^>]+href=["']([^"']+)/i
  ]) { const m = html.match(re); if (m) push(m[1]); }
  for (const m of html.matchAll(/<img[^>]+(?:class|id|alt|src)=["'][^"']*logo[^"']*["'][^>]*>/gi)) {
    const src = m[0].match(/src=["']([^"']+)/i); if (src) push(src[1]);
  }
  return [...new Set(out)].slice(0, 6);
}

function extractThemeColor(html) {
  const m = html.match(/<meta[^>]+name=["']theme-color["'][^>]+content=["']([^"']+)/i);
  return m ? normHex(m[1].trim()) : null;
}

/* ---- the pipeline -------------------------------------------------------- */

async function scrape(url, onProgress = () => {}) {
  const target = /^https?:\/\//i.test(url) ? url : `https://${url}`;
  onProgress(10, `Fetching ${new URL(target).hostname}`);

  const page = await fetchUrl(target);
  if (!page) throw new Error(`Could not reach ${target}. Check the URL, or the site may block automated requests.`);
  const html = page.body;

  // Inline styles plus up to five linked stylesheets — enough to characterise a
  // brand without pulling an entire design system's worth of CSS.
  let css = [...html.matchAll(/<style[^>]*>([\s\S]*?)<\/style>/gi)].map(m => m[1]).join('\n');
  const sheets = [...html.matchAll(/<link[^>]+rel=["']stylesheet["'][^>]*href=["']([^"']+)/gi)]
    .map(m => { try { return new URL(m[1], target).href; } catch { return null; } })
    .filter(Boolean).slice(0, 5);

  onProgress(30, `Reading ${sheets.length} stylesheet${sheets.length === 1 ? '' : 's'}`);
  for (const s of sheets) {
    const r = await fetchUrl(s);
    if (r) css += '\n' + r.body;
  }

  const evidence = {
    url: target,
    hostname: new URL(target).hostname,
    title: (html.match(/<title[^>]*>([^<]+)/i)?.[1] || '').trim().slice(0, 120),
    themeColor: extractThemeColor(html),
    colours: extractColours(css),
    fonts: extractFonts(css),
    logos: extractLogos(html, target),
    cssBytes: css.length
  };
  return evidence;
}

// Download the best logo candidate so it can be embedded in the document.
// Word and PowerPoint reliably embed PNG and JPEG only. SVG and WebP — which
// most modern sites now serve — are rejected rather than embedded as a part that
// renders as a broken-image box on the recipient's machine.
async function fetchLogo(candidates) {
  const skipped = [];
  for (const u of candidates) {
    if (/\.(svg|webp|avif)(\?|$)/i.test(u)) { skipped.push(u.split('/').pop()); continue; }
    const r = await fetchUrl(u, { binary: true });
    if (!r) continue;
    const mime = (r.contentType.split(';')[0] || '').trim().toLowerCase();
    if (!/^image\/(png|jpeg|jpg)$/.test(mime)) { skipped.push(u.split('/').pop()); continue; }
    if (r.body.length < 200 || r.body.length > 2e6) continue;
    return { data: r.body.toString('base64'), mime: mime === 'image/jpg' ? 'image/jpeg' : mime, url: u };
  }
  return { none: true, skipped };
}

const FALLBACK_THEME = {
  name: 'Neutral corporate',
  primary: '#1F3A5F', secondary: '#2E5A88', accent: '#C9A227',
  textDark: '#1A1A1A', textMuted: '#5B6472', surface: '#FFFFFF', surfaceAlt: '#F4F6F9',
  headingFont: 'Georgia', bodyFont: 'Calibri',
  rationale: 'No usable brand colours were found on the site, so a neutral corporate palette is used.'
};

async function synthesise(evidence, onProgress = () => {}) {
  onProgress(55, 'Deciding the design system — Claude Opus 4.8');

  const out = await cortex.fire('prefrontal',
    `Here is visual evidence scraped from a brand's own website. Turn it into a document design ` +
    `system for corporate deliverables (decks, reports, spreadsheets).\n\n` +
    `=== EVIDENCE ===\n${JSON.stringify(evidence, null, 2)}\n\n` +
    `=== YOUR JUDGEMENT ===\n` +
    `Colour frequency is a signal, not an answer — the most-repeated hex is often border grey or a ` +
    `framework default, while the real brand colour appears fewer times on buttons and headers. ` +
    `Pick the colour a designer would name as this brand's. Discard anything that is clearly UI ` +
    `chrome. If theme-color meta is present it is usually authoritative.\n\n` +
    `Fonts: web fonts often have no Office equivalent. Map each to the closest typeface that is ` +
    `actually installed on a normal Windows and Mac machine — Georgia, Cambria, Garamond, Calibri, ` +
    `Arial, Helvetica, Verdana, Trebuchet MS, Tahoma. Never name a font that will silently fall back.\n\n` +
    `Contrast: every text colour must be legible on its stated background when printed in ` +
    `greyscale. Do not pick a light accent for body text.\n\n` +
    `Return STRICT JSON only:\n` +
    `{"name":"Brand name","primary":"#RRGGBB","secondary":"#RRGGBB","accent":"#RRGGBB",` +
    `"textDark":"#RRGGBB","textMuted":"#RRGGBB","surface":"#FFFFFF","surfaceAlt":"#RRGGBB",` +
    `"headingFont":"Office-safe family","bodyFont":"Office-safe family",` +
    `"rationale":"two sentences on why these were chosen and what you discarded"}`,
    {
      modelOverride: 'claude-opus-4-8',
      maxTokens: 3000,
      systemOverride:
        'You are a brand designer building a document template. You work only from the evidence ' +
        'given — you never invent a colour that was not observed, and if the evidence is too thin ' +
        'to identify a brand palette you say so in the rationale and return a restrained neutral ' +
        'scheme instead. Output raw JSON only.'
    });

  const theme = cortex.parseJSON(out.text || '');
  if (!theme || !theme.primary) return { ...FALLBACK_THEME, name: evidence.title || evidence.hostname };

  // Guard against a malformed hex reaching the XML writers.
  const hex = (v, fb) => (/^#[0-9a-f]{6}$/i.test(v || '') ? v : fb);
  return {
    name: theme.name || evidence.hostname,
    primary: hex(theme.primary, FALLBACK_THEME.primary),
    secondary: hex(theme.secondary, FALLBACK_THEME.secondary),
    accent: hex(theme.accent, FALLBACK_THEME.accent),
    textDark: hex(theme.textDark, FALLBACK_THEME.textDark),
    textMuted: hex(theme.textMuted, FALLBACK_THEME.textMuted),
    surface: hex(theme.surface, '#FFFFFF'),
    surfaceAlt: hex(theme.surfaceAlt, FALLBACK_THEME.surfaceAlt),
    headingFont: theme.headingFont || FALLBACK_THEME.headingFont,
    bodyFont: theme.bodyFont || FALLBACK_THEME.bodyFont,
    rationale: theme.rationale || ''
  };
}

async function buildKit(url, onProgress = () => {}) {
  const evidence = await scrape(url, onProgress);
  const theme = await synthesise(evidence, onProgress);

  onProgress(85, 'Fetching logo');
  const found = await fetchLogo(evidence.logos);
  const logo = found && !found.none ? found : null;
  if (!logo && found?.skipped?.length) {
    theme.logoNote = `Logo not embedded — the site serves ${found.skipped.slice(0, 2).join(', ')}. ` +
      `Word and PowerPoint only embed PNG or JPEG reliably. Upload a PNG to include it.`;
  }

  const info = db.prepare(
    `INSERT INTO brand_kits(name, source_url, theme, evidence, logo_data, logo_mime) VALUES(?,?,?,?,?,?)`
  ).run(theme.name, evidence.url, JSON.stringify(theme), JSON.stringify(evidence),
        logo?.data || null, logo?.mime || null);

  onProgress(100, 'Done');
  return { id: Number(info.lastInsertRowid), theme, evidence, hasLogo: !!logo };
}

const list = () => db.prepare('SELECT id, name, source_url, theme, logo_mime, created_at FROM brand_kits ORDER BY id DESC').all()
  .map(r => ({ id: r.id, name: r.name, sourceUrl: r.source_url, theme: JSON.parse(r.theme), hasLogo: !!r.logo_mime, createdAt: r.created_at }));

function get(id) {
  const r = db.prepare('SELECT * FROM brand_kits WHERE id = ?').get(id);
  if (!r) return null;
  return {
    id: r.id, name: r.name, sourceUrl: r.source_url,
    theme: JSON.parse(r.theme), evidence: JSON.parse(r.evidence || '{}'),
    logo: r.logo_data ? { data: r.logo_data, mime: r.logo_mime } : null
  };
}

const remove = id => db.prepare('DELETE FROM brand_kits WHERE id = ?').run(id);

module.exports = { buildKit, list, get, remove, scrape, FALLBACK_THEME };
