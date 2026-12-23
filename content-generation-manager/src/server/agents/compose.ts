import "server-only";
import { HUMAN_PASS, kindOf, SIMILARITY_LIMIT, type ContentKind } from "@/lib/content";
import type { TaskKey } from "../llm";
import type { AgentCtx } from "./types";
import { allowList, asNum, asStr, briefBlock, clip, englishOf, obj, objList, pool, prior, strList, tryPy, wordCount } from "./shared";
import { construction, itemsOf, type Item } from "./items";
import type { OutputMeta } from "./outputs";

export const SOCIAL_KINDS: ContentKind[] = ["social", "linkedin", "calendar"];
export const LONG_KINDS: ContentKind[] = ["website", "blog", "landing", "cluster", "authority"];

export type Draft = { title: string; body: string; meta: OutputMeta };
export type Pack = Awaited<ReturnType<typeof buildPack>>;

/** Everything the upstream agents learned, shaped once for the writing and refining agents. */
export async function buildPack(ctx: AgentCtx) {
  const c = ctx.campaign;
  const kind = kindOf(c.content_kind);
  const social = SOCIAL_KINDS.includes(kind.key);
  const brand = prior(ctx, "brand"), past = prior(ctx, "past"), objective = prior(ctx, "objective"), algo = prior(ctx, "algorithms");
  const kw = prior(ctx, "keywords"), comp = prior(ctx, "competitors"), seo = prior(ctx, "seo"), products = prior(ctx, "products");
  const plan = obj(kw.plan);
  const items = itemsOf(ctx);
  const rules = await tryPy<Record<string, unknown>>(ctx, "gate_rules", { kind: kind.key, platform: items[0]?.platform }, 60_000);
  const voice = (social ? past.social_voice : null) ?? brand.voice ?? null;
  // The fact table: figures the brand's own pages state, with their source, and the ones nearest each output's subject.
  const picked = await tryPy<{ facts: Record<string, { id: string; text: string; url: string }[]>; total: number; figures: number }>(ctx, "fact_pick", {
    cache_dir: ctx.cacheDir, n: 10, queries: items.map((i) => ({ idx: i.idx, text: `${i.topic} ${i.angle ?? ""} ${i.reader_question ?? ""} ${i.primary ?? ""} ${(i.secondary ?? []).join(" ")}` })),
  }, 120_000);
  const allow = allowList(c, [...objList(obj(plan.groups).primary, 60), ...objList(obj(plan.groups).secondary, 200), ...objList(obj(plan.groups).long_tail, 200)].map((k) => asStr(k.keyword, 200)));
  return {
    kind, social, items, rules: obj(rules), voice, allow,
    facts: picked?.facts ?? {}, factFigures: picked?.figures ?? 0,
    banned: c.content_spec?.must_avoid ?? [],
    english: englishOf(c),
    wordTarget: c.content_spec?.word_count ?? kind.defaultWords,
    brandRead: obj(brand.read), profile: obj(brand.profile), samples: objList(brand.samples, 4),
    pastRead: obj(past.read), socialTop: objList(obj(past.social).top, 6),
    objective, algo,
    density: obj(plan.density), placements: objList(plan.placements, 20), allocation: objList(plan.allocation, 60), natural: objList(kw.natural, 80),
    compItems: objList(comp.items, 60), cliches: strList(comp.category_cliches, 20), differentiators: strList(comp.differentiators, 12), coverage: objList(obj(comp.map).coverage, 60),
    requirements: obj(seo.requirements), interlinks: objList(seo.interlinks, 60), faqCandidates: objList(seo.faq_candidates, 60), seoRead: obj(seo.read),
    picks: objList(products.picks, 60),
    platformLimits: obj(algo.platform_limits),
  };
}

const byIdx = (list: Record<string, unknown>[], idx: number) => list.find((x) => Number(x.idx) === idx);

