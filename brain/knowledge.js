// The Brain — knowledge base.
//
// A research pass that runs before the brain thinks. The moment a request
// arrives, one model is given the job of working out what is actually being
// asked and going and finding out about it — searching the open web, reading
// pages, pulling live SEO and ads data — and compiling what it finds into a
// briefing the four regions then deliberate over.
//
// The point is the order of operations. Without this the regions reason from
// training data and whatever a single tool call happened to return; the answer
// is only as current as the models are. With it, deliberation starts from
// material gathered minutes ago.
//
// One honest boundary: "everything online about X" is not a thing any system
// can fetch. What this does is decompose the request into several distinct
// research angles, run them concurrently, and compile the results — which is
// what a good researcher does with an afternoon. Coverage is broad, not total,
// and the brief says which angles came back empty so the gap is visible rather
// than papered over.
const crypto = require('crypto');
const { db, getSetting, setSetting } = require('./db');
const cortex = require('./cortex');
const mcp = require('./mcp');
const crawl = require('./crawl');

// When a request names a specific site, that domain is a deep-crawl target for the
// companion Scrapy/Playwright service — it sweeps the whole site (fast, free, no
// per-run cost) while Apify handles the open-web search around it. Returns the seed
// URL and host, or null when no site is named.
function crawlTarget(text) {
  const t = String(text || '');
  const m = t.match(/\bhttps?:\/\/[^\s)]+/i)
    || t.match(/\b((?:[a-z0-9-]+\.)+(?:com|in|co|net|org|io|ai|shop|store|dev|app|gov|edu)(?:\.[a-z]{2})?)\b/i);
  if (!m) return null;
  let url = m[0];
  if (!/^https?:\/\//i.test(url)) url = 'https://' + url;
  try { const u = new URL(url); return { url: `${u.protocol}//${u.host}${u.pathname}`, host: u.host }; }
  catch { return null; }
}

db.exec(`
  CREATE TABLE IF NOT EXISTS knowledge (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    query_hash  TEXT NOT NULL,
    query       TEXT NOT NULL,
    model       TEXT,
    brief       TEXT NOT NULL,
    angles      TEXT DEFAULT '[]',      -- JSON: what was researched
    sources     TEXT DEFAULT '[]',      -- JSON: which tools returned what
    ms          INTEGER,
    created_at  TEXT DEFAULT (datetime('now'))
  );
  CREATE INDEX IF NOT EXISTS idx_kb_hash ON knowledge(query_hash);
`);

const DEFAULT_MODEL = 'google/gemini-3.1-pro-preview';

// Recommended models for this job specifically. Research is not judgement work:
// what matters is following tool schemas exactly, holding a lot of returned data
// in context, and being cheap enough to run on every single request. A model
// that reasons beautifully but drops a required parameter is useless here.
const PRESETS = [
  { id: 'google/gemini-3.1-pro-preview',
    note: 'Default. Very large context for holding raw tool output, and reliable at filling required parameters.' },
  { id: 'perplexity/sonar-pro',
    note: 'Built for retrieval — searches and cites the live web natively. Strongest when the question is about what is true right now.' },
  { id: 'openai/gpt-4.1',
    note: 'The most consistent schema-follower of the group. Pick this if angles keep failing on malformed arguments.' },
  { id: 'google/gemini-2.5-flash',
    note: 'Fastest and cheapest. Noticeably shallower briefs, but sensible if research runs on every message.' },
  { id: 'claude-sonnet-5',
    note: 'Best written briefs and the most honest about gaps in what it found. Costs more per request.' }
];
// Scraped listings, reviews and rankings do not change hour to hour, and a
// re-crawl costs a minute or more. Six hours keeps the same subject instant for
// a working session while still refreshing within a day.
const CACHE_MINUTES = 360;

const hash = s => crypto.createHash('sha256').update(String(s).trim().toLowerCase()).digest('hex').slice(0, 24);

const model = () => getSetting('kb_model') || DEFAULT_MODEL;
const setModel = m => setSetting('kb_model', String(m || '').trim() || DEFAULT_MODEL);
const enabled = () => getSetting('kb_enabled') !== '0';
const setEnabled = on => setSetting('kb_enabled', on ? '1' : '0');
const budget = () => {
  const v = Number(getSetting('kb_budget'));
  return Number.isFinite(v) && v >= 1 && v <= 12 ? v : 6;
};
const setBudget = n => setSetting('kb_budget', String(Math.max(1, Math.min(12, Number(n) || 6))));

/* ---- is this worth researching? ------------------------------------------ */

