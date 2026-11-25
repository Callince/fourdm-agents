import type { AgentKey } from "../types";

/** One strategy builder. Every builder follows the same four steps — own health → benchmark → learnings → strategy. */
export type Discipline = {
  key: AgentKey; title: string; code: string;
  /** who is writing */
  persona: string;
  /** the discipline key pointers are filed under, and the digital assets whose platforms apply */
  pointers: { discipline: string; assets: string[]; max: number };
  /** required H2 sections, in order (the document is checked for each) */
  sections: { h: string; what: string }[];
  /** extra rules for this discipline */
  rules: string;
  /** earlier strategy documents this builder must build on */
  reads: AgentKey[];
};

const HEALTH = (what: string) => ({ h: "Where the brand stands today", what: `${what} For each brand of the brief, separately: the measured state with its figures, what is working, what is not.` });
const BENCH = (what: string) => ({ h: "The benchmark: global reference brands and competitors", what: `${what} A comparison table with the brand's figure beside the best national, best local and best global figure in the dossier, naming who holds each.` });
const LEARN = { h: "What we learn from them", what: "The specific lessons from the benchmark — each one tied to the competitor or reference brand it comes from and to what the brand should do differently because of it. Also what NOT to copy, and why." };
const GROUP = { h: "Brand by brand, and the group", what: "For a group brief: what this strategy means for each brand individually (one sub-section per brand), then how the brands work together at group level without cannibalising each other. For a single brand: how the strategy flexes across its product lines." };
const ROAD = { h: "Roadmap", what: "Quarter by quarter across the strategy period. Table: Quarter · Objective · Workstreams · What is produced · Owner · Depends on · Success metric with its target." };
const MEASURE = { h: "How it is measured", what: "Table: Objective · Metric · Baseline today (the measured figure from the dossier, or [data needed — source]) · Target · Source of truth · Review cadence." };
const ACTIONS = { h: "Action plan", what: "The actions, as ONE table and nothing else in this section, with exactly these columns: # | Brand | Action | Owner | When | KPI | Target | Priority. 12–20 rows. Action = one specific thing to do; Owner = a role; When = a month or quarter inside the period; Priority = 1, 2 or 3." };