/** The standing brief every writing and rewriting model works under: how people write, and what gives a machine away. */
export function writerSystem(p: Pack, ctx: AgentCtx): string {
  const c = ctx.campaign;
  const prof = p.profile, person = obj(prof.person), rd = obj(prof.readability);
  const never = strList(p.rules.never_use, 120, 60), avoid = strList(p.rules.avoid, 140, 60);
  const measured = prof.enough === false || !prof.pages ? "" :
    `Measured from the brand's own pages: sentences average ${asNum(prof.sentence_len_mean)?.toFixed(1) ?? "?"} words (variation ${asNum(prof.sentence_len_cv)?.toFixed(2) ?? "?"}), Flesch reading ease ${asNum(rd.flesch)?.toFixed(0) ?? "?"}, ${(asNum(prof.contraction_rate) ?? 0).toFixed(1)} contractions, ${(asNum(person.second) ?? 0).toFixed(1)} uses of "you / your" and ${(asNum(person.first_plural) ?? 0).toFixed(1)} of "we / our" per 100 words, spelling ${asStr(prof.spelling) || "unknown"}. Stay close to these unless the brief's tone says otherwise.`;
  return [
    `You are a senior ${p.social ? "social media writer" : c.content_kind === "copywriting" ? "copywriter" : "writer and editor"} who has written for ${c.category} brands for years. You are writing as ${c.brand}. A reader must not be able to tell a machine was involved, because the writing is specific, uneven and plainly said, the way a person who knows the subject writes.`,
    `TRUTH. Use only facts, figures, product names, prices and claims that are in the material you are given. Never invent a statistic, a study, a quote, a customer, a date or a credential. If a fact you would like is not supplied, write around it. Never leave a placeholder such as [insert] or XX.`,
    `HOW A PERSON WRITES (follow all of it):
- Say the specific thing. Name the object, the place, the amount, the step. A general sentence that could sit in any brand's content must be cut or made specific.
- Vary sentence length on purpose: some under six words, most between eight and twenty-two, a few long ones that carry a list or an aside. Never three sentences of similar length in a row, and never two in a row starting with the same word.
- Paragraphs are different sizes. One or two sentences sometimes, five sometimes. Sections are different sizes too.
- Use the plain word over the inflated one (use, help, show, start), but keep the brand's own vocabulary and the exact names of things: its measured word length and reading ease below are the target, not the simplest possible text.
- Take a position where the material supports one. Leave out hedges stacked on hedges.
- Start in the subject. No warm-up sentence, no restating the title, no "in today's world".
- End when the content ends. No summary paragraph, no "in conclusion", no sign-off that repeats the piece.
- Headings are short plain labels of what the section says, not all in one grammatical pattern, with no colon subtitles.
- Use lists only where the content is a real list. Never bullets that each begin with a bold lead-in and a colon.
- Punctuation: commas and full stops. No em dashes at all (use a comma, a full stop or brackets). No semicolons unless joining two short related clauses. One exclamation mark at most, and only in social copy.
${p.social ? "- Emoji only if the brand's own past posts use them, at most one or two, never as bullet markers or at the start of lines. Hashtags few and specific." : "- No emoji anywhere."}`,
    `WHY MACHINE TEXT IS RECOGNISABLE. A language model picks the most probable next phrase, so across millions of outputs the same safe words, the same three-part lists, the same "not just X but Y" turns and the same even rhythm come up again and again. Readers and detectors have learned that fingerprint. Each pattern below is that fingerprint. Do not produce any of them:
${objList(p.rules.why_ai_is_predictable, 16).map((w) => `- ${asStr(w.pattern, 160)} → instead: ${asStr(w.instead, 200)}`).join("\n")}
${strList(p.rules.constructions, 24, 200).map((s) => `- ${s}`).join("\n")}`,
    never.length ? `NEVER USE these words or phrases (any form): ${never.join(", ")}.` : "",
    avoid.length ? `AVOID (use only if it is the literal, plain meaning): ${avoid.join(", ")}.` : "",
    p.cliches.length ? `CATEGORY CLICHÉS every competitor uses, not to be used: ${p.cliches.join("; ")}.` : "",
    p.banned.length ? `THE BRAND NEVER SAYS: ${p.banned.join("; ")}.` : "",
    `BRAND VOICE. ${asStr(p.brandRead.voice_summary, 900)}\n${strList(p.brandRead.voice_rules, 12, 300).map((r) => `- ${r}`).join("\n")}\n${measured}${measured ? `\nThese numbers are measured from ${asStr(obj(p.voice)._basis, 120) || "the brand's own pages"} and your text is scored against them. Write to them: the same sentence length and variation, the same reading ease (do not write simpler or shorter-worded than the brand does), the same share of questions, and "you", "we" and contractions about as often as the brand uses them. Where they differ from the general habits above, the brand's numbers win. Two exceptions hold whatever the brand does: no em dashes, and no exclamation marks outside social copy.` : ""}`,
    p.samples.length ? `HOW THE BRAND ITSELF WRITES (excerpts from its site, for ear only; do not copy sentences):\n${p.samples.map((s) => `"${asStr(s.excerpt, 380)}"`).join("\n")}` : "",
    c.content_spec?.tone && !/brand's own voice/i.test(c.content_spec.tone) ? `TONE ASKED FOR IN THE BRIEF: ${c.content_spec.tone}.` : "",
    c.content_spec?.regional_voice ? `REGIONAL VOICE: write as a native of this voice would, with its idiom and references, never as a caricature: ${c.content_spec.regional_voice}.` : "",
    `ENGLISH: ${p.english} spelling and usage throughout.`,
    `KEYWORDS, when given, go in as part of normal sentences. If a keyword is ungrammatical as typed, use the supplied natural form. Never repeat a keyword in consecutive sentences, never bend a sentence to fit one, never bold a keyword.`,
  ].filter(Boolean).join("\n\n");
}

