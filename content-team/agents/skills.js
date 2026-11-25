// Skills catalog — the set of skills the user can attach to a brief as
// requirements (Agent 1 form). Selected ids are stored on the project and
// injected into every downstream agent prompt as HARD requirements.
//
// The list is the union of two things:
//   • the "Skills to apply" options the 4DM SEO prompt library exposes on each
//     prompt page (seo-audit, technical-seo, on-page-seo, keyword-research,
//     keyword-clustering, content-strategy, internal-linking, schema-markup,
//     competitor-analysis), and
//   • the installed Claude skills those prompts name in their bodies
//     (seo-brand-audit, wp-backend-auditor, humanlike-reasoning,
//     web-content-writer, seo-blog-writer, brand-strategy-director …).

const SKILLS = [
  // --- SEO discipline tags (the library's own "Skills to apply" list) ---
  { id: 'seo-audit',            name: 'SEO Audit',             group: 'SEO Disciplines' },
  { id: 'technical-seo',        name: 'Technical SEO',         group: 'SEO Disciplines' },
  { id: 'on-page-seo',          name: 'On-Page SEO',           group: 'SEO Disciplines' },
  { id: 'off-page-seo',         name: 'Off-Page SEO',          group: 'SEO Disciplines' },
  { id: 'keyword-research',     name: 'Keyword Research',      group: 'SEO Disciplines' },
  { id: 'keyword-clustering',   name: 'Keyword Clustering',    group: 'SEO Disciplines' },
  { id: 'content-strategy',     name: 'Content Strategy',      group: 'SEO Disciplines' },
  { id: 'internal-linking',     name: 'Internal Linking',      group: 'SEO Disciplines' },
  { id: 'schema-markup',        name: 'Schema Markup',         group: 'SEO Disciplines' },
  { id: 'competitor-analysis',  name: 'Competitor Analysis',   group: 'SEO Disciplines' },
  { id: 'local-seo',            name: 'Local SEO / GBP',       group: 'SEO Disciplines' },
  { id: 'llm-seo',              name: 'AI / LLM Discoverability', group: 'SEO Disciplines' },

  // --- Installed audit & engineering skills the prompts name directly ---
  { id: 'anthropic-skills:seo-brand-audit',      name: 'SEO Brand Audit',            group: 'Audit & Engineering' },
  { id: 'marketing:seo-audit',                   name: 'Marketing SEO Audit',        group: 'Audit & Engineering' },
  { id: 'brightdata-plugin:seo-audit',           name: 'Technical SEO Audit (live)', group: 'Audit & Engineering' },
  { id: 'anthropic-skills:wp-backend-auditor',   name: 'WordPress Backend Auditor',  group: 'Audit & Engineering' },
  { id: 'brightdata-plugin:scraper-builder',     name: 'Scraper Builder',            group: 'Audit & Engineering' },
  { id: 'anthropic-skills:humanlike-reasoning',  name: 'Human-like Reasoning',       group: 'Audit & Engineering' },

  // --- Research & competitive ---
  { id: 'marketing:competitive-brief',           name: 'Competitive Brief',          group: 'Research & Competitive' },
  { id: 'brightdata-plugin:competitive-intel',   name: 'Competitive Intelligence (live)', group: 'Research & Competitive' },
  { id: 'brightdata-plugin:live-research',       name: 'Live Deep Research',         group: 'Research & Competitive' },
  { id: 'brightdata-plugin:brand-listening',     name: 'Brand Listening / Sentiment', group: 'Research & Competitive' },
  { id: 'design:research-synthesis',             name: 'Research Synthesis',         group: 'Research & Competitive' },

  // --- Content & writing ---
  { id: 'anthropic-skills:seo-blog-writer',      name: 'SEO Blog Writer',            group: 'Content & Writing' },
  { id: 'anthropic-skills:web-content-writer',   name: 'Web Content Writer',         group: 'Content & Writing' },
  { id: 'marketing:content-creation',            name: 'Content Creation',           group: 'Content & Writing' },
  { id: 'marketing:draft-content',               name: 'Draft Content',              group: 'Content & Writing' },
  { id: 'anthropic-skills:webpage-designer',     name: 'Webpage Designer',           group: 'Content & Writing' },
  { id: 'design:ux-copy',                        name: 'UX & Landing Copy',          group: 'Content & Writing' },

  // --- Brand & positioning ---
  { id: 'anthropic-skills:brand-strategy-director', name: 'Brand Strategy Director', group: 'Brand & Positioning' },
  { id: 'anthropic-skills:brand-guidelines',        name: 'Brand Guidelines',        group: 'Brand & Positioning' },
  { id: 'brand-voice:generate-guidelines',          name: 'Generate Brand Voice Guidelines', group: 'Brand & Positioning' },
  { id: 'brand-voice:enforce-voice',                name: 'Enforce Brand Voice',     group: 'Brand & Positioning' },
  { id: 'marketing:brand-review',                   name: 'Brand Review',            group: 'Brand & Positioning' },
  { id: 'anthropic-skills:annual-digital-strategy', name: 'Annual Digital Strategy', group: 'Brand & Positioning' },

  // --- Data & deliverables ---
  { id: 'dataviz',                    name: 'Data Visualization',   group: 'Data & Deliverables' },
  { id: 'anthropic-skills:xlsx',      name: 'Spreadsheet Modelling', group: 'Data & Deliverables' },
  { id: 'anthropic-skills:pptx',      name: 'PPTX Export',          group: 'Data & Deliverables' },
  { id: 'anthropic-skills:docx',      name: 'DOCX Export',          group: 'Data & Deliverables' },
  { id: 'anthropic-skills:pdf',       name: 'PDF Export',           group: 'Data & Deliverables' }
];

module.exports = { SKILLS };
