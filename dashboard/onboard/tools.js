// Onboarding hub — what each tool asks for and which first-party sources it can
// actually read. Everything the UI shows about a tool comes from this file, so
// a claim made here must match what the app's code does with the data.

const GEO = ['India', 'United States', 'United Kingdom', 'UAE', 'Singapore', 'Australia', 'Canada', 'Germany', 'Saudi Arabia', 'South Africa'];
const FORMATS = [['docx', 'Word document (.docx)'], ['pptx', 'Presentation (.pptx)'], ['xlsx', 'Spreadsheet (.xlsx)'], ['pdf', 'PDF (.pdf)']];

// Every field any tool can ask for. Shared fields are asked once.
const FIELDS = {
  brand:        { label: 'Brand name', type: 'text', ph: 'e.g. Komaki', group: 'Brand' },
  url:          { label: 'Website', type: 'text', ph: 'www.brand.com', group: 'Brand' },
  category:     { label: 'Category (what the brand sells)', type: 'text', ph: 'e.g. electric scooters', group: 'Brand' },
  geography:    { label: 'Market', type: 'select', options: GEO, group: 'Brand' },
  competitors:  { label: 'Competitors', type: 'textarea', ph: 'One per line: a name, or "Name | domain.com"', hint: 'Up to 6. Adding the domain removes guesswork.', group: 'Brand' },
  audience:     { label: 'Target audience', type: 'textarea', ph: 'Who the brand sells to', group: 'Brief' },
  objective:    { label: 'Objective', type: 'textarea', ph: 'What this work must achieve', group: 'Brief' },
  period:       { label: 'Planning period', type: 'text', ph: 'e.g. Jan to Mar 2027', group: 'Brief' },
  budget:       { label: 'Budget', type: 'text', ph: 'e.g. 12 lakh', group: 'Brief' },
  keywords:     { label: 'Priority keywords', type: 'textarea', ph: 'Comma or line separated; 4 to 8 works best', group: 'Brief' },

  strategies:   { label: 'Strategies to build', type: 'chips', options: [['competitor', 'Competitor'], ['brand', 'Brand'], ['digital', 'Digital']], def: ['competitor', 'brand', 'digital'], group: 'Strategy Team' },
  weeks_required: { label: 'Weeks covered', type: 'number', def: '4', group: 'Strategy Team' },
  platforms:    { label: 'Social platforms in scope', type: 'chips', options: ['Facebook', 'Instagram', 'YouTube', 'LinkedIn', 'Pinterest', 'X', 'Reddit', 'Quora', 'WhatsApp', 'Google Business Profile'], def: ['Facebook', 'Instagram', 'YouTube', 'LinkedIn'], group: 'Strategy Team' },
  must_cover:   { label: 'Must cover', type: 'textarea', group: 'Strategy Team' },
  must_avoid:   { label: 'Must not say or propose', type: 'textarea', group: 'Strategy Team' },

  key_brand_message: { label: 'Key brand message', type: 'textarea', group: 'Performance Team' },
  search_engines: { label: 'Search campaigns on', type: 'chips', options: ['Google', 'Bing', 'Yahoo', 'Yandex', 'Baidu'], def: ['Google'], group: 'Performance Team' },
  meta_platforms: { label: 'Meta campaigns on', type: 'chips', options: ['Facebook', 'Instagram'], def: ['Facebook', 'Instagram'], group: 'Performance Team' },
  display:      { label: 'Display campaigns', type: 'bool', group: 'Performance Team' },
  dsp:          { label: 'DSP / programmatic campaigns', type: 'bool', group: 'Performance Team' },
  marketplace:  { label: 'Marketplaces', type: 'text', ph: 'e.g. Amazon, Flipkart (blank = none)', group: 'Performance Team' },
  quickcom:     { label: 'Quick-commerce', type: 'text', ph: 'e.g. Blinkit, Zepto (blank = none)', group: 'Performance Team' },
  influencer_brief: { label: 'Influencer marketing brief', type: 'textarea', ph: 'Blank = no influencer plan', group: 'Performance Team' },

  seo_engines:  { label: 'Search engines', type: 'chips', options: ['Google', 'Bing', 'Yahoo', 'Yandex', 'Baidu', 'DuckDuckGo'], def: ['Google', 'Bing'], group: 'SEO Team' },
  seo_surfaces: { label: 'Search surfaces', type: 'chips', options: ['Organic web', 'AI Overviews / AI Mode', 'Google Business Profile', 'Google Merchant listings', 'Images', 'Video', 'News', 'Discover'], def: ['Organic web', 'AI Overviews / AI Mode'], group: 'SEO Team' },
  page_types:   { label: 'Page types to audit', type: 'chips', options: ['Home', 'Category', 'Landing / Hub', 'Product', 'Informative / Resource', 'Blog', 'Location', 'Other'], def: ['Home', 'Category', 'Product', 'Blog'], group: 'SEO Team' },
  cms:          { label: 'Website platform', type: 'select', options: ['WordPress', 'Shopify', 'Webflow', 'Wix', 'Magento', 'Drupal', 'Next.js / React', 'Custom'], group: 'SEO Team' },
  priority_urls: { label: 'Priority URLs', type: 'textarea', ph: 'One per line (first 6 are crawled)', group: 'SEO Team' },
  local_focus:  { label: 'Local SEO focus', type: 'text', ph: 'Cities or regions, if any', group: 'SEO Team' },
  include_blog: { label: 'Also write and optimise a blog', type: 'bool', group: 'SEO Team' },
  blog_topic:   { label: 'Blog topic', type: 'text', group: 'SEO Team', showIf: 'include_blog' },

  audit_start:  { label: 'Audit window start', type: 'date', group: 'Performance Audit+' },
  audit_end:    { label: 'Audit window end', type: 'date', group: 'Performance Audit+' },
  influencer_roster: { label: 'Influencer roster', type: 'textarea', ph: 'One per line: name | platform | handle | fee', group: 'Performance Audit+' },

  seo_period:   { label: 'Period to measure', type: 'select', group: 'SEO audits', options: [['last30', 'Last 30 days vs the 30 before'], ['last90', 'Last 90 days vs the 90 before'], ['yoy', 'Last 30 days vs same time last year'], ['single3', 'One snapshot: last 3 months'], ['single12', 'One snapshot: last 12 months']] },

  output_format: { label: 'Output format', type: 'select', options: FORMATS, def: 'docx', group: 'Output' }
};