/** What the reply must look like for this kind of content. Tagged, so long markdown never has to survive JSON escaping. */
export function formatSpec(p: Pack, it: Item): string {
  const k = p.kind.key;
  const req = p.requirements;
  const rng = (v: unknown, unit: string) => { const o = obj(v); return o.min != null ? `${o.min}-${o.max} ${unit}` : ""; };
  const lim = obj(p.platformLimits[it.platform ?? ""]);
  if (p.social)
    return `Reply in exactly this shape and nothing else:
<title>a five-to-eight word internal name for this post (not published)</title>
<meta>{"platform": "${it.platform}", "format": "single image | carousel | reel/short video | text post | story | poll | document — the one that suits the idea", "hook": "the first line exactly as it appears in the post", "hashtags": ["${asStr(lim.hashtags_suggested) || "0-5"} specific tags without #, or none"], "cta": "the closing invitation as written, or ''", "visual_direction": "what the image or video shows, in one or two plain sentences"${it.scheduled_date ? `, "scheduled_date": "${it.scheduled_date}"` : ""}}</meta>
<body>
the post text exactly as it would be published (no hashtags in the body${lim.post_chars || lim.caption_chars ? `; under ${lim.post_chars ?? lim.caption_chars} characters` : ""})
</body>`;
  if (k === "meta")
    return `Reply in exactly this shape and nothing else:
<title>${it.page ?? it.label}</title>
<meta>{"page": "${it.page ?? ""}", "meta_title": "${rng(req.meta_title, "characters") || "45-60 characters"}, primary keyword near the start, reads as a title a person would click", "meta_description": "${rng(req.meta_description, "characters") || "130-158 characters"}, a plain sentence or two that says what the page gives", "h1": "the on-page heading, different from the meta title", "slug": "lower-case-hyphenated, at most 6 words", "alt_texts": [{"image": "which image (hero, product shot, …)", "alt": "what the image shows, in under 125 characters, keyword only if it is truly what is shown"}]}</meta>
<body>
One short paragraph (40-70 words) saying why this title and description suit the page and the search intent.
</body>`;
  if (LONG_KINDS.includes(k))
    return `Reply in exactly this shape and nothing else:
<title>the headline as published</title>
<meta>{"meta_title": "${rng(req.meta_title, "characters") || "45-60 characters"}", "meta_description": "${rng(req.meta_description, "characters") || "130-158 characters"}", "slug": "lower-case-hyphenated, at most 6 words", "h1": "same as the first line of the body without the #", "faqs": [{"q": "question exactly as in the body", "a": "answer exactly as in the body"}], "alt_texts": [{"image": "which image and what it shows", "alt": "alt text under 125 characters"}], "infographic": {"title": "", "points": ["3-6 short data or step points taken from the piece"]}}</meta>
<body>
Markdown. First line "# " + the H1. Then the piece with "## " sections${obj(req.h2).min != null ? ` (${obj(req.h2).min}-${obj(req.h2).max} of them)` : ""}. ${obj(req.faq).min ? `Near the end a section "## Questions people ask" with ${obj(req.faq).min}-${obj(req.faq).max} questions as "### " headings, each answered directly without repeating the question.` : ""} Internal links and the product link as normal markdown links inside sentences.
</body>`;
  return `Reply in exactly this shape and nothing else:
<title>the title or subject line as published</title>
<meta>{"format": "${it.format ?? p.kind.label}"}</meta>
<body>
Markdown, ready to use as it is.
</body>`;
}

/**
 * The body comes before the metadata in every reply: if the model runs out of room, what is lost is metadata that
 * code can rebuild, never the text itself.
 */
export const bodyFirst = (spec: string) => spec.replace(/(<meta>[^\n]*<\/meta>)\n(<body>[\s\S]*<\/body>)/, "$2\n$1");

/**
 * Read a model's reply into a draft. Models do not always keep the tags: this accepts escaped tags, tags with
 * attributes or in capitals, a missing closing tag, a reply cut short, code fences, and a reply with no tags at
 * all (then the reply itself is the text). It returns null only when there is no usable text.
 */
