// Skills catalogue — skills the user can attach to a brief as hard requirements.
// Selected ids are stored on the project and injected into every agent prompt,
// so a skill attached here constrains all eleven agents rather than one.
//
// Scoped to a performance-marketing audit: paid media and measurement first,
// then competitive intelligence, audience research, search, and the export formats.

const SKILLS = [
  // --- Paid media & measurement ---
  { id: 'anthropic-skills:performance-marketing-strategist', name: 'Performance Marketing Strategist', group: 'Paid & Measurement' },
  { id: 'marketing:performance-report',             name: 'Performance Report',               group: 'Paid & Measurement' },
  { id: 'marketing:campaign-plan',                  name: 'Campaign Plan',                    group: 'Paid & Measurement' },
  { id: 'dataviz',                                  name: 'Data Visualisation',               group: 'Paid & Measurement' },
  { id: 'anthropic-skills:fb-ig-strategy',          name: 'Facebook & Instagram Strategy',    group: 'Paid & Measurement' },

  // --- Competitive & category ---
  { id: 'brightdata-plugin:competitive-intel',      name: 'Competitive Intelligence (live)',  group: 'Competitive & Category' },
  { id: 'marketing:competitive-brief',              name: 'Competitive Brief',                group: 'Competitive & Category' },
  { id: 'anthropic-skills:annual-digital-strategy', name: 'Annual Digital Strategy',          group: 'Competitive & Category' },
  { id: 'anthropic-skills:influencer-intelligence', name: 'Influencer Intelligence',          group: 'Competitive & Category' },

  // --- Audience & research ---
  { id: 'design:research-synthesis',                name: 'Research Synthesis',               group: 'Audience & Research' },
  { id: 'design:user-research',                     name: 'User Research',                    group: 'Audience & Research' },
  { id: 'brightdata-plugin:brand-listening',        name: 'Brand Listening / Sentiment',      group: 'Audience & Research' },
  { id: 'brightdata-plugin:live-research',          name: 'Live Deep Research',               group: 'Audience & Research' },
  { id: 'anthropic-skills:humanlike-reasoning',     name: 'Human-like Reasoning',             group: 'Audience & Research' },

  // --- Search ---
  { id: 'anthropic-skills:seo-brand-audit',         name: 'SEO Brand Audit',                  group: 'Search' },
  { id: 'marketing:seo-audit',                      name: 'SEO Audit',                        group: 'Search' },

  // --- Deliverable exporters (match Output Format) ---
  { id: 'anthropic-skills:docx',                    name: 'DOCX Export',                      group: 'Deliverable Format' },
  { id: 'anthropic-skills:pptx',                    name: 'PPTX Export',                      group: 'Deliverable Format' },
  { id: 'anthropic-skills:xlsx',                    name: 'XLSX Export',                      group: 'Deliverable Format' },
  { id: 'anthropic-skills:pdf',                     name: 'PDF Export',                       group: 'Deliverable Format' }
];

module.exports = { SKILLS };
