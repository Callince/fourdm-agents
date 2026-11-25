// Pipeline registry — the single source of truth for the Content Team network.
// Each agent's `key` matches the model override setting in llm.js, the
// `runs.agent` column in db.js, and the module registered in server.js.
//
// The order below IS the process flow the network executes, top to bottom:
//
//   1  Form / brief                    (+ the attached SEO documents)
//   2  SEO Brief Decode                — read the attachment in full, become the domain expert
//   3  Brand, Product & Voice Decode   — what the brand is, how it sounds, what it sells
//   4  Algorithm & E-E-A-T Standard    — what the current ranking systems reward
//   5  Deep Research Dossier           — every fact the content will stand on, with sources
//   6  SERP & Competitor Content Gap   — what already ranks, and where it is beatable
//   7  Keyword & Entity Map            — the terms, volumes, densities and entities to cover
//   8  Content Architecture & CTA Plan — the skeleton, the word budget, the CTA ladder
//
//   9–16  THE WRITERS — eight variants, ONE of which runs per brief. Each is a
//         prompt from the 4DM library's Content group, reproduced point for
//         point. They all consume the same eight agents above and all produce
//         the same product, `draft`, so everything downstream is written once.
//
//  17  Human Voice & Language Edit     — de-AI pass + grammar/dictionary/thesaurus
//  18  Fact, E-E-A-T & Algorithm Verification — a REPORT, never a rewrite
//  19  Final Content Pack              — applies the verification, enforces the word count, ships
//
// EVERY agent runs at the deep-research bar on the same roster of models
// (see models.js), with extended reasoning and live web research on every run.

// ---- the eight writer variants ----------------------------------------------
//
// These are siblings, not a sequence. A brief names ONE content type; that
// choice selects exactly one writer, and the two QA agents below it operate on
// whatever that writer produced. This is why all eight declare the same
// `produces: 'draft'` and are marked `variantOf: 'draft'` — deps.js resolves the
// slot against the brief rather than against a static producer map.
/* The four page prompts — category, product, landing, informative — are the same
   workflow pointed at a different page type: identical form, identical 16-point
   requirement list, one word changed in the objective. They share this field set
   rather than four hand-copied duplicates that would drift apart on first edit. */
function PAGE_FIELDS(countLabel) {
  return [
    { name: 'narrative', label: 'Narrative / topic', type: 'textarea' },
    { name: 'primary_keywords', label: 'Primary keywords targeted', type: 'textarea' },
    { name: 'secondary_keywords', label: 'Secondary keywords', type: 'textarea' },
    { name: 'longtail_keywords', label: 'Long-tail keywords', type: 'textarea' },
    { name: 'word_count', label: 'Word count', type: 'text', default: '1500' },
    { name: 'content_outputs', label: countLabel, type: 'text', default: '1' }
  ];
}

// Each entry is one workflow from the library's Content group: its prompt (which
// lives in the agent module named here) and ITS OWN FORM. The library exposes a
// different set of fields on each prompt page — a rewrite asks for the source
// blog, a cluster set asks how many blogs, a category page asks for secondary
// and long-tail terms — and those differences are real, so they are carried
// here rather than flattened into one generic form.
//
// `fields` lists only what is SPECIFIC to that workflow. The brand block every
// prompt shares (brand, URL, category, six competitors, audience, output format,
// skills) is rendered for all of them and is not repeated eight times.
//
// `defaults` are the library page's own defaults, kept exactly.
const SHARED_FORM = [
  { name: 'brand',      label: 'Brand name', type: 'text', required: true },
  { name: 'url',        label: 'Brand URL', type: 'text', placeholder: 'https://…' },
  { name: 'category',   label: 'Brand category', type: 'text' },
  { name: 'competitors', label: 'Competitors (up to 6)', type: 'competitors' },
  { name: 'audience',   label: 'Audience segments', type: 'textarea',
    placeholder: 'e.g. Millennials, Tier-1 cities…' }
];

