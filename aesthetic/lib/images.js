// The pictures.
//
// A design concept with grey boxes where the photography goes does not let
// anyone judge the design. So every section that the art direction says needs
// an image gets a real one — searched for, downloaded into the study folder,
// and rendered with its licence and its author recorded next to it.
//
// WHERE THEY COME FROM
// Openverse (openverse.org), the Creative Commons search index over Flickr,
// Wikimedia, museums, NASA, Smithsonian and the rest. It is used because it is
// the only free source that returns the LICENCE and a ready-made attribution
// string with every result — which is the part that matters here. The search is
// filtered to works that are licensed for commercial use and modification, and
// the results are then ranked so that the least encumbered licence wins:
//
//   CC0 / Public Domain Mark   no conditions at all
//   CC BY                      attribution required
//   CC BY-SA                   attribution required, and a derivative of the
//                              IMAGE must be shared alike — so it is taken last
//                              and labelled, because a client needs to know
//
// Nothing is ever hotlinked: every picture is downloaded, so the built site is
// self-contained and the source server is hit once rather than on every view.
// Every picture carries its attribution in the page, in the credits file and in
// the README — not because it is decorative, but because for CC BY and CC BY-SA
// it is the condition of use.
//
// WHAT THIS DOES NOT DO
// It does not promise a picture for every section. When nothing suitable comes
// back, the section keeps the generated plate and says so, which is honest.
// It does not search for people, logos or brands — a photograph of a
// recognisable person or mark carries rights beyond the image licence that no
// API can tell you about.
'use strict';
const fs = require('fs');
const path = require('path');
const net = require('./net');
const online = require('./online');
const { mapLimit } = require('./pool');

const API = 'https://api.openverse.org/v1/images/';
const MAX_BYTES = 6e6;
const PER_SECTION = 8;              // candidates fetched before one is chosen

/* Licence rank. Lower is freer. Anything not in this list is not used at all —
   an unknown licence is not a licence you can rely on. */
const LICENCE_RANK = { cc0: 0, pdm: 0, by: 1, 'by-sa': 2 };
const LICENCE_NAME = {
  cc0: 'CC0 1.0 (public domain dedication)', pdm: 'Public Domain Mark',
  by: 'CC BY', 'by-sa': 'CC BY-SA (share-alike applies to edits of the image)'
};

/* Words that make a picture a rights problem whatever its licence says: a
   recognisable person needs a model release, a brand mark needs permission. */
const AVOID = /\b(logo|logotype|brand(ing|mark)?|trademark|portrait|headshot|celebrity|model release|poster|(album|book|magazine|cd|dvd|record|single)\s*cover|cover art|screenshot|meme|cartoon|clip ?art|stock photo watermark)\b/i;

const clean = s => String(s == null ? '' : s).replace(/[^\w\s-]/g, ' ').replace(/\s+/g, ' ').trim();

/* The search terms for one section — as a LADDER, not a single string.
 *
 * Openverse matches every term, so a long query returns nothing: "Hero digital
 * marketing agency" has no results at all, while "billboard city" has 240. The
 * way a person uses a picture library is to start specific and get broader
 * until something comes back, and that is what is built here.
 *
 * In order of authority: what the Visual Director asked for in its media
 * treatment, what the Page Copy agent wrote as alt text, the architect's own
 * media note, and only then the section's name. The brand NAME is deliberately
 * never searched — it returns the client's own marketing, which is the thing
 * this concept replaces.
 */

/* Words that describe a BOX rather than a picture. They are what a layout is
   called, not what a photograph is of, and leaving them in a query is what
   makes it return nothing. */
const LAYOUT_WORDS = new Set(['hero', 'band', 'section', 'row', 'grid', 'teaser', 'card', 'cards',
  'block', 'panel', 'cta', 'call', 'action', 'wall', 'strip', 'intro', 'closing', 'opening',
  'header', 'footer', 'masthead', 'banner', 'tile', 'tiles', 'column', 'columns', 'split',
  'gallery', 'carousel', 'slider', 'module', 'component', 'layout', 'treatment', 'image',
  'imagery', 'photo', 'photograph', 'photography', 'picture', 'visual', 'visuals', 'shot',
  'full', 'bleed', 'wide', 'tall', 'crop', 'duotone', 'greyscale', 'grayscale', 'overlay']);

