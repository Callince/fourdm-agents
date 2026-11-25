<!-- The user's build document (Downloads/SEO_campaign_manager.docx, revised 2026-11-17). Section 8 carries their five decisions. -->
# SEO Campaign Manager

Application build document – agentic AI workflow for organic search

This is the agentic AI workflow to study, assess, deep dive, competitively track, build and track as an SEO campaign manager. You are to have a strong research mind, an analytical mind, a deep understanding of search engine algorithms, competitive tracking, brand and category understanding, objective understanding, past organic performance analysis, audience flow understanding inside the website, keyword strategy, authority building, AI search visibility, location SEO, content and technical SEO, and then build the right SEO campaign to reach the objective within the period allotted.

The overall structure and architecture of the application should be laid down exactly like Audience+ and Performance Campaign Manager. The structure of the application and the dashboards should be built in the same way, but the usage and the flow of the application should be as defined in this document.

## 1. How the application is laid out

The application has four parts, in this order. Each part ends with one call to action that takes the user to the next part.
| Part | What it is | CTA at page end |
|---|---|---|
| 1. Brief form | Collects the brand, category, URLs, period, geography, competitors, objective and documents. | Connect accounts |
| 2. Connect accounts dashboard | Connects first party data (Google Search Console, GA4) and the organic data tools (DataForSEO, Ahrefs, Apify), then verifies access. | Campaign builder |
| 3. Campaign builder | Runs the agent network described in section 5 and produces the SEO campaign: assessments, strategy, keyword plan and work plan. | Open live dashboard |
| 4. Separate live dashboard | Tracks the running campaign: rankings, traffic, share of voice, AI visibility, technical health, conversions and work plan progress. | – |

### Build principles that apply to every agent
- Numbers are computed in code, never by the LLM. Every metric, delta, share, score and table is produced by Python (pandas, numpy, math). The LLM reads the computed tables and writes the meaning, the reasons and the strategy.
- Model choice. Use the most apt and most cost-efficient model through OpenRouter for each agent (research, extraction, classification, document reading). Use the Anthropic LLM for the deep analysis reports where reasoning quality matters most. The choice is per agent and configurable.
- Evidence. Every claim in a report carries the id of the data row, crawl record or source document it came from. A claim without evidence is not shown. Where data is missing, the report says it is missing instead of estimating silently.
- Speed and cost. Every pull from a paid tool is cached in the database and never re-run for the same brand, date range and parameters. Agents that do not depend on each other run in parallel. Each agent reports its own cost and run time.
- Hard-coded pipelines. Scrapy, Selenium, pandas and the API clients are deterministic pipelines with fixed functions. The LLM does not decide what to crawl or how to calculate; it decides what the result means.
- Crawling conduct. Own-site crawls run at full depth. Competitor crawls respect robots.txt, use polite rate limits and collect only public pages.
- Dependencies. Each agent declares which earlier agents it reads. An agent can be re-run on its own and everything downstream of it is marked stale.

## 2. Brief form

First there should be a form to collect the information below from the user.
- Brand
- Category
- URL of the brand (domain, and whether the campaign covers the whole domain, a sub-domain or a folder)
- Priority pages or sections (optional) – product, service, category or location pages the business cares about most
- Campaign period – start date and end date
- Geography – countries, states and cities, and the languages to be covered. This also decides which search engines matter (Google, Bing, Yahoo, Yandex, Baidu).
- Competitors – brand names or URLs. Area for about 8 competitors, but the user fills as many as they see fit. The application also suggests organic competitors found in the data that the user did not list (sites that rank for the same keywords are often different from business competitors).
- Objective of the SEO campaign – free text, plus optional target numbers (organic sessions, leads, sales, share of voice, rankings for named keywords).
- Business value inputs (optional) – average order value or lead value and lead-to-sale rate, so that the SEO to Sales agent can express organic outcomes in revenue.
- Website platform and resources – CMS or platform (WordPress, Shopify, custom, headless), who can change the site (developer, content team), and monthly capacity for content pieces and development hours. The work plan is sized to this capacity.
- Seed keywords, products and services (optional) – what the brand wants to be found for.
- Brand and negative terms (optional) – brand name variants, and topics the brand must not be associated with.
- Document upload – option to upload any document as .docx, .pptx, .pdf or .xlsx (brand books, earlier SEO audits, keyword lists, content calendars, sales data). A strong LLM model through OpenRouter immediately analyses the document and understands its content and context for use in all further analysis.
- SEO scope to choose from – after reading the brand, category, competitors, objective and period, a strong LLM model through OpenRouter suggests the scope items that apply and the user selects what to include: on-page content, technical, backlinks, AI visibility, location SEO, programmatic SEO, international or multilingual SEO, image and video SEO, news and Discover, e-commerce product SEO, app store presence.
- Lead or sales sheet uploader (optional) – upload of past leads or orders as .xlsx or .csv with source, landing page, date and outcome. This is the input for the machine learning section and for the SEO to Sales agent.

The CTA at the page end should be Connect accounts.

## 3. Connect accounts dashboard

This is the dashboard to connect the first party data of the brand and the organic data tools.