const CONTENT_TYPES = [
  {
    id: 'blog', agent: 'blog_writer', name: 'Blog — new, SEO-first',
    slug: 'content-blog',
    note: 'A brand-new SEO blog written to win Share of Search, with meta data, headers, FAQs and the cluster narratives that follow.',
    fields: [
      { name: 'narrative', label: 'Narrative / topic', type: 'textarea' },
      { name: 'primary_keywords', label: 'Primary keyword(s)', type: 'textarea' },
      { name: 'word_count', label: 'Word count', type: 'text', default: '1200' },
      { name: 'content_outputs', label: 'Number of content outputs', type: 'text', default: '1' }
    ]
  },
  {
    id: 'blog_rewrite', agent: 'blog_rewriter', name: 'Blog rewrite — rewrite to rank',
    slug: 'content-blog-rewrite',
    note: 'Rewrites an existing blog into an authoritative, plagiarism-proof, E-E-A-T article aligned to the current algorithm.',
    fields: [
      { name: 'source_content', label: 'Blog to rewrite (paste the full text)', type: 'textarea', big: true },
      { name: 'source_url', label: '…or the URL of the blog to rewrite', type: 'text', placeholder: 'https://…' },
      { name: 'primary_keywords', label: 'Target keyword(s)', type: 'textarea' },
      { name: 'word_count', label: 'Word count', type: 'text', default: '1500' },
      { name: 'content_outputs', label: 'Number of rewrites', type: 'text', default: '1' }
    ]
  },
  {
    id: 'cluster', agent: 'cluster_writer', name: 'Cluster blogs — topic SOV',
    slug: 'content-cluster',
    note: 'A set of cluster blogs around one main narrative to dominate Search SOV, each with its own meta and FAQs.',
    fields: [
      { name: 'narrative', label: 'Main narrative / topic', type: 'textarea' },
      { name: 'primary_keywords', label: 'Primary keyword(s)', type: 'textarea' },
      { name: 'secondary_keywords', label: 'Secondary keywords', type: 'textarea' },
      { name: 'word_count', label: 'Word count per cluster blog', type: 'text', default: '800' },
      { name: 'content_outputs', label: 'Number of blogs required', type: 'text', default: '5' }
    ]
  },
  {
    id: 'home', agent: 'home_writer', name: 'Home & website page',
    slug: 'content-home',
    note: 'Brand-true, E-E-A-T website-page content (home, about, category, product, landing) built from live SERP + Ahrefs research.',
    fields: [
      { name: 'spec.page_type', label: 'Page to write', type: 'select', default: 'Home page',
        options: ['Home page', 'About us', 'Category page', 'Product page', 'Landing / Hub page', 'Other'] },
      { name: 'spec.work_type', label: 'Work or rework', type: 'select', default: 'Write',
        options: ['Write', 'Rewrite'] },
      { name: 'narrative', label: 'Narrative / product', type: 'textarea' },
      { name: 'primary_keywords', label: 'Primary keywords to target', type: 'textarea' },
      { name: 'word_count', label: 'Word count', type: 'text', default: '1500' }
    ]
  },
  {
    id: 'category', agent: 'category_writer', name: 'Category page',
    slug: 'content-category',
    note: 'Rank-ready category / product-range page content with meta data, H1–H4, FAQs and competitor-gap coverage.',
    fields: PAGE_FIELDS('Number of pages required')
  },
  {
    id: 'product', agent: 'product_writer', name: 'Product page',
    slug: 'content-product',
    note: 'SEO product-page content that ranks and converts — meta data, H1–H4, FAQs and internal links.',
    fields: PAGE_FIELDS('Number of pages required')
  },
  {
    id: 'landing', agent: 'landing_writer', name: 'Landing / hub page',
    slug: 'content-landing',
    note: 'High-converting landing or hub page content engineered to rank and own a product narrative.',
    fields: PAGE_FIELDS('Number of pages required')
  },
  {
    id: 'informative', agent: 'informative_writer', name: 'Informative page',
    slug: 'content-informative',
    note: 'Authoritative informative / resource page content that wins topical authority and SERP features.',
    fields: PAGE_FIELDS('Number of pages required')
  }
];