const STOP_WORDS = new Set(['the', 'a', 'an', 'of', 'and', 'or', 'for', 'with', 'to', 'in', 'on',
  'at', 'by', 'from', 'our', 'your', 'their', 'we', 'us', 'you', 'it', 'its', 'this', 'that',
  'these', 'those', 'is', 'are', 'be', 'as', 'all', 'one', 'two', 'three', 'new', 'more', 'most',
  'best', 'show', 'shows', 'showing', 'use', 'used', 'using', 'set', 'real', 'own', 'about']);

/* Words that are an INSTRUCTION to a designer, not a subject. The Visual
   Director writes "Existing office-floor photograph, mild duotone grade" —
   "existing", "duotone" and "grade" are what to do with the picture, and
   searching for them is what returned a chalkboard captioned "Free Culture
   Timeline" for a section about media reach. */
const INSTRUCTION_WORDS = new Set(['existing', 'current', 'supplied', 'unaltered', 'untouched',
  'placeholder', 'stock', 'asset', 'assets', 'duotone', 'graded', 'grade', 'grading', 'mild',
  'flat', 'radius', 'lockup', 'removed', 'replace', 'replaced', 'replacing', 'reuse', 'reused',
  'keep', 'kept', 'same', 'until', 'unless', 'supply', 'swap', 'swapped', 'version', 'file',
  'sized', 'scaled', 'cropped', 'crop', 'tight', 'loose', 'soft', 'hard', 'warm', 'cool',
  // "none", "n/a", "no image" are the director saying there is NO picture —
  // they were searched for as the subject ("none why city landing").
  'none', 'nil', 'n/a', 'na', 'null', 'no', 'not', 'needed', 'required', 'why', 'visible', 'name']);

function wordSet(doc) {
  // The client's own name is never searched: it returns the client's marketing.
  return new Set(clean(doc.brand.name).toLowerCase().split(/\s+/).filter(Boolean));
}

const words = (t, brand = new Set()) => clean(t).toLowerCase().split(/\s+/)
  .filter(w => w.length > 2 && !STOP_WORDS.has(w) && !LAYOUT_WORDS.has(w)
    && !INSTRUCTION_WORDS.has(w) && !brand.has(w));

function queryFor(doc, page, section, direction = {}, slot = 0) {
  const media = direction.media || {};
  const brand = wordSet(doc);
  /* Alt text FIRST. It is the one field written to describe what the picture
     SHOWS — "Silhouetted team members working at computers in the office" —
     where the treatment describes what to do with a picture you already have. */
  const sources = [direction.alt, section.media, media.treatment, section.name, page.name];
  const terms = [];
  for (const src of sources) for (const w of words(src, brand)) if (!terms.includes(w)) terms.push(w);
  const category = words(doc.brand.category, brand);

  /* The ladder. Three or four specific words, then fewer, then the category on
     its own — which for "digital marketing agency" means "marketing", a word
     that has tens of thousands of photographs behind it. */
  const ladder = [];
  const add = list => { const q = list.filter(Boolean).slice(0, 4).join(' ').trim(); if (q && !ladder.includes(q)) ladder.push(q); };
  // Each slot of a multi-picture section starts from a different word, so a
  // gallery of four is four different photographs rather than four of one.
  const rotated = slot ? [...terms.slice(slot), ...terms.slice(0, slot)] : terms;
  /* The category's NOUN anchors the broader rungs ("architects" in "Luxury -
     TurnKey Architects", "agency" in "digital marketing agency"): "project
     luxury" found giraffes; "project architects" finds buildings. */
  const noun = category[category.length - 1];
  add(rotated.slice(0, 4));
  add(rotated.slice(0, 3));
  add([...rotated.slice(0, 2), noun]);
  add(rotated.slice(0, 2));
  add([rotated[0], noun]);
  add(category.slice(-2));
  add([noun]);
  add(['office']);                       // the last resort; kept only if it fits the brand's world
  return ladder;
}