The options for connecting first party data should primarily be through windsor.ai, followed by a direct connection with the accounts in an easy and seamless manner, and OAuth as the last resort. Passwords are never collected. Every Windsor call is scoped to the brand's selected account so that data from another brand can never be read.
| Connection | Route | Used for | Needed |
|---|---|---|---|
| Google Search Console | windsor.ai (primary), direct, OAuth | Queries, pages, clicks, impressions, CTR, position, country, device, search appearance | Required |
| GA4 | windsor.ai (primary), direct, OAuth | Organic sessions, landing pages, engagement, time spent, events, conversions, revenue, audience flow | Required |
| DataForSEO | API key in the shared credential store | SERPs, keyword volumes and difficulty, ranked keywords, competitor domains, on-page and Lighthouse checks, backlinks, AI mentions and AI responses, local listings | Required |
| Ahrefs | API key in the shared credential store | Backlinks, referring domains, Domain Rating, organic keywords and pages, rank tracking, Brand Radar AI visibility | Required |
| Apify | API token | Crawlers for competitor sites, SERP pages, maps and review listings, AI answer engines | Required |
| GA4 BigQuery export | Service account | Event-level session paths for exact audience flow (the GA4 reporting API only gives aggregates) | Recommended |
| Google Business Profile | windsor.ai or OAuth | Location performance, reviews, calls, direction requests | If location SEO is in scope |
| Bing Webmaster Tools | API key | Bing and Yahoo queries, index status | Optional |
| Yandex Webmaster / Baidu Search Resource Platform | Direct | Only when the geography includes those markets | Optional |
| CMS (WordPress and others) | Connector or application password created by the user | Reading templates, metadata, schema and content inventory; pushing approved changes later | Optional |
| Server access logs | File upload or log bucket | How search and AI crawlers actually crawl the site | Optional |
| CRM or lead sheet | Upload or connector | Lead quality and sale outcomes by landing page | Optional |

Any other account that could add value must also be listed to the user and left to the discretion of the user to add or not.

Once the accounts are added, the account addition, data retrieval and access should be checked and intimated to the user. The check must go beyond a successful login:
- The Search Console property matches the brand URL (domain property preferred over URL-prefix property), and the GA4 property receives data for the same domain.
- How many months of history are available. Search Console keeps 16 months; GA4 depends on the property's retention setting.
- A test pull returns rows, and the totals reconcile with the totals shown in the source interface.
- Remaining credits or plan limits on DataForSEO, Ahrefs and Apify, with an estimate of what the full build will consume, shown before the build starts.
- Each connection shows one of three states: connected and ready, connected with limits (stated), or failed (with the reason and the fix).

The CTA of the page should be Campaign builder.

## 4. Machine learning section

As in Performance Campaign Manager, a separate machine learning layer is to be built with Python classification and regression models (scikit-learn or equivalent such as XGBoost or LightGBM). It has three models.
| Model | What it learns from | What it predicts | Where it is used |
|---|---|---|---|
| Keyword win-probability classifier | The brand's own ranking history (Search Console, Ahrefs, DataForSEO), keyword difficulty, SERP features, authority gap to the pages currently ranking, content depth, intent match | For each candidate keyword: the probability of reaching the top 3 and the top 10 within the campaign period | Keyword Selection, Forecast, Campaign Architect |
| Organic traffic and outcome forecast | At least 16 months of clicks and sessions, seasonality, festive periods, position-to-CTR curves measured on the brand's own data | Clicks, sessions, leads and revenue per month for the campaign period under a baseline case and a with-campaign case, each with a range | Objective, Forecast, live dashboard |
| Organic lead classifier | The uploaded lead or sales sheet joined to landing page, query cluster, device, location and on-site behaviour | Whether a present or future organic lead is likely to qualify or convert | SEO to Sales, live dashboard |

The lead classifier carries the same 98% accuracy target set for Performance Campaign Manager. Accuracy for every model must be measured on data the model has not seen (hold-out and time-based validation), and the dashboard must show the measured accuracy, precision and recall, not the target. If the data uploaded is too small or too unbalanced to reach the target, the application must say so and state how much more data is needed. Ranking and traffic predictions depend on competitors and algorithm changes, so they are always shown as probabilities and ranges, never as a single promised number.

## 5. Campaign builder – the agent network

The third section is the campaign builder. The agents below run in the order shown; agents that do not depend on each other run in parallel. Agents 1 to 13 are the workflow as briefed. Agents 14 to 22 are added because an SEO campaign is incomplete without them.
| # | Agent | Reads from | Main output |
|---|---|---|---|
| 1 | Brand and category intelligence | Brief, documents, web | Brand and category organic document, size of the organic universe |
| 2 | Past organic performance (Search Console + GA4) | 1, first party data | Traffic, cluster, keyword, audience flow and session assessment |
| 3 | Objective | 1, 2, brief | Objective tree with measurable targets by month |
| 4 | Competitive intelligence | 1, 2, 3 | Share of voice, clusters and keywords owned, gaps per competitor |
| 5 | Algorithm intelligence | Geography, engine documents | Directives for every other agent, dated change log |
| 6 | Keyword selection | 1–5 | Target keyword portfolio by cluster and type |
| 7 | Keyword analyser | 2, 4, 5, 6 | Winning / Lost / Retention / AI classification with reasons and actions |
| 8 | Backlink and authority | 1, 4, 5 | Link profile assessment, target link list, authority plan |
| 9 | AI visibility | 1, 4, 5, 6 | AI overview, citation and mention map, scalable AI strategy |
| 10 | Location SEO | 1, 4, 5, 6 | Location scorecard versus competitors and build plan |
| 11 | SEO to Sales | 2, 3, 6, lead sheet | SEO to conversion table and reasoning |
| 12 | On-page content, metadata and alt text | 2, 4, 5, 6, 7 | Content audit, briefs and content work plan |
| 13 | Technical, schema, JavaScript and platform | 5, own-site crawl | Technical health report with fixes |
| 14 | Site architecture and internal linking | 2, 6, 13 | Structure, cannibalisation and internal link plan |
| 15 | SERP features and search intent | 4, 6 | Feature opportunity map per keyword |
| 16 | E-E-A-T, entity and reputation | 1, 4, 5 | Trust and entity gap report |
| 17 | Image, video, Discover and news | 2, 4, 6 | Non-text search surface plan |
| 18 | International and multilingual | Geography, 13 | Hreflang and market structure plan (only when in scope) |
| 19 | Forecast and impact | ML models, 3, 6, 7 | Monthly forecast with ranges, effort versus impact |
| 20 | SEO campaign architect | All of the above | SEO campaign plan and month-wise work plan (.xlsx) |
| 21 | Live tracking and alerts | All data sources, 20 | Live dashboard, alerts, weekly and monthly reports |
| 22 | Evidence and accuracy auditor | Every agent's output | Pass or fail on every claim before it is shown |

