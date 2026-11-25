// Skills catalogue — the set of skills the user can attach to a brief as hard
// requirements. Selected ids are stored on the project and injected into every
// downstream agent prompt, so a skill attached here constrains all five agents
// rather than just one.
//
// The list is scoped to what actually helps a Reddit programme: community and
// sentiment research, competitive intelligence, the writing skills that matter
// when the deliverable has to read as human, and the export formats.

const SKILLS = [
  // --- Community, listening & sentiment ---
  { id: 'brightdata-plugin:brand-listening',        name: 'Brand Listening / Sentiment',      group: 'Community & Listening' },
  { id: 'brightdata-plugin:live-research',          name: 'Live Deep Research',               group: 'Community & Listening' },
  { id: 'anthropic-skills:social-media-audit',      name: 'Social Media Audit',               group: 'Community & Listening' },
  { id: 'design:research-synthesis',                name: 'Research Synthesis',               group: 'Community & Listening' },
  { id: 'design:user-research',                     name: 'User Research',                    group: 'Community & Listening' },

  // --- Competitive & category ---
  { id: 'brightdata-plugin:competitive-intel',      name: 'Competitive Intelligence (live)',  group: 'Competitive & Category' },
  { id: 'marketing:competitive-brief',              name: 'Competitive Brief',                group: 'Competitive & Category' },
  { id: 'anthropic-skills:brand-strategy-director', name: 'Brand Strategy Director',          group: 'Competitive & Category' },
  { id: 'anthropic-skills:annual-digital-strategy', name: 'Annual Digital Strategy',          group: 'Competitive & Category' },

  // --- Search & discoverability (most Reddit reach arrives via search) ---
  { id: 'anthropic-skills:seo-brand-audit',         name: 'SEO Brand Audit',                  group: 'Search & Discoverability' },
  { id: 'marketing:seo-audit',                      name: 'SEO Audit',                        group: 'Search & Discoverability' },
  { id: 'brightdata-plugin:seo-audit',              name: 'Technical SEO Audit (live)',       group: 'Search & Discoverability' },

  // --- Voice & content ---
  { id: 'brand-voice:generate-guidelines',          name: 'Generate Brand Voice Guidelines',  group: 'Voice & Content' },
  { id: 'brand-voice:enforce-voice',                name: 'Enforce Brand Voice',              group: 'Voice & Content' },
  { id: 'anthropic-skills:humanlike-reasoning',     name: 'Human-like Reasoning',             group: 'Voice & Content' },
  { id: 'anthropic-skills:web-content-writer',      name: 'Web Content Writer',               group: 'Voice & Content' },
  { id: 'marketing:content-creation',               name: 'Content Creation',                 group: 'Voice & Content' },
  { id: 'anthropic-skills:social-media-creative-director', name: 'Social Creative Direction', group: 'Voice & Content' },

  // --- Paid & measurement ---
  { id: 'anthropic-skills:performance-marketing-strategist', name: 'Performance Marketing Strategist', group: 'Paid & Measurement' },
  { id: 'marketing:campaign-plan',                  name: 'Campaign Plan',                    group: 'Paid & Measurement' },
  { id: 'marketing:performance-report',             name: 'Performance Report',               group: 'Paid & Measurement' },
  { id: 'dataviz',                                  name: 'Data Visualisation',               group: 'Paid & Measurement' },

  // --- Deliverable exporters (match Output Format) ---
  { id: 'anthropic-skills:docx',                    name: 'DOCX Export',                      group: 'Deliverable Format' },
  { id: 'anthropic-skills:pptx',                    name: 'PPTX Export',                      group: 'Deliverable Format' },
  { id: 'anthropic-skills:xlsx',                    name: 'XLSX Export',                      group: 'Deliverable Format' },
  { id: 'anthropic-skills:pdf',                     name: 'PDF Export',                       group: 'Deliverable Format' }
];

module.exports = { SKILLS };