/* The brand's world, as word stems: the category and the kind of site
   ("luxury turnkey architects" → luxur, turnk, archi). A picture whose title or
   tags share none of them is about something else. */
function contextOf(doc) {
  /* The category the client typed, only: the architect's site type names the
     CMS ("WordPress, Elementor") and places ("South India"), which matched
     anything. Six-letter stems, so "archit" does not match "archive". */
  const brand = wordSet(doc);
  return [...new Set(words(doc.brand.category || '', brand).filter(w => w.length >= 5).map(w => w.slice(0, 6)))].slice(0, 6);
}
function contextHits(context, row) {
  if (!context.length) return 0;
  const hay = `${row.title || ''} ${(row.tags || []).join(' ')}`.toLowerCase();
  return context.reduce((n, stem) => n + (hay.includes(stem) ? 1 : 0), 0);
}

/* One search. Returns the candidates that are usable, best licence first. */
async function search(query, { n = PER_SECTION, orientation = '', page = 1, onLog = () => {} } = {}) {
  const url = `${API}?q=${encodeURIComponent(query)}`
    + `&license_type=commercial,modification&page_size=${Math.min(20, n * 2)}${page > 1 ? `&page=${page}` : ''}`
    + `&mature=false&filter_dead=true${orientation ? `&aspect_ratio=${orientation}` : ''}`;
  const r = await online.withNetwork(
    () => net.getJSON(url, { timeout: 20000, headers: { Accept: 'application/json' } }),
    { where: 'searching Openverse for photography', onLog, tries: 2, maxMs: 90000 });
  const rows = ((r && r.json) || {}).results || [];
  return rows
    .filter(x => x && x.url && LICENCE_RANK[String(x.license).toLowerCase()] != null)
    .filter(x => !AVOID.test(`${x.title || ''} ${(x.tags || []).map(t => t.name).join(' ')}`))
    .map(x => ({
      id: x.id,
      tags: (x.tags || []).map(t => String(t.name || '')).slice(0, 12),
      title: String(x.title || '').slice(0, 140),
      creator: String(x.creator || '').slice(0, 90),
      creatorUrl: x.creator_url || '',
      source: x.source || x.provider || '',
      sourceUrl: x.foreign_landing_url || x.detail_url || '',
      licence: String(x.license).toLowerCase(),
      licenceName: LICENCE_NAME[String(x.license).toLowerCase()],
      licenceUrl: x.license_url || '',
      attribution: String(x.attribution || '').replace(/\s+/g, ' ').trim(),
      width: x.width || 0, height: x.height || 0,
      url: x.url
    }))
    .map(x => ({ ...x, hits: termHits(query, x) }))
    .sort((a, b) => (b.hits - a.hits)
      || (LICENCE_RANK[a.licence] - LICENCE_RANK[b.licence])
      || (b.width * b.height) - (a.width * a.height));
}

/* How many of the words searched for actually appear in what came back. */
function termHits(query, row) {
  const hay = `${row.title || ''} ${(row.tags || []).map(t => t.name || t).join(' ')}`.toLowerCase();
  const terms = String(query).toLowerCase().split(/\s+/).filter(w => w.length > 2);
  return terms.reduce((n, w) => n + (hay.includes(w) ? 1 : 0), 0);
}

/* Download one candidate. A picture that is not actually an image, or is
   enormous, is rejected rather than written to disk and linked from a page. */
async function download(candidate, file, { onLog = () => {} } = {}) {
  /* The status is read, not guessed from the size: a "429 Too Many Requests"
     page from Wikimedia used to surface as "too small to be a photograph".
     A rate limit is waited out (Retry-After, at most 8s) and tried again. */
  let r = null;
  for (let attempt = 0; attempt < 3; attempt++) {
    r = await online.withNetwork(
      () => net.request(candidate.url, { as: 'buffer', timeout: 25000, maxBytes: MAX_BYTES }),
      { where: `downloading ${candidate.source} image`, onLog, tries: 2, maxMs: 90000 });
    if (!r || (r.status !== 429 && r.status !== 503)) break;
    const wait = Math.min(8, Number((r.headers || {})['retry-after']) || 2 * (attempt + 1));
    await new Promise(done => setTimeout(done, wait * 1000));
  }
  if (r && r.status >= 400) throw new Error(`the server answered ${r.status}`);
  const buf = r && r.body;
  if (!Buffer.isBuffer(buf) || buf.length < 4096) throw new Error('the download was empty or too small to be a photograph');
  const kind = sniff(buf);
  if (!kind) throw new Error('the download was not a JPEG, PNG or WebP');
  const target = file.replace(/\.\w+$/, '') + '.' + kind;
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, buf);
  return { file: target, bytes: buf.length, kind };
}

