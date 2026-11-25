// Text layer: feed parsing, article extraction, sentences, spans, shingles.
// Deterministic and dependency-free so ingestion is fast and reproducible.

const ENT = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', rsquo: '’', lsquo: '‘', rdquo: '”', ldquo: '“', ndash: '–', mdash: '—', hellip: '…', rupee: '₹' };
export function decode(s = '') {
  return s.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(+d))
    .replace(/&([a-z]+);/gi, (m, n) => ENT[n.toLowerCase()] ?? m);
}
export const stripTags = (s = '') => decode(s.replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>/gi, ' ').replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim();

const tag = (block, name) => {
  const m = block.match(new RegExp(`<${name}(?:\\s[^>]*)?>([\\s\\S]*?)</${name}>`, 'i'));
  return m ? decode(m[1]).trim() : '';
};

export function parseFeed(xml) {
  const items = [];
  const blocks = xml.match(/<item[\s>][\s\S]*?<\/item>/gi) || xml.match(/<entry[\s>][\s\S]*?<\/entry>/gi) || [];
  for (const b of blocks) {
    let link = tag(b, 'link');
    if (!link || link.startsWith('<')) { const m = b.match(/<link[^>]*href="([^"]+)"/i); link = m ? m[1] : ''; }
    const guid = tag(b, 'guid');
    if (!/^https?:/.test(link) && /^https?:/.test(guid)) link = guid;
    const title = stripTags(tag(b, 'title'));
    const desc = stripTags(tag(b, 'description') || tag(b, 'summary') || tag(b, 'content:encoded') || tag(b, 'content'));
    const date = tag(b, 'pubDate') || tag(b, 'dc:date') || tag(b, 'published') || tag(b, 'updated');
    const author = stripTags(tag(b, 'dc:creator') || tag(b, 'author'));
    const t = Date.parse(date);
    if (title && /^https?:/.test(link)) items.push({ title, summary: desc.slice(0, 1200), url: link.trim(), published: Number.isFinite(t) ? t : null, author });
  }
  return items;
}

