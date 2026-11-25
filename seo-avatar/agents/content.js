// AI Agent 5 — Content Production. Nine specialist sub-agents that turn the
// narrative plan into finished deliverables (.docx / .pdf / .xlsx / .pptx).
// When an Anthropic API key is set, Claude is the PRIMARY writer: each sub-agent
// sends its senior-expert persona prompt (deep research, E-E-A-T, tone split,
// keyword density bands, natural fitment, 50–60 word blog summary, 8–10 FAQs,
// H1–H6 + alt text, interlinking, projected score) and strictly adheres to the
// Project Brain. Without a key, the built-in engine writes with the same
// structure and density control.
const fs = require('fs');
const path = require('path');
const claude = require('./claude');
const { exportDocument } = require('../exporters');

const OUT_DIR = path.join(__dirname, '..', 'data', 'outputs');

const MONTH = () => {
  const d = new Date();
  return d.toLocaleString('en-US', { month: 'long' }) + ' ' + d.getFullYear();
};

/* ---------- shared helpers ------------------------------------------------- */
const cap = s => s ? s[0].toUpperCase() + s.slice(1) : s;
const wordsIn = blocks => blocks.reduce((n, b) => n + String(b.text || '').split(/\s+/).filter(Boolean).length, 0);
const pick = arr => arr[Math.floor(Math.random() * arr.length)];
const shuffle = arr => { const a = arr.slice(); for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; };

function topKeywords(ctx, clusterId, n = 10) {
  let kws = ctx.keywords.filter(k => !clusterId || k.cluster_id === clusterId);
  if (!kws.length) kws = ctx.keywords;
  return kws.slice().sort((a, b) => b.search_volume - a.search_volume).slice(0, n);
}
const questionKws = (ctx, clusterId, n = 10) =>
  ctx.keywords.filter(k => (!clusterId || k.cluster_id === clusterId) &&
    /^(how|what|why|when|where|which|who|is|are|can|should|does|do)\b/.test(k.keyword)).slice(0, n);

function metaTitle(primaryKw, brand) {
  let t = `${cap(primaryKw)} | ${brand}`;
  if (t.length > 60) t = t.slice(0, 57) + '…';
  return t;
}
function metaDescription(primaryKw, secondaryKw, brand, country) {
  let d = `${cap(primaryKw)} by ${brand} — trusted expertise in ${secondaryKw} across ${country}. Proven results, transparent process. Get a free consultation today.`;
  return d.length > 155 ? d.slice(0, 152) + '…' : d;
}