/* The first bytes say what a file really is. A server that answers a .jpg URL
   with an HTML error page should not end up as an <img src>. */
function sniff(buf) {
  if (buf[0] === 0xFF && buf[1] === 0xD8) return 'jpg';
  if (buf.slice(0, 8).toString('hex') === '89504e470d0a1a0a') return 'png';
  if (buf.slice(0, 4).toString() === 'RIFF' && buf.slice(8, 12).toString() === 'WEBP') return 'webp';
  return null;
}

/* Find and download a picture for every section that wants one.
 *
 * Which sections want one: the art direction says so explicitly (media.use),
 * or the pattern is one that is meaningless without a picture. The result is a
 * manifest keyed `page/section`, which the renderers read — and which is
 * written to disk so a rebuild does not re-download anything. */
/* The patterns that have somewhere to put a picture. The rest — a stat row, a
   logo wall, a pricing table, an FAQ — are typographic by design, and pushing a
   photograph into one makes it worse, not more "holistic". */
const WANTS_IMAGE = new Set(['hero', 'split', 'gallery', 'quote', 'band', 'editorial']);

/* A gallery is four pictures, not one. */
const SLOTS = { gallery: 4 };

async function collect(doc, dir, { onLog = () => {}, sitegen, limit = 140, force = false, scope = 'all' } = {}) {
  const manifest = load(dir);
  const imgDir = path.join(dir, 'img');
  let found = 0, reused = 0, failed = 0;
  const wanted = [];

  for (const page of doc.pages) {
    // In the order the pages render them, so the index-based pattern fallback
    // (section 0 is the hero) agrees with sitegen and figmadoc.
    for (const [i, section] of page.sections.slice().sort((a, b) => a.order - b.order).entries()) {
      const direction = sitegen.directed(doc, page, section);
      const kind = direction.pattern || sitegen.patternOf(section, i);
      const media = direction.media || {};
      /* In 'all' scope every pattern that can carry a picture gets one, because
         the point of the concept is to SEE the design. The Visual Director's
         own preference is not thrown away — where it said no image, that is
         recorded so the developer knows the section is meant to be typographic
         once real photography exists. */
      const directorSaysNo = media.use === false;
      const wantsIt = scope === 'all'
        ? (media.use === true || WANTS_IMAGE.has(kind))
        : (media.use === true || (!directorSaysNo && WANTS_IMAGE.has(kind)));
      if (!wantsIt) continue;
      const slots = SLOTS[kind] || 1;
      for (let slot = 0; slot < slots; slot++) {
        wanted.push({ page, section, direction, kind, slot, slots, directorSaysNo });
      }
    }
  }

  onLog(`Finding photography for ${wanted.length} sections. Only works licensed for commercial use and modification are considered, and every one is credited.`);

  /* Four at a time. One section after another took 4–12 seconds each — ten
     minutes for a 14-page site — and Openverse answers four concurrent
     searches from one client without complaint. */
  const context = contextOf(doc);
  const used = new Set(Object.values(manifest.images).map(x => x && x.sourceUrl).filter(Boolean));
  const one = async ({ page, section, direction, kind, slot, slots, directorSaysNo }) => {
    const key = slots > 1 ? `${page.key}/${section.key}-${slot}` : `${page.key}/${section.key}`;
    // One file per slot. A gallery's four slots used to share one filename, so
    // each download overwrote the last; a held entry from that era points at
    // the shared file and is fetched again.
    const stem = slots > 1 ? `${page.key}-${section.key}-${slot}` : `${page.key}-${section.key}`;
    const held = manifest.images[key];
    const heldOk = held && fs.existsSync(path.join(dir, held.file))
      && (slots === 1 || path.basename(held.file).replace(/\.[^.]+$/, '') === stem);
    if (!force && heldOk) { reused++; return; }
    const ladder = queryFor(doc, page, section, direction, slot);
    try {
      const orientation = kind === 'quote' ? 'tall' : kind === 'hero' ? 'wide' : '';
      let candidates = [], query = ladder[0];
      // Specific first, broader until something comes back. The orientation
      // filter is dropped on the way down too — a usable photograph in the
      // wrong shape beats a grey box in the right one.
      let loose = false;
      for (const [step, q] of ladder.entries()) {
        const last = step === ladder.length - 1;
        /* The broad rungs ("project architects", "architects") are shared by
           many sections, and their first page of results runs out — so they
           page further in until a photograph nobody has used turns up. */
        const broad = step >= ladder.length - 4;
        let hits = [];
        for (let pg = 1; pg <= (broad ? 4 : 1); pg++) {
          const got = await search(q, { orientation: step < 2 ? orientation : '', page: pg, onLog });
          hits = got;
          if (!got.length) break;
          if (got.some(x => !used.has(x.sourceUrl) && x.hits > 0 && (!context.length || contextHits(context, x) > 0))) break;
        }
        // A result that contains none of the words searched for is not a
        // picture of the right thing. It is only accepted at the final rung,
        // and then it is labelled as a generic stand-in rather than passed off
        // as art direction.
        /* Relevant means it shows what was asked for AND belongs to the
           brand's world: a photo that matches one generic word ("project")
           but nothing about an architecture practice is the giraffe that
           ended up in a portfolio. Two or more matched words is specific
           enough on its own. Pictures already used elsewhere are skipped. */
        const fresh = hits.filter(x => !used.has(x.sourceUrl));
        const relevant = fresh.filter(x => x.hits > 0 && (!context.length || contextHits(context, x) > 0))
          .sort((a, b) => contextHits(context, b) - contextHits(context, a));
        if (relevant.length) { candidates = relevant; query = q; break; }
        const inWorld = fresh.filter(x => !context.length || contextHits(context, x) > 0);
        if (last && inWorld.length) { candidates = inWorld; query = q; loose = true; }
      }
      if (!candidates.length) { failed++; onLog(`  nothing licensed for ${key} — tried "${ladder.join('", "')}" — it keeps its generated plate`, 'warn'); return; }
      let placed = null;
      for (const candidate of candidates.filter(x => !used.has(x.sourceUrl)).slice(0, 3)) {
        // Claimed BEFORE the download: four searches run at once, and checking
        // only afterwards let the same photograph land in five sections.
        used.add(candidate.sourceUrl);
        try { placed = { ...candidate, ...(await download(candidate, path.join(imgDir, `${stem}.jpg`), { onLog })) }; break; }
        catch (e) { used.delete(candidate.sourceUrl); onLog(`  ${candidate.source} would not serve the file (${e.message.slice(0, 60)}) — trying the next one`, 'warn'); }
      }
      if (!placed) { failed++; return; }
      manifest.images[key] = {
        file: path.relative(dir, placed.file).split(path.sep).join('/'),
        query, pattern: kind,
        alt: altFor(direction, section, query),
        title: placed.title, creator: placed.creator, creatorUrl: placed.creatorUrl,
        source: placed.source, sourceUrl: placed.sourceUrl,
        licence: placed.licence, licenceName: placed.licenceName, licenceUrl: placed.licenceUrl,
        attribution: placed.attribution, bytes: placed.bytes,
        shareAlike: placed.licence === 'by-sa',
        loose, hits: placed.hits || 0, directorSaysNo: !!directorSaysNo
      };
      found++;
      onLog(`  ${key}: "${(placed.title || '').slice(0, 48)}" by ${placed.creator || 'unknown'} — ${placed.licenceName}${loose ? ' (generic stand-in — nothing matched the subject)' : ''}`);
    } catch (e) {
      failed++;
      onLog(`  image search failed for ${key}: ${e.message.slice(0, 120)}`, 'warn');
    }
  };
  await mapLimit(wanted.slice(0, limit), 4, one);

  /* Repair the alt text of anything already on disk. Earlier builds wrote the
     photo's own title into it, which is neither a description of the picture
     nor usable as art direction — and re-downloading 70 images to fix a string
     would be absurd. */
  let repaired = 0;
  for (const { page, section, direction, kind, slot, slots } of wanted) {
    const key = slots > 1 ? `${page.key}/${section.key}-${slot}` : `${page.key}/${section.key}`;
    const held = manifest.images[key];
    if (!held) continue;
    const want = altFor(direction, section, held.query);
    if (held.alt === want) continue;
    held.alt = want;
    repaired++;
  }
  if (repaired) onLog(`  repaired the alt text on ${repaired} image${repaired === 1 ? '' : 's'}`);

  manifest.at = new Date().toISOString();
  manifest.counts = { found, reused, failed, wanted: wanted.length, repaired };
  save(dir, manifest);
  onLog(`Photography: ${found} downloaded, ${reused} already held, ${failed} sections kept their generated plate.`);
  return manifest;
}