export function parseTagged(raw: string): Draft | null {
  let text = String(raw ?? "").replace(/&lt;(\/?)(title|meta|body)&gt;/gi, "<$1$2>").replace(/<(\/?)\s*(title|meta|body)\b[^>]*>/gi, (_m, sl: string, t: string) => `<${sl}${t.toLowerCase()}>`);
  text = text.replace(/^\s*```[a-z]*\n/i, "").replace(/\n```\s*$/, "");
  const grab = (tag: string) => text.match(new RegExp(`<${tag}>([\\s\\S]*?)</${tag}>`))?.[1]?.trim() ?? "";
  let body = grab("body");
  if (!body) {
    // Opened but never closed (cut short, or the closing tag forgotten): everything up to the next tag block.
    const m = text.match(/<body>([\s\S]*)$/);
    if (m) body = m[1].split(/<meta>|<title>/)[0].trim();
  }
  if (!body) {
    // No body tag at all: the reply, without the title and metadata blocks, is the text.
    const rest = text.replace(/<title>[\s\S]*?<\/title>/g, "").replace(/<meta>[\s\S]*?(<\/meta>|$)/g, "").replace(/<\/?(title|meta|body)>/g, "").trim();
    // …unless it is a refusal or an apology rather than content.
    const refusal = /^(i[’']?m (sorry|unable|not able)|i am (sorry|unable|not able)|i can(not|[’']t)|sorry[,. ]|as an ai\b|i apologi[sz]e)/i.test(rest);
    if (!refusal && rest.split(/\s+/).filter(Boolean).length >= 8) body = rest;
  }
  if (!body) return null;
  let meta: OutputMeta = {};
  const rawMeta = grab("meta") || (text.match(/<meta>([\s\S]*)$/)?.[1] ?? "").split(/<body>|<title>/)[0].trim();
  if (rawMeta) {
    try { meta = obj(JSON.parse(rawMeta.replace(/^```(?:json)?/i, "").replace(/```$/, "").trim())) as OutputMeta; } catch {
      try { const m = rawMeta.match(/\{[\s\S]*\}/); if (m) meta = obj(JSON.parse(m[0])) as OutputMeta; } catch {}
    }
  }
  body = body.replace(/^```(?:markdown|md)?\n/i, "").replace(/\n```$/, "").replace(/<\/?body>/g, "").trim();
  const title = grab("title").replace(/^["']|["']$/g, "") || (body.match(/^#\s+(.+)$/m)?.[1] ?? "").trim() || body.split("\n")[0].replace(/^[#*\s]+|[*\s]+$/g, "").slice(0, 120);
  return { title: title.slice(0, 300), body, meta };
}

/**
 * Ask for a draft and read it; when a reply cannot be read (empty, or metadata only), ask again — up to three
 * times in all, each time with more room and a plainer instruction. The writer fails only if all three do.
 */
export async function askDraft(ctx: AgentCtx, o: { task: TaskKey; system: string; prompt: string; maxTokens: number; what: string; cache?: boolean }): Promise<{ draft: Draft; model: string } | "no-model" | null> {
  let answered = false;
  for (let attempt = 1; attempt <= 3; attempt++) {
    if (ctx.stopped()) break;
    const r = await ctx.llm({
      task: o.task, system: o.system, cache: o.cache, maxTokens: Math.min(20000, Math.round(o.maxTokens * (1 + 0.5 * (attempt - 1)))),
      prompt: attempt === 1 ? o.prompt : `${o.prompt}\n\nIMPORTANT: your last reply could not be used because it held no text between <body> and </body>. Write the <body> block FIRST and in full, close it with </body>, and only then add the one-line <meta> block. Keep the metadata short.`,
    });
    if (!r) continue;
    answered = true;
    const draft = parseTagged(r.text);
    if (draft) { if (attempt > 1) ctx.log(`${o.what}: readable on attempt ${attempt}`); return { draft, model: r.model }; }
    ctx.log(`${o.what}: the reply held no usable text (${r.text.length} characters) — asking again (${attempt} of 3)`);
  }
  return answered ? null : "no-model";
}

/** The per-output brief: what this one is, how it is built, what it must carry. */
export function itemBrief(p: Pack, ctx: AgentCtx, it: Item) {
  const alloc = byIdx(p.allocation, it.idx);
  const comp = byIdx(p.compItems, it.idx), cov = byIdx(p.coverage, it.idx);
  const links = objList(byIdx(p.interlinks, it.idx)?.links, 5).map((l) => ({ url: asStr(l.url, 500), anchor: asStr(l.anchor, 120), title: asStr(l.title, 120) }));
  const faqPick = strList(byIdx(objList(p.seoRead.items, 60), it.idx)?.faq_pick, 6, 200);
  const faqs = faqPick.length ? faqPick : strList(byIdx(p.faqCandidates, it.idx)?.questions, 6, 200);
  const pick = byIdx(p.picks, it.idx);
  const product = pick && asStr(pick.url) ? { name: asStr(pick.product, 200), url: asStr(pick.url, 600), where: asStr(pick.where, 200), how: asStr(pick.how, 300) } : null;
  const kws = [it.primary, ...(it.secondary ?? []), ...(it.long_tail ?? [])].filter((x): x is string => !!x);
  const natural = p.natural.filter((n) => kws.includes(asStr(n.keyword, 200))).map((n) => ({ keyword: n.keyword, write_as: n.forms, skip: n.skip || undefined }));
  const cons = construction(it.idx, p.social);
  const target = p.kind.key === "meta" ? null : p.wordTarget;
  return {
    alloc: alloc ?? null, cons, links, faqs, product, target,
    blueprint: { construction: cons, topic: it.topic, angle: it.angle ?? null, platform: it.platform ?? null, format: it.format ?? null, page: it.page ?? null, scheduled_date: it.scheduled_date ?? null,
      keywords: { primary: it.primary ?? null, secondary: it.secondary ?? [], long_tail: it.long_tail ?? [] }, product, links, faqs, word_target: target,
      beat: comp ? { competing: asStr(comp.competing, 400), with: asStr(comp.beat_it_with, 400) } : null },
    text: `THIS OUTPUT: #${it.idx} of ${p.items.length} — ${it.label}
Subject: ${it.topic}${it.angle ? `\nAngle: ${it.angle}` : ""}${it.reader_question ? `\nThe reader's question: ${it.reader_question}` : ""}${it.platform ? `\nPlatform: ${it.platform}` : ""}${it.format ? `\nFormat: ${it.format}` : ""}${it.scheduled_date ? `\nGoes out on: ${it.scheduled_date}` : ""}
${target ? `Length: ${target} words (stay within 8% either way).` : ""}

HOW THIS ONE IS BUILT (it must not resemble the other outputs in shape):
- Opening: ${cons.opening}
- Structure: ${cons.structure}
- Close: ${cons.closing}
- Rhythm: ${cons.rhythm}
- Point of view: ${cons.pov}

${kws.length ? `KEYWORDS FOR THIS OUTPUT
Primary: ${it.primary ?? "none"}${alloc ? ` — use ${clip(obj(obj(alloc.uses)[it.primary ?? ""]), 80) }` : ""}
Secondary: ${(it.secondary ?? []).join("; ") || "none"}
Long tail: ${(it.long_tail ?? []).join("; ") || "none"}
Uses per keyword (min-max): ${clip(alloc?.uses ?? {}, 1500)}
Where they go: ${clip(p.placements.map((x) => ({ place: x.place, groups: x.groups, rule: x.rule })), 2200, 14)}
Natural forms: ${clip(natural, 1800, 20)}` : "No keywords are planned for this output: write to the subject."}

${comp ? `WHAT IT COMPETES WITH: ${asStr(comp.competing, 500)}\nBeat it with: ${asStr(comp.beat_it_with, 500)}\nDo not repeat: ${strList(comp.do_not_repeat, 8, 200).join("; ")}\nInclude: ${strList(comp.include, 8, 200).join("; ")}` : cov ? `Competing pages found: ${clip(objList(cov.competitors, 3).map((x) => ({ site: x.label, title: x.title, words: x.words })), 700)}` : ""}
${(p.facts[String(it.idx)] ?? []).length ? `VERIFIED FACTS from the brand's own pages (quote figures exactly as written here; a price, percentage, weight, ratio, year or count that is neither here nor in the brief must not be stated at all):\n${(p.facts[String(it.idx)] ?? []).map((f) => `- ${f.text}`).join("\n")}` : ""}
${links.length ? `INTERNAL LINKS to place inside sentences (use the anchor wording naturally, each once): ${clip(links, 1500)}` : ""}
${faqs.length && LONG_KINDS.includes(p.kind.key) ? `QUESTIONS TO ANSWER: ${faqs.join(" | ")}` : ""}
${product ? `PRODUCT, one click away: link "${product.name}" to ${product.url} once, ${product.where || "where it helps the reader"}. ${product.how} It is a pointer, not a pitch.` : ""}
${ctx.campaign.content_spec?.call_to_action ? `CALL TO ACTION from the brief (say it once, in the brand's own words, no pressure): ${ctx.campaign.content_spec.call_to_action}` : ""}
${(ctx.campaign.content_spec?.must_include ?? []).length ? `MUST INCLUDE: ${ctx.campaign.content_spec!.must_include!.join("; ")}` : ""}`.replace(/\n{3,}/g, "\n\n"),
  };
}

/** The shared material block of a writing prompt. */
export function materialBlock(p: Pack, ctx: AgentCtx): string {
  const o = p.objective, a = p.algo;
  return `BRIEF: ${clip(briefBlock(ctx.campaign), 3000)}
OBJECTIVE: ${clip({ working_objective: o.working_objective, reader: o.reader, purpose: o.purpose, takeaway: o.takeaway, rules: o.angle_rules }, 2500)}
BRAND FACTS YOU MAY USE: ${clip({ positioning: p.brandRead.positioning, proof_points: p.brandRead.proof_points, vocabulary: p.brandRead.vocabulary_use }, 2500)}
WHAT ONLY THIS BRAND CAN SAY: ${clip(p.differentiators, 1200)}
PAST CONTENT: keep ${clip(p.pastRead.what_to_keep, 900)}; change ${clip(p.pastRead.what_to_change, 900)}
${p.social ? `PLATFORM DIRECTIVES: ${clip(a.platform_directives, 3000, 14)}\nTHE BRAND'S BEST PAST POSTS (for what works, not to copy): ${clip(p.socialTop, 3000, 6)}\nPAST SOCIAL READ: ${asStr(p.pastRead.social_read, 800)}` : `CONTENT DIRECTIVES (what ranks now): ${clip(objList(a.content_directives, 10).map((d) => d.directive), 2200, 10)}\n${p.kind.seo ? `SEO REQUIREMENTS: ${clip(p.requirements, 1800)}\nNARRATIVE: ${clip(p.seoRead.narrative, 1200)}` : ""}`}
THE OTHER OUTPUTS IN THIS SET (yours must not overlap them): ${clip(p.items.map((i) => `#${i.idx} ${i.label}: ${i.topic}${i.angle ? ` (${i.angle})` : ""}`), 3500, 60)}`;
}

/** The tells that have one safe correction (inflated verbs, filler openers, dashes as punctuation) are corrected in code: no model, no cost. */
export async function autofix(ctx: AgentCtx, p: Pack, platform: string | undefined | null, text: string): Promise<{ text: string; fixes: number }> {
  const r = await tryPy<{ text: string; applied: { count: number }[] }>(ctx, "gate_autofix", { text, kind: p.kind.key, platform: platform ?? undefined, allow: p.allow }, 60_000);
  const fixes = (r?.applied ?? []).reduce((t, a) => t + (Number(a.count) || 0), 0);
  return r?.text && fixes ? { text: r.text, fixes } : { text, fixes: 0 };
}

/** FAQs quoted in the metadata are read back from the body, so they always match it. */
export const faqsOf = (body: string) => {
  const m = body.match(/\n##\s+[^\n]*(question|faq)[^\n]*\n([\s\S]*?)(?=\n##\s|$)/i);
  if (!m) return [];
  return [...m[2].matchAll(/###\s+(.+)\n+([\s\S]*?)(?=\n###\s|$)/g)].map((x) => ({ q: x[1].trim(), a: x[2].trim().replace(/\s+/g, " ") })).filter((x) => x.q && x.a).slice(0, 10);
};

/** Everything a figure may legitimately come from besides the brand's pages: the brief, the uploaded documents, the upstream findings. */
export function allowedText(p: Pack, ctx: AgentCtx): string {
  const c = ctx.campaign;
  return [JSON.stringify(briefBlock(c)), c.objective, JSON.stringify(c.content_spec ?? {}), JSON.stringify(p.brandRead), p.differentiators.join(" "), JSON.stringify(p.picks).slice(0, 20000),
    ...ctx.documents.filter((d) => d.kind !== "keywords").map((d) => `${d.excerpt ?? ""} ${JSON.stringify(d.analysis ?? {})}`.slice(0, 60000))].join("\n").slice(0, 300000);
}

export const factCheck = (ctx: AgentCtx, p: Pack, text: string) =>
  tryPy<{ checked: number; supported: number; unsupported: { figure: string; kind: string; sentence: string }[]; table: boolean }>(ctx, "fact_check", { cache_dir: ctx.cacheDir, text, allowed_text: allowedText(p, ctx), year: new Date().getFullYear() }, 60_000);

type Check = { words: number; gate: Record<string, unknown> | null; kw: Record<string, unknown> | null; problems: string[] };

/** Measure a draft in code: length, the AI check gate, the keyword plan. Returns what a revision must fix. */
export async function checkDraft(ctx: AgentCtx, p: Pack, it: Item, d: Draft, target: number | null, alloc: Record<string, unknown> | null): Promise<Check> {
  const words = wordCount(d.body);
  const problems: string[] = [];
  const tol = p.social ? 0.4 : target && target < 200 ? 0.25 : 0.1;
  if (target && Math.abs(words - target) / target > tol) problems.push(`Length is ${words} words; it must be ${Math.round(target * (1 - tol * 0.8))}-${Math.round(target * (1 + tol * 0.8))}.`);
  const gate = await tryPy<Record<string, unknown>>(ctx, "gate_scan", { text: d.body, kind: p.kind.key, platform: it.platform, allow: p.allow, banned_terms: p.banned, voice: p.voice ?? undefined, threshold: HUMAN_PASS }, 60_000);
  if (gate) {
    for (const h of objList(gate.blocking, 12)) problems.push(`Remove "${asStr(h.term, 80)}" (${asStr(h.why, 160)}).`);
    if ((asNum(gate.score) ?? 100) < 85) for (const h of objList(gate.hits, 8)) problems.push(`${asStr(h.kind)}: "${asStr(h.term, 80)}" ×${h.count ?? 1} — ${asStr(h.fix, 160)}`);
  }
  let kw: Record<string, unknown> | null = null;
  if (alloc && asStr(alloc.primary)) {
    kw = await tryPy<Record<string, unknown>>(ctx, "kw_check", { text: d.body, meta: d.meta, item: alloc, density: p.density, kind: p.kind.key }, 60_000);
    for (const k of objList(kw?.keywords, 40)) {
      if (k.status === "missing" && k.group !== "long_tail") problems.push(`Keyword "${asStr(k.keyword, 120)}" is missing; it needs ${k.min}-${k.max} natural uses.`);
      else if (k.status === "over") problems.push(`Keyword "${asStr(k.keyword, 120)}" appears ${k.count} times; the most allowed is ${k.max}.`);
      else if (k.status === "under" && k.group === "primary") problems.push(`Primary keyword "${asStr(k.keyword, 120)}" appears ${k.count} times; it needs ${k.min}-${k.max}.`);
    }
    for (const s of objList(kw?.stuffing, 5)) problems.push(`Keyword stuffing: ${asStr(s.keyword, 80)} — ${asStr(s.note, 160)}`);
    for (const f of objList(kw?.forced, 5)) problems.push(`Forced keyword in: "${asStr(f.sentence, 160)}" — ${asStr(f.why, 120)}`);
  }
  // Voice, on the brand's own scale: only a real distance is a problem, and each one names the measure to move.
  if (p.voice && !p.social && words >= 250) {
    const v = await tryPy<Record<string, unknown>>(ctx, "voice_check", { text: d.body, voice: p.voice }, 60_000);
    if (v && (asNum(v.score) ?? 100) < 80) for (const g of objList(v.gaps, 4)) problems.push(`Brand voice, ${asStr(g.label, 80)}: yours ${g.yours}, the brand's ${g.brand}. ${asStr(g.advice, 220)}`);
  }
  // Figures: each one a reader could hold the brand to must be on the brand's pages or in the brief.
  if (p.factFigures) {
    const fc = await factCheck(ctx, p, d.body);
    for (const u of (fc?.unsupported ?? []).slice(0, 5)) problems.push(`The figure "${u.figure}" is not on the brand's pages or in the brief (in: "${u.sentence.slice(0, 160)}"). Remove the figure, or say it without a number.`);
  }
  return { words, gate, kw, problems: [...new Set(problems)].slice(0, 22) };
}

export type Written = { item: Item; draft: Draft; check: Check; blueprint: Record<string, unknown>; model: string | null; revisions: number };

/** Write one output: draft, measure, and revise once against what the measurements found. */
export async function writeOne(ctx: AgentCtx, p: Pack, it: Item, task: TaskKey, system: string, material: string, extra = ""): Promise<Written> {
  const b = itemBrief(p, ctx, it);
  const spec = bodyFirst(formatSpec(p, it));
  // Room for the text, its metadata (FAQs are quoted there too) and a margin: a reply must never be cut before the body ends.
  const maxTokens = Math.min(20000, Math.max(3000, Math.round((b.target ?? 300) * 3.4) + 2600));
  // The rules and the brand material are the same for every output of the run: they go first, as one cached block, so
  // each further output (and each revision) pays a tenth of the price for them.
  const shared = `${system}\n\n${material}`;
  const got = await askDraft(ctx, { task, system: shared, cache: true, maxTokens, prompt: `${b.text}\n${extra}\n\n${spec}`, what: `Output ${it.idx}` });
  if (got === "no-model") throw new Error("No writing model answered. Add an Anthropic key (or an OpenRouter key) in Settings → Keys; content is never written by rules.");
  if (!got) throw new Error(`Output ${it.idx}: the writing model answered three times without any usable text. Its replies are in the work log; choose a different model for this writer in Settings → Models and run the agent again.`);
  const first = { model: got.model };
  let draft = got.draft;
  draft = { ...draft, body: (await autofix(ctx, p, it.platform, draft.body)).text };
  let check = await checkDraft(ctx, p, it, draft, b.target, b.alloc);
  let revisions = 0;
  if (check.problems.length && !ctx.stopped()) {
    ctx.log(`Output ${it.idx}: ${check.words} words, gate ${check.gate?.score ?? "n/a"} — revising for ${check.problems.length} point${check.problems.length === 1 ? "" : "s"}`);
    const r = await ctx.llm({ task, system: shared, cache: true, maxTokens, prompt: `${b.text}\n\nYOUR DRAFT:\n<title>${draft.title}</title>\n<body>\n${draft.body}\n</body>\n<meta>${JSON.stringify(draft.meta)}</meta>\n\nMeasured in code, this draft has these problems. Fix every one, change nothing that is not part of a fix, keep the construction and all facts:\n${check.problems.map((x) => `- ${x}`).join("\n")}\n\n${spec}` });
    const again = r ? parseTagged(r.text) : null;
    if (again) {
      const c2 = await checkDraft(ctx, p, it, again, b.target, b.alloc);
      if (c2.problems.length <= check.problems.length) { draft = again; check = c2; revisions = 1; }
    }
  }
  if (it.platform) draft.meta.platform = it.platform;
  if (it.scheduled_date) draft.meta.scheduled_date = it.scheduled_date;
  if (it.page) draft.meta.page = it.page;
  if (b.product) draft.meta.product = { name: b.product.name, url: b.product.url };
  ctx.log(`Output ${it.idx} "${draft.title.slice(0, 60)}": ${check.words} words · gate ${check.gate?.score ?? "n/a"}${check.kw?.score != null ? ` · keywords ${check.kw.score}` : ""}${revisions ? " · revised once" : ""}`);
  return { item: it, draft, check, blueprint: b.blueprint, model: first.model, revisions };
}

/** No two outputs alike: measure every pair, rebuild the later one of any pair over the limit (one round). */
export async function dedupe(ctx: AgentCtx, p: Pack, written: Written[], rewrite: (w: Written, extra: string) => Promise<Written>): Promise<{ written: Written[]; similarity: Record<string, unknown> | null; rebuilt: number[] }> {
  if (written.length < 2) return { written, similarity: null, rebuilt: [] };
  const measure = () => tryPy<Record<string, unknown>>(ctx, "similarity", { texts: written.map((w) => ({ idx: w.item.idx, text: w.draft.body })) }, 120_000);
  let sim = await measure();
  const over = objList(sim?.pairs, 2000).filter((x) => (asNum(x.combined) ?? 0) > SIMILARITY_LIMIT).sort((a, b) => (asNum(b.combined) ?? 0) - (asNum(a.combined) ?? 0));
  const todo = new Map<number, number>();
  for (const pr of over) {
    const later = Math.max(Number(pr.a), Number(pr.b)), other = Math.min(Number(pr.a), Number(pr.b));
    if (!todo.has(later) && todo.size < Math.max(1, Math.ceil(written.length / 2))) todo.set(later, other);
  }
  if (!todo.size) return { written, similarity: sim, rebuilt: [] };
  ctx.log(`${todo.size} output${todo.size === 1 ? " reads" : "s read"} too much like another (over ${SIMILARITY_LIMIT}) — rebuilding ${todo.size === 1 ? "it" : "them"}`);
  await pool([...todo.entries()], 3, async ([idx, otherIdx]) => {
    const w = written.find((x) => x.item.idx === idx)!, o = written.find((x) => x.item.idx === otherIdx)!;
    const extra = `THIS OUTPUT WAS WRITTEN ONCE AND CAME OUT TOO CLOSE TO OUTPUT #${otherIdx}. Write it again from scratch so it shares neither opening, order of ideas, heading pattern nor examples with that one. Output #${otherIdx} opens: "${o.draft.body.replace(/^#.*\n/, "").trim().slice(0, 260)}" and its headings are: ${(o.draft.body.match(/^#{2,3}\s+.+$/gm) ?? []).slice(0, 8).join(" | ") || "none"}.`;
    const fresh = await rewrite(w, extra);
    written[written.findIndex((x) => x.item.idx === idx)] = fresh;
  });
  sim = await measure();
  return { written, similarity: sim, rebuilt: [...todo.keys()] };
}