### Agent 1 – Brand and category intelligence

Use the most apt and most efficient model through OpenRouter to understand the brand and the category in which the brand belongs, as a proper strategist would. The agent must understand who leads the category in organic search, what trends drive that leadership, what works on the organic front, and how large the universe of organic growth is for the category and for the brand.

**Data and tools**
- Python Scrapy and Selenium on the brand site and on category leaders; Apify to a limited extent where a ready crawler is cheaper.
- DataForSEO and Ahrefs for category keyword volumes, trends and the domains that capture them.
- Uploaded documents and the brief.

**What the agent must do**
- Describe the brand: what it sells, to whom, where, at what price position, and how it describes itself on its own site.
- Map the category: sub-categories, how people search for it (problem, product, brand, comparison, location, price), and how search demand has moved over the last 24 months including seasonality and festive peaks.
- Identify the organic leaders in the category – including publishers, marketplaces and aggregators that are not business competitors – and what they do that works: content formats, site structure, page types, authority, freshness, tools and calculators, programmatic pages.
- Size the organic universe in code: total monthly search demand of the category keyword set in the chosen geography, the clicks realistically available after ads, AI overviews and zero-click results, the share the brand holds today, and the share the leader holds.
- State the headroom: what the brand could reach if it matched the category median and the category leader.

**Output**
- A brand and category document written for organic search, with the universe size table and the list of what works in the category. Every other agent reads this document.

### Agent 2 – Past organic performance (Google Search Console and GA4)

This agent pulls all the organic data of the brand from Search Console and GA4 through windsor.ai and builds the past assessment. A pipeline in Python pandas and math builds all the exact calculations and matrices; the Anthropic LLM then reads those tables and writes the analysis report that becomes the base of the current campaign. Quality, accuracy, comprehensiveness and relevance must not be compromised, and the process must be fast and least cost.

**Data and tools**
- Search Console: query, page, date, country, device, search appearance – clicks, impressions, CTR, average position. Pulled day by day with pagination so that the row limits of the API do not truncate the long tail. The share of clicks hidden as anonymised queries is reported.
- GA4, filtered to the Organic Search channel (and separately to AI referrers): sessions, users, new versus returning, engaged sessions, engagement rate, average engagement time, views per session, events, key events (conversions), revenue, landing page, exit page, device, city.
- GA4 BigQuery export where connected, for exact page-to-page paths. Where it is not connected, flows are reconstructed from landing page, page referrer and next-page aggregates, and the report states this limitation.