/* What the picture shows, in the order of who actually knows: the Page Copy
   agent wrote alt text for exactly this purpose; the architect's media note is
   next; the subject that was searched for is a true description of what came
   back; the section name is the last resort. */
function altFor(direction, section, query) {
  const text = v => String(v == null ? '' : v).replace(/\s+/g, ' ').trim();
  const alt = text(direction.alt);
  if (alt.length > 8) return alt.slice(0, 220);
  const media = text(section.media);
  if (media.length > 8) return media.slice(0, 220);
  if (query) return `A photograph of ${query}`.slice(0, 220);
  return text(section.name) || 'Section image';
}

const manifestFile = dir => path.join(dir, 'img', 'credits.json');
function load(dir) {
  try { return JSON.parse(fs.readFileSync(manifestFile(dir), 'utf8')); }
  catch { return { images: {}, at: null, counts: {} }; }
}
function save(dir, manifest) {
  fs.mkdirSync(path.join(dir, 'img'), { recursive: true });
  fs.writeFileSync(manifestFile(dir), JSON.stringify(manifest, null, 1));
  fs.writeFileSync(path.join(dir, 'img', 'CREDITS.txt'), creditsText(manifest));
}

/* The credits, as a file a client can hand to a lawyer. */
function creditsText(manifest) {
  const rows = Object.entries(manifest.images || {});
  const lines = ['PHOTOGRAPHY CREDITS', '',
    'Every image in this concept is used under a Creative Commons licence that',
    'permits commercial use and modification. The attribution below is the',
    'condition of that licence for everything except CC0 and the Public Domain',
    'Mark, which have no conditions.', '',
    'Images marked CC BY-SA carry share-alike: if you EDIT the photograph, the',
    'edited photograph must be released under the same licence. That does not',
    'affect the page it sits on. Replace those with your own or with a CC0',
    'image if that is a problem.', ''];
  for (const [key, img] of rows) {
    lines.push(`${key}`);
    lines.push(`  file        ${img.file}`);
    lines.push(`  title       ${img.title || '(untitled)'}`);
    lines.push(`  creator     ${img.creator || '(unknown)'}${img.creatorUrl ? ` — ${img.creatorUrl}` : ''}`);
    lines.push(`  source      ${img.source}${img.sourceUrl ? ` — ${img.sourceUrl}` : ''}`);
    lines.push(`  licence     ${img.licenceName}${img.licenceUrl ? ` — ${img.licenceUrl}` : ''}`);
    if (img.attribution) lines.push(`  attribution ${img.attribution}`);
    lines.push('');
  }
  if (!rows.length) lines.push('(No photography was placed — every section is showing its generated plate.)');
  return lines.join('\n');
}

module.exports = { contextOf, contextHits, collect, search, download, queryFor, load, creditsText, LICENCE_NAME, LICENCE_RANK, WANTS_IMAGE };