// Everything the writers consume. Declared once so all eight stay identical —
// a writer that quietly reads less than its siblings would produce a weaker
// draft for no visible reason.
const WRITER_CONSUMES = [
  'brief', 'seo_brief_decode', 'brand_voice', 'algorithm_playbook',
  'research_dossier', 'serp_gap', 'keyword_map', 'content_outline'
];

const AGENTS = [
  {
    n: 1, key: 'form', name: 'Form Creation',
    status: 'live',
    role: 'Collect and persist the content brief and the attached SEO documents; auto-fill known brands; feed every downstream prompt in the chain.',
    consumes: [], produces: 'brief'
  },
  {
    n: 2, key: 'seo_brief', name: 'SEO Brief Decode',
    status: 'live',
    role: 'Read every attached SEO document line by line and convert it into the binding specification for this piece: the exact keywords, word count, headings, intent, internal links, entities and constraints the content must honour — plus everything the brief implies but does not say.',
    consumes: ['brief'], produces: 'seo_brief_decode'
  },
  {
    n: 3, key: 'brand', name: 'Brand, Product & Voice Decode',
    status: 'live',
    role: 'What the brand stands for, what it actually sells, who it talks to, the proof it can legitimately claim, and — precisely — how it sounds: the voice rules, the sentence habits, the vocabulary it uses and the vocabulary it never uses.',
    consumes: ['brief', 'seo_brief_decode'], produces: 'brand_voice'
  },
  {
    n: 4, key: 'algorithm', name: 'Algorithm & E-E-A-T Standard',
    status: 'live',
    role: 'Decode how Google currently ranks content — every core, spam, helpful-content and reviews update from Mar 2025 → Mar 2026, plus AI Overviews and LLM citation — and convert it into the explicit scoring rubric this content is written against and graded on.',
    consumes: ['brief', 'seo_brief_decode'], produces: 'algorithm_playbook'
  },
  {
    n: 5, key: 'research', name: 'Deep Research Dossier',
    status: 'live',
    role: 'Every fact, figure, study, standard, regulation and expert position the content will stand on — each one sourced to a named, checkable, current citation. This is the anti-hallucination layer: nothing may be asserted downstream that is not in here or in the live data.',
    consumes: ['brief', 'seo_brief_decode', 'brand_voice'], produces: 'research_dossier'
  },
  {
    n: 6, key: 'serp_gap', name: 'SERP & Competitor Content Gap',
    status: 'live',
    role: 'Scrapes and dissects the pages that currently rank for this narrative — structure, depth, entities, schema, freshness, E-E-A-T signals — and names precisely where each one is beatable and by what margin.',
    consumes: ['brief', 'seo_brief_decode', 'algorithm_playbook'], produces: 'serp_gap'
  },
  {
    n: 7, key: 'keyword_map', name: 'Keyword & Entity Map',
    status: 'live',
    role: 'The primary, secondary, long-tail, LSI, question and entity coverage for this piece with real volumes and difficulty, the target density for each, and where in the structure each term earns its place.',
    consumes: ['brief', 'seo_brief_decode', 'serp_gap'], produces: 'keyword_map'
  },
  {
    n: 8, key: 'outline', name: 'Content Architecture & CTA Plan',
    status: 'live',
    role: 'The skeleton before a word is written: H1–H4, the word budget per section that adds to the target exactly, the narrative arc, the product references and where they sit, the internal/external link ledger, and the human-grade CTA ladder.',
    consumes: ['brief', 'brand_voice', 'algorithm_playbook', 'research_dossier', 'serp_gap', 'keyword_map'],
    produces: 'content_outline'
  },

  // ---- the writers: siblings, one runs -----------------------------------
  {
    n: 9, key: 'blog_writer', name: 'Blog Writer — new, SEO-first',
    status: 'live', variantOf: 'draft', contentType: 'blog',
    role: 'Writes brand-new, E-E-A-T compliant, plagiarism-proof SEO blogs engineered to win Share of Search — with meta data, H1–H3, FAQs, internal links and the cluster narratives that follow.',
    consumes: WRITER_CONSUMES, produces: 'draft'
  },
  {
    n: 10, key: 'blog_rewriter', name: 'Blog Rewriter — rewrite to rank',
    status: 'live', variantOf: 'draft', contentType: 'blog_rewrite',
    role: 'Rewrites the supplied blog into an authoritative, E-E-A-T, plagiarism-free article aligned to the current algorithm — LSI coverage, meta rewrite, FAQs, CTAs and UI/UX recommendations.',
    consumes: WRITER_CONSUMES, produces: 'draft'
  },
  {
    n: 11, key: 'cluster_writer', name: 'Cluster Blogs — topic SOV',
    status: 'live', variantOf: 'draft', contentType: 'cluster',
    role: 'Writes the full set of cluster blogs around one main narrative to take Share of Search for the topic, each with its own meta, headers, FAQs and link relationship back to the pillar.',
    consumes: WRITER_CONSUMES, produces: 'draft'
  },
  {
    n: 12, key: 'home_writer', name: 'Home & Website Page',
    status: 'live', variantOf: 'draft', contentType: 'home',
    role: 'Brand-true, E-E-A-T website-page content — home, about, category, product or landing — built from live SERP and Ahrefs research, with the brand and legacy stories that build trust.',
    consumes: WRITER_CONSUMES, produces: 'draft'
  },
  {
    n: 13, key: 'category_writer', name: 'Category Page',
    status: 'live', variantOf: 'draft', contentType: 'category',
    role: 'Rank-ready category / product-range page content with meta data, H1–H4, FAQs and the competitor-gap coverage that makes it the most complete page in the SERP.',
    consumes: WRITER_CONSUMES, produces: 'draft'
  },
  {
    n: 14, key: 'product_writer', name: 'Product Page',
    status: 'live', variantOf: 'draft', contentType: 'product',
    role: 'SEO product-page content that ranks and converts — meta data, H1–H4, specification truth, FAQs, internal links and the commercial CTA ladder.',
    consumes: WRITER_CONSUMES, produces: 'draft'
  },
  {
    n: 15, key: 'landing_writer', name: 'Landing / Hub Page',
    status: 'live', variantOf: 'draft', contentType: 'landing',
    role: 'High-converting landing or hub page content engineered to rank and own a product narrative, with the hub-and-spoke link architecture beneath it.',
    consumes: WRITER_CONSUMES, produces: 'draft'
  },
  {
    n: 16, key: 'informative_writer', name: 'Informative Page',
    status: 'live', variantOf: 'draft', contentType: 'informative',
    role: 'Authoritative informative / resource page content that wins topical authority and SERP features — the reference page the category cites.',
    consumes: WRITER_CONSUMES, produces: 'draft'
  },

  // ---- QA: one rewrite, one report, one ship ------------------------------
  {
    n: 17, key: 'humanise', name: 'Human Voice & Language Edit',
    status: 'live',
    role: 'The de-AI pass. Removes every machine tell — the banned lexicon, the flattened rhythm, the hedging, the parallel-heading tic — and runs the grammar, dictionary and thesaurus check, returning the complete corrected text. This is the ONLY agent permitted to rewrite prose after the writer.',
    consumes: ['brief', 'brand_voice', 'draft'], produces: 'humanised_draft'
  },
  {
    n: 18, key: 'verify', name: 'Fact, E-E-A-T & Algorithm Verification',
    status: 'live',
    role: 'Audits the edited draft against the research dossier, the algorithm rubric, the keyword map and the word count, and reports every unsupported claim, E-E-A-T gap, density miss and shortfall as a numbered fix list. It reports; it never rewrites.',
    consumes: ['brief', 'algorithm_playbook', 'research_dossier', 'keyword_map', 'humanised_draft'],
    produces: 'verification'
  },
  {
    n: 19, key: 'final', name: 'Final Content Pack',
    status: 'live',
    role: 'Applies every accepted fix from the verification, lands the word count exactly, and ships the publish-ready pack: the full content, meta block, headings, FAQs, link ledger, schema JSON-LD, visual/UX spec, CTA set and the publishing checklist.',
    consumes: ['brief', 'content_outline', 'humanised_draft', 'verification'], produces: 'final_content'
  }
];