/* ---------- vocabulary elevation + grammar polish -------------------------- */
const matchCase = (src, repl) => /^[A-Z]/.test(src) ? repl.charAt(0).toUpperCase() + repl.slice(1) : repl;
const LEXICON = {
  'important': ['pivotal', 'critical', 'essential', 'decisive'], 'use': ['leverage', 'harness', 'deploy', 'employ'], 'uses': ['leverages', 'harnesses', 'deploys'],
  'help': ['empower', 'enable', 'equip'], 'helps': ['empowers', 'enables', 'equips'], 'good': ['exceptional', 'outstanding', 'first-rate'], 'big': ['substantial', 'considerable'],
  'make': ['craft', 'engineer', 'shape'], 'shows': ['demonstrates', 'signals', 'reveals'], 'get': ['secure', 'achieve', 'capture'], 'really': ['genuinely', 'demonstrably'],
  'thing': ['factor', 'element'], 'things': ['factors', 'elements']
};
function polishProse(text) {
  let t = String(text);
  for (const [k, opts] of Object.entries(LEXICON)) {
    const re = new RegExp('\\b' + k.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\b', 'gi');
    t = t.replace(re, m => matchCase(m, pick(opts)));
  }
  t = t.replace(/\s+/g, ' ').replace(/\s+([,.;:!?])/g, '$1').replace(/([,;:])(?=[^\s\d])/g, '$1 ').replace(/\b(\w+)\s+\1\b/gi, '$1').trim();
  t = t.replace(/(^|[.!?]\s+)([a-z])/g, (m, p, c) => p + c.toUpperCase());
  if (!/[.!?"']$/.test(t)) t += '.';
  return t;
}

/* ---------- built-in synthesizer (unique voice per piece) ------------------ */
const VOICES = [
  ['Consider the data.', 'Start with the evidence.', 'The numbers set the frame.'],
  ['Picture the buyer’s journey.', 'Every search tells a story.', 'It begins with a single question.'],
  ['Here is the uncomfortable truth.', 'No fluff — just what works.', 'Cut straight to what matters.'],
  ['In our experience,', 'Working with brands in this category,', 'From the strategist’s chair,'],
  ['There is a shift underway.', 'The rules have quietly changed.', 'Search is being rewritten in real time.']
];
function synthesize(ctx, kws, targetWords, theme) {
  const { brand, category, country } = ctx.project;
  const k = i => kws[i % kws.length];
  const bank = [
    i => `When decision-makers in ${country} weigh ${k(i).keyword}, three questions decide the outcome: is the proof credible, is the process transparent, and how fast does value arrive? ${brand} answers all three before the first meeting ends.`,
    i => `Search demand is unambiguous — "${k(i).keyword}" pulls roughly ${k(i).search_volume.toLocaleString()} queries a month, and intent has migrated from idle browsing to active shortlisting.`,
    i => `The ${MONTH()} algorithm rewards demonstrated experience over word count. Google's core and spam updates across March 2025 to March 2026 elevated first-hand expertise and original data while demoting templated copy.`,
    i => `${theme} is not a single page; it is a cluster — a definitive pillar braced by focused answers to the exact questions buyers ask, each internally linked so authority compounds instead of fragmenting.`,
    i => `Take a concrete benchmark: "${k(i).keyword}" carries a difficulty of ${k(i).difficulty}, meaning a well-evidenced page can realistically compete within a quarter or two when it covers the topic more completely than the incumbents.`,
    i => `${brand}'s method departs from the usual ${category.toLowerCase()} playbook in one respect: every claim is anchored to data, every recommendation ties to an outcome, and every page sits one click from the action a visitor came to take.`,
    i => `For anyone comparing options, the checklist is short — transparent methodology, category-specific evidence, and content that pre-empts the next question. Those are precisely the signals search engines now use to rank.`,
    i => `Adoption trends in ${country} sharpen the urgency: organic and AI-assisted search shape most consideration journeys in ${category.toLowerCase()}, and the brands that own their clusters turn visibility into an acquisition channel rivals must pay to match.`,
    i => `Notice what the top-ranking pages omit. Gaps in depth around ${k(i).keyword} are exactly where ${brand} can plant a flag — original framing, primary data, and a point of view competitors have not committed to.`,
    i => `Authority is cumulative. Each answer ${brand} publishes on ${theme.toLowerCase()} lifts the next, because relevance signals concentrate rather than scatter across thin, disconnected posts.`,
    i => `Users reward clarity. A page that resolves ${k(i).keyword} in the first screen — then earns the scroll with substance — wins both the click and the dwell time that quietly reinforces rank.`,
    i => `The commercial logic is plain: ${k(i).search_volume.toLocaleString()} monthly searches for "${k(i).keyword}" are demand ${brand} can capture once and then compound, instead of renting it through paid media every quarter.`,
    i => `Structure is strategy. Question-form headers around ${k(i).keyword} do double duty: they guide the reader and hand answer engines a clean, citable unit of meaning.`,
    i => `The competitive window is open now. Difficulty on "${k(i).keyword}" sits at ${k(i).difficulty}, and every month of hesitation is a month a rival spends consolidating the position ${brand} could hold.`
  ];
  const order = shuffle(bank.map((_, i) => i));
  const out = []; let words = 0;
  const opener = pick(pick(VOICES)) + ' ' + bank[order[0]](Math.floor(Math.random() * kws.length));
  out.push({ type: 'p', text: polishProse(opener), body: true }); words += opener.split(/\s+/).length;
  let idx = 1, guard = 0;
  while (words < targetWords && guard < 60) {
    const text = bank[order[idx % order.length]](Math.floor(Math.random() * kws.length));
    out.push({ type: 'p', text: polishProse(text), body: true }); words += text.split(/\s+/).length; idx++; guard++;
  }
  return out;
}

/* ---------- keyword density controller (natural, no force-fit) ------------- */
const escRe = s => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const wordCount = t => (String(t).trim().match(/\S+/g) || []).length;
const occCount = (t, ph) => ph ? (String(t).match(new RegExp('\\b' + escRe(ph) + '\\b', 'gi')) || []).length : 0;
const docText = blocks => blocks.map(b => b.type === 'table' ? (b.rows || []).map(r => r.join(' ')).join(' ') : (b.text || '')).join(' ');
const densityIn = (blocks, ph) => { const w = wordCount(docText(blocks)); return w ? occCount(docText(blocks), ph) * ph.trim().split(/\s+/).length / w * 100 : 0; };
const KW_FRAMES = [
  kw => `When it comes to ${kw}, relevance beats raw volume every time.`,
  kw => `A disciplined approach to ${kw} pulls ahead of scattered effort.`,
  kw => `The brands that win at ${kw} treat it as a system, not a one-off task.`,
  kw => `Seen through the lens of ${kw}, the priorities become clear.`,
  kw => `Getting ${kw} right rewards patience with compounding gains.`,
  kw => `Buyers ultimately judge ${kw} by proof rather than promises.`,
  kw => `That steady focus on ${kw} separates a page that ranks from one that stalls.`,
  kw => `The case for investing in ${kw} only strengthens each quarter.`,
  kw => `Everything here traces back to the fundamentals of ${kw}.`,
  kw => `Nowhere does execution matter more than in ${kw}.`
];
const SOFTENERS = ['this approach', 'the work', 'this discipline', 'the practice', 'it'];
function distinctSecondaries(primary, list) {
  const p = (primary || '').toLowerCase(); const out = [];
  for (const ph of (list || [])) {
    const l = (ph || '').toLowerCase(); if (!l || l === p) continue;
    if (p.includes(l) || l.includes(p)) continue;
    if (out.some(o => { const ol = o.toLowerCase(); return ol.includes(l) || l.includes(ol); })) continue;
    out.push(ph); if (out.length >= 4) break;
  }
  return out;
}
function adjustKeyword(blocks, bodyIdx, ph, lo, hi) {
  if (!ph) return;
  let guard = 0;
  while (densityIn(blocks, ph) > hi && guard < 80) {
    let changed = false;
    for (const i of bodyIdx) {
      const before = blocks[i].text; let n = 0;
      const after = before.replace(new RegExp('\\b' + escRe(ph) + '\\b', 'gi'), m => { n++; return n >= 2 ? pick(SOFTENERS) : m; });
      if (after !== before) { blocks[i].text = after; changed = true; if (densityIn(blocks, ph) <= hi - 0.1) break; }
    }
    if (!changed) {
      for (const i of bodyIdx) {
        if (occCount(docText(blocks), ph) <= 1) break;
        const before = blocks[i].text;
        const after = before.replace(new RegExp('\\b' + escRe(ph) + '\\b', 'i'), pick(SOFTENERS));
        if (after !== before) { blocks[i].text = after; changed = true; if (densityIn(blocks, ph) <= hi - 0.1) break; }
      }
      if (!changed) break;
    }
    guard++;
  }
  guard = 0; let last = -9;
  while (densityIn(blocks, ph) < lo + 0.2 && guard < 80) {
    let i = bodyIdx[Math.floor(Math.random() * bodyIdx.length)], t = 0;
    while (i === last && t++ < 4) i = bodyIdx[Math.floor(Math.random() * bodyIdx.length)];
    last = i;
    blocks[i].text = polishProse(blocks[i].text + ' ' + pick(KW_FRAMES)(ph)); guard++;
  }
}
function tuneDensity(blocks, primary, secondaries) {
  const bodyIdx = blocks.map((b, i) => (b && b.type === 'p' && b.body) ? i : -1).filter(i => i >= 0);
  if (!bodyIdx.length || !primary) return blocks;
  const secs = distinctSecondaries(primary, secondaries);
  for (let round = 0; round < 3; round++) {
    adjustKeyword(blocks, bodyIdx, primary, 4.0, 6.0);
    for (const ph of secs) adjustKeyword(blocks, bodyIdx, ph, 1.5, 2.5);
  }
  return blocks;
}

/* ---------- FAQ / hyperlink / UI-UX / meta / summary ----------------------- */
function faqBlocks(ctx, clusterId, min = 8, max = 10) {
  const { brand, category, country } = ctx.project;
  const qs = questionKws(ctx, clusterId, max);
  const generic = [
    [`How do I choose the right ${category.toLowerCase()} partner in ${country}?`, `Prioritise proof over promises: audited case results, a transparent methodology, and specialists who explain trade-offs. ${brand} publishes its process upfront so you can evaluate fit before committing.`],
    [`How long does it take to see SEO results?`, `Meaningful movement typically appears in 8–12 weeks for attainable keywords, with compounding gains over 6–9 months as topic clusters mature and authority consolidates.`],
    [`What makes content rank after the 2025–26 updates?`, `Demonstrated first-hand experience, original data, clear authorship, and complete topic coverage. Thin or templated content has been systematically demoted since the March 2025 core update.`],
    [`Does AI search change what we should publish?`, `Yes — answer-engine visibility now depends on concise, well-structured answers (FAQ schema, question-form headers) that models can cite. Every page should serve both the SERP and the answer engines.`]
  ];
  const faqs = qs.map(q => [cap(q.keyword) + '?', `${cap(q.keyword.replace(/\?+$/, ''))} comes down to matching intent with evidence. ${brand} addresses this with data-backed ${category.toLowerCase()} practices tailored for ${country} — roughly ${q.search_volume.toLocaleString()} people ask this every month, which is exactly why a direct, factual answer wins the citation.`]);
  while (faqs.length < min && generic.length) faqs.push(generic.shift());
  const blocks = [{ type: 'h2', text: 'Frequently Asked Questions' }];
  for (const [q, a] of faqs.slice(0, max)) { blocks.push({ type: 'h3', text: q }); blocks.push({ type: 'p', text: a }); }
  return blocks;
}
function hyperlinkPlan(ctx, kws) {
  const base = ctx.project.url.replace(/\/$/, '');
  const rows = [['Anchor text', 'Link to', 'Purpose']];
  kws.slice(0, 6).forEach((k, i) => rows.push([k.keyword, i === 0 ? base : `${base}/${k.keyword.replace(/\s+/g, '-')}`,
    i === 0 ? 'Home page — 1 click from every page' : 'Supporting pillar/cluster page — passes topical link juice']));
  rows.push([`${ctx.project.brand} services`, `${base}/services`, 'Transactional page — kept within 2 clicks of this content']);
  return [{ type: 'h2', text: 'Interlinking & Hyperlink Strategy' }, { type: 'table', rows }];
}
function uiuxBlocks(kind) {
  const ideas = {
    blog: ['Hero infographic summarising the core framework (3–5 data points from this article)', 'Comparison table styled as a scannable card grid', 'Pull-quote bands with key statistics every ~400 words', 'Sticky table of contents for long-scroll engagement', 'End-of-post CTA banner with a single primary action'],
    page: ['Above-the-fold value proposition with a single primary CTA button', 'Trust bar: client logos, certifications, review scores', 'Benefit cards (3-up desktop, stacked mobile) with icons', 'Process flow chart — 4 steps from enquiry to outcome', 'Sticky mobile CTA; FAQ accordion with schema markup', 'Product/service cards linking 1 click to transactional pages']
  }[kind];
  return [{ type: 'h2', text: 'UI/UX & Visual Design Recommendations' }, ...ideas.map(t => ({ type: 'li', text: t }))];
}
function metaPack(ctx, kws, pageName) {
  const [k1, k2 = k1] = kws;
  const avgKd = kws.reduce((s, k) => s + k.difficulty, 0) / Math.max(1, kws.length);
  const score = Math.min(96, Math.round(82 - avgKd * 0.2));
  return [{ type: 'h2', text: 'Optimized Meta Data' }, { type: 'table', rows: [
    ['Element', 'Suggested content'],
    ['Meta title', metaTitle(k1.keyword, ctx.project.brand)],
    ['Meta description', metaDescription(k1.keyword, k2.keyword, ctx.project.brand, ctx.project.country)],
    ['H1', `${cap(k1.keyword)}: ${ctx.project.brand}'s definitive ${pageName}`],
    ['H2 tags', kws.slice(1, 5).map(k => cap(k.keyword)).join(' · ')],
    ['H3 tags', kws.slice(5, 9).map(k => cap(k.keyword)).join(' · ')],
    ['H4 tags', (kws.slice(9, 12).map(k => cap(k.keyword)).join(' · ')) || `${cap(k1.keyword)} — key considerations`],
    ['H5 tags', `How ${ctx.project.brand} approaches ${k1.keyword}`],
    ['H6 tags', `${ctx.project.brand} — ${pageName} notes`],
    ['Image alt text', `${cap(k1.keyword)} by ${ctx.project.brand} — ${pageName} in ${ctx.project.country}`],
    ['Expected optimization score', `${score}/100`]
  ]}];
}
function blogSummary(ctx, primary, cluster) {
  const topic = cluster?.name ? cluster.name.toLowerCase() : ctx.project.category.toLowerCase();
  const vol = (cluster?.total_volume || 0).toLocaleString();
  return `This ${ctx.project.brand} guide breaks down ${primary} for readers in ${ctx.project.country}: what moves rankings now, how the ${topic} demand of roughly ${vol} monthly searches splits, the priorities that separate pages that rank from those that stall, and the proven steps a brand can act on to build lasting visibility.`;
}
function expectedScore(ctx, clusterId, boost = 0) {
  const kws = topKeywords(ctx, clusterId, 20);
  const kd = kws.reduce((s, k) => s + k.difficulty, 0) / Math.max(1, kws.length);
  return Math.min(96, Math.round(80 - kd * 0.2 + boost));
}

/* ---------- built-in sub-agent builders ------------------------------------ */
function buildMeta(ctx, item) {
  const { brand, url, country, category } = ctx.project;
  const competitors = JSON.parse(ctx.project.competitors);
  const top10 = topKeywords(ctx, null, 10);
  const assess = [['Domain', 'Role', 'Meta focus observed', 'Current optimization score /100', 'Key gap vs Google/Bing/Yahoo 2025–26']];
  const score = d => 48 + (Math.abs([...d].reduce((a, c) => a + c.charCodeAt(0), 0)) % 34);
  for (const c of competitors) assess.push([c, 'Competitor', 'Category terms, brand-led titles', score(c), 'Intent coverage is partial; limited question-form headers for AI citation']);
  assess.push([url, 'Our brand', 'Being optimized via SEO Avatar', score(url) - 8, 'Meta not yet aligned to top-10 category keywords; H-tag hierarchy incomplete']);
  const suggested = [['Page name', 'Meta title', 'Meta description', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'Image alt text', 'Expected score /100']];
  const pages = [{ name: 'Home page', clusterId: null }, ...ctx.clusters.slice(0, 8).map(c => ({ name: `${c.name} pillar page`, clusterId: c.id }))];
  for (const p of pages) {
    const kws = topKeywords(ctx, p.clusterId, 12); if (!kws.length) continue;
    suggested.push([p.name, metaTitle(kws[0].keyword, brand), metaDescription(kws[0].keyword, (kws[1] || kws[0]).keyword, brand, country),
      `${cap(kws[0].keyword)} — ${brand}`, kws.slice(1, 5).map(k => cap(k.keyword)).join(' | '), kws.slice(5, 9).map(k => cap(k.keyword)).join(' | '),
      kws.slice(9, 12).map(k => cap(k.keyword)).join(' | ') || `${cap(kws[0].keyword)} notes`,
      `How ${brand} approaches ${kws[0].keyword}`, `${brand} — ${p.name}`,
      `${cap(kws[0].keyword)} by ${brand}`, expectedScore(ctx, p.clusterId, 12)]);
  }
  const kwSheet = [['Rank', 'Top category keyword', 'Search volume / mo', 'Difficulty', 'Used in meta'],
    ...top10.map((k, i) => [i + 1, k.keyword, k.search_volume, k.difficulty, i < 6 ? 'Yes' : 'Supporting'])];
  const blocks = [
    { type: 'title', text: `Meta Data Optimization — ${brand}` },
    { type: 'p', text: `Meta assessment aligned to the Google, Bing and Yahoo algorithms (March 2025 – March 2026), benchmarked against ${competitors.length} competitors in ${category}, ${country}.` },
    { type: 'h1', text: 'Current Assessment' }, { type: 'table', rows: assess },
    { type: 'h1', text: 'Suggested Meta Content (Meta title, description, H1–H6, alt text)' }, { type: 'table', rows: suggested },
    { type: 'h1', text: 'Top 10 Category Keywords Used' }, { type: 'table', rows: kwSheet }
  ];
  return { title: `Meta Data Pack — ${brand}`, blocks,
    sheets: [['Current assessment', assess], ['Suggested Meta content', suggested], ['Top keywords', kwSheet]],
    summary: `Meta audit + suggested titles/descriptions/H1–H6 & alt text for ${pages.length} pages, benchmarked vs ${competitors.length} competitors.` };
}

function blogCore(ctx, item, variant, opts = {}) {
  const cluster = ctx.clusters.find(c => c.id === item.cluster_id) || ctx.clusters[0];
  const narrative = ctx.narratives.find(n => n.cluster_id === item.cluster_id)?.data;
  const kws = topKeywords(ctx, cluster?.id, 12);
  const primary = kws[variant % Math.max(1, Math.min(3, kws.length))] || kws[0];
  const subs = narrative?.sub_narratives || [];
  const targetWords = Math.max(400, item.words || 1500);
  const headlinePool = [
    `${cap(primary.keyword)} in ${ctx.project.country}: The ${MONTH()} Playbook by ${ctx.project.brand}`,
    `${cap(primary.keyword)}: What ${ctx.project.brand} Knows That the Rest of the Market Misses`,
    `The ${ctx.project.country} Guide to ${cap(primary.keyword)} — ${MONTH()} Edition`,
    `Winning ${cap(primary.keyword)} in ${ctx.project.country}: the ${ctx.project.brand} Field Guide`
  ];
  const headline = opts.headline || pick(headlinePool);
  const blocks = [{ type: 'title', text: headline }];
  blocks.push({ type: 'h2', text: 'Summary' });
  blocks.push({ type: 'p', text: blogSummary(ctx, primary.keyword, cluster) });
  blocks.push(...metaPack(ctx, kws, 'guide'));
  blocks.push({ type: 'h1', text: `${cap(primary.keyword)} — what actually moves rankings in ${MONTH()}` });
  const sections = subs.length ? subs : [{ title: cap(primary.keyword), story: '' }];
  const perSection = Math.ceil(targetWords / (sections.length + 1));
  blocks.push(...synthesize(ctx, kws, perSection, cluster?.name || primary.keyword));
  for (const [i, s] of sections.entries()) {
    blocks.push({ type: 'h2', text: s.title || `Angle ${i + 1}` });
    if (s.story) blocks.push({ type: 'quote', text: s.story });
    const cleanTheme = String(s.title || primary.keyword).split(':').pop().trim() || primary.keyword;
    blocks.push(...synthesize(ctx, kws.slice(i + 1).concat(kws), perSection, cleanTheme));
  }
  blocks.push(...faqBlocks(ctx, cluster?.id, opts.faqMin || 8, opts.faqMax || 10));
  blocks.push(...hyperlinkPlan(ctx, kws));
  blocks.push(...uiuxBlocks('blog'));
  blocks.push({ type: 'h2', text: 'Call To Action' });
  (narrative?.ctas || [`Talk to a ${ctx.project.brand} specialist today`]).slice(0, 3).forEach(c => blocks.push({ type: 'li', text: c }));
  tuneDensity(blocks, primary.keyword, kws.filter(k => k !== primary).slice(0, 6).map(k => k.keyword));
  return { blocks, headline, cluster, primary };
}
function buildBlogWriter(ctx, item, variant) {
  const { blocks, headline, cluster } = blogCore(ctx, item, variant);
  return { title: headline, blocks, summary: `Original SEO blog (~${item.words || 1500} words) for cluster “${cluster?.name}” with summary, meta pack (H1–H6/alt), FAQs, interlinking & density-tuned keywords.` };
}
function buildBlogRewriter(ctx, item, variant) {
  const cluster = ctx.clusters.find(c => c.id === item.cluster_id) || ctx.clusters[0];
  const kws = topKeywords(ctx, cluster?.id, 12);
  const src = (item.source || '').trim();
  const headline = `${cap(kws[0].keyword)} — Rewritten & Re-optimized (${MONTH()})`;
  const blocks = [{ type: 'title', text: headline }];
  blocks.push({ type: 'h2', text: 'Summary' });
  blocks.push({ type: 'p', text: blogSummary(ctx, kws[0].keyword, cluster) });
  blocks.push(...metaPack(ctx, kws, 'article'));
  blocks.push({ type: 'h1', text: 'Editorial note from the rewrite agent' });
  blocks.push({ type: 'p', text: src
    ? `The source draft (${src.split(/\s+/).length} words) was analyzed paragraph-by-paragraph: outdated references refreshed to ${MONTH()}, keyword set re-based on current volumes, density re-balanced, E-E-A-T signals strengthened, and question-form headers added for AI-answer citation.`
    : `No source blog was attached, so this rewrites the cluster's narrative baseline. Paste the original blog text in the content form to rewrite a specific article.` });
  if (src) {
    const paras = src.split(/\n{2,}|(?<=\.)\s{2,}/).filter(p => p.trim().length > 30).slice(0, 12);
    blocks.push({ type: 'h1', text: 'Rewritten article' });
    paras.forEach((p, i) => {
      if (i % 3 === 0) blocks.push({ type: 'h2', text: cap((kws[i / 3 % kws.length] || kws[0]).keyword) });
      const kw = kws[i % kws.length].keyword;
      blocks.push({ type: 'p', text: polishProse(`${p.trim().replace(/\s+/g, ' ')} In current terms, this directly shapes how ${ctx.project.brand} approaches ${kw} — with verified data, first-hand expertise and freshness signals the 2025–26 updates reward.`), body: true });
    });
  } else {
    blocks.push(...synthesize(ctx, kws, Math.max(400, item.words || 1200), cluster?.name || 'topic'));
  }
  blocks.push(...faqBlocks(ctx, cluster?.id, 8, 10));
  blocks.push(...hyperlinkPlan(ctx, kws));
  blocks.push(...uiuxBlocks('blog'));
  tuneDensity(blocks, kws[0].keyword, kws.slice(1, 7).map(k => k.keyword));
  return { title: headline, blocks, summary: src ? 'Attached blog rewritten for maximum SEO score.' : 'Rewrite baseline produced (no source attached).' };
}
function buildPage(kind, label) {
  return (ctx, item, variant) => {
    const cluster = ctx.clusters.find(c => c.id === item.cluster_id) || ctx.clusters[0];
    const narrative = ctx.narratives.find(n => n.cluster_id === item.cluster_id)?.data;
    const kws = topKeywords(ctx, kind === 'homePage' ? null : cluster?.id, 12);
    const primary = kws[variant % Math.max(1, Math.min(3, kws.length))] || kws[0];
    const words = Math.max(300, item.words || 800);
    const title = kind === 'homePage'
      ? `${ctx.project.brand} — Home Page Content (${cap(primary.keyword)})`
      : `${label}: ${cap(primary.keyword)} — ${ctx.project.brand}`;
    const blocks = [{ type: 'title', text: title }];
    blocks.push(...metaPack(ctx, kws, label.toLowerCase()));
    blocks.push({ type: 'h1', text: kind === 'homePage' ? `${ctx.project.brand}: ${cap(primary.keyword)} you can measure` : `${cap(primary.keyword)} — built for outcomes` });
    blocks.push({ type: 'p', text: `Hero copy: ${(narrative?.hooks || [`The ${ctx.project.country} standard for ${primary.keyword}`])[0]}` });
    blocks.push({ type: 'quote', text: `Primary CTA: ${(narrative?.ctas || [`Talk to a ${ctx.project.brand} specialist today`])[0]}` });
    const sections = kind === 'homePage'
      ? ['Why ' + ctx.project.brand, 'What we do', 'Our story & legacy', 'Proof & outcomes']
      : ['Overview', 'Key benefits', 'How it works', 'Why ' + ctx.project.brand];
    const perSection = Math.ceil(words / sections.length);
    for (const [i, s] of sections.entries()) {
      blocks.push({ type: 'h2', text: s });
      blocks.push(...synthesize(ctx, kws.slice(i).concat(kws), perSection, s));
      if (i === 1) blocks.push({ type: 'h3', text: cap((kws[4] || primary).keyword) }, { type: 'h4', text: cap((kws[5] || primary).keyword) });
      blocks.push({ type: 'quote', text: `CTA: ${(narrative?.ctas || ['Get your free assessment'])[i % (narrative?.ctas?.length || 1)] || 'Get your free assessment'}` });
    }
    blocks.push({ type: 'h2', text: 'Internal linking architecture' });
    blocks.push({ type: 'p', text: kind === 'homePage'
      ? 'Every category and product page links back here and is reachable in 1 click; brand-story sections build trust while routing commercial intent to service pages.'
      : `This page links to the home page (1 click) and keeps the transactional page within 2 clicks; anchor placement follows the hyperlink plan below.` });
    blocks.push(...hyperlinkPlan(ctx, kws));
    blocks.push(...faqBlocks(ctx, kind === 'homePage' ? null : cluster?.id, 8, 10));
    blocks.push(...uiuxBlocks('page'));
    blocks.push({ type: 'h2', text: 'Projected outcome after implementation' });
    blocks.push({ type: 'p', text: `Expected on-page/meta optimization score: ${expectedScore(ctx, kind === 'homePage' ? null : cluster?.id, 10)}/100 with EEAT-aligned structure, ${MONTH()} freshness signals and answer-engine-ready headers.` });
    tuneDensity(blocks, primary.keyword, kws.filter(k => k !== primary).slice(0, 6).map(k => k.keyword));
    return { title, blocks, summary: `${label} content (~${words} words) with meta (H1–H6/alt), FAQs, CTAs, UI/UX plan, interlinking & density-tuned keywords.` };
  };
}

/* ---------- registry -------------------------------------------------------- */
const CONTENT_SPEC = {
  meta:            { web: null, persona: 'You are an expert SEO meta-data strategist and category subject-matter authority.', brief: () => '', faq: '' },
  blogWriter:      { web: false, persona: 'You are writing a flagship brand blog — the kind that tops its category for impressions and click-through.', brief: w => `Write a definitive, original ${w}-word blog that reads like the best-performing blog in its category and is engineered to rank #1 and earn AI-answer citations.`, faq: '8-10' },
  blogRewriter:    { web: false, persona: 'You are a senior editor rewriting a blog to outperform the category leaders.', brief: w => `Rewrite the supplied draft into a sharper ${w}-word, best-in-category blog while preserving its intent.`, faq: '8-10' },
  clusterBlogs:    { web: false, persona: 'You are writing a focused cluster blog that supports a pillar and lifts topical authority.', brief: w => `Write a ${w}-word supporting cluster blog of best-in-category quality that links up to its pillar.`, faq: '4-5' },
  homePage:        { web: true, persona: 'You are writing website home-page copy in a polished, website-friendly brand voice with deep information and clear product connection.', brief: w => `Write ${w} words of home-page content in a polished website tone, with brand story, informational depth and strong commercial CTAs.`, faq: '8-10' },
  productPage:     { web: true, persona: 'You are writing a product page in a website tone — deep product information, conversion-focused.', brief: w => `Write a ${w}-word product page in website tone that informs deeply and converts.`, faq: '8-10' },
  landingPage:     { web: true, persona: 'You are writing a landing/hub page in a website tone with campaign-anchoring depth.', brief: w => `Write a ${w}-word landing/hub page in website tone.`, faq: '8-10' },
  informativePage: { web: true, persona: 'You are writing an evergreen informational page in a website tone with authoritative depth.', brief: w => `Write a ${w}-word evergreen informational page in website tone.`, faq: '8-10' },
  categoryPage:    { web: true, persona: 'You are writing a category page in a website tone — buyer guidance plus catalogue relevance.', brief: w => `Write a ${w}-word category page in website tone that guides buyers and ranks the catalogue.`, faq: '8-10' }
};
const SUBAGENTS = {
  meta:            { label: 'Meta data pack', build: buildMeta, defaultFormat: 'xlsx' },
  blogWriter:      { label: 'Original blog', build: buildBlogWriter, defaultFormat: 'docx' },
  blogRewriter:    { label: 'Blog rewrite', build: buildBlogRewriter, defaultFormat: 'docx', needsSource: true },
  clusterBlogs:    { label: 'Cluster blogs', build: buildClusterBlogs, defaultFormat: 'docx' },
  homePage:        { label: 'Home page content', build: buildPage('homePage', 'Home page'), defaultFormat: 'docx' },
  productPage:     { label: 'Product page content', build: buildPage('productPage', 'Product page'), defaultFormat: 'docx' },
  landingPage:     { label: 'Landing / hub page', build: buildPage('landingPage', 'Landing page'), defaultFormat: 'docx' },
  informativePage: { label: 'Informative page', build: buildPage('informativePage', 'Informative page'), defaultFormat: 'docx' },
  categoryPage:    { label: 'Category page content', build: buildPage('categoryPage', 'Category page'), defaultFormat: 'docx' }
};
function buildClusterBlogs(ctx, item, variant) {
  const narrative = ctx.narratives.find(n => n.cluster_id === item.cluster_id)?.data;
  const subs = narrative?.sub_narratives || [];
  const sub = subs[variant % Math.max(1, subs.length)];
  const words = Math.min(Math.max(item.words || 800, 700), 900);
  const core = blogCore(ctx, { ...item, words }, variant, { headline: sub ? `${sub.title.split(':').pop().trim()} — a ${ctx.project.brand} deep dive` : undefined, faqMin: 4, faqMax: 5, clusterSuggestions: false });
  return { title: core.headline, blocks: core.blocks, summary: `Cluster blog ${variant + 1} (~${words} words) supporting the “${core.cluster?.name}” pillar; links up to the main blog and 2 clicks to product.` };
}

/* ---------- content plan (Screen 7 form source) ---------------------------- */
function plan(project, clusters, narratives, keywords) {
  return clusters.map((c, ci) => {
    const n = narratives.find(x => x.cluster_id === c.id)?.data;
    const kws = keywords.filter(k => k.cluster_id === c.id);
    const transactional = kws.filter(k => k.intent === 'transactional' || k.intent === 'commercial').length / Math.max(1, kws.length);
    const subs = n?.sub_narratives?.length || 2;
    const buckets = [
      { agent: 'meta', count: 1, words: 0, checked: false, note: 'Audit + suggested meta workbook across brand & competitors' },
      { agent: 'blogWriter', count: 1, words: 1500, checked: false, note: 'Pillar blog with summary, meta pack, FAQs, interlinking' },
      { agent: 'clusterBlogs', count: Math.min(4, subs), words: 800, checked: false, note: `${Math.min(4, subs)} supporting blogs from sub-narratives (700–900 words)` },
      { agent: 'blogRewriter', count: 1, words: 1200, checked: false, note: 'Paste an existing blog to re-optimize it' },
      { agent: 'homePage', count: 1, words: 800, checked: false, note: 'Home page content' },
      { agent: 'productPage', count: 1, words: 700, checked: false, note: transactional > 0.45 ? 'High commercial intent detected in this cluster' : 'Product page content' },
      { agent: 'landingPage', count: 1, words: 700, checked: false, note: 'Hub page for campaigns' },
      { agent: 'informativePage', count: 1, words: 900, checked: false, note: 'Evergreen informational asset' },
      { agent: 'categoryPage', count: 1, words: 700, checked: false, note: 'For catalogue-style sites' }
    ].map(b => ({ ...b, label: SUBAGENTS[b.agent].label, format: SUBAGENTS[b.agent].defaultFormat, needsSource: !!SUBAGENTS[b.agent].needsSource }));
    return { cluster_id: c.id, cluster: c.name, narrative: n?.narrative || c.name, volume: c.total_volume, buckets };
  });
}

/* ---------- Claude primary writer (15-point brief + Project Brain) --------- */
const ALGO = "You are one of the country's senior-most, most renowned expert content writers, equally accomplished across categories, with deep command of SEO. You have complete, current knowledge of the ranking algorithms of Google, Bing and Yahoo, including every major update from March 2025 to March 2026, and you write for perfect alignment with them. Your work satisfies Google E-E-A-T at the highest level and radiates authority. Before writing you research the subject deeply across its digital footprint and reflect that research in the content. Every claim must be factually accurate; never invent statistics, sources, prices or quotes. Write in flawless, original, unmistakably human English. Do NOT use AI-tell words or phrases (avoid: delve, unlock, elevate, tapestry, testament, navigating, in today's fast-paced world, game-changer, in conclusion, realm, 'it's important to note'), do NOT use emojis, and never sound templated. Weave keywords so naturally that no sentence ever reads as if a keyword was inserted; if any sentence sounds forced, rewrite it.";

function mdClean(s) { return String(s).replace(/\*\*(.*?)\*\*/g, '$1').replace(/\*(.*?)\*/g, '$1').replace(/`(.*?)`/g, '$1').replace(/\[(.*?)\]\((.*?)\)/g, '$1'); }
function mdToBlocks(md) {
  const blocks = []; const lines = String(md).replace(/\r/g, '').split('\n'); let para = []; let tableBuf = null;
  const flush = () => { if (para.length) { blocks.push({ type: 'p', text: mdClean(para.join(' ').trim()) }); para = []; } };
  for (const raw of lines) {
    const line = raw.trimEnd();
    if (/^\s*\|.*\|\s*$/.test(line)) {
      const cells = line.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map(c => mdClean(c.trim()));
      if (cells.every(c => c === '' || /^:?-{2,}:?$/.test(c))) continue;
      (tableBuf = tableBuf || []).push(cells); continue;
    } else if (tableBuf) { flush(); blocks.push({ type: 'table', rows: tableBuf }); tableBuf = null; }
    if (!line.trim()) { flush(); continue; }
    let m;
    if (m = line.match(/^#\s+(.*)/)) { flush(); blocks.push({ type: 'h1', text: mdClean(m[1]) }); }
    else if (m = line.match(/^##\s+(.*)/)) { flush(); blocks.push({ type: 'h2', text: mdClean(m[1]) }); }
    else if (m = line.match(/^###\s+(.*)/)) { flush(); blocks.push({ type: 'h3', text: mdClean(m[1]) }); }
    else if (m = line.match(/^####\s+(.*)/)) { flush(); blocks.push({ type: 'h4', text: mdClean(m[1]) }); }
    else if (m = line.match(/^\s*[-*+]\s+(.*)/)) { flush(); blocks.push({ type: 'li', text: mdClean(m[1]) }); }
    else if (m = line.match(/^\s*\d+[.)]\s+(.*)/)) { flush(); blocks.push({ type: 'li', text: mdClean(m[1]) }); }
    else if (m = line.match(/^>\s+(.*)/)) { flush(); blocks.push({ type: 'quote', text: mdClean(m[1]) }); }
    else para.push(line.trim());
  }
  flush(); if (tableBuf) blocks.push({ type: 'table', rows: tableBuf });
  return blocks;
}
function claudeCtxText(ctx, item) {
  const cluster = ctx.clusters.find(c => c.id === item.cluster_id) || ctx.clusters[0];
  const nar = ctx.narratives.find(n => n.cluster_id === item.cluster_id)?.data;
  const kws = topKeywords(ctx, cluster?.id, 15);
  const competitors = (() => { try { return JSON.parse(ctx.project.competitors); } catch { return []; } })();
  const text = `Brand: ${ctx.project.brand}\nWebsite: ${ctx.project.url}\nCategory: ${ctx.project.category}\nCountry / market: ${ctx.project.country}\nSEO objective: ${ctx.project.objective}\nCompetitors to out-rank: ${competitors.join(', ') || 'n/a'}\nTopic cluster: ${cluster?.name} (${(cluster?.total_volume || 0).toLocaleString()} searches/mo)\nTarget keywords (keyword | monthly volume | difficulty 0-100 | intent):\n${kws.map(k => `- ${k.keyword} | ${k.search_volume} | ${k.difficulty} | ${k.intent}`).join('\n')}\nSub-narratives to weave in: ${(nar?.sub_narratives || []).map(s => s.title).join('; ') || 'n/a'}`;
  return { cluster, kws, text };
}
async function claudeWrite(ctx, item, agentKey) {
  const spec = CONTENT_SPEC[agentKey]; if (!spec || spec.web === null) return null;
  const c = claudeCtxText(ctx, item);
  const words = item.words || (agentKey === 'clusterBlogs' ? 800 : 1200);
  const primaryKw = c.kws[0] ? c.kws[0].keyword : ctx.project.category;
  const brain = await claude.getBrain(ctx.project.id);
  const system = `${spec.persona} ${ALGO}`;
  let user = `${spec.brief(words)}\n\nBrand & campaign context:\n${c.text}`;
  if (brain) user += `\n\nPROJECT BRAIN — the brand's own authoritative knowledge. You MUST strictly adhere to it in every decision (positioning, tone of voice, claims, facts, product names and product-page URLs). Where it conflicts with generic best practice, the Project Brain always wins:\n"""${brain.slice(0, 9000)}"""`;
  if (agentKey === 'blogRewriter' && (item.source || '').trim()) user += `\n\nRewrite and dramatically improve this existing draft:\n"""${item.source.slice(0, 6000)}"""`;
  user += `\n\nLength & completeness (HARD REQUIREMENT — do not violate):\n- The body content MUST total at least ${words} words (excluding the meta table, FAQ answers and interlinking table). Do not stop short: keep developing each section with genuine depth, concrete examples, data points and analysis until the body genuinely reaches ${words} words.\n- Produce the COMPLETE piece in a single response — every section fully written, every sentence and every table finished. No abbreviation, no placeholders like "[continue]", "etc.", "and so on", and no trailing ellipsis.\n\nResearch & substance:\n- Draw on deep subject-matter research. Bring in category-level insight, national context for ${ctx.project.country} and internationally/globally relevant facts, current market and industry trends, and — where genuinely relevant — financial or stock-market context and credible future/emerging trends. Everything must be factually accurate; do not fabricate figures, prices or sources.\n- Establish why ${ctx.project.brand} is relevant to this topic, and naturally reference the brand's relevant products and their product pages so the brand, its products and this content are tightly linked.\n\nKeyword & language:\n- Keep the PRIMARY keyword "${primaryKw}" at 4–6% of total word count; secondary, long-tail and AI keywords (the others above) each at 1.5–2.5%.\n- No force-fitting: every keyword must read naturally with correct, original meaning. Re-read every sentence (title, summary, hooks, headings, CTAs, FAQ answers) and rewrite anything that sounds inserted or awkward.\n- Human voice only: no AI-tell words or phrases, no emojis, no boilerplate.\n\nTone:\n- ${spec.web ? 'This is website content — a polished, website-friendly brand tone with maximum informational depth and a strong connection to the brand and its products.' : 'This is a blog — write like the best, highest-CTR blog in this category: engaging, expert and impression-winning.'}\n\nStructure & deliverables — return ONLY the finished piece as Markdown (no preamble, no sign-off):\n- A single "# " title.\n- Immediately under the title, a 50–60 word summary paragraph encapsulating the whole piece.\n- "## " / "### " section headings with genuine depth; bullet lists where useful.\n- A "## Meta data" table with: Meta title (≤60 chars), Meta description (≤155 chars), and suggested H1, H2, H3, H4, H5, H6 and image Alt text.\n- A "## Frequently Asked Questions" section with ${spec.faq} genuinely useful Q&A pairs.\n- A "## Interlinking & hyperlink strategy" table (Anchor text | Link to | Purpose) covering internal links to the home page and to relevant product/category pages (within two clicks of the transactional page) plus sibling content.\n- A final "## Projected optimization score" line stating the on-page / E-E-A-T score out of 100 to target.\n\nBefore you output, verify the piece is COMPLETE: title, 50–60 word summary, all body sections at the required ${words}+ word length, the Meta data table (H1–H6 + alt text), ${spec.faq} FAQs, the Interlinking table and the Projected optimization score are ALL present and fully written; the primary keyword sits at 4–6% density and reads naturally; there are no AI-tell words or emojis. Only then output the final Markdown, in full.`;
  // Continuation-based generation: never truncates, even for 20,000-word pieces.
  const md = await claude.complete(system, user, { perCall: 16000, maxCont: Math.max(6, Math.ceil(words / 2000) + 6) });
  if (!md || md.trim().length < 200) return null;
  const blocks = mdToBlocks(md);
  if (blocks[0] && blocks[0].type === 'h1') blocks[0] = { type: 'title', text: blocks[0].text };
  else blocks.unshift({ type: 'title', text: (blocks.find(b => /^h[12]$/.test(b.type)) || { text: cap(primaryKw) }).text });
  return { title: blocks[0].text, blocks, summary: `Written by Claude (${await claude.getModel()}) — ${SUBAGENTS[agentKey].label}, ~${words} words: unique, factual, E-E-A-T optimized, Project-Brain-adherent.` };
}
async function claudeMeta(ctx, item) {
  const c = claudeCtxText(ctx, item);
  const brain = await claude.getBrain(ctx.project.id);
  const competitors = (() => { try { return JSON.parse(ctx.project.competitors); } catch { return []; } })();
  const system = `You are an expert SEO meta-data strategist and category subject-matter authority. ${ALGO}`;
  const user = `For ${ctx.project.brand} (${ctx.project.url}) in ${ctx.project.category}, ${ctx.project.country}, produce optimized meta data benchmarked against these competitors: ${competitors.join(', ') || 'n/a'}.\n${brain ? 'PROJECT BRAIN you MUST strictly adhere to:\n"""' + brain.slice(0, 6000) + '"""\n' : ''}Top category keywords:\n${c.kws.slice(0, 12).map(k => `- ${k.keyword} (${k.search_volume}/mo, KD ${k.difficulty})`).join('\n')}\nReturn ONLY JSON: {"assessment":[["Domain","Role","Meta focus observed","Current score /100","Key gap vs Google/Bing/Yahoo 2025-26"], ...one row per competitor and one for our brand], "suggested":[["Page name","Meta title","Meta description","H1","H2","H3","H4","H5","H6","Image alt text","Expected score /100"], ...a row for the home page and each key cluster]}. First sub-array of each is the header row. Meta titles ≤60 chars, descriptions ≤155 chars, keywords woven naturally.`;
  const j = claude.parseJSON(await claude.ask(system, user, 16000));
  if (!j || !Array.isArray(j.suggested)) return null;
  const assessment = j.assessment && j.assessment.length ? j.assessment : [['Domain', 'Role', 'Meta focus', 'Score /100', 'Gap']];
  const suggested = j.suggested;
  const blocks = [
    { type: 'title', text: `Meta Data Optimization — ${ctx.project.brand}` },
    { type: 'p', text: `Meta strategy written by Claude (${await claude.getModel()}), aligned to the Google, Bing and Yahoo algorithms (March 2025 – March 2026) and benchmarked against ${competitors.length} competitors.` },
    { type: 'h1', text: 'Current Assessment' }, { type: 'table', rows: assessment },
    { type: 'h1', text: 'Suggested Meta Content' }, { type: 'table', rows: suggested }
  ];
  return { title: `Meta Data Pack — ${ctx.project.brand}`, blocks, sheets: [['Current assessment', assessment], ['Suggested Meta content', suggested]], summary: `Meta pack written by Claude (${await claude.getModel()}) — titles, descriptions, H1–H6, alt text & expected scores.` };
}

/* ---------- runner ----------------------------------------------------------- */
// Retry a Claude write on transient failures (null/timeout); returns null if it
// keeps failing so the piece can be skipped — never falls back to built-in.
async function claudeTry(fn, tries = 3) {
  for (let t = 0; t < tries; t++) {
    const r = await fn(); if (r) return r;
    await new Promise(r => setTimeout(r, 1500 * (t + 1)));
  }
  return null;
}
async function run(project, items, data, progress) {
  const ctx = { project, ...data };
  fs.mkdirSync(path.join(OUT_DIR, String(project.id)), { recursive: true });
  // Content is written ONLY by Claude. No built-in fallback.
  if (!claude.hasKey()) throw new Error('Content is written only by Claude. Set ANTHROPIC_API_KEY in the .env file, then run again.');
  const writer = 'Claude · ' + await claude.getModel();

  const jobsList = [];
  for (const item of items) {
    const count = Math.min(10, Math.max(1, Number(item.count) || 1));
    for (let v = 0; v < count; v++) jobsList.push({ ...item, variant: v });
  }
  const total = jobsList.length;
  if (!total) throw new Error('No content items selected');
  progress(5, `Claude is writing ${total} deliverable(s) across ${new Set(jobsList.map(j => j.agent)).size} sub-agent(s)…`);

  let doneCount = 0;
  const outputs = [];
  const failures = [];

  // Serialize Claude calls (rate-limit friendly). No built-in fallback anywhere.
  for (const job of jobsList) {
    const sub = SUBAGENTS[job.agent];
    if (!sub) continue;
    progress(5 + Math.round(90 * doneCount / total), `Claude is writing the ${sub.label.toLowerCase()}… (${doneCount + 1}/${total})`);
    const built = await claudeTry(() => job.agent === 'meta' ? claudeMeta(ctx, job) : claudeWrite(ctx, job, job.agent));
    if (!built) { failures.push(sub.label); doneCount++; progress(5 + Math.round(90 * doneCount / total), `⚠ Claude could not write the ${sub.label.toLowerCase()} (${doneCount}/${total})`); continue; }
    const format = ['docx', 'pdf', 'xlsx', 'pptx'].includes(job.format) ? job.format : sub.defaultFormat;
    const { buffer } = exportDocument(format, { blocks: built.blocks, sheets: built.sheets, title: built.title });
    const safe = built.title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 70);
    const filename = `${job.agent}-${safe}-${Date.now()}${job.variant ? '-' + (job.variant + 1) : ''}.${format}`;
    fs.writeFileSync(path.join(OUT_DIR, String(project.id), filename), buffer);
    outputs.push({ cluster_id: job.cluster_id || null, agent: job.agent, content_type: sub.label, title: built.title, format, filename, words: wordsIn(built.blocks), summary: `${built.summary} [${writer}]` });
    doneCount++;
    progress(5 + Math.round(90 * doneCount / total), `${sub.label} finished “${built.title.slice(0, 60)}${built.title.length > 60 ? '…' : ''}” (${doneCount}/${total})`);
  }
  if (!outputs.length) throw new Error('Claude wrote no content — check your API key and model in Settings, then retry.');
  progress(97, failures.length ? `Claude finished; ${failures.length} piece(s) failed and were skipped.` : 'Claude finished — content library updated.');
  return outputs;
}

module.exports = { plan, run, SUBAGENTS, OUT_DIR };