**What the agent must do**
- Traffic. Organic clicks, impressions, CTR and sessions by month, with year-on-year and period-on-period change, brand versus non-brand split, and device and location split.
- Clusters that attract traffic. Group all queries into topic clusters (embedding-based clustering, checked against the site's own sections) and report clicks, impressions, CTR, average position and trend per cluster.
- Keywords that bring traffic. Top keywords by clicks; keywords with high impressions and low CTR; keywords in positions 4 to 20 (striking distance); keywords gained and lost over the period.
- Pages. Which pages earn the traffic, which pages have decayed, which pages get impressions but no clicks, and pages that compete with each other for the same query.
- Audience flow into the website. Which landing pages organic visitors arrive on, by cluster and by intent.
- Favourite spots on the website. Pages and sections with the most engaged time, repeat visits, scroll depth and interaction.
- Useful flow and not so useful flow. Paths that end in a key event (enquiry, add to cart, purchase, call, store locator) versus paths that end in exit, loop between pages or dead-end. Each path is scored by how many sessions take it and how often it converts.
- What the movement means. For every major flow, the reason the audience moves that way (intent of the landing query, what the page offers next, where the internal links point) and what that says about what the visitor wanted and did not find.
- Sessions from organic traffic. Session counts, engaged sessions, time spent, pages per session, new versus returning, day and hour patterns, device behaviour, city behaviour, conversion rate per landing page and per cluster.
- Any other highly useful data. Site search terms used by organic visitors, 404 hits from organic, page speed against engagement, effect of known algorithm update dates on the brand's traffic (from Agent 5).
- Learnings. What worked, what did not, what to continue, what to drop, each with strong reasons.

**Output**
- Past organic assessment report with all tables and charts.
- Final table: cluster – keyword – landing page – clicks, impressions, CTR, position – sessions, engagement time – key events – conversion rate.

### Agent 3 – Objective of the SEO campaign

After the past assessment, this agent assesses the current campaign objective and builds the complete context around it. The objective must be read together with the campaign period and never separately: what is achievable in three months is different from what is achievable in twelve. This understanding sets the entire brain of the SEO campaign, so it must be comprehensive and accurate.

**Data and tools**
- The brief, uploaded documents, Agent 1 universe size, Agent 2 baseline, the forecast model.

**What the agent must do**
- Translate the stated objective into measurable targets: organic sessions, non-brand clicks, share of voice, rankings for priority clusters, AI citations, leads, sales or revenue.
- Break each target down by month across the campaign period, allowing for the time SEO work takes to show results (technical fixes first, content next, authority last).
- Test the objective against the baseline and the universe: state plainly whether it is achievable in the period, stretching, or not realistic, and what would have to be true for it to be met.
- Separate primary objective, secondary objectives and guardrails (for example: do not lose existing brand traffic while chasing new clusters).

**Output**
- Objective tree: objective – KPI – baseline – target – monthly milestones – how it will be measured.

### Agent 4 – Competitive intelligence

This agent understands the competitors through a strong pipeline built on the data tools and on Python coding through Scrapy, Selenium and crawlers on Apify. Python pandas is used for all data presentation and visualisation, and the competitive intelligence is built along the same lines as the brand's first party assessment so that the two can be compared side by side.

**Data and tools**
- DataForSEO and Ahrefs: ranked keywords, top pages, estimated organic traffic, traffic history, SERP positions, keyword and domain intersection.
- Scrapy and Selenium: competitor site structure, page types, content depth, metadata, schema, internal linking, publishing frequency.
- Apify: SERP pages, maps listings, review sites and other surfaces where a ready crawler exists.

**What the agent must do**
- Share of voice (most important). For the full category keyword universe, compute in code each domain's share of estimated organic clicks: search volume of each keyword multiplied by the click-through rate of the position held, summed per domain and divided by the total. Report overall SOV, SOV per cluster, SOV by brand versus non-brand, SOV by location, and the trend over the last 6 to 12 months.
- Clusters owned. Which clusters each competitor owns (highest SOV), where the brand leads, and where nobody leads.
- Keywords owned. Keywords where each competitor holds position 1 to 3, with the ranking URL and page type.
- Gaps of each competitor. Keywords and clusters each competitor is weak or absent in, thin or outdated content, missing page types, technical weaknesses, weak location or AI presence. A gap of a competitor is an opening for the brand.
- Gaps of the brand. Keywords competitors rank for and the brand does not (missing), where the brand ranks lower (weak), and where only the brand ranks (unique).
- Everything done for the brand in Agent 2 that the available data allows: estimated traffic, traffic-attracting clusters and pages, content formats, publishing velocity, growth and decline patterns. The report states clearly that competitor traffic is an estimate from third-party tools, not first party data.
- What worked for them. Pages and content types that gained the most over the last 6 months and the likely reasons.

**Output**
- Competitive intelligence report with pandas-built charts: SOV chart, cluster ownership heat map, keyword overlap, gap tables.
- Final table: competitor – cluster – keywords owned – SOV – estimated traffic – strengths – gaps.

### Agent 5 – Algorithm intelligence

This agent has one objective: to understand the organic ranking systems of Google, Bing, Yahoo, Yandex and Baidu at a deep level, to know what is right and what needs to be done right to gain supremacy in SEO, and to track every change and update. It acts as the algorithm expert and writes the document that every other agent takes as an input.

**Data and tools**
- Official sources first: Google Search Central documentation and blog, Google Search Status Dashboard, Search Quality Rater Guidelines, Bing Webmaster Guidelines and blog, Yandex Webmaster documentation, Baidu Search Resource Platform documentation.
- Industry trackers and SERP volatility sources second, always marked as unofficial.
- A scheduled crawler (Scrapy) that checks these sources daily and stores each new item with its date and link.

**What the agent must do**
- Weight the engines by the campaign geography. Yahoo search results are supplied by Bing, so Yahoo is covered through Bing. Yandex and Baidu are researched in depth only when the geography includes their markets.
- For each engine, set out the ranking and quality systems that matter for organic results: helpful and people-first content, experience-expertise-authority-trust signals, spam policies, link evaluation, page experience and Core Web Vitals, mobile-first indexing, crawling, rendering and indexing rules, structured data rules, local ranking factors, and how AI overviews and AI answers select sources.
- Separate what the engine has confirmed from what the industry infers. Each directive is labelled confirmed or inferred, with its source.
- Keep a dated change log of core updates, spam updates and documentation changes. Overlay the update dates on the brand's and the competitors' traffic to show who gained and who lost, and why.
- Turn the understanding into directives per agent: what the keyword, content, technical, backlink, AI and location agents must do and must avoid.
- When a new update is detected during the campaign, raise an alert, state the likely effect on the brand and adjust the strategy.

**Output**
- Algorithm document with engine-wise key highlights and a directive list per agent.
- A live change log on the dashboard with the impact of each update on the brand.

### Agent 6 – Keyword selection

This agent makes a deep assessment of the brand's own data and the competitors' data, clearly understands the objective and the time period allotted, and comes out with the best clusters of keywords to be optimised to drive the objective.

**Data and tools**
- Agents 1 to 5; DataForSEO and Ahrefs for volume, difficulty, trend, intent, SERP features, cost-per-click as a commercial value signal; Search Console for keywords the brand already has impressions for.
- The keyword win-probability classifier from the machine learning section.

**What the agent must do**
- Build the full candidate universe, remove duplicates and near duplicates, and cluster by topic and by search intent so that one cluster maps to one page or one page group.
- Score every keyword in code: search volume, trend, intent and business relevance, difficulty, authority gap to the current top results, the brand's current position, win probability within the period, and expected clicks and conversions if won.
- Select the ideal combination that can achieve the objective in the specified period. The mix must include each of the types in the table below, with the share of each type justified against the objective and the period: short periods lean on striking-distance, long tail and location keywords; long periods can carry category-level keywords.
- Map every selected keyword to an existing page to be improved or a new page to be created, so that no two pages target the same keyword.
- State what is deliberately left out and why.

**Output**
- Target keyword portfolio: cluster – keyword – type – volume – difficulty – current position – win probability – target position – target month – target page – expected clicks and conversions.
| Keyword type | What it is | Role in the portfolio |
|---|---|---|
| Large / category-level | Head terms with very high search volume | Long-term authority and scale; slow to win |
| Secondary | Mid-volume terms supporting each category term | Steady traffic; build topical depth |
| Long tail | Specific, lower-volume, high-intent queries | Fast wins and high conversion |
| AI-based | Conversational and question-style prompts that people ask AI engines and that trigger AI overviews | Citations and mentions in AI answers |
| Location-based | Category plus city, area or "near me" | Local pack and location pages |
| Citation keywords | Terms on which the brand should be named and listed by third parties (directories, comparison and "best of" pages) | Trust, local consistency and AI mentions |
| Meta-level | Terms to carry in titles, descriptions, headings, URLs and alt text for each target page | CTR and relevance on the page |
| Programmatic | Repeating patterns (product x location, product x use, comparison x brand) that can be served by templated pages at scale | Scale, provided every page has unique useful content |
| Brand and defensive | Brand, brand plus product, brand plus review or price | Protect existing traffic |
| Striking distance | Keywords already in positions 4 to 20 | Quickest gains within the period |

### Agent 7 – Keyword analyser

From all the past data run through the previous agents, this agent clusters all the keywords the brand owns so far and classifies each one by how its ranking is behaving. Classification is done in code from position history; the reasons and the strategy are written by the LLM from the evidence.

**Data and tools**
- Search Console position history by query and page; Ahrefs and DataForSEO rank history and SERP snapshots; AI citation data from Agent 9; on-page, technical and backlink findings from Agents 8, 12 and 13; update dates from Agent 5.

**What the agent must do**
- Classify every owned keyword into the four statuses in the table below. The thresholds (number of positions, comparison window) are configurable and shown on the dashboard.
- Add sub-tags where useful: new keyword, striking distance, volatile, cannibalised, lost to a SERP feature or AI overview.
- For every position change, give the reason from evidence, checking each of these in order: a competitor page improved or a new competitor entered; the brand's page content became outdated or thinner than the results above it; intent of the SERP shifted; an algorithm update on that date; technical cause (indexing, canonical, speed, redirect, rendering); internal links or backlinks lost; another page of the brand cannibalising; a SERP feature or AI overview taking the clicks; seasonality.
- For every keyword or cluster, state what should be done to better it and the strategy to do so, with priority, effort and expected gain.

**Output**
- Keyword status board by cluster with counts and traffic at stake per status.
- Table: cluster – keyword – status – position then and now – ranking URL – reason for change – action – strategy – priority.
| Status | Definition |
|---|---|
| Keyword Winning | The keyword is at the top position of the Google SERP, or within the top 3 positions, or is showing a position change towards the top (a sustained improvement across the comparison window). |
| Keyword Lost | The keyword has dropped in position against the comparison window, or has fallen out of the top 10, top 20 or the index. |
| Keyword Retention | The keyword is holding its position within a small tolerance across the comparison window. |
| Keyword AI | The keyword or its prompt has earned an AI overview citation, an AI answer citation or AI-generated content that names the brand. A keyword can be AI together with one of the three statuses above. |

### Agent 8 – Backlink and authority

This agent analyses all the backlinks built for the brand, the status of the competitors, and the learnings from the category, and then suggests the list of backlinks that can be built for the brand and what needs to be done to gain high domain authority.

**Data and tools**
- Ahrefs: backlinks, referring domains, Domain Rating, URL Rating, anchors, new and lost links, broken backlinks, link intersect.
- DataForSEO backlinks: second source for cross-checking, spam score, referring networks.
- Scrapy and Selenium: checking that target sites are live, relevant and accept contributions.

**What the agent must do**
- Brand profile: number and quality of referring domains, authority trend, new versus lost links by month, anchor text mix, followed versus nofollow, link types, links to home versus deep pages, toxic or spam links, broken and lost links that can be reclaimed.
- Competitor profiles on the same measures, and the authority gap to each.
- Category learning: what kinds of sites link in this category (media, associations, directories, bloggers, suppliers, universities, review sites) and which content earns links.
- Link intersect: domains that link to two or more competitors and not to the brand.
- Unlinked brand mentions, broken-link opportunities, digital PR angles, partner and supplier links, data-led content that can earn links.
- A target list of specific domains, each with relevance, authority, the reason it would link, the method and the priority.
- A plan for authority: monthly link velocity needed to close the gap within the period, which pages should receive links, and internal linking to pass authority to target pages.
- Follow the link policies recorded by Agent 5. Paid links, link exchanges and private networks are flagged as risks and never recommended.

**Output**
- Backlink assessment for brand and competitors, target link list (.xlsx), authority roadmap by month.

### Agent 9 – AI visibility

This agent lists all AI overviews, AI visibility, AI citations and mentions of the brand across AI engines such as ChatGPT, Claude, Perplexity, Gemini, Microsoft Copilot, Google AI Overviews and AI Mode, and any other available platform, and builds a strong strategy to grow this in a large and scalable manner.

**Data and tools**
- DataForSEO AI optimisation data (LLM mentions, LLM responses, AI keyword volumes) and Ahrefs Brand Radar (mentions, citations, AI share of voice, cited pages and domains).
- DataForSEO SERP data for AI overview presence on each target keyword.
- GA4 referral sessions from AI engines; server logs for AI crawler visits where connected.
- Apify or Selenium probes of the engines with a fixed prompt set, where the tools above do not cover an engine.

**What the agent must do**
- Build the prompt set: the questions real buyers ask in this category, drawn from the AI-based keywords of Agent 6, grouped by cluster and by stage of the buying journey.
- For each engine and prompt: is the brand mentioned, is it cited with a link, which page is cited, what is said about the brand, is it accurate, which competitors are mentioned, and which third-party sources the engine relies on.
- Compute AI share of voice per engine and per cluster against competitors, and track it over time.
- List the AI overviews that appear on the brand's keywords, whether the brand is a cited source, and the click impact where a keyword has an overview.
- Find the sources AI engines trust in this category (publications, forums, review sites, reference sites, video) and where the brand is absent from them.
- Check readiness: AI crawlers allowed in robots.txt, content readable without JavaScript, clear answer-first passages, entity consistency across the web, schema, freshness, author and source signals.
- Build the scalable strategy: answer-led content for the prompt set, question hubs, original data and expert quotes that get cited, presence on the trusted third-party sources, entity and knowledge panel building, and a monthly measurement loop. AI answers vary between runs, so every measurement is repeated and reported as a rate, not a single result.

**Output**
- AI visibility report: engine – prompt – mention – citation – cited page – sentiment – competitors named.
- AI strategy and work plan with scale targets by month.

### Agent 10 – Location SEO

This agent scores how the brand does on location SEO against the competitors and the category, and how to build it further.

**Data and tools**
- DataForSEO local and maps SERPs and business listings; Apify maps and review crawlers; Google Business Profile data where connected; Search Console queries with location terms; GA4 city data.

**What the agent must do**
- Build a location grid: every priority city or area against every priority service, and record who appears in the local pack, the map results and the organic results.
- Score the brand and each competitor per location: local pack presence, average map rank, Business Profile completeness (categories, services, products, photos, posts, questions), review count, rating, review recency and reply rate, consistency of name, address and phone across directories, location page quality, local schema, local backlinks.
- Identify locations where the brand has stores, dealers or service areas but no visibility, and locations with demand but no page.
- Plan: Business Profile fixes per location, review generation and response, citation building and clean-up, location and store-locator pages with unique content, local schema, local link and PR opportunities, and programmatic location pages where the location count is large.

**Output**
- Location scorecard (brand versus competitors versus category average) and a location-wise build plan.

### Agent 11 – SEO to Sales

This agent studies how the traffic generated through SEO reacted to conversions and sales. It must build a deep understanding of the audience flow and give strong logical reasoning, ending in a robust SEO to Conversion table.

**Data and tools**
- GA4 organic sessions, key events, e-commerce and revenue; GA4 BigQuery paths where connected; Search Console queries joined to landing pages; the uploaded lead or sales sheet and CRM; the organic lead classifier.

**What the agent must do**
- Join query cluster to landing page to on-site path to key event to lead or sale, so that each cluster can be followed from search to outcome.
- Report conversion rate, leads, sales and revenue per cluster, per landing page, per intent type, per device and per location.
- Separate traffic that converts from traffic that only reads: high traffic and low conversion, low traffic and high conversion, and assisted conversions where organic was the first touch but another channel closed.
- Explain the reasons from the flow: what the visitor searched, what they landed on, where they went, where they dropped, and what was missing (wrong intent match, no clear next step, slow page, weak proof, form friction).
- Recommend conversion improvements on organic landing pages and which clusters deserve more SEO effort because they sell.
- Where the lead sheet is uploaded, score lead quality by cluster with the classifier, so that SEO effort follows qualified leads and not just lead counts.
- State attribution limits plainly: Search Console and GA4 cannot be joined at the individual visitor level, so the join is at landing page and date level.

**Output**
- SEO to Conversion table: cluster – keyword group – landing page – clicks – sessions – engaged sessions – key events – conversion rate – leads – qualified leads – sales – revenue – value per session – reasoning – action.

### Agent 12 – On-page content, metadata, alt text and all other content

This agent analyses the on-page content of the website and builds a robust strategy and work plan for on-page content to win the objective. The same is done for metadata, alt text and every other form of content.

**Data and tools**
- Scrapy and Selenium crawl of every indexable page of the brand site (rendered, so that JavaScript content is seen) and of the competitor pages that rank for the target keywords.
- DataForSEO on-page and content parsing; Search Console and GA4 performance per page; the keyword-to-page map from Agent 6; directives from Agent 5.

**What the agent must do**
- Content inventory: every page with its type, target cluster, word count, headings, freshness, traffic, engagement and conversions.
- Quality assessment per page against the pages that outrank it: intent match, depth, completeness of sub-topics, originality, expertise and proof, readability, media, internal links, calls to action.
- Find thin, duplicate, outdated, decayed and cannibalising pages, and decide for each: keep, improve, merge, redirect or remove.
- Content gaps: clusters and keywords in the portfolio with no suitable page.
- Metadata: title tags, meta descriptions, H1 and heading structure, URLs, canonical tags, Open Graph tags – missing, duplicate, too long, too short, not matching the target keyword, low CTR against position.
- Alt text and images: missing or generic alt text, file names, image size and format, captions.
- Other content: FAQs, product and category descriptions, PDFs, video titles, descriptions and transcripts, anchor text of internal links.
- Content briefs for each new or improved page: target keyword and cluster, intent, structure, questions to answer, proof to include, internal links, schema, metadata and alt text.
- A content calendar sized to the capacity given in the brief and ordered by impact on the objective.

**Output**
- On-page audit, page-wise action sheet, content briefs, rewritten metadata and alt text ready to apply, content work plan by month.

### Agent 13 – Technical SEO, schema, JavaScript, code, templates and platform

Technical plays a key role in effective SEO. This agent uses Python modules such as Scrapy and Selenium, and any other module required, to check the technical health of the website live against the directives prescribed by the respective algorithms. It draws out where the brand wins and where it lacks, the changes required, and the solution in the form of technical knowledge on how to make the change.

**Data and tools**
- Scrapy full-site crawl; Selenium rendered crawl; Lighthouse and PageSpeed data through DataForSEO or the PageSpeed API; Chrome UX Report field data; Search Console coverage and Core Web Vitals; server logs where connected; schema validation in code; CMS connector where connected; Agent 5 directives.

**What the agent must do**
- Crawling and indexing. robots.txt, XML sitemaps, status codes, redirect chains and loops, broken links, canonical tags, noindex, orphan pages, crawl depth, pagination, faceted navigation and URL parameters, duplicate URLs, index coverage, crawl budget from logs.
- Performance and page experience. Core Web Vitals (LCP, INP, CLS) from field and lab data per template, server response time, image and font weight, render-blocking resources, caching and CDN, mobile usability, HTTPS and mixed content, security headers.
- JavaScript. Compare the raw HTML with the rendered DOM for every template: content, links, metadata or schema that exist only after JavaScript runs; blocked resources; client-side rendering risks; lazy-loaded content that crawlers miss; hydration errors; unused and heavy scripts; third-party tags.
- Schema. Extract every schema type built on the site, validate it against schema.org and the engines' rich-result requirements, then compare with the schemas that should exist for the brand's page types (for example Organization, WebSite, BreadcrumbList, Product, Offer, Review, FAQPage, Article, LocalBusiness, Service, VideoObject, Event). For each missing or faulty schema, give the ready JSON-LD to be built in.
- Code and templates. HTML validity and semantics, heading hierarchy in templates, duplicate template elements, internal link modules, breadcrumb logic, hreflang, head tag hygiene, accessibility issues that also affect search.
- Platform. Assess the CMS or platform, theme, plugins or apps and hosting: what the platform limits, known SEO issues of the platform, and suggested betterment, including when a plugin, configuration change or template change is the right fix.
- Where we win, where we lack. Every check is marked pass, warning or fail against the algorithm directive, compared with competitors on the same checks.
- Solutions. For every failure: what is wrong, where (URL and template), why it matters, exactly how to change it (code, configuration or step), effort, risk and expected effect.

**Output**
- Technical health score by area, issue register (.xlsx) with solutions, schema build pack, template-wise fix list for developers.

### Agents added to complete the SEO campaign

These agents cover aspects of SEO that are not in the thirteen-step brief and without which the campaign would have gaps.

### Agent 14 – Site architecture and internal linking

How the site is structured decides which pages search engines treat as important and how visitors move. This agent turns the keyword-to-page map into a structure.

**Data and tools**
- Crawl graph from Agent 13, audience flows from Agent 2, keyword map from Agent 6.

**What the agent must do**
- Map the present hierarchy, click depth of every target page and internal authority flow (internal PageRank computed in code).
- Find keyword cannibalisation: several pages competing for one keyword, with the decision to merge, differentiate or redirect.
- Design topic hubs: pillar page, supporting pages and the links between them for every priority cluster.
- Give a specific internal link list: from page, to page, anchor text.
- Review navigation, breadcrumbs, footer links and URL structure. Any URL change comes with a redirect map.

**Output**
- Target site structure, cannibalisation resolution list, internal link sheet, redirect map.

### Agent 15 – SERP features and search intent

A position 1 ranking is worth less when the page is pushed down by features. This agent reads what each target SERP actually looks like.

**Data and tools**
- DataForSEO SERP data for every target keyword, by device and location.

**What the agent must do**
- Record the features present per keyword: AI overview, featured snippet, people also ask, local pack, shopping, images, video, news, knowledge panel, sitelinks, reviews.
- Classify the intent and the page type the engine rewards (guide, product, category, tool, video, local).
- Estimate real click opportunity after features, and mark which features the brand can win and how (format, schema, media).

**Output**
- Feature opportunity map and adjustments to the keyword portfolio and content briefs.

### Agent 16 – E-E-A-T, entity and brand reputation

Search and AI engines both rely on whether a brand is a known and trusted entity. This agent measures and builds that.

**Data and tools**
- Brand site crawl, knowledge panel and brand SERP, review platforms through Apify, third-party mentions, Agent 5 quality guidelines.

**What the agent must do**
- Audit trust signals on the site: about, contact, authors and credentials, editorial and review policies, sourcing, certifications, case studies, customer proof.
- Audit the brand SERP: what appears for the brand name, knowledge panel accuracy, sitelinks, reviews, negative results.
- Check entity consistency: name, description, logo, social profiles and sameAs links across the site, Wikidata, directories and profiles.
- Compare review volume, rating and sentiment with competitors.
- Plan the fixes and the build-up, including author pages, expert content and reputation actions.

**Output**
- Trust and entity scorecard versus competitors, action list.

### Agent 17 – Image, video, Discover and news

Organic traffic also comes from surfaces other than the ten blue links.

**Data and tools**
- Search Console search-type data (web, image, video, news, Discover), DataForSEO YouTube SERP data, competitor media audit.

**What the agent must do**
- Measure present traffic from image, video, Discover and news, and what competitors earn there.
- Image SEO: formats, size, alt text, image sitemaps, original imagery.
- Video SEO: which target keywords show video results, YouTube titles, descriptions, chapters and transcripts, video schema, embedding on target pages.
- Discover and news eligibility where the brand publishes regularly.

**Output**
- Surface-wise opportunity and work plan.

### Agent 18 – International and multilingual SEO (only when in scope)

Runs only when the geography covers more than one country or language.

**Data and tools**
- Crawl from Agent 13, Search Console by country, market keyword data.

**What the agent must do**
- Decide the structure per market: country domains, sub-domains or folders.
- Audit and specify hreflang, language and region targeting, and duplicate content across markets.
- Localise the keyword portfolio by market rather than translating it, and apply the engine weights from Agent 5 (for example Yandex or Baidu markets).

**Output**
- Market structure, hreflang map, market-wise keyword and content plan.

### Agent 19 – Forecast and impact

This agent uses the machine learning models to show what the campaign is expected to deliver and which actions matter most.

**Data and tools**
- Forecast and win-probability models, objective tree, keyword portfolio, all action lists.

**What the agent must do**
- Forecast clicks, sessions, leads and revenue by month for a baseline case (no campaign) and the campaign case, each with a low, expected and high range.
- Attach an expected impact and an effort estimate to every action from every agent, and rank them by impact per unit of effort.
- Compare the forecast with the objective and show the gap, if any, and what would close it.
- Record the assumptions so that the forecast can be checked against actuals each month and the model retrained.

**Output**
- Forecast chart and table, prioritised action list, assumption log.

### Agent 20 – SEO campaign architect

This agent is the expert SEO campaign architect. It analyses all the data from all the previous agents and builds the most effective, most efficient, most accurate and highly analytical SEO campaign structure to deliver the objective within the specified time frame.

**Data and tools**
- Every previous agent's output; capacity and platform details from the brief.

**What the agent must do**
- Organise the campaign into workstreams: technical, on-page and content, architecture and internal links, backlinks and authority, AI visibility, location, conversion, and tracking.
- Sequence the work by month across the period: fixes that unblock everything first, quick wins next, long-lead items started early.
- For every line item give: the cluster and keywords it serves, the page or template, the task, owner type (developer, writer, SEO, PR), effort, dependency, start and end month, the stage of the search journey it targets (awareness, consideration, decision, local action, retention), and the target KPI and target value.
- Size the plan to the capacity given in the brief. If the objective needs more capacity than is available, show both the plan that fits and the plan that meets the objective.
- Set the measurement plan: which metric proves each workstream is working and when it should start to show.
- List risks and guardrails: algorithm updates, site migration, loss of existing rankings during changes.

**Output**
- Comprehensive SEO campaign plan and month-wise work plan exportable as an .xlsx file, as part of the downloadable reports on the dashboard.

### Agent 21 – Live tracking and alerts

This agent runs for the whole campaign period and feeds the separate live dashboard. A pipeline on an apt OpenRouter LLM and Python coding pulls, analyses and reports the data on a schedule suited to how fresh each source is.

**Data and tools**
- Search Console and GA4 through windsor.ai, DataForSEO and Ahrefs rank tracking and backlink data, AI visibility data, scheduled Scrapy and Selenium checks.

**What the agent must do**
- Refresh schedule: GA4 organic sessions and conversions every hour, with the dashboard updated every 2 hours; Search Console daily (its data arrives with a delay of about two to three days, which the dashboard states); tracked keyword positions daily; share of voice weekly; backlinks weekly; AI visibility weekly; technical health crawl weekly, plus a daily check of critical pages; algorithm change log daily.
- Show the organic funnel: impressions – clicks – sessions – engaged sessions – key events – leads – sales, with the size of each stage and movement against baseline, forecast and target.
- Show the keyword status board (Winning, Lost, Retention, AI) and what moved since the last refresh.
- Alerts: ranking drops on priority keywords, traffic anomalies, pages dropping out of the index, robots.txt or noindex changes, site downtime, Core Web Vitals regressions, lost high-value backlinks, a competitor overtaking on a priority cluster, a new algorithm update, loss of an AI citation.
- For every alert, the likely reason and the recommended action.
- Track work plan progress and connect each completed action to the movement that followed it.

**Output**
- Live dashboard, alert feed, weekly and monthly reports.

### Agent 22 – Evidence and accuracy auditor

Before any report is shown, an independent agent checks it. This is what keeps the output accurate.

**Data and tools**
- Every agent's output and the underlying data rows.

**What the agent must do**
- Check that every number in every report matches the computed table it came from.
- Check that every claim carries evidence and that the evidence says what the claim says.
- Check consistency between agents: the same keyword must not have two target pages, the same metric must not have two values.
- Remove or flag anything that fails, and show the user what was flagged.

**Output**
- Audit result per report: passed, corrected or flagged.

## 6. Dashboards and reports

### Campaign builder dashboard
- Agent network view with the status, run time and cost of each agent, a live work log, and re-run per agent.
- One report page per agent with its tables, pandas-built charts and written analysis.
- Downloads: full SEO campaign strategy (.docx and .pdf), presentation (.pptx), and work plan, keyword portfolio, issue register, backlink target list and SEO to Conversion table (.xlsx).

### Separate live dashboard
- Objective tracker: actual versus forecast versus target for each KPI.
- Organic funnel with real audience sizes at each stage.
- Share of voice against competitors, overall and by cluster.
- Keyword status board: Winning, Lost, Retention, AI.
- AI visibility by engine.
- Location scorecard.
- Technical health score and open issues.
- Backlink and authority growth.
- SEO to Sales: conversions, leads, qualified leads and revenue by cluster and landing page.
- Algorithm change log and alerts.
- Work plan progress.
- Machine learning panel: model accuracy as measured, forecast versus actual.

## 7. Data rules the build must respect
- Search Console. 16 months of history only; data arrives two to three days late; some queries are hidden for privacy, so query-level clicks add up to less than page-level clicks. The application stores every pull so that history beyond 16 months builds up over time.
- GA4. Reports can be thresholded or sampled, and the reporting API gives aggregates, not individual sessions. Exact paths need the BigQuery export. Organic traffic is identified by the session default channel group; AI engine referrals are tracked as their own group.
- Third-party tools. Search volumes, competitor traffic and difficulty scores from DataForSEO and Ahrefs are estimates and differ between tools. Each number is labelled with its source, and where both tools cover a metric the application shows both rather than averaging silently.
- Share of voice. The click-through curve by position is measured from the brand's own Search Console data and adjusted per SERP type, not taken from a generic industry curve.
- AI engines. Answers vary by run, user and time. Every AI measurement is repeated and reported as a rate with its sample size.
- Credentials. All keys sit in the shared credential store, are never shown in the interface and never written to logs.
- Cost control. Before the build starts, the application shows the estimated tool and model cost, and a depth setting (standard or deep) controls how many keywords, competitors and pages are processed.

## 8. Points to confirm before the build
- Keyword tracking volume per brand (for example 500, 1,000 or 5,000 keywords), since this drives the monthly DataForSEO and Ahrefs cost. – make it at 1000 Keywords
- Whether the application should only recommend changes, or also push approved changes to the website through the CMS connector. – only recommend changes and give the document of changes for manual staff to implement it.
- Whether GA4 BigQuery export will be available for the brands to be onboarded; without it, audience flow is an aggregate reconstruction. – Yes this should be automatically done.
- The comparison windows and thresholds for Winning, Lost and Retention (suggested default: last 28 days against the previous 28 days, tolerance of one position). – Give an option of 30 days and 60 days as tabs of selection.
- Whether the 98% accuracy target applies to the lead classifier only, as assumed here, or to other models too. - :Lead classifier does not work for this application and you can ignore everything related to lead classifier in the application
