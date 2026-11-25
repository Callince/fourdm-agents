// Skills catalog — the set of Claude skills the user can attach to a brief as
// requirements (Agent 1 form). Curated to the skills relevant to social-media
// team management: strategy, audit, creative, brand, SEO, and the document
// exporters used for the final Output Format. Selected ids are stored on the
// project and injected into every downstream agent prompt as requirements.

const SKILLS = [
  // --- Social & platform strategy ---
  { id: 'anthropic-skills:social-media-audit',              name: 'Social Media Audit',              group: 'Social & Platform' },
  { id: 'anthropic-skills:social-media-creative-director',  name: 'Social Media Creative Director',  group: 'Social & Platform' },
  { id: 'anthropic-skills:fb-ig-strategy',                  name: 'Facebook / Instagram Strategy',   group: 'Social & Platform' },
  { id: 'anthropic-skills:linkedin-content-intelligence',   name: 'LinkedIn Content Intelligence',   group: 'Social & Platform' },
  { id: 'anthropic-skills:influencer-intelligence',         name: 'Influencer Intelligence',         group: 'Social & Platform' },
  { id: 'anthropic-skills:annual-digital-strategy',         name: 'Annual Digital Strategy',         group: 'Social & Platform' },

  // --- Brand & positioning ---
  { id: 'anthropic-skills:brand-strategy-director',         name: 'Brand Strategy Director',         group: 'Brand & Positioning' },
  { id: 'anthropic-skills:brand-guidelines',               name: 'Brand Guidelines',                group: 'Brand & Positioning' },
  { id: 'brand-voice:generate-guidelines',                 name: 'Generate Brand Voice Guidelines', group: 'Brand & Positioning' },
  { id: 'brand-voice:enforce-voice',                       name: 'Enforce Brand Voice',             group: 'Brand & Positioning' },
  { id: 'brand-voice:discover-brand',                      name: 'Discover Brand Materials',        group: 'Brand & Positioning' },
  { id: 'marketing:brand-review',                          name: 'Brand Review',                    group: 'Brand & Positioning' },

  // --- Competitive & performance ---
  { id: 'marketing:competitive-brief',                     name: 'Competitive Brief',               group: 'Competitive & Performance' },
  { id: 'brightdata-plugin:competitive-intel',             name: 'Competitive Intelligence (live)', group: 'Competitive & Performance' },
  { id: 'brightdata-plugin:brand-listening',               name: 'Brand Listening / Sentiment',     group: 'Competitive & Performance' },
  { id: 'anthropic-skills:performance-marketing-strategist', name: 'Performance Marketing Strategist', group: 'Competitive & Performance' },
  { id: 'marketing:performance-report',                    name: 'Performance Report',              group: 'Competitive & Performance' },
  { id: 'marketing:campaign-plan',                         name: 'Campaign Plan',                   group: 'Competitive & Performance' },

  // --- SEO & content ---
  { id: 'anthropic-skills:seo-brand-audit',                name: 'SEO Brand Audit',                 group: 'SEO & Content' },
  { id: 'anthropic-skills:seo-blog-writer',                name: 'SEO Blog Writer',                 group: 'SEO & Content' },
  { id: 'anthropic-skills:web-content-writer',             name: 'Web Content Writer',              group: 'SEO & Content' },
  { id: 'marketing:content-creation',                      name: 'Content Creation',                group: 'SEO & Content' },
  { id: 'marketing:email-sequence',                        name: 'Email Sequence',                  group: 'SEO & Content' },

  // --- Creative & UX ---
  { id: 'design:design-critique',                          name: 'Design Critique',                 group: 'Creative & UX' },
  { id: 'design:ux-copy',                                  name: 'UX Copy',                         group: 'Creative & UX' },
  { id: 'design:research-synthesis',                       name: 'Research Synthesis',              group: 'Creative & UX' },
  { id: 'dataviz',                                         name: 'Data Visualization',              group: 'Creative & UX' },
  { id: 'anthropic-skills:humanlike-reasoning',            name: 'Human-like Reasoning',            group: 'Creative & UX' },

  // --- Deliverable exporters (match Output Format) ---
  { id: 'anthropic-skills:pptx',                           name: 'PPTX Export',                     group: 'Deliverable Format' },
  { id: 'anthropic-skills:docx',                           name: 'DOCX Export',                     group: 'Deliverable Format' },
  { id: 'anthropic-skills:xlsx',                           name: 'XLSX Export',                     group: 'Deliverable Format' },
  { id: 'anthropic-skills:pdf',                            name: 'PDF Export',                      group: 'Deliverable Format' }
];

module.exports = { SKILLS };