// Google News sitemaps (<news:news>) and sitemap indexes. Plain sitemaps are
// accepted too when entries carry a recent <lastmod>.
export function parseSitemap(xml) {
  if (/<sitemapindex/i.test(xml)) return { index: [...xml.matchAll(/<sitemap>[\s\S]*?<loc>\s*(?:<!\[CDATA\[)?\s*([^<\]\s]+)[\s\S]*?<\/sitemap>/gi)].map((m) => decode(m[1])), items: [] };
  const items = [];
  for (const m of xml.matchAll(/<url>([\s\S]*?)<\/url>/gi)) {
    const b = m[1]; const loc = stripTags(tag(b, 'loc')).trim(); if (!/^https?:/.test(loc)) continue;
    const t = Date.parse(tag(b, 'news:publication_date') || tag(b, 'lastmod') || '');
    items.push({ url: decode(loc), title: stripTags(tag(b, 'news:title')), published: Number.isFinite(t) ? t : null, keywords: stripTags(tag(b, 'news:keywords')), lang: stripTags(tag(b, 'news:language')) });
  }
  return { index: [], items };
}

// Readability-lite: prefer <article>, JSON-LD articleBody, then the densest run of <p>.
export function extractArticle(html, baseUrl) {
  const meta = (p) => { const m = html.match(new RegExp(`<meta[^>]+(?:property|name)=["']${p}["'][^>]*content=["']([^"']*)["']`, 'i')) || html.match(new RegExp(`<meta[^>]+content=["']([^"']*)["'][^>]*(?:property|name)=["']${p}["']`, 'i')); return m ? decode(m[1]) : ''; };
  const title = meta('og:title') || stripTags(tag(html, 'title'));
  const description = meta('og:description') || meta('description');
  const published = Date.parse(meta('article:published_time') || meta('og:published_time') || meta('publish-date') || meta('date') || '') || null;
  const author = meta('author') || meta('article:author');
  let body = '';
  for (const m of html.matchAll(/<script[^>]+application\/ld\+json[^>]*>([\s\S]*?)<\/script>/gi)) {
    const ab = m[1].match(/"articleBody"\s*:\s*"((?:[^"\\]|\\.)*)"/);
    if (ab) { try { body = JSON.parse('"' + ab[1] + '"'); } catch { body = ab[1]; } break; }
  }
  if (body.length < 400) {
    const scope = (html.match(/<article[\s\S]*?<\/article>/i) || [html])[0];
    const paras = [...scope.matchAll(/<p[^>]*>([\s\S]*?)<\/p>/gi)].map((m) => stripTags(m[1]).replace(/\bstoryline \d+\b/gi, ' ').trim()).filter((p) => p.length > 60 && !/cookie|subscribe|newsletter|sign in|all rights reserved|download the app/i.test(p));
    const joined = paras.join('\n\n');
    if (joined.length > body.length) body = joined;
  }
  body = stripTags(body.replace(/\\n/g, '\n')).replace(/\s+/g, ' ').replace(/([a-z\u2019"”][.?!])([A-Z][a-z])/g, '$1 $2').replace(/\bstoryline \d+\b/gi, '').slice(0, 20000);
  const links = [];
  for (const m of html.matchAll(/<a[^>]+href=["']([^"'#]+)["']/gi)) {
    try { const u = new URL(decode(m[1]), baseUrl); if (/^https?:/.test(u.protocol)) links.push(u.href); } catch {}
    if (links.length > 400) break;
  }
  return { title, description, published, author, body, links };
}

const ABBR = /\b(Mr|Mrs|Ms|Dr|Prof|Sr|Jr|St|Gen|Col|Lt|Capt|Sgt|Rs|No|Nos|vs|v|Hon|Govt|Inc|Ltd|Co|Corp|Jan|Feb|Mar|Apr|Jun|Jul|Aug|Sep|Sept|Oct|Nov|Dec|U\.S|U\.K|i\.e|e\.g)\.$/i;
export function sentences(text) {
  const out = []; let start = 0;
  const re = /[.!?।]["”’)]?\s+(?=["“‘(]?[A-Z0-9ऀ-ൿ])/g; let m;
  while ((m = re.exec(text))) {
    const end = m.index + m[0].trimEnd().length;
    const chunk = text.slice(start, end);
    if (ABBR.test(chunk.trim().split(/\s+/).slice(-1)[0] || '') || /\b[A-Z]\.$/.test(chunk.trim())) continue;
    out.push({ text: chunk.trim(), start, end }); start = m.index + m[0].length;
  }
  if (start < text.length && text.slice(start).trim()) out.push({ text: text.slice(start).trim(), start, end: text.length });
  return out.filter((s) => s.text.length > 25 && s.text.length < 600);
}

export const STOP = new Set(('a an and are as at be been but by for from has have had he her his i in into is it its of on or our she that the their them they this to was were will with would can could should may might not no yes do does did about after before over under than then there these those which who whom what when where why how also more most new said says say just only very up out off all any some such per via amid against between during while who\'s it\'s its india indian news today latest report reports says live updates video watch photos read saying told claim tells asked being talked talking people think opinion').split(/\s+/));
export function tokens(s) {
  return (s.toLowerCase().normalize('NFKC').match(/[\p{L}\p{N}][\p{L}\p{N}'-]*/gu) || []).map((t) => t.replace(/'s$/, '')).filter((t) => t.length > 1 && !STOP.has(t));
}
export function stem(t) { return t.length > 4 ? t.replace(/(ings|ing|edly|ed|es|s|ly)$/, '') : t; }
export const keyset = (s) => new Set(tokens(s).map(stem));
export function jaccard(a, b) { if (!a.size || !b.size) return 0; let i = 0; for (const x of a) if (b.has(x)) i++; return i / (a.size + b.size - i); }
export function overlap(a, b) { if (!a.size || !b.size) return 0; let i = 0; for (const x of a) if (b.has(x)) i++; return i / Math.min(a.size, b.size); }

function hash32(s) { let h = 2166136261; for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); } return h >>> 0; }
export function shingles(text, k = 5, max = 400) {
  const w = (text.toLowerCase().match(/[\p{L}\p{N}]+/gu) || []); const set = new Set();
  for (let i = 0; i + k <= w.length && set.size < max; i++) set.add(hash32(w.slice(i, i + k).join(' ')));
  return [...set];
}
export function shingleSim(a, b) { if (!a?.length || !b?.length) return 0; const B = new Set(b); let i = 0; for (const x of a) if (B.has(x)) i++; return i / Math.min(a.length, b.length); }
export const contentHash = (s) => hash32(s.replace(/\s+/g, ' ').trim().toLowerCase()).toString(36);

// Numbers with spans: currency, percentages, Indian units (lakh, crore), plain figures.
const NUM_RE = /(?:(?:Rs\.?|₹|INR|\$|US\$|€|£)\s?)?\d[\d,]*(?:\.\d+)?\s?(?:%|per cent|percent|lakh|crore|million|billion|trillion|bn|mn|cr|km|kg|tonnes?|MW|GW|bps|basis points)?/gi;
export function numbers(text) {
  const out = [];
  for (const m of text.matchAll(NUM_RE)) {
    const v = m[0].trim(); if (/^\d{1,2}$/.test(v) && !/%/.test(v)) continue;     // skip bare small integers
    if (/^(19|20)\d{2}$/.test(v)) continue;                                        // years are dates, not figures
    out.push({ value: v, start: m.index, end: m.index + m[0].trimEnd().length });
  }
  return out;
}
export const normNum = (v) => v.toLowerCase().replace(/rs\.?|₹|inr/g, 'rs').replace(/per cent|percent/g, '%').replace(/[\s,]/g, '');

export function quotes(text) {
  const out = [];
  for (const m of text.matchAll(/[“"]([^”"]{20,400})[”"]/g)) out.push({ text: m[1].trim(), start: m.index + 1, end: m.index + 1 + m[1].length });
  return out;
}

const SAID = /\b(said|says|told|stated|added|claimed|alleged|announced|noted|argued|warned|denied|confirmed|according to)\b/i;
export function speaker(sentence) {
  let m = sentence.match(/according to ((?:the )?[A-Z][\w.'’-]*(?:\s+(?:of|for|the|and|[A-Z][\w.'’-]*)){0,7})/);
  if (m) return m[1].replace(/\s+(of|for|the|and)$/, '').trim();
  m = sentence.match(/([A-Z][\w.'’-]+(?:\s+[A-Z][\w.'’-]+){0,4})(?:,\s[^,]{3,80},)?\s+(?:said|says|told|stated|added|claimed|alleged|announced|noted|argued|warned|denied|confirmed)\b/);
  if (m && !/^(The|This|It|He|She|They|We|But|And|In|On|A)$/.test(m[1])) return m[1].trim();
  m = sentence.match(/(?:said|says|told|added)\s+([A-Z][\w.'’-]+(?:\s+[A-Z][\w.'’-]+){0,4})/);
  return m ? m[1].trim() : null;
}
export const hasAttribution = (s) => SAID.test(s);

