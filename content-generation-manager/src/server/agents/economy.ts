import "server-only";
import type { AgentCtx } from "./types";
import { askJson, asNum, asStr, clip, obj, objList, strList, tryPy, wordCount } from "./shared";
import { autofix, bodyFirst, checkDraft, faqsOf, formatSpec, itemBrief, LONG_KINDS, parseTagged, type Draft, type Pack, type Written } from "./compose";
import type { Item } from "./items";
import type { OutputMeta } from "./outputs";

/**
 * The economy writer. A small model writes well when its job is small and decided, so the work is split:
 *   1. code deals each brand fact to the one output it suits best (no two outputs lean on the same fact);
 *   2. code picks passages from the brand's own articles nearest each subject (a pattern to follow, not rules to obey);
 *   3. the planning model (Sonnet, one short call per output) decides everything that needs judgement: the title, the
 *      order of sections, what each section says and with which facts, where each keyword and link goes;
 *   4. the small model (Haiku) writes one section at a time from that plan, seeing the text so far;
 *   5. the result is measured in code, and only if something is off does the larger model make one finishing pass.
 * Long-form kinds only: a post or a line of copy is already a small job.
 */
export const economyApplies = (p: Pack, ctx: AgentCtx) => ctx.campaign.content_spec?.writer_mode === "economy" && LONG_KINDS.includes(p.kind.key) && !p.social;