// Research costs money and ~20s. A question about craft or a one-line reply
// gains nothing from it, and running it on "thanks" would be absurd.
function worthResearching(text) {
  const t = String(text || '').trim();
  if (t.length < 15) return false;
  if (/^(thanks|thank you|ok|okay|got it|cheers|great|perfect|yes|no|sure)\b/i.test(t)) return false;
  return true;
}

/* ---- open-web lookups ----------------------------------------------------- */

// Apify's rag-web-browser runs a Google search, scrapes the top results with a
// real browser and returns clean Markdown. It is the only connector here that
// reads the open web; everything else returns metrics about it.
const WEB_TOOL = 'apify--rag-web-browser';

// The planner sees 257 tools, most of them SEO APIs with confident descriptions,
// and reliably reaches for those even when the question is "what is being said
// about X online". Metrics are not the same as reading the page. So requests
// that are plainly about the open web get a crawl guaranteed in code rather than
// left to the planner's judgement.
function isWebLookup(text) {
  const t = String(text || '').toLowerCase();

  // An explicit URL or domain is unambiguous — go and read it.
  if (/https?:\/\/|\bwww\.|\b[a-z0-9-]+\.(com|in|co|net|org|io|ai)\b/.test(t)) return true;

  // Advice-seeking is craft, not lookup. "How should I price this" wants
  // judgement; "what is the price of this" wants a fact. Crawling the first
  // costs ninety seconds and answers a question that was never asked.
  if (/\b(how (should|do|would|can) (i|we|you)|what.{0,8}(approach|framework|strategy) (should|would)|help me (think|decide|structure)|advise|advice on how)\b/.test(t)
      && !/\b(competitor|market|currently|right now|latest|today|online|reviews?)\b/.test(t)) {
    return false;
  }

  return /\b(online|web|website|internet|google|gmb|google my business|google business|maps|listing|listings|news|article|articles|blog|blogs|press|pr|review|reviews|rating|ratings|testimonial|reddit|quora|forum|forums|thread|social|social media|twitter|\bx\.com|instagram|insta|facebook|fb|linkedin|youtube|tiktok|pinterest|threads|what.{0,12}(saying|say)|sentiment|reputation|mention|mentions|buzz|chatter|coverage|latest|recent|current|today|this week|this month|announced|announcement|launch|launched|launching|who is|what is|whats|find (me|out)?|look up|lookup|search for|scrape|crawl|fetch|pull|research|competitor|competitors|competition|landscape|market|pricing|price|prices|cost of|compare|comparison|versus|\bvs\b|top \d|best|leading|near me|store|stores|outlet|outlets|dealer|dealers)\b/.test(t);
}

// Apify has a purpose-built Actor for most platforms, and the right one returns
// structured records where a generic Google scrape would return a rendered page.
// Asking for "reviews on Google Maps" and getting the HTML of a Maps page is not
// the same as getting the reviews.
// Strip the request framing down to what a person would type into Maps.
function placeQuery(text) {
  return String(text || '')
    // "google" has to go too. Searching Maps for "Google Paragon Restaurant"
    // looks for a business by that name and finds nothing.
    .replace(/\b(gmb|google my business|google business|google maps|google|maps|listing|listings|details?|data|info|information|reviews?|ratings?|show me|get me|find me|fetch|pull|give me|what (is|are)|tell me|about|for|the|from|on|in the)\b/gi, ' ')
    .replace(/[?.!,]/g, ' ')
    .replace(/\s{2,}/g, ' ')
    .trim()
    .slice(0, 90) || String(text || '').slice(0, 90);
}

