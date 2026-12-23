import type { AgentCtx, AgentResult } from "../types";
import { serviceKey } from "../../llm";
import { usableApify } from "../../apify";
import { STRATEGIST_RULES, bullets, cash, factSet, int, isGrounded, isRec, keepGrounded, mdTable, num, rec, recs, str, strs, type Rec } from "../../competitors/shared";

/**
 * Agent 1 — Brand & category.
 *
 * python/pcm/crawl does the reading (Scrapy → Selenium only for client-rendered sites → Apify only as a last
 * resort) and returns a fact pack: literal page facts, tracking tags, conversion paths, a landing-page audit and
 * a few lines on each category peer. Everything countable in the document comes from that pack. The model
 * (OpenRouter, cheap input tokens) only interprets it — and any figure it writes that is not in the pack is dropped.
 * Without a model the same document is written from the facts alone (mode "rules").
 */

type Audience = { name: string; description: string; signals: string[]; basis?: string };
const TAG_LABEL: Record<string, string> = {
  ga4: "Google Analytics 4", gtm: "Google Tag Manager", meta_pixel: "Meta Pixel", google_ads: "Google Ads tag", universal_analytics: "Universal Analytics (retired)",
  linkedin_insight: "LinkedIn Insight Tag", tiktok_pixel: "TikTok Pixel", microsoft_clarity: "Microsoft Clarity", hotjar: "Hotjar", microsoft_ads_uet: "Microsoft Ads UET",
  x_pixel: "X Pixel", snap_pixel: "Snap Pixel", pinterest_tag: "Pinterest Tag", floodlight_cm360: "Floodlight (CM360)", hubspot: "HubSpot", segment: "Segment", mixpanel: "Mixpanel",
  amplitude: "Amplitude", moengage: "MoEngage", clevertap: "CleverTap", webengage: "WebEngage", criteo: "Criteo", taboola: "Taboola", outbrain: "Outbrain", adroll: "AdRoll",
  quora_pixel: "Quora Pixel", reddit_pixel: "Reddit Pixel", onetrust: "OneTrust consent", cookiebot: "Cookiebot consent", shopify: "Shopify",
};
const tagLabel = (k: string) => TAG_LABEL[k] ?? k;

function emptyPack(reason: string): Rec {
  return { pages_crawled: 0, method: "none", pages: [], products: [], peers: [], text_pack: "", sources: [], site: {}, landing_page: { found: false, issues: [] }, coverage: { sources: [], gaps: [reason], notes: [] } };
}

/** An uploaded brief document that is itself a brand / strategy document (by its name, the type the reader gave it, or its brand guidance). */
export function strategyDocument(docs: AgentCtx["documents"]) {
  return docs.find((d) => {
    const a = rec(d.analysis);
    return /brand|strateg|positioning|guideline|playbook|communication/i.test(`${d.filename} ${str(a.doc_type)}`) || strs(a.brand_guidelines, 30).length >= 3;
  }) ?? null;
}