// Sources: what Windsor (or a direct login) can hand each tool.
const SOURCES = {
  searchconsole:    { icon: '🔍', color: '#4285F4',  label: 'Google Search Console', short: 'Search Console' },
  googleanalytics4: { icon: '📈', color: '#F9AB00',  label: 'Google Analytics 4', short: 'GA4' },
  google_ads:       { icon: '🎯', color: '#34A853',  label: 'Google Ads', short: 'Google Ads' },
  facebook:         { icon: '∞', color: '#0866FF',  label: 'Meta Ads (Facebook & Instagram)', short: 'Meta Ads' },
  linkedin:         { icon: 'in', color: '#0A66C2',  label: 'LinkedIn Ads', short: 'LinkedIn Ads' },
  tiktok:           { icon: '♪', color: '#111111',  label: 'TikTok Ads', short: 'TikTok Ads' },
  bing:             { icon: '⊞', color: '#00A4EF',  label: 'Microsoft Ads', short: 'Microsoft Ads' }
};

const COMMON = ['brand', 'url', 'category', 'geography', 'competitors'];

const TOOLS = [
  {
    key: 'strategy', time: '1.5–2 h', color: ['#7C4DFF', '#B388FF'],  app: 'strategy-team', port: 4840, name: 'Strategy Team', emoji: '♟️', kind: 'team',
    blurb: 'Brand, digital and competitor strategy pack from 11 chained agents.',
    typical: 'About 1.5 to 2 hours, roughly $3 of model spend',
    fields: [...COMMON, 'audience', 'objective', 'period', 'budget', 'keywords', 'strategies', 'weeks_required', 'platforms', 'must_cover', 'must_avoid', 'output_format'],
    required: ['brand', 'url', 'geography', 'objective'],
    needs: { searchconsole: 'essential', googleanalytics4: 'essential', facebook: 'optional' },
    unreadable: ['google_ads', 'linkedin', 'tiktok', 'bing'],
    files: 'Export files are read by every agent as ground truth.'
  },
  {
    key: 'performance', time: '1–1.5 h', color: ['#FF5A5F', '#FF9A76'],  app: 'performance-team', port: 4810, name: 'Performance Team', emoji: '📈', kind: 'team',
    blurb: 'Performance marketing strategy and media plan from 12 agents.',
    typical: 'About 1 to 1.5 hours',
    fields: [...COMMON, 'audience', 'objective', 'period', 'budget', 'key_brand_message', 'search_engines', 'meta_platforms', 'display', 'dsp', 'marketplace', 'quickcom', 'influencer_brief', 'output_format'],
    required: ['brand', 'url', 'geography', 'objective', 'budget'],
    needs: { facebook: 'essential', googleanalytics4: 'essential', searchconsole: 'optional' },
    unreadable: ['google_ads', 'linkedin', 'tiktok', 'bing'],
    files: 'This app cannot read Google Ads, LinkedIn, TikTok or Microsoft Ads through a connection. Upload their export files and the agents read them as ground truth.'
  },
  {
    key: 'seo', time: '~2 h', color: ['#00B894', '#5CE0B8'],  app: 'seo-team', port: 4820, name: 'SEO Team', emoji: '🌐', kind: 'team',
    blurb: 'Organic search strategy, audits and execution plan from 14 agents.',
    typical: 'About 2 hours, roughly $2 to $3 of model spend',
    fields: [...COMMON, 'audience', 'objective', 'period', 'keywords', 'seo_engines', 'seo_surfaces', 'page_types', 'cms', 'priority_urls', 'local_focus', 'include_blog', 'blog_topic', 'output_format'],
    required: ['brand', 'url', 'geography', 'keywords'],
    needs: { searchconsole: 'essential', googleanalytics4: 'essential' },
    unreadable: [],
    files: 'Export files are read by every agent as ground truth.'
  },
  {
    key: 'perfaudit', time: '30–40 min', color: ['#FF9F1C', '#FFCB47'],  app: 'perfaudit', port: 4950, name: 'Performance Audit+', emoji: '📊', kind: 'team',
    blurb: 'Audit of paid performance over a date window; KPIs computed in code.',
    typical: 'About 30 to 40 minutes, roughly $1 to $2 of model spend',
    fields: [...COMMON, 'objective', 'budget', 'audit_start', 'audit_end', 'influencer_roster', 'output_format'],
    required: ['brand', 'url', 'geography', 'audit_start', 'audit_end'],
    needs: { facebook: 'paid', google_ads: 'paid', googleanalytics4: 'essential', searchconsole: 'recommended', linkedin: 'optional', tiktok: 'optional', bing: 'optional' },
    unreadable: [],
    files: 'A lead file is measured in code. A strategy document sets the targets. Other platform exports are read as reference only and are not counted as measured.'
  },
  {
    key: 'seoplus', time: '12–20 min', color: ['#2D7FF9', '#6FB1FF'],  app: 'seoplus', port: 4995, name: 'SEO++', emoji: '🔎', kind: 'audit',
    blurb: 'Nine SEO audits, keyword share of voice, targets and a work plan.',
    typical: 'About 12 to 20 minutes',
    fields: [...COMMON, 'keywords', 'seo_period', 'output_format'],
    required: ['brand', 'url', 'category', 'geography', 'competitors', 'keywords'],
    needs: { searchconsole: 'essential', googleanalytics4: 'recommended' },
    unreadable: [],
    files: null
  },
  {
    key: 'seoaudit', time: '18–30 min', color: ['#E84393', '#FF8CC6'],  app: 'seoaudit', port: 5010, name: 'SEOAudit++', emoji: '🧭', kind: 'audit',
    blurb: 'The SEO++ audits on the private AI engine.',
    typical: 'About 18 to 30 minutes; wakes the paid GPU engine',
    fields: [...COMMON, 'keywords', 'seo_period', 'output_format'],
    required: ['brand', 'url', 'category', 'geography', 'competitors', 'keywords'],
    needs: { searchconsole: 'essential', googleanalytics4: 'recommended' },
    unreadable: [],
    files: null
  }
];