const PLATFORM_ACTORS = [
  // "Google reviews for X" is a Maps request even though it never says "maps" —
  // and routing it to a generic web scrape returns a rendered page instead of
  // the listing, which is what makes the brain turn round and ask which listing
  // was meant. Business-and-place phrasing belongs here too: a named restaurant,
  // showroom or clinic in a named city is a place lookup, not a web search.
  { test: /\b(google maps|google reviews?|google ratings?|gmb|google my business|google business|map listing|maps listing|near me|store locator|opening hours|phone number of|address of|directions to)\b/,
    actor: 'compass/crawler-google-places', label: 'Google Maps / GMB listings',
    // Maps matches a place query, not a sentence. Passing "GMB details for
    // Komaki dealers in Chennai" verbatim searches for that literal phrase and
    // returns little; "Komaki dealers Chennai" is what actually finds places.
    // Every extra field this Actor collects is another page load. The listing
    // essentials — name, rating, review count, address, phone, hours, category —
    // come back with the search itself; reviews, images and Q&A each require
    // opening the place page, which is what turns a 25-second run into minutes.
    // So they are off unless the request actually asks for review text.
    args: q => {
      const wantsReviews = /\b(reviews?|what.{0,12}(saying|say)|complaints?|feedback|testimonial)\b/i.test(q);
      // A named business in a named place is ONE listing, not a category sweep.
      // Crawling eight of them and pulling ten reviews from each is what turns a
      // single-restaurant lookup into a three-minute run.
      const named = /\b(restaurant|hotel|cafe|showroom|store|clinic|hospital|school|salon|garage|dealership)\b/i.test(q)
                    || /\b[A-Z][a-z]{3,}\s+[A-Z][a-z]{3,}/.test(q);
      return {
        searchStringsArray: [placeQuery(q)],
        maxCrawledPlacesPerSearch: named ? 3 : 8,
        language: 'en', countryCode: 'in',
        skipClosedPlaces: true,
        maxReviews: wantsReviews ? 5 : 0,
        maxImages: 0,
        maxQuestions: 0,
        scrapeContacts: false,
        scrapePlaceDetailPage: false
      };
    } },

  { test: /\b(instagram|insta|ig)\b/,
    actor: 'apify/instagram-scraper', label: 'Instagram',
    args: q => ({ search: q, searchType: 'hashtag', resultsLimit: 30 }) },

  { test: /\b(reddit|subreddit|r\/)\b/,
    actor: 'trudax/reddit-scraper-lite', label: 'Reddit',
    args: q => ({ searches: [q], maxItems: 30, sort: 'relevance' }) },

  { test: /\b(tiktok)\b/,
    actor: 'clockworks/tiktok-scraper', label: 'TikTok',
    args: q => ({ searchQueries: [q], resultsPerPage: 20 }) },

  { test: /\b(youtube|yt)\b/,
    actor: 'streamers/youtube-scraper', label: 'YouTube',
    args: q => ({ searchQueries: [q], maxResults: 20 }) },

  { test: /\b(facebook|fb)\b/,
    actor: 'apify/facebook-posts-scraper', label: 'Facebook',
    args: q => ({ searchQueries: [q], resultsLimit: 20 }) }
];

const platformFor = text => PLATFORM_ACTORS.find(p => p.test.test(String(text || '').toLowerCase())) || null;

/* ---- discovering an Actor for anything else ------------------------------- */

