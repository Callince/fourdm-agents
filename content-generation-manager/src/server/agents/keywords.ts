import "server-only";
import { kindOf } from "@/lib/content";
import { tx } from "../db";
import type { AgentCtx, AgentResult } from "./types";
import { askJson, asStr, briefBlock, bullets, clip, mdTable, num, obj, objList, prior, STYLE, strList } from "./shared";
import { baseItems } from "./items";

export async function run(ctx: AgentCtx): Promise<AgentResult> {
  const c = ctx.campaign;
  const k = kindOf(c.content_kind);
  const gaps: string[] = [];
  const wordCount = c.content_spec?.word_count ?? k.defaultWords;
  const files = ctx.documents.filter((d) => d.kind === "keywords");
  if (files.length) ctx.log(`Reading ${files.length} keyword file${files.length === 1 ? "" : "s"}: ${files.map((f) => f.filename).join(", ")}`);

  const extract = await ctx.py<Record<string, unknown>>("kw_extract", {
    // the stored file itself is read when it is a workbook: a keyword export can run to thousands of rows, far past the stored text
    docs: files.map((f) => ({ filename: f.filename, path: f.path, text: f.excerpt ?? "" })),
    seeds: c.keyword_seeds ?? [], brand_terms: c.brand_terms,
  }, 120_000);
  const keywords = objList(extract.keywords, 5000);
  gaps.push(...strList(extract.gaps, 10, 300));
  ctx.log(`${keywords.length} keyword${keywords.length === 1 ? "" : "s"} understood from the files and the brief`);
  if (!keywords.length) gaps.push("No keyword was uploaded or typed into the brief. The content is written to the topic alone and the keyword score is not applicable.");

  const gsc = await tx([ctx.tenantId], (q) => q.q<{ query: string; clicks: number; impressions: number; position: number }>(
    `select query, sum(clicks)::float8 clicks, sum(impressions)::float8 impressions, (sum(position * impressions) / nullif(sum(impressions), 0))::float8 position
       from gsc_rows where tenant_id = $1 and date > current_date - 120 and query <> '' group by query order by 3 desc limit 400`, [ctx.tenantId])).catch(() => []);
  if (gsc.length) ctx.log(`Search Console: ${gsc.length} queries matched against the keyword list`);

  const items = baseItems(c);
  // Each output's own subject (from the objective agent): its keywords are matched to it, not dealt out in turn.
  const planned = objList(prior(ctx, "objective").items, 60).map((x) => ({ idx: Number(x.idx), topic: asStr(x.topic, 300), angle: asStr(x.angle, 500), reader_question: asStr(x.reader_question, 300), target_keyword: asStr(x.target_keyword, 200) }));
  const planInput = {
    keywords, word_count: wordCount, outputs_count: items.length, kind: k.key, topic: c.content_spec?.topic ?? "", brand_terms: c.brand_terms, gsc: gsc.length ? gsc : undefined,
    focus: `${c.objective} ${c.category} ${c.content_spec?.topic ?? ""} ${c.content_spec?.pillar ?? ""}`.slice(0, 1500),
  };
  let plan = await ctx.py<Record<string, unknown>>("kw_plan", { ...planInput, items: planned }, 180_000);
  // Code shortlists the keywords that fit each subject and carry demand; a model, which reads meaning, picks the one each
  // output should own. Code then builds the plan around those picks.
  let pickedByModel = 0;
  const short = objList(plan.allocation, 60).map((a) => ({ idx: Number(a.idx), subject: asStr(a.matched_to, 200), code_pick: asStr(a.primary, 200), candidates: objList(a.candidates, 14).map((x) => ({ keyword: asStr(x.keyword, 120), demand: x.demand ?? null, position: x.position ?? null })) })).filter((a) => a.candidates.length > 1);
  if (short.length && keywords.length > 40) {
    const pick = await askJson(ctx, {
      maxTokens: 2500,
      system: STYLE + "You choose the one search keyword each article should be built around. Reply with JSON only.",
      prompt: `Brief: ${clip(briefBlock(c), 1800)}
For each output below choose its primary keyword FROM ITS OWN CANDIDATE LIST ONLY. Choose the candidate a searcher would type when they want exactly this subject; prefer one with more demand when two fit equally; prefer a non-brand term; no two outputs may share a keyword. "demand" is ${asStr(plan.demand_unit, 80) || "search volume"}; "position" is where the brand ranks now.
${clip(short, 9000, 60)}
Return JSON: {"picks": [{"idx": 1, "keyword": "exactly as written in the candidates", "why": "under 20 words"}]}`,
    });
    const picks = objList(pick?.picks, 60).filter((x) => short.find((s) => s.idx === Number(x.idx))?.candidates.some((cand) => cand.keyword === asStr(x.keyword, 200).toLowerCase()));
    if (picks.length) {
      const withTargets = (planned.length ? planned : items.map((i) => ({ idx: i.idx, topic: i.topic, angle: "", reader_question: "", target_keyword: "" }))).map((it) => ({ ...it, target_keyword: asStr(picks.find((x) => Number(x.idx) === it.idx)?.keyword, 200).toLowerCase() || it.target_keyword }));
      plan = await ctx.py<Record<string, unknown>>("kw_plan", { ...planInput, items: withTargets }, 180_000);
      pickedByModel = picks.length;
      ctx.log(`Primary keyword chosen for ${picks.length} output${picks.length === 1 ? "" : "s"} from the code-made shortlists`);
    }
  }
  for (const a of objList(plan.allocation, 60)) delete a.candidates;
  // Stored small: the planned keywords and the top of each group, not thousands of rows.
  const g0 = obj(plan.groups);
  plan.groups = { primary: objList(g0.primary, 60), secondary: objList(g0.secondary, 200), long_tail: objList(g0.long_tail, 200) };
  plan.clusters = objList(plan.clusters, 60);
  extract.keywords = [...keywords].sort((x, y) => (Number(y.volume ?? y.impressions ?? 0)) - (Number(x.volume ?? x.impressions ?? 0))).slice(0, 300);
  extract.keywords_total = keywords.length;
  gaps.push(...strList(plan.gaps, 10, 300));
  const groups = obj(plan.groups), counts = obj(plan.counts), density = obj(plan.density);
  const risks = objList(plan.risks, 60);

  // The model's one job here: grammatical ways to say awkward keywords, so no writer forces one in.
  let natural: Record<string, unknown>[] = [];
  let note = "";
  const inPlan = new Set(objList(plan.allocation, 60).flatMap((a) => [asStr(a.primary, 200), ...strList(a.secondary, 12, 200), ...strList(a.long_tail, 12, 200)]).filter(Boolean));
  const awkward = [...new Set([...risks.map((r) => asStr(r.keyword, 200)), ...(inPlan.size ? [...inPlan].filter((x) => x.split(" ").length >= 4) : objList(groups.long_tail, 40).map((x) => asStr(x.keyword, 200)))])].filter((x) => x && (!inPlan.size || inPlan.has(x))).slice(0, 60);
  let usedModel = false;
  if (awkward.length) {
    const r = await askJson(ctx, {
      system: STYLE + "You help writers use search keywords naturally. For each keyword give the grammatical forms a native writer would actually write, keeping the same words in the same order wherever grammar allows. Reply with JSON only.",
      prompt: `Brief: ${clip(briefBlock(c), 2000)}
Keywords that are awkward to write as typed: ${clip(awkward, 5000, 60)}
Risks code flagged: ${clip(risks, 3000, 40)}
Return JSON: {"natural": [{"keyword": "as typed", "forms": ["2-3 natural ways to write it in a sentence or a heading"], "best_place": "heading | opening | body | faq | meta description | alt text | hashtag", "skip": false, "why_skip": ""}], "note": "one paragraph on how to use this keyword set without the text reading as written for a search engine"}
Set skip to true only for a keyword that cannot be written grammatically at all or that contradicts the brand; say why.`,
    });
    if (r) { natural = objList(r.natural, 80); note = asStr(r.note, 1200); usedModel = true; }
    else gaps.push("No model was available to write natural forms for the awkward keywords; the code-written forms in the risk list are used.");
  }

  const row = (g: string) => objList(groups[g], 12).map((x) => [g.replace("_", " "), asStr(x.keyword, 120), x.volume == null ? "—" : num(x.volume), asStr(x.basis, 160)]);
  const dp = obj(density.primary);
  const md = [
    `## Keyword plan`,
    `${num(counts.total)} keywords: ${num(counts.primary)} primary, ${num(counts.secondary)} secondary, ${num(counts.long_tail)} long tail. Grouping basis: ${asStr(plan.basis, 300) || "—"}.`,
    objList(extract.documents).length ? `### Files understood\n${mdTable(["File", "Understood as", "Keywords found", "Note"], objList(extract.documents).map((d) => [asStr(d.filename), asStr(d.understood_as), num(d.keywords_found), asStr(d.note, 200)]))}` : "",
    objList(plan.allocation, 60).some((a) => a.matched_to) ? `### Keywords for each output\n${mdTable(["#", "Subject", "Primary", "Demand", "Position now", "Secondary", "Long tail"], objList(plan.allocation, 60).map((a) => [Number(a.idx), asStr(a.matched_to, 90), asStr(a.primary, 80) || "—", obj(a.demand).primary == null ? "—" : num(obj(a.demand).primary), obj(a.demand).position == null ? "—" : num(Number(obj(a.demand).position), 1), strList(a.secondary, 8, 60).join("; ") || "—", strList(a.long_tail, 8, 80).join("; ") || "—"]))}\nDemand is ${asStr(plan.demand_unit, 80) || "search volume"}.${pickedByModel ? " Code made each output's shortlist by subject and demand; a model chose the primary from it." : ""}` : "",
    obj(plan.left_out).count ? `**Left out.** ${num(obj(plan.left_out).count)} keywords in the file are about other subjects than this brief (for example ${strList(obj(plan.left_out).examples, 6, 60).join(", ")}). They are not forced into this content.` : "",
    objList(plan.corrections, 60).length ? `**Spelling.** ${objList(plan.corrections, 60).length} search terms were typed with a slip and are written correctly: ${objList(plan.corrections, 6).map((x) => `${asStr(x.typed, 40)} → ${asStr(x.written, 40)}`).join("; ")}.` : "",
    keywords.length ? `### Groups (first 12 of each)\n${mdTable(["Group", "Keyword", "Volume", "Why it is in this group"], [...row("primary"), ...row("secondary"), ...row("long_tail")])}` : "",
    keywords.length ? `### Density for one ${k.unit} of ${num(wordCount)} words\nPrimary keyword: ${num(dp.uses_min)}–${num(dp.uses_max)} uses (${num(dp.pct_min, 2)}–${num(dp.pct_max, 2)}% of words). All keywords together stay under ${num(density.all_keywords_pct_max, 1)}%. ${asStr(density.basis, 400)}` : "",
    objList(plan.placements).length ? `### Where keywords go\n${mdTable(["Place", "Groups", "Rule"], objList(plan.placements, 16).map((p) => [asStr(p.place).replace(/_/g, " "), strList(p.groups).join(", "), asStr(p.rule, 260)]))}` : "",
    natural.length ? `### Natural forms (so nothing is forced)\n${mdTable(["Keyword", "Write it as", "Best place"], natural.slice(0, 25).map((n) => [asStr(n.keyword, 120), n.skip ? `skip — ${asStr(n.why_skip, 160)}` : strList(n.forms, 3, 160).join(" · "), asStr(n.best_place, 40)]))}` : "",
    note,
    gaps.length ? `### Not available\n${bullets(gaps)}` : "",
  ].filter(Boolean).join("\n\n");

  return { mode: usedModel || pickedByModel ? "llm" : "rules", markdown: md, output: { extract, plan, natural, note, word_count: wordCount, gsc_queries: gsc.length, gaps } };
}