const byKey = Object.fromEntries(AGENTS.map(a => [a.key, a]));

// Writer keys, and the mapping in both directions.
const WRITERS = AGENTS.filter(a => a.variantOf === 'draft').map(a => a.key);
const isWriter = k => WRITERS.includes(k);

/* Which writer a brief selects.

   Defaults to the blog writer rather than throwing: a brief saved before this
   field existed, or one where the value was typed by hand, must still resolve to
   a runnable chain instead of a 500. */
const DEFAULT_CONTENT_TYPE = 'blog';
const writerFor = contentType => {
  const t = String(contentType || '').trim().toLowerCase();
  const hit = CONTENT_TYPES.find(c => c.id === t) || CONTENT_TYPES.find(c => c.id === DEFAULT_CONTENT_TYPE);
  return hit.agent;
};
const contentTypeOf = agentKey => (byKey[agentKey] || {}).contentType || '';

/* The agents that actually run for a given brief: every non-variant agent, plus
   the ONE writer the brief selected. This is what the sequential "Run all"
   walks, and what the UI shows as the chain — the other seven writers are
   neither run nor displayed as pending work. */
const chainFor = contentType => {
  const writer = writerFor(contentType);
  return AGENTS.filter(a => a.key !== 'form' && (!isWriter(a.key) || a.key === writer)).map(a => a.key);
};

