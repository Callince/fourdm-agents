// Skills catalog — the set of Claude skills the user can attach to a brief as
// requirements (Agent 1 form). Selected ids are stored on the project and
// injected into every downstream agent prompt as hard requirements.

const SKILLS = [
  // --- Performance & media ---
  { id: 'anthropic-skills:performance-marketing-strategist', name: 'Performance Marketing Strategist', group: 'Performance & Media' },
  { id: 'marketing:campaign-plan',                          name: 'Campaign Plan',                    group: 'Performance & Media' },
  { id: 'marketing:performance-report',                     name: 'Performance Report',               group: 'Performance & Media' },
  { id: 'anthropic-skills:annual-digital-strategy',         name: 'Annual Digital Strategy',          group: 'Performance & Media' },
  { id: 'anthropic-skills:influencer-intelligence',         name: 'Influencer Intelligence',          group: 'Performance & Media' },

  // --- Competitive & intelligence ---
  { id: 'marketing:competitive-brief',                      name: 'Competitive Brief',                group: 'Competitive & Intelligence' },
  { id: 'brightdata-plugin:competitive-intel',              name: 'Competitive Intelligence (live)',  group: 'Competitive & Intelligence' },
  { id: 'brightdata-plugin:brand-listening',                name: 'Brand Listening / Sentiment',      group: 'Competitive & Intelligence' },
  { id: 'brightdata-plugin:live-research',                  name: 'Live Deep Research',               group: 'Competitive & Intelligence' },
  { id: 'brightdata-plugin:price-comparison',               name: 'Price & Offer Comparison',         group: 'Competitive & Intelligence' },
  { id: 'design:research-synthesis',                        name: 'Research Synthesis',               group: 'Competitive & Intelligence' },

  // --- Search, SEO & analytics ---
  { id: 'anthropic-skills:seo-brand-audit',                 name: 'SEO Brand Audit',                  group: 'Search, SEO & Analytics' },
  { id: 'marketing:seo-audit',                              name: 'SEO Audit',                        group: 'Search, SEO & Analytics' },
  { id: 'brightdata-plugin:seo-audit',                      name: 'Technical SEO Audit (live)',       group: 'Search, SEO & Analytics' },
  { id: 'anthropic-skills:seo-blog-writer',                 name: 'SEO Blog Writer',                  group: 'Search, SEO & Analytics' },
  { id: 'dataviz',                                          name: 'Data Visualization',               group: 'Search, SEO & Analytics' },
  { id: 'anthropic-skills:xlsx',                            name: 'Spreadsheet Modelling',            group: 'Search, SEO & Analytics' },

  // --- Social & platform ---
  { id: 'anthropic-skills:social-media-audit',              name: 'Social Media Audit',               group: 'Social & Platform' },
  { id: 'anthropic-skills:fb-ig-strategy',                  name: 'Facebook / Instagram Strategy',    group: 'Social & Platform' },
  { id: 'anthropic-skills:linkedin-content-intelligence',   name: 'LinkedIn Content Intelligence',    group: 'Social & Platform' },
  { id: 'anthropic-skills:social-media-creative-director',  name: 'Social Media Creative Director',   group: 'Social & Platform' },

  // --- Brand & positioning ---
  { id: 'anthropic-skills:brand-strategy-director',         name: 'Brand Strategy Director',          group: 'Brand & Positioning' },
  { id: 'anthropic-skills:brand-guidelines',                name: 'Brand Guidelines',                 group: 'Brand & Positioning' },
  { id: 'brand-voice:generate-guidelines',                  name: 'Generate Brand Voice Guidelines',  group: 'Brand & Positioning' },
  { id: 'brand-voice:enforce-voice',                        name: 'Enforce Brand Voice',              group: 'Brand & Positioning' },
  { id: 'marketing:brand-review',                           name: 'Brand Review',                     group: 'Brand & Positioning' },

  // --- Creative & conversion ---
  { id: 'marketing:content-creation',                       name: 'Content Creation',                 group: 'Creative & Conversion' },
  { id: 'marketing:draft-content',                          name: 'Draft Ad Content',                 group: 'Creative & Conversion' },
  { id: 'marketing:email-sequence',                         name: 'Email / CRM Sequence',             group: 'Creative & Conversion' },
  { id: 'design:ux-copy',                                   name: 'UX & Landing Copy',                group: 'Creative & Conversion' },
  { id: 'design:design-critique',                           name: 'Creative Critique',                group: 'Creative & Conversion' },
  { id: 'anthropic-skills:web-content-writer',              name: 'Web Content Writer',               group: 'Creative & Conversion' },
  { id: 'anthropic-skills:humanlike-reasoning',             name: 'Human-like Reasoning',             group: 'Creative & Conversion' },

  // --- Deliverable exporters (match Output Format) ---
  { id: 'anthropic-skills:pptx',                            name: 'PPTX Export',                      group: 'Deliverable Format' },
  { id: 'anthropic-skills:docx',                            name: 'DOCX Export',                      group: 'Deliverable Format' },
  { id: 'anthropic-skills:xlsx-export',                     name: 'XLSX Export',                      group: 'Deliverable Format' },
  { id: 'anthropic-skills:pdf',                             name: 'PDF Export',                       group: 'Deliverable Format' }
];

module.exports = { SKILLS };