const toks = (s: string) => new Set((s.toLowerCase().match(/[a-z][a-z0-9'-]{3,}/g) ?? []));

/** Each fact goes to the output whose subject it shares most words with; ties go to the output holding fewest. */
export function dealFacts(p: Pack): Map<number, { own: string[]; others: string[] }> {
  const facts = [...new Set([...strList(p.brandRead.proof_points, 40, 400), ...p.differentiators.map((d) => String(d).slice(0, 400))].filter(Boolean))];
  const subjects = p.items.map((i) => ({ idx: i.idx, t: toks(`${i.topic} ${i.angle ?? ""} ${i.reader_question ?? ""} ${i.primary ?? ""}`), own: [] as string[] }));
  for (const f of facts) {
    const ft = toks(f);
    const ranked = subjects.map((s) => ({ s, hit: [...ft].filter((w) => s.t.has(w)).length })).sort((a, b) => b.hit - a.hit || a.s.own.length - b.s.own.length);
    ranked[0]?.s.own.push(f);
  }
  return new Map(subjects.map((s) => [s.idx, { own: s.own, others: facts.filter((f) => !s.own.includes(f)) }]));
}

export type EconomyKit = { facts: ReturnType<typeof dealFacts>; examples: Map<number, string[]> };

export async function economyKit(ctx: AgentCtx, p: Pack): Promise<EconomyKit> {
  const ex = await tryPy<{ examples: Record<string, { text: string }[]> }>(ctx, "voice_examples", {
    cache_dir: ctx.cacheDir, keys: ["brand-editorial", "brand"], n: 3,
    queries: p.items.map((i) => ({ idx: i.idx, text: `${i.topic} ${i.angle ?? ""} ${i.reader_question ?? ""} ${i.primary ?? ""}` })),
  }, 120_000);
  const examples = new Map(p.items.map((i) => [i.idx, (ex?.examples?.[String(i.idx)] ?? []).map((x) => asStr(x.text, 900)).filter(Boolean)]));
  return { facts: dealFacts(p), examples };
}

type Section = { heading: string; words: number; purpose: string; points: string[]; keywords: string[]; links: string[]; questions: string[]; note: string };

export async function writeOneEconomy(ctx: AgentCtx, p: Pack, it: Item, system: string, material: string, kit: EconomyKit, extra = ""): Promise<Written> {
  const b = itemBrief(p, ctx, it);
  const target = b.target ?? 800;
  const shared = `${system}\n\n${material}`;
  const facts = kit.facts.get(it.idx) ?? { own: [], others: [] };
  const examples = kit.examples.get(it.idx) ?? [];

  // ---- 3. the plan -------------------------------------------------------------------------------------------------
  const plan = await askJson(ctx, {
    task: "section_plan", maxTokens: 5000, cache: true,
    system: `${shared}\n\nYou are now the editor who plans a piece before a junior writer drafts it section by section. The junior writes exactly what the plan says and nothing else, so the plan must carry every decision: what each section says, with which facts, in what order, and where each keyword and link goes. Reply with JSON only.`,
    prompt: `${b.text}\n${extra}

FACTS THIS OUTPUT OWNS (build on these; use the exact figures and names): ${clip(facts.own, 3000, 20)}
FACTS OTHER OUTPUTS OWN (a passing mention at most; never a section built on one): ${clip(facts.others, 2000, 20)}

Plan the piece. Section word counts must add up to about ${target} (the opening section included; the first section has no heading of its own and opens the piece in the way "HOW THIS ONE IS BUILT" says). Every planned keyword is assigned to the section(s) where it reads naturally, the primary also to the title and the opening. Each internal link and the product link is assigned to one section. If questions are to be answered, they go in one section near the end, headed "Questions people ask", listed in "questions".
Return JSON:
{"title": "the headline as published", "h1": "the on-page heading",
 "meta": {the metadata object exactly as this shape describes, with "faqs": [] left empty: ${bodyFirst(formatSpec(p, it)).match(/<meta>([\s\S]*?)<\/meta>/)?.[1]?.slice(0, 1800) ?? "{}"}},
 "sections": [{"heading": "'' for the opening section, otherwise the ## heading as published", "words": 150, "purpose": "what the reader knows after this section, in one line", "points": ["each thing the section says, in order: a fact with its figure, a step, a comparison, an example"], "keywords": ["planned keywords that go here, exactly as planned"], "links": ["anchor wording -> URL"], "questions": ["only for the questions section"], "note": "anything particular: a short section, a list, a table, a one-line paragraph"}]}`,
  });
  const sections: Section[] = objList(plan?.sections, 16).map((s) => ({
    heading: asStr(s.heading, 160).replace(/^#+\s*/, ""), words: Math.max(40, Math.min(600, asNum(s.words) ?? 150)), purpose: asStr(s.purpose, 300), points: strList(s.points, 10, 400),
    keywords: strList(s.keywords, 8, 160), links: strList(s.links, 4, 600), questions: strList(s.questions, 8, 200), note: asStr(s.note, 300),
  })).filter((s) => s.points.length || s.questions.length || s.purpose);
  if (!plan || sections.length < 2) throw new Error(`Output ${it.idx}: the planning model returned no usable section plan.`);
  const title = asStr(plan.title, 300) || it.topic;
  const h1 = asStr(plan.h1, 300) || title;
  const scale = target / Math.max(1, sections.reduce((t, s) => t + s.words, 0));
  for (const s of sections) s.words = Math.round(s.words * (scale > 0.7 && scale < 1.4 ? scale : 1));
  const outline = sections.map((s, n) => `${n + 1}. ${s.heading || "(opening)"} — ${s.words} words — ${s.purpose}`).join("\n");

  // ---- 4. the sections ---------------------------------------------------------------------------------------------
  const sysWriter = `${system}\n\n${examples.length ? `HOW ${ctx.campaign.brand.toUpperCase()} WRITES — passages from its own articles on nearby subjects. Match their sentence length, their vocabulary and how directly they speak to the reader. Do not copy a sentence.\n${examples.map((e) => `"${e}"`).join("\n\n")}\n\n` : ""}You write ONE section of a longer piece from an editor's plan. Write only that section: say each planned point once, in order, with the facts exactly as given, and add no fact that is not in the plan. Do not introduce the piece, do not sum up, do not refer to other sections. Reply with the section's markdown only, no tags and no commentary.`;
  let body = `# ${h1}`;
  let model: string | null = null;
  for (let n = 0; n < sections.length; n++) {
    if (ctx.stopped()) break;
    const s = sections[n];
    const natural = p.natural.filter((x) => s.keywords.includes(asStr(x.keyword, 200))).map((x) => `${asStr(x.keyword, 160)} → ${strList(x.forms, 3, 160).join(" / ")}`);
    const uses = s.keywords.map((k) => { const u = obj(obj(b.alloc?.uses)[k]); return u.min != null ? `${k} (${u.min}-${u.max} times in the whole piece)` : k; });
    const ask = (note = "") => ctx.llm({
      task: "section_writer", cache: true, maxTokens: Math.max(1200, Math.round(s.words * 3.2) + 500), system: sysWriter,
      prompt: `THE PIECE: "${title}" (output #${it.idx}: ${it.topic})
OUTLINE:\n${outline}

${n ? `THE TEXT SO FAR ENDS:\n…${body.slice(-700)}\n` : "This is the opening: start in the subject, with no warm-up."}
WRITE SECTION ${n + 1}: ${s.heading ? `start with the line "## ${s.heading}"` : "no heading; it opens the piece"}
Length: ${s.words} words (within 15%).
It says, in this order:\n${s.points.map((x) => `- ${x}`).join("\n")}
${s.questions.length ? `Answer each question under its own "### " heading, directly, in 30-60 words, without repeating the question:\n${s.questions.map((q) => `- ${q}`).join("\n")}` : ""}
${uses.length ? `Keywords to use here, each inside a sentence that would be there anyway: ${uses.join("; ")}.${natural.length ? ` Natural forms: ${natural.join("; ")}.` : ""}` : ""}
${s.links.length ? `Links to place inside a sentence as markdown [anchor](url), each once: ${s.links.join("; ")}` : ""}
${s.note ? `Note: ${s.note}` : ""}${note}`,
    });
    let r = await ask();
    if (!r) { if (n === 0) throw new Error("No writing model answered. Add an Anthropic key (or an OpenRouter key) in Settings → Keys; content is never written by rules."); continue; }
    let text = r.text.replace(/^```[a-z]*\n|\n```$/g, "").replace(/<\/?(body|title|meta)>/g, "").trim();
    const off = Math.abs(wordCount(text) - s.words) / s.words;
    if (off > 0.4 && !ctx.stopped()) {
      const r2 = await ask(`\nYour last attempt ran to ${wordCount(text)} words. Write it again at ${s.words} words.`);
      const t2 = r2?.text.replace(/^```[a-z]*\n|\n```$/g, "").replace(/<\/?(body|title|meta)>/g, "").trim();
      if (t2 && Math.abs(wordCount(t2) - s.words) < Math.abs(wordCount(text) - s.words)) { text = t2; r = r2!; }
    }
    if (s.heading && !/^##\s/.test(text)) text = `## ${s.heading}\n\n${text.replace(/^#\s.*\n+/, "")}`;
    if (!s.heading) text = text.replace(/^#+\s.*\n+/, "");
    model ??= r.model;
    body += `\n\n${text}`;
  }
  body = (await autofix(ctx, p, it.platform, body)).text;
  const meta = { ...(obj(plan.meta) as OutputMeta), h1 } as OutputMeta;
  const faqs = faqsOf(body);
  if (faqs.length) (meta as Record<string, unknown>).faqs = faqs;
  let draft: Draft = { title, body, meta };

  // ---- 5. measured, and finished by the larger model only where the measurements say so -----------------------------
  let check = await checkDraft(ctx, p, it, draft, b.target, b.alloc);
  let revisions = 0, tried = false;
  if (check.problems.length && !ctx.stopped()) {
    tried = true;
    ctx.log(`Output ${it.idx}: ${sections.length} sections, ${check.words} words, gate ${check.gate?.score ?? "n/a"} — finishing pass for ${check.problems.length} point${check.problems.length === 1 ? "" : "s"}`);
    const r = await ctx.llm({
      task: "writer", system: shared, cache: true, maxTokens: Math.min(20000, Math.round(target * 3.4) + 2600),
      prompt: `${b.text}\n\nA DRAFT, written section by section:\n<title>${draft.title}</title>\n<body>\n${draft.body}\n</body>\n<meta>${JSON.stringify(draft.meta)}</meta>\n\nMeasured in code, this draft has these problems. Fix every one. Where sections join awkwardly or repeat each other, smooth the join so it reads as one person's writing. Change nothing else, and keep all facts:\n${check.problems.map((x) => `- ${x}`).join("\n")}\n\n${bodyFirst(formatSpec(p, it))}`,
    });
    const again = r ? parseTagged(r.text) : null;
    if (again) {
      const c2 = await checkDraft(ctx, p, it, again, b.target, b.alloc);
      if (c2.problems.length <= check.problems.length) { draft = { ...again, meta: { ...draft.meta, ...again.meta } }; check = c2; revisions = 1; }
    }
  }
  if (it.page) draft.meta.page = it.page;
  if (b.product) draft.meta.product = { name: b.product.name, url: b.product.url };
  ctx.log(`Output ${it.idx} "${draft.title.slice(0, 60)}": ${sections.length} sections · ${check.words} words · gate ${check.gate?.score ?? "n/a"}${check.kw?.score != null ? ` · keywords ${check.kw.score}` : ""}${revisions ? " · finished by the larger model" : tried ? " · finishing pass did not improve it, sections kept as written" : " · no finishing pass needed"}`);
  return { item: it, draft, check, blueprint: { ...b.blueprint, economy: { sections: sections.map((s) => ({ heading: s.heading, words: s.words })), facts_owned: facts.own.length, examples: examples.length } }, model, revisions };
}
