import "server-only";
import { kindOf } from "@/lib/content";
import type { AgentCtx, AgentResult } from "./types";
import { askJson, asStr, briefBlock, bullets, clip, mdTable, num, obj, objList, prior, STYLE, strList } from "./shared";
import { itemsOf } from "./items";

export async function run(ctx: AgentCtx): Promise<AgentResult> {
  const c = ctx.campaign;
  const k = kindOf(c.content_kind);
  const gaps: string[] = [];
  const items = itemsOf(ctx);
  const wordCount = c.content_spec?.word_count ?? k.defaultWords;
  const competitorKeys = strList(prior(ctx, "past").competitor_keys, 12);
  const serpKey = asStr(prior(ctx, "competitors").serp_key);

  const plan = await ctx.py<Record<string, unknown>>("seo_plan", {
    cache_dir: ctx.cacheDir, brand_key: "brand", competitor_keys: serpKey ? [...competitorKeys, serpKey] : competitorKeys, kind: k.key, word_count: wordCount, brand: c.brand, max_links: 5,
    items: items.map((i) => ({ idx: i.idx, topic: [i.topic, i.angle].filter(Boolean).join(" — "), primary: i.primary ?? null, secondary: i.secondary ?? [], long_tail: i.long_tail ?? [] })),
  }, 240_000);
  gaps.push(...strList(plan.gaps, 10, 300));
  const req = obj(plan.requirements);
  const interlinks = objList(plan.interlinks, 60), faqs = objList(plan.faq_candidates, 60), eeat = objList(plan.eeat, 20);
  if (!interlinks.some((x) => objList(x.links).length)) gaps.push("No internal link target was found on the brand's site for these outputs (the site was not read, or nothing on it is related).");

  const algo = prior(ctx, "algorithms");
  const read = await askJson(ctx, {
    maxTokens: 8000,
    system: STYLE + "You are the SEO editor. You check the plan against how search engines rank today and against the brand, and you write the narrative guidance writers need. You do not change the numeric requirements. Reply with JSON only.",
    prompt: `Brief: ${clip(briefBlock(c), 2500)}
Requirements computed in code: ${clip(req, 3000)}
Search directives in force: ${clip({ content: algo.content_directives, seo: algo.seo_directives, avoid: algo.avoid }, 5000, 12)}
Outputs with their keywords: ${clip(items.map((i) => ({ idx: i.idx, label: i.label, topic: i.topic, primary: i.primary, secondary: i.secondary })), 5000, 60)}
Internal link targets found on the brand's site: ${clip(interlinks, 5000, 60)}
FAQ candidates: ${clip(faqs, 5000, 60)}
E-E-A-T signals checked against the site: ${clip(eeat, 2500, 20)}
Brand read: ${clip(obj(prior(ctx, "brand").read).proof_points, 1200)}

Return JSON:
{"alignment": "how this plan lines up with what the engines reward now — and the one place it is weakest",
 "brand_fit": "whether the SEO asks sit comfortably with how the brand writes, and what to watch",
 "narrative": ["4-7 rules for how each piece should read as a story a person follows, not a list of sections"],
 "eeat_actions": [{"signal": "", "do": "what the writer does in the text to show it", "needs_from_brand": "what the brand must supply (name, credential, figure) or ''"}],
 "items": [{"idx": 1, "title_guidance": "what the title must do for this output", "faq_pick": ["the 3-5 questions worth answering from the candidates, each a real question"], "link_note": "which internal link matters most and where it belongs"}],
 "cautions": ["anything in the requirements that would hurt the read if followed mechanically"]}`,
  });
  if (!read) gaps.push("No model was available, so the plan below is the computed requirements without the editor's narrative guidance.");

  const rng = (v: unknown) => { const o = obj(v); return o.min != null || o.max != null ? `${o.min ?? "—"}–${o.max ?? "—"}` : "—"; };
  const targets = obj(plan.score_targets);
  const md = [
    `## SEO hygiene plan`,
    read ? `${asStr(read.alignment, 900)}\n\n${asStr(read.brand_fit, 700)}` : "",
    `### What every output must meet\n${mdTable(["Element", "Requirement"], [
      ["Meta title", req.meta_title ? `${rng(req.meta_title)} characters` : "n/a"],
      ["Meta description", req.meta_description ? `${rng(req.meta_description)} characters` : "n/a"],
      ["URL slug", req.slug ? `at most ${num(obj(req.slug).max_words)} words` : "n/a"],
      ["H1", req.h1 ? "exactly one, with the primary keyword" : "n/a"],
      ["H2 sections", req.h2 ? rng(req.h2) : "n/a"],
      ["Primary keyword", req.opening ? `inside the first ${num(obj(req.opening).primary_within_words)} words` : "n/a"],
      ["FAQs", req.faq ? rng(req.faq) : "n/a"],
      ["Internal links", req.internal_links ? rng(req.internal_links) : "n/a"],
      ["Image alt texts", req.alt_texts ? `at least ${num(obj(req.alt_texts).min)}` : "n/a"],
      ["Readability", req.readability ? `Flesch reading ease of ${num(obj(req.readability).flesch_min)} or more` : "n/a"],
      ["Schema", strList(req.schema).join(", ") || "n/a"],
    ])}`,
    `**Score targets.** Overall ${num(targets.overall)}, human ${num(targets.human)}, SEO ${num(targets.seo)}, keywords ${num(targets.keywords)}.`,
    read && strList(read.narrative).length ? `### Narrative\n${bullets(strList(read.narrative))}` : "",
    eeat.length ? `### E-E-A-T\n${mdTable(["Signal", "How", "On the site today"], eeat.map((e) => [asStr(e.signal, 80), asStr(e.how, 260), e.applies ? "yes" : "not found"]))}` : "",
    interlinks.length ? `### Internal links\n${mdTable(["#", "Link to", "Anchor"], interlinks.flatMap((x) => objList(x.links, 3).map((l) => [Number(x.idx), asStr(l.title, 80) || asStr(l.url, 80), asStr(l.anchor, 80)])).slice(0, 40))}` : "",
    read && strList(read.cautions).length ? `### Cautions\n${bullets(strList(read.cautions))}` : "",
    gaps.length ? `### Not available\n${bullets(gaps)}` : "",
  ].filter(Boolean).join("\n\n");

  return { mode: read ? "llm" : "rules", markdown: md, output: { plan, requirements: req, interlinks, faq_candidates: faqs, eeat, score_targets: targets, read, gaps } };
}