// The list above is a fast path for the handful of surfaces that come up daily.
// Apify's Store holds thousands more — Amazon, LinkedIn, Zillow, job boards,
// app stores, marketplaces, government registries — and hardcoding them would be
// both endless and stale within a month.
//
// So anything not on the fast path is looked up live: search the Store, read the
// chosen Actor's input schema, and let the model fill that schema in. The schema
// is what makes this safe — an Actor called with the wrong input shape returns
// nothing, and guessing at input keys is exactly how that happens.
async function discoverActor(query, onProgress = () => {}) {
  const tools = mcp.cachedTools();
  const search = tools.find(t => t.name === 'search-actors');
  const details = tools.find(t => t.name === 'fetch-actor-details');
  if (!search || !details) return null;

  // The Store index matches keywords, not sentences. Passing the request
  // verbatim returns nothing at all — "Amazon India product reviews for electric
  // scooter helmets" finds zero Actors while "amazon reviews" finds two.
  const kw = (await cortex.fire('prefrontal',
    `REQUEST: ${query}\n\n` +
    `Give the two-to-four word search phrase that would find a scraper for this in a tool ` +
    `directory. Name the source and the record type — "amazon reviews", "linkedin profiles", ` +
    `"justdial listings". No sentence, no punctuation, just the phrase.`,
    { modelOverride: model(), maxTokens: 60,
      systemOverride: 'You reduce a request to a short search phrase. Reply with the phrase alone.' })).text;

  const keywords = String(kw || '').trim().replace(/^["'\s]+|["'.\s]+$/g, '').slice(0, 60);
  if (!keywords) return null;

  onProgress(null, `Finding an Apify scraper for "${keywords}"`);
  const found = await mcp.callTool(search.connectorId, 'search-actors',
    { keywords, limit: 5 });
  if (found.error || !found.text) return null;

  // No Actor ids in the response means the search found nothing usable.
  if (!/\(`[\w.-]+\/[\w.-]+`\)/.test(String(found.text))) {
    onProgress(null, 'No specialist scraper found — using a web search');
    return null;
  }

  // Pick from the search results, or decline. Declining matters: a generic web
  // search beats a badly-matched specialist Actor, and the model is told so.
  const pick = cortex.parseJSON((await cortex.fire('prefrontal',
    `THE REQUEST:\n${query}\n\n=== APIFY ACTORS FOUND ===\n${String(found.text).slice(0, 9000)}\n\n` +
    `Choose the ONE Actor that best returns the data this request asks for.\n\n` +
    `If any Actor here scrapes the source the request names, pick it — that is what it is for, ` +
    `and it will return structured records where a web search returns a rendered page. Cost is ` +
    `not your concern; the operator has already decided the data is worth fetching.\n\n` +
    `Decline only when nothing here touches the source or record type being asked for. Declining ` +
    `when a workable Actor exists silently downgrades the answer to a generic search.\n\n` +
    `Return STRICT JSON: {"actor":"username/name","why":"one line"} or {"actor":null}`,
    { modelOverride: model(), maxTokens: 700,
      systemOverride: 'You select scraping tools. Output raw JSON only.' })).text || '');

  const actor = pick?.actor;
  if (!actor || !/^[\w.-]+\/[\w.-]+$/.test(actor)) return null;

  onProgress(null, `Reading the input schema for ${actor}`);
  const det = await mcp.callTool(details.connectorId, 'fetch-actor-details', { actor });
  if (det.error || !det.text) return null;

  const built = cortex.parseJSON((await cortex.fire('prefrontal',
    `THE REQUEST:\n${query}\n\n=== ACTOR ===\n${actor}\n\n` +
    `=== ITS INPUT SCHEMA AND DOCUMENTATION ===\n${String(det.text).slice(0, 14000)}\n\n` +
    marketNote() + `\n\n` +
    `Build the input object that makes this Actor answer the request. Use only fields the schema ` +
    `defines, fill every required one, and keep the result small — a handful of items, not a full ` +
    `crawl of a site.\n\n` +
    `Return STRICT JSON: {"input":{...}} — or {"input":null} if the schema cannot serve this request.`,
    { modelOverride: model(), maxTokens: 1600,
      systemOverride: 'You build Actor inputs from their schemas. Output raw JSON only.' })).text || '');

  if (!built?.input || typeof built.input !== 'object') return null;
  return { actor, label: actor, why: pick.why || '', args: () => built.input, discovered: true };
}

// Discovery costs two model calls, so it is reserved for requests that clearly
// name a source or a kind of structured record. "What is being said about X"
// wants a web search; "Amazon reviews for X" wants a specialist Actor.
function wantsSpecificSource(text) {
  const t = String(text || '').toLowerCase();
  return /\b(amazon|flipkart|myntra|ebay|walmart|zomato|swiggy|linkedin|glassdoor|indeed|naukri|zillow|magicbricks|99acres|tripadvisor|booking|airbnb|yelp|justdial|playstore|play store|app store|crunchbase|producthunt|shopify|marketplace|listings?|catalogue|catalog|inventory|job postings?|vacancies|profiles?|directory|scrape|scraper|extract|crawl)\b/.test(t);
}

// Apify Actors are asynchronous. The first call returns a run id and an EMPTY
// dataset — the scrape is still in flight — so a single call yields run metadata
// and nothing else. The content only exists once the run finishes and the
// dataset is fetched. Three steps, not one.
async function crawlWeb(query, onProgress = () => {}, opts = {}) {
  const tools = mcp.cachedTools();
  const web = tools.find(t => t.name === WEB_TOOL);
  const callActor = tools.find(t => t.name === 'call-actor');
  const runTool = tools.find(t => t.name === 'get-actor-run');
  const dsTool = tools.find(t => t.name === 'get-dataset-items');
  if (!web || !runTool || !dsTool) return { error: 'Apify connector unavailable' };

  // A platform-specific Actor returns structured records — actual Google Maps
  // listings, actual Reddit threads — where the generic browser would return the
  // rendered page around them.
  const platform = opts.platform || null;

  const asJson = t => {
    const m = String(t || '').match(/\{[\s\S]*\}/);
    try { return m ? JSON.parse(m[0]) : null; } catch { return null; }
  };

  // waitSecs blocks server-side for up to 45s, so the run usually completes
  // inside the very first call. That matters more than it sounds: this server
  // rate-limits SESSION creation, and every extra poll is another session. The
  // difference between waiting server-side and polling is the difference between
  // two sessions and eight — and eight trips the limit into a 60s backoff.
  const t0 = Date.now();
  const start = platform && callActor
    ? await mcp.callTool(callActor.connectorId, 'call-actor',
        { actor: platform.actor, input: platform.args(query), waitSecs: 45 })
    : await mcp.callTool(web.connectorId, WEB_TOOL,
        { query, maxResults: 5, outputFormats: ['markdown'], waitSecs: 45 });
  if (start.error) return { error: start.error };

  const meta = asJson(start.text);
  const runId = meta?.runId;
  const datasetId = meta?.storages?.datasets?.default?.id;
  if (!runId || !datasetId) return { error: 'Apify did not return a run to follow' };

  // waitSecs blocks server-side, so this is a handful of calls rather than a
  // busy loop. Ninety seconds is generous for five pages.
  // Six polls at 45s each — a review scrape on a busy listing genuinely takes
  // minutes, and giving up at three was reporting a working crawl as failed.
  let status = meta.status;
  for (let i = 0; i < 6 && (status === 'RUNNING' || status === 'READY'); i++) {
    onProgress(null, `Crawling — ${Math.round((Date.now() - t0) / 1000)}s`);
    const st = await mcp.callTool(runTool.connectorId, 'get-actor-run', { runId, waitSecs: 45 });
    status = asJson(st.text)?.status || status;
  }
  if (status !== 'SUCCEEDED') {
    return { error: `the crawl ended as ${status} after ${Math.round((Date.now() - t0) / 1000)}s` };
  }

  const items = await mcp.callTool(dsTool.connectorId, 'get-dataset-items',
    { datasetId, limit: 5 });
  const text = String(items.text || '');
  if (!text.trim() || /"itemCount":\s*0/.test(text)) {
    return { error: 'the crawl finished but returned no pages' };
  }
  return { text, ms: Date.now() - t0, via: platform ? platform.label : 'Google search + page scrape' };
}

/* ---- planning ------------------------------------------------------------ */

const PLAN_SYSTEM =
  'You are a research lead. Given a request, you work out what someone would need to go and ' +
  'find out before they could answer it well, and you turn that into concrete searches.\n\n' +
  'Think in distinct angles, not variations of one query. For a question about a brand you might ' +
  'want: what the company itself says, what competitors are doing, what the market data shows, ' +
  'what customers are saying, and what has changed recently. Each angle should be capable of ' +
  'returning something the others would miss.\n\n' +
  'Be honest about when research is not needed. A question of pure craft or judgement — "how ' +
  'should I think about pricing" — needs no lookup, and you should say so rather than inventing ' +
  'searches to look busy.\n\n' +
  'One tool matters more than the others: apify--rag-web-browser actually reads the open web — ' +
  'it runs a Google search, opens the top pages in a real browser and returns their content. ' +
  'Every other connector returns metrics ABOUT the web rather than what is on it. Whenever the ' +
  'question turns on what is being said, published, claimed, priced or reported anywhere online, ' +
  'that tool is the one to reach for, and more than once with different search terms if the ' +
  'question has several sides. Use the SEO and ads APIs for numbers, not for reading.\n\n' +
  'Output raw JSON only.';

const PLAN_SCHEMA =
  'Return STRICT JSON, no prose, no fence:\n' +
  '{\n' +
  '  "worthResearching": true|false,\n' +
  '  "subject": "what this is actually about, in a few words",\n' +
  '  "angles": [\n' +
  '    {"angle":"what this line of enquiry is for",\n' +
  '     "index": <tool index>,\n' +
  '     "arguments": {...}}\n' +
  '  ]\n' +
  '}\n' +
  'Arguments must match the tool schema exactly. Return "angles":[] when nothing needs looking up.';



/* ---- compiling ------------------------------------------------------------ */

// Shared by the fast path and the full pass so the two cannot drift apart.
async function compile(q, subject, found, failed) {
  const raw = found.map(r =>
    `--- ${r.angle || r.tool} · ${r.connector}/${r.tool} ---\n${String(r.text).slice(0, 7000)}`
  ).join('\n\n');

  return (await cortex.fire('prefrontal',
    `THE REQUEST THIS IS FOR:\n${q}\n\n=== RAW RESEARCH ===\n${raw}\n` +
    (failed.length
      ? `\n=== ANGLES THAT RETURNED NOTHING ===\n${failed.map(f => `- ${f.angle || f.tool}: ${f.error}`).join('\n')}\n`
      : ''),
    { modelOverride: model(), maxTokens: 6000, systemOverride:
      'You compile raw research into a briefing for colleagues who will use it to answer the ' +
      'request. Organise by what the material actually establishes, not by which tool returned ' +
      'it.\n\n' +
      'Where scraped pages are present they lead — they are what the web actually says, and the ' +
      'API metrics are context around them, not the other way round. Quote real review text, real ' +
      'forum comments and real listing details rather than flattening them into a score.\n\n' +
      'Facts and figures must carry their source and their date where the data gives one. Keep ' +
      'the specifics — names, numbers, prices, positions — because those are the entire value ' +
      'of having looked. Cut the boilerplate a tool wraps around them.\n\n' +
      'Add nothing that is not in the material. If the research is thin on something the request ' +
      'clearly needs, say so plainly under a "gaps" heading — a reader who knows what is missing ' +
      'can work around it, whereas one who is handed a confident brief with a silent hole in it ' +
      'cannot. Where sources disagree, report both rather than picking.\n\n' +
      'No preamble. Start with what was found.' }
  )).text;
}

const wrap = (q, subject, brief) =>
  '=== KNOWLEDGE BASE (researched just now — prefer this over recollection) ===\n' +
  `Subject: ${subject || q.slice(0, 90)}\n\n${brief}\n\n` +
  'This was gathered for this request. Where it gives a figure, use it and say where it came ' +
  'from. Where it is silent, say you would need to check rather than filling the gap from memory.';

/* ---- the pass ------------------------------------------------------------ */

async function build(query, { onProgress = () => {}, force = false } = {}) {
  const t0 = Date.now();
  const q = String(query || '').trim();
  if (!q || !worthResearching(q)) return { skipped: 'nothing to research', block: '' };

  // A follow-up in the same conversation usually concerns the same subject, so
  // re-crawling on every message would burn money to learn the same thing.
  if (!force) {
    const hit = db.prepare(
      `SELECT * FROM knowledge WHERE query_hash = ?
         AND created_at > datetime('now', ?) ORDER BY id DESC LIMIT 1`
    ).get(hash(q), `-${CACHE_MINUTES} minutes`);
    if (hit) {
      onProgress(20, 'Knowledge base — reusing research from minutes ago');
      return { block: hit.brief, cached: true, id: hit.id, ms: 0,
               angles: JSON.parse(hit.angles || '[]') };
    }
  }

  // Filtered, cached menu — the query's relevant slice, not the 30k-token
  // catalogue. The returned `tools` is what indices resolve against.
  const { menu, tools } = mcp.toolMenu(q);
  if (!tools.length) return { skipped: 'no connectors available', block: '' };

  // The crawl starts NOW, not after the plan. For an open-web request the crawl
  // is a foregone conclusion, and the planner's prompt carries the full tool
  // catalogue — thirty thousand tokens and seven seconds before a single page
  // gets fetched. Running them concurrently takes that entirely off the clock.
  const wantsCrawl = tools.findIndex(t => t.name === WEB_TOOL) !== -1 && isWebLookup(q);
  let crawlPromise = null;
  if (wantsCrawl) {
    const platform = platformFor(q);
    onProgress(8, platform ? `Crawling ${platform.label}` : 'Crawling the open web');
    crawlPromise = (async () => {
      const p = platform || (wantsSpecificSource(q)
        ? await discoverActor(q, (_, m) => onProgress(null, m)) : null);
      const r = await crawlWeb(q, (_, m) => onProgress(null, m), { platform: p });
      if (r.error && p) {
        const g = await crawlWeb(q, (_, m) => onProgress(null, m));
        if (!g.error) return { platform: null, r: g };
      }
      return { platform: p, r };
    })();
  }

  // When a purpose-built Actor matched, its output IS the answer — Maps listings
  // for a Maps question, threads for a Reddit question. Planning further angles
  // then costs a thirty-thousand-token prompt and twenty-five seconds to add SEO
  // metrics nobody asked for. Skip straight to the crawl and compile.
  let crawlFailure = null;
  const crawlOnly = wantsCrawl && !!platformFor(q);
  if (crawlOnly) {
    const { platform, r } = await crawlPromise;
    if (!r.error) {
      onProgress(60, 'Compiling what was found');
      const brief = await compile(q, platform ? platform.label : 'the open web', [{
        angle: platform ? `Read ${platform.label} directly` : 'Read the open web',
        connector: 'Apify', tool: platform ? platform.actor : WEB_TOOL, text: r.text
      }], []);
      if (brief) {
        const block = wrap(q, platform ? platform.label : q, brief);
        const info = db.prepare(
          `INSERT INTO knowledge(query_hash, query, model, brief, angles, sources, ms)
           VALUES(?,?,?,?,?,?,?)`
        ).run(hash(q), q.slice(0, 600), model(), block,
              JSON.stringify([platform ? platform.label : 'open web']),
              JSON.stringify([{ connector: 'Apify', tool: platform ? platform.actor : WEB_TOOL,
                                ms: r.ms, error: null, chars: (r.text || '').length }]),
              Date.now() - t0);
        onProgress(100, `Ready — ${platform ? platform.label : 'web'} in ${Math.round((Date.now() - t0) / 1000)}s`);
        return { block, id: Number(info.lastInsertRowid), ms: Date.now() - t0,
                 subject: q.slice(0, 90), angles: [platform ? platform.label : 'open web'],
                 sources: [{ connector: 'Apify', tool: platform ? platform.actor : WEB_TOOL,
                             ms: r.ms, error: null, chars: (r.text || '').length }] };
      }
    }
    // The specialist failed or timed out. Fall through to planning — but the
    // failure has to be carried forward, because reporting it as "no research
    // necessary" hands the operator nothing and tells them the wrong reason.
    crawlFailure = r.error || 'the crawl returned nothing';
    crawlPromise = Promise.resolve({ platform: null, r });
  }

  // If a specific site is named, deep-crawl it on the companion service in parallel
  // with planning and the Apify angles — its pages join the same compile. This is
  // the crawler complementing Apify: exhaustive on the one domain that matters,
  // while Apify covers the web around it. Degrades silently if the service is down.
  const dcTarget = crawlTarget(q);
  let deepCrawlPromise = null;
  if (dcTarget) {
    deepCrawlPromise = (async () => {
      const health = await crawl.available();
      if (!health.ok) return null;
      onProgress(9, `Deep-crawling ${dcTarget.host} on the crawler service`);
      const r = await crawl.crawl(dcTarget.url, { maxPages: 20, maxDepth: 2 });
      const pages = (r && r.pages) || [];
      const text = crawl.toEvidence(pages);
      if (!text) return null;
      return { angle: `Deep crawl of ${dcTarget.host} — ${pages.length} pages`,
               connector: 'Crawler (Scrapy)', tool: 'deep-crawl',
               ms: 0, error: null, text };
    })().catch(() => null);
  }

  onProgress(10, `Planning further research (${model().split('/').pop()})`);

  const planCall = await cortex.fire('prefrontal',
    `THE REQUEST:\n${q}\n\n=== TOOLS AVAILABLE ===\n${menu}\n\n` +
    marketNote() + `\n\n=== OUTPUT SCHEMA ===\n${PLAN_SCHEMA}\n\n` +
    `Plan up to ${budget()} angles. Every REQUIRED parameter must appear in your arguments — ` +
    `a call missing one returns nothing and the angle is lost.`,
    // Generous on purpose. A plan is several tool calls with full argument
    // objects, and a plan truncated mid-JSON does not parse — which surfaces as
    // "no research necessary" rather than as the failure it actually is.
    { modelOverride: model(), maxTokens: 8000, systemOverride: PLAN_SYSTEM }
  );
  const planRaw = planCall.text || '';
  const plan = cortex.parseJSON(planRaw);

  // A plan that would not parse is a fault, not a decision to skip. Reporting
  // both as "no research necessary" hides a broken stage behind a sane-looking
  // message, which is exactly how this went unnoticed the first time.
  if (!plan) {
    return { skipped: planRaw
      ? `the research plan came back unparseable (${planRaw.length} chars — likely truncated)`
      : `the planner returned nothing${planCall.error ? ': ' + planCall.error : ''}`,
      block: '', planError: true };
  }

  let angles = (plan.angles || []).slice(0, budget());

  // The crawl runs FIRST and on its own, ahead of every other angle. Two reasons:
  // reading the actual pages is the point of the request, and having that text in
  // hand before the metrics arrive means the brief is organised around what the
  // web says rather than around whatever an SEO API happened to return.
  const webIdx = tools.findIndex(t => t.name === WEB_TOOL);
  let crawlResult = null;

  if (crawlPromise) {
    const { platform, r } = await crawlPromise;
    crawlResult = {
      angle: platform ? `Read ${platform.label} directly` : 'Read what the open web actually says',
      connector: 'Apify', tool: platform ? platform.actor : WEB_TOOL,
      ms: r.ms || 0, error: r.error || null, text: r.error ? null : r.text
    };
    // The planner may have chosen the crawler too; it has already run.
    angles = angles.filter(a => Number(a.index) !== webIdx);
  }

  if (!plan.worthResearching || (!angles.length && !crawlResult?.text && !deepCrawlPromise)) {
    return {
      skipped: crawlFailure
        ? `the crawl did not complete — ${crawlFailure}`
        : 'the planner judged no research necessary',
      block: '', subject: plan.subject || null
    };
  }

  if (angles.length) {
    onProgress(14, `Knowledge base — researching ${angles.length} further angle${angles.length === 1 ? '' : 's'}`);
  }

  // Angles are independent by construction, so they run concurrently. One slow
  // or broken source must not hold up the rest.
  let done = 0;
  const results = await Promise.all(angles.map(async a => {
    const tool = tools[Number(a.index)];
    if (!tool) return null;
    const s0 = Date.now();
    let res;
    try {
      // The web crawler is asynchronous — calling it like any other tool returns
      // an empty dataset and a run id. It needs its own start/wait/fetch path.
      res = tool.name === WEB_TOOL
        ? await crawlWeb(a.arguments?.query || plan.subject || q,
            (_, m) => onProgress(null, m))
        : await mcp.callTool(tool.connectorId, tool.name, a.arguments || {});
    }
    catch (e) { res = { error: e.message }; }
    done++;
    onProgress(14 + Math.round(done / angles.length * 16),
      `${tool.connector} → ${tool.name} (${done}/${angles.length})`);
    return {
      angle: a.angle || '', connector: tool.connector, tool: tool.name,
      ms: Date.now() - s0,
      error: res.error || (res.isError ? String(res.text).slice(0, 200) : null),
      text: res.error || res.isError ? null : res.text
    };
  }));

  // The companion deep-crawl (if a site was named) and the Apify crawl both lead
  // the list, so the compiler sees the actual pages before the metrics.
  const deepCrawl = deepCrawlPromise ? await deepCrawlPromise : null;
  const all = [deepCrawl, crawlResult, ...results].filter(Boolean);
  const found = all.filter(r => r && r.text);
  const failed = all.filter(r => r && r.error);

  if (!found.length) {
    return { skipped: 'every source failed or returned nothing', block: '',
             sources: failed, subject: plan.subject || null };
  }

  onProgress(32, 'Knowledge base — compiling the brief');

  const brief = await compile(q, plan.subject, found, failed);

  if (!brief) return { skipped: 'the brief could not be compiled', block: '', sources: results.filter(Boolean) };

  const block = wrap(q, plan.subject, brief);

  const info = db.prepare(
    `INSERT INTO knowledge(query_hash, query, model, brief, angles, sources, ms)
     VALUES(?,?,?,?,?,?,?)`
  ).run(hash(q), q.slice(0, 600), model(), block,
        JSON.stringify(angles.map(a => a.angle || '')),
        JSON.stringify(all.filter(Boolean).map(r =>
          ({ connector: r.connector, tool: r.tool, ms: r.ms, error: r.error, chars: (r.text || '').length }))),
        Date.now() - t0);

  onProgress(36, `Knowledge base ready — ${found.length} source${found.length === 1 ? '' : 's'}`);

  return {
    block, id: Number(info.lastInsertRowid), ms: Date.now() - t0,
    subject: plan.subject || null,
    angles: angles.map(a => a.angle || ''),
    sources: all.filter(Boolean).map(r =>
      ({ connector: r.connector, tool: r.tool, ms: r.ms, error: r.error, chars: (r.text || '').length }))
  };
}

// Tool defaults are US-centric; a brief built on the wrong country is worse than
// no brief because it looks authoritative.
function marketNote() {
  const c = (getSetting('market_country') || 'India').trim();
  const l = (getSetting('market_language') || 'English').trim();
  return `=== MARKET ===\nEvery location, country or market parameter must be set to ${c}, and ` +
         `language to ${l}, unless the request names somewhere else. These tools default to the ` +
         `United States when a location is omitted, which produces data about the wrong country.`;
}

const recent = (n = 30) => db.prepare(
  `SELECT id, query, model, angles, sources, ms, created_at,
          LENGTH(brief) chars FROM knowledge ORDER BY id DESC LIMIT ?`
).all(n).map(r => ({ ...r, angles: JSON.parse(r.angles || '[]'), sources: JSON.parse(r.sources || '[]') }));

const get = id => {
  const r = db.prepare('SELECT * FROM knowledge WHERE id = ?').get(id);
  return r ? { ...r, angles: JSON.parse(r.angles || '[]'), sources: JSON.parse(r.sources || '[]') } : null;
};

const clear = () => db.prepare('DELETE FROM knowledge').run();

const stats = () => {
  const r = db.prepare('SELECT COUNT(*) n, AVG(ms) avg_ms FROM knowledge').get();
  return { briefs: r.n, avgMs: Math.round(r.avg_ms || 0), model: model(),
           enabled: enabled(), budget: budget(), presets: PRESETS,
           transport: cortex.transportFor(model()) };
};

// Fires the configured model on a trivial prompt so the picker can be checked
// without spending a full research pass to find out the model id is wrong.
async function test() {
  const t0 = Date.now();
  const r = await cortex.fire('prefrontal', 'Reply with the single word: ready.',
    { modelOverride: model(), maxTokens: 20,
      systemOverride: 'You are being connection-tested. Reply with one word.' });
  return { ok: !!r.text, model: model(), ms: Date.now() - t0,
           error: r.error || (r.text ? null : 'returned nothing') };
}

module.exports = {
  build, recent, get, clear, stats, worthResearching,
  model, setModel, enabled, setEnabled, budget, setBudget, test, crawlWeb, isWebLookup, discoverActor,
  DEFAULT_MODEL, PRESETS
};