/* The form for one content type: the shared brand block plus that workflow's own
   fields. The UI renders exactly this, so picking a different content type
   re-renders the form to match the library page it came from. */
const formFor = contentType => {
  const t = CONTENT_TYPES.find(c => c.id === String(contentType || '').trim().toLowerCase())
    || CONTENT_TYPES.find(c => c.id === DEFAULT_CONTENT_TYPE);
  return { shared: SHARED_FORM, fields: t.fields, type: t };
};

/* The brief fields ONE workflow actually uses: the shared brand block, plus that
   workflow's own form fields.

   This is the authority for what its agents are allowed to see. The form defines
   a workflow's inputs; a value stored on the brief that this workflow's form does
   not ask for is not an input to it, and must not be fed to its agents.

   That is not a tidiness rule. A brief edited from a product page into a blog
   keeps the product page's secondary and long-tail keyword fields — the blog form
   never shows them, so nobody can see or clear them — and feeding them onward put
   a previous brief's subject into every agent of the new one. */
const SHARED_BRIEF_FIELDS = [
  'brand', 'url', 'category', 'competitors', 'geography', 'audience',
  'objective', 'period', 'output_format', 'skills', 'seo_accounts',
  'competitor_handles', 'spec', 'content_type'
];

function fieldsUsedBy(contentType) {
  const t = CONTENT_TYPES.find(c => c.id === String(contentType || '').trim().toLowerCase())
    || CONTENT_TYPES.find(c => c.id === DEFAULT_CONTENT_TYPE);
  const own = (t.fields || []).map(f => f.name.startsWith('spec.') ? 'spec' : f.name);
  return new Set([...SHARED_BRIEF_FIELDS, ...own]);
}

/* Every field name any workflow can set, flattened. server.js uses this to know
   what a saved brief may legitimately carry, and app.js to clear stale values
   when the content type changes. */
const ALL_FIELD_NAMES = [...new Set(
  CONTENT_TYPES.flatMap(t => t.fields.map(f => f.name))
)];

module.exports = {
  AGENTS, byKey, CONTENT_TYPES, WRITERS, isWriter, SHARED_FORM, formFor, ALL_FIELD_NAMES,
  SHARED_BRIEF_FIELDS, fieldsUsedBy,
  writerFor, contentTypeOf, chainFor, DEFAULT_CONTENT_TYPE, WRITER_CONSUMES
};