// Default minutes per step, used until the hub has timed real runs itself.
const EST_MIN = {
  strategy: { doc_decode: 6, brand: 8, algorithm: 10, research: 10, benchmark: 8, competitor_strategy: 10, brand_strategy: 12, digital_strategy: 18, humanise: 12, verify: 8, final: 8 },
  performance: { brand_research: 6, objective: 4, audit_brand: 7, audit_comp: 11, algorithm: 6, strategy: 8, retargeting: 5, media_plan: 4, influencer: 10, marketplace: 5, quickcom: 13, verify: 3 },
  seo: { brand: 8, algorithm: 8, audit_deck: 12, keyword_planner: 9, meta_optimiser: 8, technical_audit: 9, wordpress_audit: 6, schema_audit: 9, onpage_audit: 9, offpage_audit: 8, execution: 10, blog_writer: 10, blog_optimiser: 8, verify: 8 },
  perfaudit: {},
  seoplus: { resolve: 0.5, collect: 5, render: 1.2, keywords: 1, rankings: 3, audits: 1, portfolio: 5, agents: 2.5, strategy: 1, workplan: 0.6, dashboard: 0.2 },
  seoaudit: { resolve: 0.5, collect: 7, render: 1.5, keywords: 1, rankings: 3, audits: 1, portfolio: 5, agents: 4, strategy: 1.5, workplan: 1, dashboard: 0.2 }
};
const STAGES = ['resolve', 'collect', 'render', 'keywords', 'rankings', 'audits', 'portfolio', 'agents', 'strategy', 'workplan', 'dashboard'];
const STAGE_NAMES = { resolve: 'Resolving brand, competitors and accounts', collect: 'Crawling the site and collecting data', render: 'Rendering pages', keywords: 'Building the keyword universe', rankings: 'Measuring rankings', audits: 'Running the audits', portfolio: 'Choosing the keyword portfolio', agents: 'AI write-ups', strategy: 'Strategy and targets', workplan: 'Work plan', dashboard: 'Assembling the dashboard' };

module.exports = { TOOLS, FIELDS, SOURCES, EST_MIN, STAGES, STAGE_NAMES, GEO, FORMATS, byKey: k => TOOLS.find(t => t.key === k) };