export function names(text) {
  const out = new Set();
  for (const m of text.matchAll(/\b([A-Z][a-z’'.-]+(?:\s+(?:[A-Z][a-z’'.-]+|of|de|bin|al-|van)){1,4})\b/g)) {
    const n = m[1].replace(/\s+(of|de)$/, '');
    if (!/^(The|A|An|In|On|At|This|That|But|And|However|Meanwhile|On Monday|On Tuesday)\b/.test(n) && n.split(' ').length >= 2) out.add(n);
  }
  for (const m of text.matchAll(/\b([A-Z]{2,6})\b/g)) if (!/^(PTI|ANI|IANS|THE|AND|FOR|NEW|LIVE)$/.test(m[1])) out.add(m[1]);
  return [...out];
}

// Small sentiment/stance lexicon for conversation. It measures tone, not truth,
// and the social lens says so.
const POS = new Set('good great welcome welcomed praise praised support supported win won relief happy hope hopeful proud success successful boost growth gain gains strong progress positive brilliant excellent love thank thanks safe resolved best improve improved benefit'.split(' '));
// Romanised Hindi, Tamil and Telugu (Hinglish, Tanglish) praise and complaint, as people type them.
const POS_ROM = 'badhiya badiya mast zabardast jabardast shandaar shandar accha achha acha achchha sahi kamaal kamal jhakaas bindaas dhansu solid nalla nallaa sema semma mass bagundi bagunnadi keka adipoli'.split(' ');
const NEG_ROM = 'bekar bekaar bakwas bakwaas ghatiya ghatia faltu dhokha dhoka bura kharab kharaab chor loot lootera mokka mosam mosamu waste bekaru'.split(' ');
const NEG = new Set('bad worst angry anger outrage shame shameful fail failed failure crisis loss losses fear afraid scam corrupt corruption protest protests attack attacked killed dead death deaths disaster chaos blame blamed fraud lie lies fake hate hurt injured crash slump fall fell poor weak negative ban banned arrest arrested violence terrible awful sad concern concerns worried'.split(' '));
for (const w of POS_ROM) POS.add(w); for (const w of NEG_ROM) NEG.add(w);
const NEGATE = new Set(['not', 'no', 'never', "isn't", "wasn't", "don't", "didn't", 'hardly', 'without']);
// Hindi, Tamil and Telugu put the negation after the word ("accha nahi", "nalla illa", "bagaledu" aside).
const NEGATE_AFTER = new Set(['nahi', 'nahin', 'nai', 'mat', 'illa', 'illai', 'ledu', 'kadu']);
export function sentiment(text) {
  const w = text.toLowerCase().match(/[a-z']+/g) || []; let s = 0, n = 0;
  for (let i = 0; i < w.length; i++) { const v = POS.has(w[i]) ? 1 : NEG.has(w[i]) ? -1 : 0; if (!v) continue; const neg = NEGATE.has(w[i - 1]) || NEGATE.has(w[i - 2]) || NEGATE_AFTER.has(w[i + 1]) || NEGATE_AFTER.has(w[i + 2]); s += neg ? -v : v; n++; }
  return n ? Math.max(-1, Math.min(1, s / Math.sqrt(n * 2))) : 0;
}
export function emotion(text) {
  const t = text.toLowerCase();
  if (/(angry|outrage|furious|shame|disgust)/.test(t)) return 'anger';
  if (/(fear|afraid|worried|scared|panic|concern)/.test(t)) return 'fear';
  if (/(sad|grief|mourn|tragic|heartbreak)/.test(t)) return 'sadness';
  if (/(happy|joy|celebrat|proud|thrilled|congrat)/.test(t)) return 'joy';
  if (/(lol|lmao|joke|meme|funny|😂)/.test(t)) return 'humour';
  return 'neutral';
}
export function stanceOf(text) {
  const t = text.toLowerCase();
  if (/(fake|false|lie|hoax|misleading|not true|propaganda|debunk|doubt|questionable|deny|denies)/.test(t)) return 'disputes';
  if (/(confirm|true|right|agree|support|finally|well done|good move|welcome)/.test(t)) return 'supports';
  if (/\?\s*$/.test(t) || /(why|how come|what about|anyone know)/.test(t)) return 'questions';
  return 'discusses';
}

export function detectLang(s) {
  if (/[஀-௿]/.test(s)) return 'ta'; if (/[ఀ-౿]/.test(s)) return 'te';
  if (/[ಀ-೿]/.test(s)) return 'kn'; if (/[ഀ-ൿ]/.test(s)) return 'ml';
  if (/[ऀ-ॿ]/.test(s)) return 'hi'; return romanised(s) || 'en';
}

// Indian languages typed in Latin letters: Hinglish (hi-Latn), Tanglish (ta-Latn), Telugu (te-Latn). Function
// words that English does not use; two distinct ones, at least an eighth of the words, so an English post that
// quotes one ("bhai", "yaar") stays English.
const ROMAN = {
  'hi-Latn': new Set('hai hain tha thi nahi nahin kya kyu kyun kyon bhai yaar mera meri mere tera teri apna apni hum tum aap kar karo karna kiya raha rahi gaya gayi hoga hogi bahut bohot bhi aur lekin magar toh matlab sab kuch koi kaise kaisa kitna kab yeh woh ye wo mein mujhe tujhe hamara unka unki iska iski wala wali accha achha acha bas abhi phir jab tab ek dekho chahiye sakta sakte'.split(' ')),
  'ta-Latn': new Set('enna illa illai romba nalla irukku iruku irukken panna pannunga vanakkam da di machan sema semma paaru paarunga neenga naan nee avan aval enakku unakku epdi eppadi yen thalaivar vera level mass'.split(' ')),
  'te-Latn': new Set('enti emiti ledu undi unnadi bagundi chala meeru nenu nuvvu vaadu adi idi anna garu cheyyi chesaru chestunnaru ela endhuku kuda kooda'.split(' ')),
};
export function romanised(s) {
  const w = String(s || '').toLowerCase().match(/[a-z]+/g) || []; if (w.length < 3) return null;
  let best = null, bn = 0;
  for (const [code, set] of Object.entries(ROMAN)) { const hits = new Set(w.filter((x) => set.has(x))); if (hits.size > bn) { bn = hits.size; best = code; } }
  const n = w.filter((x) => ROMAN[best]?.has(x)).length;
  return best && bn >= 2 && n / w.length >= 0.125 ? best : null;
}