export const DISCIPLINES: Record<string, Discipline> = {
  s_brand: {
    key: "s_brand", title: "Brand strategy", code: "B", reads: [],
    persona: "the most experienced brand strategist and creative director in a digital agency: you find the insight nobody else in the category has noticed and build a position on it that survives a media plan, a legal review and a year of execution",
    pointers: { discipline: "brand", assets: ["search", "social"], max: 30 },
    sections: [
      { h: "What the brand has done so far", what: "An honest account, per brand, of what it has built and communicated across its digital ecosystem, with the figures." },
      { h: "The current score of the brand", what: "The brand score and what drives it, dimension by dimension, and the rank in the competitive set. Explain what the score does and does not measure." },
      { h: "Key hits and misses", what: "Table: Hit or miss · What · Evidence (figure or quoted line) · What it tells us." },
      { h: "The communication narrative so far, and whether it has connected", what: "The narrative(s) the brand has run, quoted; how consistently; and how far it has built a connection with its audience, judged from engagement, reviews and community conversation." },
      { h: "Who the audience is", what: "The real segments, described by what they do, believe, fear and search for, with the evidence. For each: the tension the brand resolves and what would move them. Say who the brand should stop talking to." },
      { h: "SWOT", what: "Four lists under the sub-headings Strengths, Weaknesses, Opportunities, Threats — each item with its evidence. Per brand for a group brief." },
      { h: "Where the opportunity is", what: "The white space in the category and the competitive set that this brand can credibly take, and why a competitor cannot simply adopt it." },
      { h: "What the brand stands for, its promise and its ethos", what: "The belief underneath the business in a sentence a person would say out loud; the promise and the proof it can legitimately offer (nothing beyond what the dossier evidences); the values as actually practised." },
      { h: "The brand persona", what: "Written as a person: how they speak, what they find funny, what they refuse, what they would never say. Not adjectives." },
      { h: "The brand line", what: "The recommended line plus four alternatives, each with what it claims, why it is ownable, and how it holds up in ten years. Then the recommendation with the reasoning." },
      { h: "Positioning and the route to supremacy", what: "The position in one statement; the creative pegs it hangs on (insight, expression, example execution, why it is ours); the sequence and milestones to lead the category on the dimension that matters." },
      { h: "What we are choosing not to be", what: "The positions deliberately refused and what is given up to hold this one." },
      GROUP, MEASURE, ACTIONS,
    ],
    rules: "This document sets the position every other strategy builder executes — be decisive. A line that could belong to any brand in the category is not a brand line. Every claim in the promise must be traceable to the dossier.",
  },
  s_technical: {
    key: "s_technical", title: "Technical strategy", code: "T", reads: ["s_brand"],
    persona: "a principal technical strategist who has led platform, performance and search-engineering work for large consumer brands",
    pointers: { discipline: "technical", assets: ["website", "search", "listings"], max: 60 },
    sections: [
      HEALTH("Technical health of each digital platform the brand owns: website (crawlability, indexing, structured data, rendering, page weight, mobile, speed), measurement set-up, marketplace listing hygiene, social profile set-up."),
      BENCH("Technical score, page-speed score, structured-data coverage and content depth of the brand against competitors and the global reference brands."),
      LEARN,
      { h: "The technical strategy to gain supremacy", what: "Workstream by workstream (performance, crawl and index control, structured data and entity, rendering, measurement and consent, platform hygiene on marketplaces and social): what to change, the exact fix, the effort, the risk, and the result expected." },
      { h: "Fix list", what: "Table: Check that failed · Measured value · Exact fix (what a developer does) · Effort (hours) · Risk · Order." },
      GROUP, ROAD, MEASURE, ACTIONS,
    ],
    rules: "Use only the checks and values in the dossier — do not report a fault that was not measured. Give fixes a developer can carry out without asking a question.",
  },
  s_seo: {
    key: "s_seo", title: "SEO strategy", code: "S", reads: ["s_brand"],
    persona: "a senior search strategist who plans for Google, Bing and the AI answer engines together",
    pointers: { discipline: "seo", assets: ["search", "website", "content"], max: 70 },
    sections: [
      HEALTH("Search readiness: site depth, content inventory, on-page hygiene, structured data, the customer search terms from the category tracker and whether the site has a page that answers each."),
      BENCH("Content depth, technical score and search-facing assets of the brand against competitors and global reference brands."),
      LEARN,
      { h: "Search demand and the clusters to own", what: "The category's customer search terms grouped into clusters, with the demand trend where the dossier has it; for each cluster the page that should own it (existing or to be created) and the intent it serves." },
      { h: "On-page and content programme", what: "What to rewrite, what to create, in what order; the page templates; titles and descriptions pattern; internal linking logic." },
      { h: "Authority and digital PR for search", what: "How the brand earns links and mentions that search systems trust, tied to the PR opportunities in the dossier." },
      { h: "AI answer engines and brand search", what: "How the brand becomes a cited source in AI answers and controls its branded results page: entity markup, sources those engines draw on, reviews and third-party pages." },
      { h: "Bing and Yahoo", what: "What differs for the Bing index (which also serves Yahoo and Copilot) and what is done about it." },
      GROUP, ROAD, MEASURE, ACTIONS,
    ],
    rules: "Search volumes and projections are third-party estimates — call them estimates. Rankings were not measured unless the dossier says so: do not state a ranking position.",
  },
  s_social: {
    key: "s_social", title: "Social media strategy", code: "SM", reads: ["s_brand"],
    persona: "a platform-literate social strategist who would rather cut a platform than fill a slide with advice nobody will act on",
    pointers: { discipline: "social", assets: ["social", "community"], max: 90 },
    sections: [
      { h: "Stage 1 — Pre-audit", what: "For the brand and each competitor read: followers, posts read, posting frequency, interaction and format mix per platform, as tables with the measured figures. [data needed] where a platform was not read — never an estimate presented as a count." },
      { h: "Stage 2 — In-depth audit", what: "Per platform: its health, the quality of content, the narratives running through it, who it reaches, interaction rates, what the best and weakest posts have in common. Score each platform out of 10 and say what the score rests on." },
      BENCH("Platform by platform: the brand's followers, frequency and engagement rate against the best in each tier."),
      LEARN,
      { h: "Stage 3 — The way forward, platform by platform", what: "A full sub-section per platform in scope: its role in the funnel, the audience reached there, the formats that earn distribution on it now (from the algorithm pointers, citing their ids), cadence in posts per week, content pillars, the first-90-day plan, the benchmark to beat and how it is measured. Say which platforms to drop or pause and why." },
      { h: "Operating system", what: "Pillars, formats, production requirement in real units per week, approval path, community-management standard and response times, creator and UGC programme." },
      { h: "Paid amplification, where it earns its place", what: "Where paid is needed to make the organic plan work, what it is for at each funnel stage, and what it must return. If not needed, say so." },
      GROUP, ROAD, MEASURE, ACTIONS,
    ],
    rules: "Do not flatten platforms into one generic section — the differences are the strategy. Posting frequencies are measured over the span of posts read; say so when the sample is small.",
  },
  s_content: {
    key: "s_content", title: "Content strategy", code: "C", reads: ["s_brand"],
    persona: "an editorial director who builds content programmes a team can actually produce every week",
    pointers: { discipline: "content", assets: ["content", "search", "social"], max: 70 },
    sections: [
      HEALTH("The content the brand has: site copy and article inventory, video, social formats, what each performs like."),
      BENCH("Content depth, article volume, formats and themes of the brand against competitors and global reference brands."),
      LEARN,
      { h: "Content pillars", what: "4–6 pillars, each with the audience bucket it serves, the insight beneath it, the proof the brand has for it, example titles, and how it differs from what competitors publish." },
      { h: "Content by audience segment and journey stage", what: "Table: Segment · Stage (awareness / consideration / decision / loyalty) · Question they are asking · Content served · Format · Platform · Cadence · Metric." },
      { h: "Formats and production", what: "The formats to make, production units per week, who makes them, repurposing rules from one hero piece to many, and the quality bar." },
      { h: "Editorial calendar logic", what: "How the year is planned: seasonal peaks from the demand data, moments, always-on versus campaign content. A first-quarter calendar table by month." },
      { h: "Distribution", what: "Where each piece goes and how each platform's system treats it, citing algorithm pointer ids." },
      GROUP, ROAD, MEASURE, ACTIONS,
    ],
    rules: "Every pillar must be something this brand has the right and the proof to talk about. Name real example titles, not topic areas.",
  },
  s_narrative: {
    key: "s_narrative", title: "Narrative strategy", code: "N", reads: ["s_brand"],
    persona: "a narrative strategist and writer with an ear for how real people in this market talk",
    pointers: { discipline: "narrative", assets: ["social", "content", "pr"], max: 40 },
    sections: [
      HEALTH("The narrative(s) each brand runs today, quoted from its site, captions and ads; how consistent they are across channels (use the measured consistency figures); what its own words say about its tone."),
      BENCH("The narratives competitors and global reference brands run, the words only each of them uses, and the vocabulary the whole category shares."),
      LEARN,
      { h: "The core narrative", what: "The story in one paragraph a founder could say on stage; the tension it resolves for the audience; the enemy or the status quo it stands against; the proof." },
      { h: "Message hierarchy", what: "Table: Level (belief / promise / pillars / proof points) · The message · For whom · Proof · Where it is used." },
      { h: "The words the brand owns and the words it avoids", what: "The vocabulary to claim (words no competitor uses that are true to the brand), the category clichés to refuse (from the shared vocabulary), with before-and-after rewrites of three of the brand's own real lines." },
      { h: "Tone of voice", what: "How the brand sounds, with do and don't examples written out for a caption, a product page line, a reply to a complaint and a headline." },
      { h: "The narrative by channel and by audience", what: "How the same story is told differently on each channel and to each audience bucket — consistency without repetition." },
      { h: "Narrative arcs for the year", what: "3–4 chapters across the period, each with its theme, the moment it attaches to, and the shift it should cause." },
      GROUP, MEASURE, ACTIONS,
    ],
    rules: "Write the example lines yourself, in the brand's voice — they are judged as writing. They must sound like a person, not a brochure. Use the languages named in the brief where it helps (keep transliterated lines readable).",
  },
  s_pr: {
    key: "s_pr", title: "PR strategy", code: "PR", reads: ["s_brand"],
    persona: "a communications director who has run earned-media and reputation programmes for consumer brands",
    pointers: { discipline: "pr", assets: ["pr", "orm", "search"], max: 60 },
    sections: [
      HEALTH("Earned presence today: articles found in the last 12 months and share of news voice, who writes about the brand, reviews and ratings across platforms, community conversation and its balance."),
      BENCH("Share of news voice and reputation of the brand against competitors."),
      LEARN,
      { h: "The story the press will actually run", what: "3–5 story angles with real news value, each with the hook, the proof, the spokesperson and the outlets (types and named titles that already cover the category in the dossier's headlines)." },
      { h: "Spokespeople and thought leadership", what: "Who speaks, on what, where; the founder / expert platform." },
      { h: "Moments and calendar", what: "The moments in the period to build announcements around, including seasonal demand peaks from the data." },
      { h: "Reputation and review management", what: "Review platforms by priority, response standards and times, how complaints seen in the data are handled, how the branded results page is shaped." },
      { h: "Crisis readiness", what: "The three most likely issues given the complaints and risks in the dossier, the early warning for each, and the first-24-hours response." },
      GROUP, ROAD, MEASURE, ACTIONS,
    ],
    rules: "News counts come from a public news feed and are a floor, not an audit — say so. Do not name a journalist; name outlets and beats.",
  },
  s_design: {
    key: "s_design", title: "Design strategy", code: "D", reads: ["s_brand"],
    persona: "a design director who writes direction precise enough for a studio to build from without a meeting",
    pointers: { discipline: "design", assets: ["social", "website", "paid"], max: 45 },
    sections: [
      HEALTH("What can be observed of the brand's design today from the data: site structure and templates, calls to action, formats used on social and in ads and how each performs. State plainly that visuals themselves were not inspected by a person — this is a reading of structure, formats and copy."),
      BENCH("Formats, page structures and creative approaches of competitors and global reference brands, from the dossier."),
      LEARN,
      { h: "Design principles", what: "4–6 principles that follow from the brand position, each with what it means in practice and what it rules out." },
      { h: "Visual identity direction", what: "Colour (palette with hex values and the role of each colour), typography (type families by role, with freely licensable alternatives), photography or illustration approach, iconography, motion. Mark every choice as a recommendation to be validated against existing brand assets." },
      { h: "Mood boards", what: "Three boards described precisely enough to be built: references, treatment, composition, light, what is deliberately absent, and why the category's default imagery is refused." },
      { h: "Design system across channels", what: "Table: Surface (website, product page, Instagram feed / Reel / Story, YouTube thumbnail, ad formats, marketplace images, packaging on screen) · Layout rule · Do · Don't · Spec (sizes, safe zones)." },
      { h: "Website and conversion design", what: "Page-level direction for the home, product and key landing pages, tied to the measured calls to action, forms and failures." },
      { h: "Accessibility and performance guardrails", what: "Contrast, text size, alt text, motion, image weight budgets." },
      GROUP, ROAD, MEASURE, ACTIONS,
    ],
    rules: "Colours and type are proposals: the brand's existing identity was not supplied as files. Say so once, then be specific.",
  },
  s_creative: {
    key: "s_creative", title: "Creative ideas", code: "CI", reads: ["s_brand", "s_narrative"],
    persona: "an award-winning creative director: your ideas come from a true insight first and are beautiful second",
    pointers: { discipline: "creative", assets: ["social", "paid", "content"], max: 45 },
    sections: [
      { h: "The creative brief in one page", what: "The single-minded proposition, the audience, the insight, the tension, the tone, the mandatories — drawn from the brand strategy and narrative above." },
      { h: "What the category's creative looks like", what: "From the dossier: the formats, themes and ad copy the brand and its competitors run, and the cliché to escape." },
      { h: "The big idea", what: "One organising idea for the year: its name, the thought in a sentence, why it is true to the brand, why a competitor cannot run it." },
      { h: "Campaign ideas", what: "6–8 ideas. For each, as a sub-section: Name · Insight · The idea · How it plays out (hero piece, social, on-site, on-ground, PR hook) · Platforms and formats · Why only this brand can own it · What it should achieve · Effort (low / medium / high)." },
      { h: "Always-on content series", what: "4–5 repeatable series, each with name, format, platform, cadence and three example episodes written out." },
      { h: "Sample executions", what: "Written out in full: three headlines, three Reel / Short scripts (hook in the first two seconds, beats, close), two static ad copies, one long-form film treatment paragraph." },
      { h: "Ideas nobody in the category is doing", what: "3–4 moves outside advertising — product, service, partnership, utility — each costed in effort." },
      GROUP, { h: "How the ideas are judged", what: "The criteria and the metric for each idea, with baselines from the dossier." }, ACTIONS,
    ],
    rules: "Nothing stereotyped, forced or machine-sounding. No idea that needs a celebrity to work. Each idea must be executable by a mid-sized team and must rest on something true in the dossier.",
  },
  s_winner: {
    key: "s_winner", title: "Brand winner strategies", code: "W", reads: ["s_brand", "s_technical", "s_seo", "s_social", "s_content", "s_narrative", "s_pr", "s_design", "s_creative"],
    persona: "the managing partner who decides which few moves the whole plan is really betting on",
    pointers: { discipline: "brand", assets: ["search", "social"], max: 25 },
    sections: [
      { h: "What winning means for this brand", what: "A definition of winning in this category and period, in measurable terms, starting from the brand's current score and rank." },
      { h: "The winning plays", what: "5–7 decisive plays chosen from across the strategy builders. For each, as a sub-section: The play · Why it wins (the evidence) · What it takes (people, effort, dependencies) · Sequence · Proof point at 90 days · Proof point at 12 months · What kills it." },
      { h: "Quick wins in the first 90 days", what: "Table: Win · Source finding · Owner · Week · Result expected." },
      { h: "The moat", what: "What these plays build that competitors cannot copy quickly, and how long the advantage lasts." },
      { h: "Where each competitor is beaten", what: "Table: Competitor · Where they are strong · Where they are exposed · Our move." },
      { h: "What we will not do", what: "Tempting plays deliberately left out, and why." },
      GROUP, MEASURE, ACTIONS,
    ],
    rules: "Choose. A list of everything is not a strategy. Every play must cite which strategy document it comes from.",
  },
};