export async function run(ctx: AgentCtx): Promise<AgentResult> {
  const c = ctx.campaign;
  const cur = c.budget?.currency || "INR";

  // ── 0. the brand & strategy document — uploaded, or researched online to stand in for one ──
  const stratDoc = strategyDocument(ctx.documents);
  let research: Rec = { ran: false, gaps: [] };
  if (stratDoc) ctx.log(`Brand & strategy document uploaded (${stratDoc.filename}) — the strategy is built on it; no online research needed`);
  else {
    ctx.log("No brand & strategy document uploaded — researching the brand online to build one");
    try {
      research = await ctx.py<Rec>("brand_research", { brand: c.brand, category: c.category, geography: c.geography, brand_url: c.brand_url, demo: c.is_demo }, 150_000);
    } catch (e) {
      ctx.log(`Online research failed: ${(e as Error).message}`);
      research = { ran: false, gaps: [`Online research failed: ${(e as Error).message}`] };
    }
  }
  const wiki = rec(research.wikipedia), news = recs(research.news), apps = recs(research.apps);
  const researched = !!(wiki.title || news.length || apps.length);
  const brandUrl = c.brand_url || str(research.official_site, 300);
  if (!c.brand_url && brandUrl) ctx.log(`The brief has no brand URL — reading the official website listed on Wikipedia: ${brandUrl}`);

  // ── 1. read the site ──
  let pack: Rec;
  try {
    // Apify is the last resort for a site the own crawler and headless Chrome cannot read — checked up front so the log says if it is unavailable.
    const token = c.is_demo ? null : (await usableApify(ctx.tenantId, ctx.log)).token;
    pack = await ctx.py<Rec>("brand_crawl", {
      brand: c.brand, brand_url: brandUrl, landing_url: c.landing_url, demo: c.is_demo, apify_token: token,
      peers: (c.competitors ?? []).filter((p) => p?.url).slice(0, 5), max_pages: 40, budget_s: 90,
    }, 480_000); // own crawl and headless Chrome side by side (~2 min) + room for Apify's 3-minute read of a hard site; the crawl hands back what it read ~45s before this limit
  } catch (e) {
    ctx.log(`Site crawl failed: ${(e as Error).message}`);
    pack = emptyPack(`The site crawl failed: ${(e as Error).message}`);
  }
  const site = rec(pack.site), lp = rec(pack.landing_page), cov = rec(pack.coverage);
  const pages = recs(pack.pages), peers = recs(pack.peers).filter((p) => num(p.pages_crawled)), products = recs(pack.products);
  const nPages = num(pack.pages_crawled) ?? 0;
  const tr = rec(site.tracking);
  const has = (k: string) => Array.isArray(tr[k]);
  const ids = (k: string) => (Array.isArray(tr[k]) ? (tr[k] as unknown[]).map((x) => str(x)).filter(Boolean) : []);
  const other = recs(tr.other);
  const paths = recs(site.conversion_paths);
  const keyPages = rec(site.key_pages);
  const band = recs(site.price_band)[0];
  const contact = rec(site.contact), social = rec(site.social);
  const forms = rec(site.forms);
  const home = rec(pack.home);
  const crawlGaps = strs(cov.gaps, 20, 400);
  const demoTag = c.is_demo ? " (demo fixture — synthetic site)" : "";
  ctx.log(nPages ? `Fact pack: ${nPages} pages via ${str(pack.method)}, ${paths.length} conversion paths, ${products.length} products, ${peers.length} category peers` : "No page of the brand site could be read");

  // ── 2. everything that can be said from the facts alone ──
  const prodOut = products.slice(0, 12).map((p) => ({
    name: str(p.name, 120), ...(num(p.price) != null ? { price: num(p.price)!, currency: str(p.currency) || cur } : {}),
    note: [str(p.source), num(p.price) == null ? "no price found on the page" : ""].filter(Boolean).join("; "), url: str(p.url, 300),
  }));
  const headings: string[] = [];
  for (const p of pages.filter((p) => ["home", "product", "lead", "pricing"].includes(str(p.kind)))) for (const h of [...strs(p.h2, 8, 140), ...strs(p.h3, 6, 140)]) if (!headings.includes(h) && h.split(" ").length >= 2) headings.push(h);
  const generic = /^(what|why|how|prefer|our |about|by the numbers|faq|contact|price$|price and|offers?$)/i;
  const rulesUsps = [...headings.filter((h) => /\d/.test(h)), ...headings.filter((h) => !/\d/.test(h) && !generic.test(h))].slice(0, 8);
  const positioningRules = nPages
    ? [str(rec(home).h1 && Array.isArray(home.h1) ? (home.h1 as unknown[])[0] : "", 200), str(home.meta_description, 320)].filter(Boolean).map((s) => `“${s}”`).join(" — ") || "The home page carries no headline or meta description to quote."
    : "not available — the site could not be read";

  const leadCta = recs(site.top_ctas).map((x) => str(x.text, 60)).filter(Boolean);
  const audRules: Audience[] = [];
  if (paths.some((p) => p.type === "form") || (keyPages.lead as unknown[] | undefined)?.length)
    audRules.push({ name: `In-market ${c.category || "category"} shoppers`, description: `People actively comparing options and ready for the next step the site asks for${leadCta[0] ? ` (“${leadCta[0]}”)` : ""}.`,
      signals: [paths.find((p) => p.type === "form") ? str(paths.find((p) => p.type === "form")!.path, 200) : "lead page present", c.geography ? `Brief geography: ${c.geography}` : ""].filter(Boolean), basis: "inferred from site structure" });
  if ((keyPages.pricing as unknown[] | undefined)?.length || /emi|finance|offer/i.test(leadCta.join(" ")))
    audRules.push({ name: "Price- and finance-sensitive buyers", description: "People weighing affordability: the site gives offers / finance its own page and calls to action.",
      signals: recs(keyPages.pricing).slice(0, 2).map((p) => `Pricing/offers page: ${str(p.title, 90)}`), basis: "inferred from site structure" });
  if ((keyPages.store_locator as unknown[] | undefined)?.length)
    audRules.push({ name: "Near-store / local intent", description: "People close to a dealer or store who want to see the product before buying.", signals: recs(keyPages.store_locator).slice(0, 2).map((p) => `Locator page: ${str(p.title, 90)}`), basis: "inferred from site structure" });
  if (has("meta_pixel") || has("google_ads") || has("ga4"))
    audRules.push({ name: "Site visitors who did not convert", description: "Retargeting pool the installed tags can already build.",
      signals: [has("meta_pixel") ? "Meta Pixel on site" : "", has("google_ads") ? "Google Ads tag on site" : "", has("ga4") ? "GA4 on site (audiences exportable to Google Ads)" : ""].filter(Boolean), basis: "inferred from tags found" });

  const allH = pages.flatMap((p) => [...strs(p.h1, 3, 160), ...strs(p.h2, 8, 160)]);
  const withNum = allH.filter((h) => /\d/.test(h)).length;
  const you = (str(pack.text_pack, 40000).match(/\b(you|your)\b/gi) ?? []).length;
  const toneRules = nPages
    ? `Not assessed by a model. Measured from the copy: ${withNum} of ${allH.length} headings carry a number; the reader is addressed directly (“you / your”) ${you} times across ${nPages} pages.`
    : "not available — the site could not be read";

  const peerPrices = peers.flatMap((p) => recs(p.prices).map((x) => num(x.value)).filter((v): v is number => v != null && v >= 1000));
  const dynRules: string[] = [];
  if (peers.length) {
    const lead = peers.filter((p) => (num(p.lead_forms) ?? 0) > 0).length, loc = peers.filter((p) => p.has_store_locator).length;
    const pix = peers.filter((p) => strs(p.tags, 40).includes("meta_pixel")).length, aw = peers.filter((p) => strs(p.tags, 40).includes("google_ads")).length;
    dynRules.push(`${lead} of ${peers.length} category peers read carry a lead form on the pages read; ${loc} of ${peers.length} link to a dealer / store locator${demoTag}.`);
    dynRules.push(`Ad tags on peer sites: Meta Pixel on ${pix} of ${peers.length}, Google Ads tag on ${aw} of ${peers.length} (static HTML only)${demoTag}.`);
    if (peerPrices.length >= 2) dynRules.push(`Peer prices seen on their pages run from ${cash(Math.min(...peerPrices), cur, false)} to ${cash(Math.max(...peerPrices), cur, false)}${band ? `; ${c.brand}'s product prices run ${cash(band.min, str(band.currency) || cur, false)}–${cash(band.max, str(band.currency) || cur, false)}` : ""}${demoTag}.`);
    const shared: Record<string, number> = {};
    for (const p of peers) for (const t of new Set(strs(p.ctas, 8, 60).map((t) => t.toLowerCase()))) shared[t] = (shared[t] ?? 0) + 1;
    const top = Object.entries(shared).filter(([, n]) => n >= 2).sort((a, b) => b[1] - a[1]).slice(0, 3);
    if (top.length) dynRules.push(`Calls to action shared across peers: ${top.map(([t, n]) => `“${t}” (${n} of ${peers.length})`).join(", ")}${demoTag}.`);
  }
  const hi = band ? num(band.max) : null;
  const scale = cur === "INR" ? 1 : 1 / 84;
  const cycleRules = hi == null ? "not available — no product price was found on the site"
    : hi >= 50000 * scale ? `Considered purchase — assumed from the price band (up to ${cash(hi, str(band!.currency) || cur, false)}), not measured: expect research across several visits and a trial / consultation step before buying.`
    : hi >= 2000 * scale ? `Medium consideration — assumed from the price band (up to ${cash(hi, str(band!.currency) || cur, false)}), not measured.`
    : `Short consideration — assumed from the price band (up to ${cash(hi, str(band!.currency) || cur, false)}), not measured.`;

  const lpIssues = strs(lp.issues, 12, 300);
  const impl: string[] = [];
  if (nPages) {
    impl.push(has("ga4") ? `GA4 is installed (${ids("ga4").join(", ") || "id not exposed"}) — conversions can be imported into Google Ads and used for first-party audiences.` : `GA4 was not found in the page HTML${has("gtm") ? " (it may be inside Google Tag Manager)" : ""} — confirm measurement before any spend.`);
    impl.push(has("meta_pixel") ? `Meta Pixel is installed (${ids("meta_pixel").join(", ") || "id not exposed"}) — website-conversion optimisation and retargeting are possible; check the Conversions API for signal loss.` : `No Meta Pixel in the page HTML${has("gtm") ? " (it may be inside Google Tag Manager)" : ""} — Meta can only optimise to on-platform lead forms until it is verified.`);
    impl.push(has("google_ads") ? `Google Ads tag present (${ids("google_ads").join(", ") || "id not exposed"}) — remarketing lists and conversion tracking can be used.` : `No Google Ads tag in the page HTML${has("gtm") ? " (it may be inside Google Tag Manager)" : ""} — set up conversion tracking before Search / PMax.`);
    const f = paths.find((p) => p.type === "form");
    if (f) impl.push(`Primary conversion path: ${str(f.path, 220)}${num(f.clicks_from_home) != null ? ` — ${int(f.clicks_from_home)} click(s) from the home page` : ""}.`);
    else impl.push("No HTML lead form was found on the pages read — decide the conversion event (on-platform lead form, WhatsApp, call) before building campaigns.");
    if (num(lp.form_fields) != null && num(lp.form_fields)! > 6) impl.push(`The landing-page form asks for ${int(lp.form_fields)} fields — test a shorter form or an on-platform lead form against it.`);
    if (strs(contact.whatsapp).length) impl.push("A WhatsApp link is live on the site — click-to-WhatsApp ads have a destination ready.");
    if (strs(contact.phones).length) impl.push("A click-to-call number is on the site — call assets / call ads can be used and should be tracked.");
    if ((keyPages.store_locator as unknown[] | undefined)?.length) impl.push("A dealer / store locator exists — local campaigns (Maps, store-visit or radius targeting) have a landing destination.");
    if (lp.found === false && c.landing_url) impl.push("The campaign landing page could not be read — it must be checked by hand before launch.");
    if (!Object.keys(social).length) impl.push("No social profile links were found on the site — confirm which Facebook / Instagram identities the ads will run from.");
  }
  const gapsRules = [
    ...crawlGaps,
    ...strs(site.tracking_notes, 4, 300),
    nPages ? "" : "The brand site could not be read, so positioning, products, tracking and the landing page are all unknown.",
    "Search demand, audience size and category share are not available from a site crawl.",
    peers.length ? "" : (c.competitors?.length ? "No category peer site could be read — category dynamics below are limited." : "The brief names no competitors, so no category peers were read."),
  ].filter(Boolean);

  // ── 3. the model's reading ──
  const facts = {
    brief: { brand: c.brand, category: c.category, geography: c.geography, objective: c.objective, period: `${c.start_date ?? "?"} to ${c.end_date ?? "?"}`, mediums: (c.mediums ?? []).map((m) => `${m.platform} · ${m.sub}`), currency: cur },
    site: {
      pages_read: nPages, method: pack.method, home, tags_found: { ga4: has("ga4"), gtm: has("gtm"), meta_pixel: has("meta_pixel"), google_ads: has("google_ads"), other: other.map((o) => str(o.name)) },
      tracking_notes: site.tracking_notes, social_profiles: Object.keys(social), has_phone: strs(contact.phones).length > 0, has_whatsapp: strs(contact.whatsapp).length > 0,
      key_pages: Object.fromEntries(Object.entries(keyPages).map(([k, v]) => [k, recs(v).slice(0, 5).map((p) => str(p.title, 90))])),
      conversion_paths: paths.map((p) => str(p.path, 220)), forms, top_ctas: recs(site.top_ctas).slice(0, 10), schema_types: site.schema_types, price_band: site.price_band,
      prices: recs(site.prices).slice(0, 12).map((p) => ({ text: p.text, context: str(p.context, 140) })),
    },
    landing_page: lp, products: prodOut,
    category_peers: peers.map((p) => ({ name: p.name, title: p.title, meta_description: p.meta_description, h1: p.h1, h2: p.h2, ctas: p.ctas, prices: recs(p.prices).map((x) => x.text), tags: p.tags, lead_forms: p.lead_forms })),
    brief_documents: ctx.documents.slice(0, 4).map((d) => ({ file: d.filename, analysis: d.analysis ? JSON.stringify(d.analysis).slice(0, d === stratDoc ? 6000 : 1500) : str(d.excerpt, d === stratDoc ? 6000 : 1200) })),
    brand_strategy_document: stratDoc ? stratDoc.filename : "none uploaded",
    online_research: researched ? {
      wikipedia: wiki.title ? { title: wiki.title, lead: wiki.lead, facts: wiki.infobox } : "no article found",
      recent_news_headlines: news.slice(0, 12).map((x) => ({ title: x.title, source: x.source, date: x.date })),
      app_store: apps.map((a) => ({ name: a.name, seller: a.seller, rating: a.rating, ratings: a.ratings, description: a.description })),
    } : "not available",
    is_demo: c.is_demo,
  };
  const copy = str(pack.text_pack, 30000);
  let j: Rec | null = null;
  let mode: "llm" | "rules" = "rules";
  let dropped = 0;
  if (nPages || researched || stratDoc) {
    const res = await ctx.llm({
      json: true,
      system: `You are a senior performance-marketing strategist writing the brand & strategy section of a paid-media plan. You have been handed a crawl of the brand's own website, a few lines on each category peer, ${stratDoc ? "the client's own brand & strategy document" : "what could be read about the brand online (Wikipedia, recent news headlines, App Store listings)"} and the campaign objective.\n${STRATEGIST_RULES}\n- For category dynamics and seasonality you may add what is general market knowledge about the category and geography, but each such item must have "basis":"general" and must not contain any number. Items taken from the supplied facts have "basis":"site" or "basis":"peers".`,
      prompt: `Write the brand understanding for ${c.brand} (${c.category || "category not stated"}; ${c.geography || "geography not stated"}).\nCampaign objective: ${c.objective || "not stated"}\n\nReturn JSON with exactly these keys:\n` +
        `{"summary": string (80–120 words: who the brand is, what it sells, to whom, and the one thing a media planner must know),\n "positioning": string (the brand's positioning in one or two sentences, grounded in its own headlines),\n` +
        ` "category": {"dynamics": [{"text": string, "basis": "site"|"peers"|"general"}] (4–6), "seasonality": [{"text": string, "basis": "site"|"general"}] (2–4), "purchase_cycle": string},\n` +
        ` "usps": string[] (4–7, each a claim the site itself makes, with its number if the site gives one),\n "audiences": [{"name": string, "description": string, "signals": string[] (targeting signals a media buyer can use; say which site fact supports the audience)}] (3–5),\n` +
        ` "tone": string (how the brand speaks, with one quoted phrase from the copy),\n "performance_implications": string[] (5–8 concrete consequences for campaign set-up, each tied to a supplied fact),\n "gaps": string[] (what a planner still needs that this crawl cannot show),\n` +
        ` "strategy": {"situation": string (60–100 words: where the brand stands now, from the facts), "objective_link": string (how this campaign's objective is best won, one or two sentences), "pillars": string[] (3–4 message pillars, each a claim the facts support), "differentiation": string[] (2–4 ways to stand apart from the category peers), "priorities": string[] (4–6 things the plan must do to reach the objective), "watch_outs": string[] (2–4 risks the facts show, e.g. in the news or reviews)}}\n\n` +
        `FACTS (JSON):\n${JSON.stringify(facts)}\n\nSITE COPY (trimmed, most important pages first):\n${copy}`,
    });
    if (res && isRec(res.json)) {
      j = res.json;
      mode = "llm";
    } else if (res) ctx.log("The model's answer was not usable JSON — writing the document from the crawl facts.");
  } else ctx.log("Nothing was read from the site or online and no strategy document was uploaded, so no model is called — the document states what is missing.");

  const fset = factSet({ facts, copy });
  const take = (v: unknown, n: number, len = 400) => {
    const [kept, d] = keepGrounded(strs(v, n, len), fset);
    dropped += d;
    return kept;
  };
  const tagged = (v: unknown, n: number) => {
    const out: string[] = [];
    for (const it of Array.isArray(v) ? v.slice(0, n) : []) {
      const text = str(isRec(it) ? it.text : it, 400);
      const basis = isRec(it) ? str(it.basis) : "";
      if (!text) continue;
      if (basis === "general") {
        if (/\d{2,}/.test(text)) { dropped++; continue; }
        out.push(`${text} — general market knowledge, not from the crawl`);
      } else if (isGrounded(text, fset)) out.push(text);
      else dropped++;
    }
    return out;
  };
  const cat = rec(j?.category);
  const mAud: Audience[] = recs(j?.audiences).slice(0, 5).map((a) => ({ name: str(a.name, 80), description: str(a.description, 400), signals: strs(a.signals, 6, 200) }))
    .filter((a) => a.name && a.description && isGrounded(`${a.description} ${a.signals.join(" ")}`, fset));
  const summaryRules = nPages
    ? `${c.brand} ${c.category ? `(${c.category}) ` : ""}— read from ${nPages} page(s) of ${str(pack.brand_url) || c.brand_url}${demoTag}. ` +
      `${products.length ? `Products found: ${prodOut.slice(0, 4).map((p) => p.name + ("price" in p ? ` (${cash(p.price, p.currency, false)})` : "")).join(", ")}. ` : "No product pages were identified. "}` +
      `${paths.length ? `Main conversion path: ${str(paths[0].path, 180)}. ` : "No conversion path was found in the HTML. "}` +
      `Tags found: ${[has("ga4") && "GA4", has("gtm") && "GTM", has("meta_pixel") && "Meta Pixel", has("google_ads") && "Google Ads"].filter(Boolean).join(", ") || "none"}. ` +
      `This summary is assembled from crawl facts; no model interpreted the copy.`
    : `${c.brand}'s website could not be read (${crawlGaps[0] ?? "no reason recorded"}). Nothing about its positioning, products or tracking is known from this step.`;
  const mSummary = str(j?.summary, 1200);
  const mPositioning = str(j?.positioning, 600);
  const mTone = str(j?.tone, 500);
  const mCycle = str(cat.purchase_cycle, 400);
  const dynamics = j ? tagged(cat.dynamics, 7) : [];
  const seasonality = j ? tagged(cat.seasonality, 5) : [];
  const usps = j ? take(j.usps, 8, 240) : [];
  const implM = j ? take(j.performance_implications, 9, 400) : [];
  const gapsM = j ? strs(j.gaps, 8, 300) : [];
  // The brand & strategy section: the model's, every figure checked against the facts — else assembled from the facts.
  const st = rec(j?.strategy);
  const mSituation = str(st.situation, 1200), mLink = str(st.objective_link, 600);
  const sPillars = j ? take(st.pillars, 5, 300) : [], sDiff = j ? take(st.differentiation, 5, 300) : [], sPri = j ? take(st.priorities, 7, 300) : [], sWatch = j ? take(st.watch_outs, 5, 300) : [];
  const stratModel = !!(mSituation && isGrounded(mSituation, fset));
  const situationRules = [
    wiki.title ? `Wikipedia (“${str(wiki.title, 120)}”): ${(str(wiki.lead, 2000).match(/^.{0,500}[.!?](?=\s|$)/)?.[0] ?? str(wiki.lead, 500) + "…")}` : "",
    news.length ? `${news.length} recent news headline(s) name the brand; the latest: “${str(news[0].title, 180)}” (${str(news[0].source, 60)}${news[0].date ? `, ${str(news[0].date)}` : ""}).` : "",
    apps.length ? `App Store: ${apps.slice(0, 2).map((a) => `${str(a.name, 80)}${num(a.rating) != null ? ` — rated ${num(a.rating)} from ${int(a.ratings)} ratings` : ""}`).join("; ")}.` : "",
    stratDoc ? `The client's brand & strategy document (${stratDoc.filename}): ${str(rec(stratDoc.analysis).summary, 600) || "uploaded; no summary was extracted from it"}` : "",
  ].filter(Boolean).join(" ") || "not available — nothing about the brand's current situation was found online, on the site or in an uploaded document.";
  const strategy = {
    based_on: stratDoc ? `the uploaded document ${stratDoc.filename}` : researched ? `online research${nPages ? " and the site crawl" : ""}` : nPages ? "the site crawl only (online research found nothing)" : "nothing — no source could be read",
    written_by: stratModel ? "model reading, every figure checked against the facts" : "assembled from the facts, no model reading",
    objective: c.objective || "not stated in the brief",
    situation: stratModel ? mSituation : situationRules,
    objective_link: mLink && isGrounded(mLink, fset) ? mLink : "Not assessed without a model reading — the Objective agent turns the objective into targets.",
    pillars: sPillars.length ? sPillars : (usps.length ? usps : rulesUsps).slice(0, 3),
    differentiation: sDiff,
    priorities: sPri.length ? sPri : impl.slice(0, 4),
    watch_outs: sWatch,
  };
  if (dropped) ctx.log(`${dropped} model statement(s) carried a figure that is not in the crawl facts and were dropped`);

  const output = {
    summary: mSummary && isGrounded(mSummary, fset) ? mSummary : summaryRules,
    category: {
      name: c.category || "not stated in the brief",
      dynamics: [...dynRules, ...dynamics].slice(0, 10),
      seasonality: seasonality.length ? seasonality : [],
      purchase_cycle: mCycle && isGrounded(mCycle, fset) ? mCycle : cycleRules,
      peers: peers.map((p) => ({ name: str(p.name), url: str(p.url, 200), title: str(p.title, 160), ctas: strs(p.ctas, 6, 60), prices: recs(p.prices).map((x) => str(x.text)).slice(0, 4), tags: strs(p.tags, 20), lead_forms: num(p.lead_forms) ?? 0, source: str(p.source) || "crawl" })),
    },
    positioning: mPositioning && isGrounded(mPositioning, fset) ? mPositioning : positioningRules,
    products: prodOut,
    usps: usps.length ? usps : rulesUsps,
    usps_basis: usps.length ? "model reading of the site copy" : "headings quoted from the site",
    audiences: mAud.length >= 2 ? mAud : audRules,
    audiences_basis: mAud.length >= 2 ? "model reading of the site facts" : "inferred from site structure and tags (no model)",
    tone: mTone && isGrounded(mTone, fset) ? mTone : toneRules,
    site: {
      url: str(pack.brand_url) || c.brand_url, pages_crawled: nPages, method: str(pack.method) || "none", is_demo_fixture: !!c.is_demo,
      tracking: { ga4: has("ga4"), gtm: has("gtm"), meta_pixel: has("meta_pixel"), google_ads: has("google_ads"), other: other.map((o) => str(o.name)) },
      tracking_ids: { ga4: ids("ga4"), gtm: ids("gtm"), meta_pixel: ids("meta_pixel"), google_ads: ids("google_ads") },
      tracking_pages: rec(site.tracking_pages), tracking_notes: strs(site.tracking_notes, 4, 300), ad_platforms_tagged: strs(site.ad_platforms_tagged, 12),
      conversion_paths: paths.map((p) => str(p.path, 240)),
      conversion_path_rows: paths.map((p) => ({ type: str(p.type), path: str(p.path, 240), clicks_from_home: num(p.clicks_from_home), fields: num(p.fields), url: str(p.url, 300) })),
      landing_page: { url: str(lp.url, 300) || c.landing_url || "", found: lp.found === true, title: str(lp.title, 200), h1: str(lp.h1, 200), cta: strs(lp.cta, 8, 60), form_fields: num(lp.form_fields), form_field_names: strs(lp.form_field_names, 12, 40),
        word_count: num(lp.word_count), tracking_on_page: strs(lp.tracking_on_page, 12), issues: lpIssues },
      key_pages: Object.fromEntries(Object.entries(keyPages).map(([k, v]) => [k, recs(v).slice(0, 6).map((p) => ({ url: str(p.url, 300), title: str(p.title, 120) }))])),
      social, contact: { phones: strs(contact.phones, 4), emails: strs(contact.emails, 4), whatsapp: strs(contact.whatsapp, 2, 200).length > 0 },
      forms, top_ctas: recs(site.top_ctas).slice(0, 12).map((x) => ({ text: str(x.text, 60), pages: num(x.pages) ?? 0 })), schema_types: strs(site.schema_types, 20, 40),
      price_band: recs(site.price_band), link_graph: rec(site.link_graph), words_total: num(site.words_total),
      page_kinds: pages.reduce<Record<string, number>>((a, p) => ((a[str(p.kind) || "other"] = (a[str(p.kind) || "other"] ?? 0) + 1), a), {}),
      pages: pages.slice(0, 40).map((p) => ({ url: str(p.url, 300), kind: str(p.kind), title: str(p.title, 120), words: num(p.word_count) ?? 0, ctas: strs(p.ctas, 4, 50), forms: recs(p.forms).length, inlinks: num(p.inlinks) ?? 0 })),
    },
    performance_implications: [...new Set([...implM, ...impl])].slice(0, 12),
    gaps: [...new Set([...gapsRules, ...strs(research.gaps, 10, 400), ...gapsM, seasonality.length ? "" : "Category seasonality was not assessed in this step (no model reading) — the Budget agent applies the calendar."])].filter(Boolean).slice(0, 18),
    strategy,
    research: {
      ran: research.ran === true, skipped_because: stratDoc ? `a brand & strategy document was uploaded (${stratDoc.filename})` : null, official_site: str(research.official_site, 300) || null,
      wikipedia: wiki.title ? { title: str(wiki.title, 200), url: str(wiki.url, 300), lead: str(wiki.lead, 1800), facts: Object.fromEntries(Object.entries(rec(wiki.infobox)).slice(0, 20).map(([k, v]) => [k, str(v, 240)])) } : null,
      news: news.slice(0, 15).map((x) => ({ title: str(x.title, 240), source: str(x.source, 80), date: str(x.date, 10) || null, url: str(x.url, 500) })),
      apps: apps.map((a) => ({ name: str(a.name, 120), seller: str(a.seller, 120), rating: num(a.rating), ratings: num(a.ratings), url: str(a.url, 300) })),
      sources: recs(research.sources).map((s) => ({ name: str(s.name, 60), url: str(s.url, 500), method: str(s.method, 20), status: str(s.status, 20), items: num(s.items) ?? 0, note: str(s.note, 300) || null })),
      gaps: strs(research.gaps, 10, 400), notes: strs(research.notes, 10, 300),
    },
    sources: [...recs(pack.sources).slice(0, 40).map((s) => ({ url: str(s.url, 300), title: str(s.title, 140) })),
      ...(wiki.title ? [{ url: str(wiki.url, 300), title: `Wikipedia — ${str(wiki.title, 120)}` }] : []), ...news.slice(0, 8).map((x) => ({ url: str(x.url, 300), title: `${str(x.source, 60)}: ${str(x.title, 120)}` }))],
    coverage: { sources: recs(cov.sources), gaps: crawlGaps, notes: strs(cov.notes, 8, 300) },
    dropped_model_statements: dropped,
  };

  // ── 4. the document ──
  const o = output;
  const yes = (b: boolean, idl: string[]) => (b ? `Found${idl.length ? ` — ${idl.join(", ")}` : " (id not exposed)"}` : "Not found in page HTML");
  const md = [
    `# Brand & category — ${c.brand}`,
    c.is_demo ? "> **Demo brand.** The site below is a bundled synthetic fixture, parsed by the same code that reads a live site. Peer facts and the online research (Wikipedia, news, App Store) are synthetic too." : "",
    mode === "rules" && nPages ? "> Written from the crawl facts alone — no model read the copy. Interpretive sections (positioning, audiences, tone) are therefore limited to what can be quoted or counted." : "",
    `## Summary\n${o.summary}`,
    `## Brand & strategy for this campaign\n_Based on ${strategy.based_on}; ${strategy.written_by}._\n\n**Objective:** ${strategy.objective}\n\n### Where the brand stands\n${strategy.situation}\n\n### How the objective is won\n${strategy.objective_link}\n\n` +
      `### Message pillars\n${bullets(strategy.pillars) || "not available"}\n\n### How to stand apart\n${bullets(strategy.differentiation) || (stratModel ? "Nothing in the facts sets the brand apart from the peers read." : "Not assessed without a model reading.")}\n\n` +
      `### What the plan must do\n${bullets(strategy.priorities) || "not available"}\n\n### Watch-outs\n${bullets(strategy.watch_outs) || (stratModel ? "None found in the facts." : "Not assessed without a model reading.")}`,
    stratDoc ? "" : `## What the wider web says\n` + (o.research.ran ? [
      o.research.wikipedia ? `**Wikipedia — [${o.research.wikipedia.title}](${o.research.wikipedia.url})**\n\n${o.research.wikipedia.lead}\n\n` + mdTable(["Fact", "Value"], Object.entries(o.research.wikipedia.facts).slice(0, 12)) : `No Wikipedia article about ${c.brand} was found.`,
      o.research.news.length ? `**Recent news headlines naming ${c.brand}**\n\n` + mdTable(["Date", "Source", "Headline"], o.research.news.map((x) => [x.date, x.source, x.url ? `[${x.title}](${x.url})` : x.title])) : `No recent news headline names ${c.brand}.`,
      o.research.apps.length ? `**App Store**\n\n` + mdTable(["App", "Publisher", "Rating", "Ratings"], o.research.apps.map((a) => [a.name, a.seller, a.rating, a.ratings == null ? null : int(a.ratings)])) : "",
      `**Sources tried** (Scrapy, robots.txt obeyed; Selenium for a page that refused the crawler)\n\n` + mdTable(["Source", "Read by", "Result"], o.research.sources.map((s) => [s.name, s.method, s.status === "read" ? `${s.items} ${s.name === "Wikipedia" ? "fact(s) from its info box" : s.name === "App Store" ? "listing(s)" : "headline(s)"}${s.note ? ` — ${s.note}` : ""}` : `not read — ${s.note || "no reason recorded"}`])),
    ].filter(Boolean).join("\n\n") : bullets(o.research.gaps) || "Online research did not run."),
    `## At a glance\n` + mdTable(["", ""], [
      ["Website", o.site.url || "—"], ["Pages read", `${nPages} (${o.site.method})`], ["Category", o.category.name], ["Geography", c.geography || "—"],
      ["Products found", String(o.products.length)], ["Product price band", band ? `${cash(band.min, str(band.currency) || cur, false)} – ${cash(band.max, str(band.currency) || cur, false)} (${str(band.basis)})` : "—"],
      ["Lead forms", forms.lead != null ? `${int(forms.lead)}${num(forms.max_lead_fields) != null ? ` (largest: ${int(forms.max_lead_fields)} fields)` : ""}` : "—"],
      ["Ad platforms tagged", o.site.ad_platforms_tagged.join(", ") || "none found"],
    ]),
    `## Positioning\n${o.positioning}`,
    o.products.length ? `## Products and prices\n` + mdTable(["Product", "Price", "Where it was read"], o.products.map((p) => [p.name, "price" in p ? cash(p.price, p.currency, false) : "—", p.note || "—"])) : `## Products and prices\nNo product could be identified from the pages read.`,
    `## What the brand leads with\n_${o.usps_basis}_\n\n${bullets(o.usps) || "Nothing to quote — the site could not be read."}`,
    `## Category: ${o.category.name}\n### Dynamics\n${bullets(o.category.dynamics) || "not available"}\n\n### Seasonality\n${bullets(o.category.seasonality) || "Not assessed in this step."}\n\n### Purchase cycle\n${o.category.purchase_cycle}`,
    o.category.peers.length ? `### Category peers read\n` + mdTable(["Peer", "Headline", "Calls to action", "Prices seen", "Tags"], o.category.peers.map((p) => [p.name, p.title || "—", p.ctas.slice(0, 3).join(", ") || "—", p.prices.join(", ") || "—", p.tags.map(tagLabel).join(", ") || "none found"])) : "",
    `## Audiences\n_${o.audiences_basis}_\n\n` + (o.audiences.length ? o.audiences.map((a) => `**${a.name}** — ${a.description}${a.signals.length ? `\n${bullets(a.signals.map((s) => `Signal: ${s}`))}` : ""}`).join("\n\n") : "not available"),
    `## Tone of voice\n${o.tone}`,
    `## Site and measurement readiness\n` + mdTable(["Tag", "Status", "Pages carrying it"], [
      ["Google Analytics 4", yes(o.site.tracking.ga4, o.site.tracking_ids.ga4), has("ga4") ? `${int(o.site.tracking_pages.ga4)} of ${nPages}` : "—"],
      ["Google Tag Manager", yes(o.site.tracking.gtm, o.site.tracking_ids.gtm), has("gtm") ? `${int(o.site.tracking_pages.gtm)} of ${nPages}` : "—"],
      ["Meta Pixel", yes(o.site.tracking.meta_pixel, o.site.tracking_ids.meta_pixel), has("meta_pixel") ? `${int(o.site.tracking_pages.meta_pixel)} of ${nPages}` : "—"],
      ["Google Ads tag", yes(o.site.tracking.google_ads, o.site.tracking_ids.google_ads), has("google_ads") ? `${int(o.site.tracking_pages.google_ads)} of ${nPages}` : "—"],
      ...other.map((x) => [tagLabel(str(x.name)), `Found${strs(x.ids).length ? ` — ${strs(x.ids).join(", ")}` : ""}`, `${int(x.pages)} of ${nPages}`]),
    ]) + (o.site.tracking_notes.length ? `\n\n${o.site.tracking_notes.map((n) => `_${n}_`).join("\n\n")}` : ""),
    `## Conversion paths\n${bullets(o.site.conversion_paths) || "No conversion path was found in the HTML of the pages read."}`,
    `## Landing page audit\n` + (o.site.landing_page.found
      ? mdTable(["", ""], [["URL", o.site.landing_page.url], ["Headline (H1)", o.site.landing_page.h1 || "none"], ["Calls to action", o.site.landing_page.cta.join(", ") || "none found"],
          ["Form fields", o.site.landing_page.form_fields ? `${o.site.landing_page.form_fields} (${o.site.landing_page.form_field_names.join(", ")})` : "no form on the page"],
          ["Words of copy", int(o.site.landing_page.word_count)], ["Tags on this page", o.site.landing_page.tracking_on_page.map(tagLabel).join(", ") || "none found"]]) +
        `\n\n**Issues found by the checks**\n${bullets(lpIssues) || "None of the automated checks failed."}`
      : bullets(lpIssues) || "No landing page was read."),
    `## What this means for the campaign\n${bullets(o.performance_implications) || "not available"}`,
    `## Gaps and caveats\n${bullets(o.gaps)}`,
    o.sources.length ? `## Sources\n${bullets(o.sources.slice(0, 15).map((s) => `[${s.title || s.url}](${s.url})`))}${o.sources.length > 15 ? `\n- …and ${o.sources.length - 15} more pages` : ""}` : "",
  ].filter(Boolean).join("\n\n");

  return { output, markdown: md, mode };
}
