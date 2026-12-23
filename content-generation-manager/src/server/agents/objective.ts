import "server-only";
import { kindOf } from "@/lib/content";
import type { AgentCtx, AgentResult } from "./types";
import { askJson, asStr, briefBlock, bullets, clip, mdTable, obj, objList, prior, STYLE, strList, tryPy } from "./shared";
import { baseItems } from "./items";

export async function run(ctx: AgentCtx): Promise<AgentResult> {
  const c = ctx.campaign;
  const k = kindOf(c.content_kind);
  const base = baseItems(c);
  const brand = obj(prior(ctx, "brand").read), past = obj(prior(ctx, "past").read);
  const docs = ctx.documents.filter((d) => d.kind === "brief").map((d) => ({ file: d.filename, analysis: d.analysis }));

  // What people search for, from the uploaded keyword file: each output should own one distinct subject that has demand.
  const kwFiles = ctx.documents.filter((d) => d.kind === "keywords");
  let demand: { keyword: string; demand: number | null; position: number | null; status: string | null; cluster: string | null }[] = [];
  if (kwFiles.length || (c.keyword_seeds ?? []).length) {
    const ex = await tryPy<Record<string, unknown>>(ctx, "kw_extract", { docs: kwFiles.map((f) => ({ filename: f.filename, path: f.path, text: f.excerpt ?? "" })), seeds: c.keyword_seeds ?? [], brand_terms: c.brand_terms }, 120_000);
    const focusWords = new Set(`${c.objective} ${c.category} ${c.content_spec?.topic ?? ""}`.toLowerCase().match(/[a-z]{4,}/g) ?? []);
    const brandWords = new Set(c.brand_terms.join(" ").toLowerCase().match(/[a-z]{4,}/g) ?? []);
    const all = objList(ex?.keywords, 5000).map((x) => ({ keyword: asStr(x.keyword, 120), demand: (x.volume ?? x.impressions ?? null) as number | null, position: (x.position ?? null) as number | null, status: asStr(x.status, 20) || null, cluster: asStr(x.cluster, 80) || null }));
    const onTopic = all.filter((x) => { const w = x.keyword.match(/[a-z]{4,}/g) ?? []; return w.some((t) => focusWords.has(t) && !brandWords.has(t)) && !w.some((t) => brandWords.has(t) && !focusWords.has(t)); });
    demand = (onTopic.length >= 12 ? onTopic : all).sort((x, y) => (y.demand ?? 0) - (x.demand ?? 0)).slice(0, 70);
    if (demand.length) ctx.log(`${all.length} keywords read from the keyword file; the ${demand.length} with the most demand on this subject shape the topics`);
  }

  const read = await askJson(ctx, {
    maxTokens: 9000,
    system: STYLE + "You set the working objective a team of writers will write to, and you plan each output so that no two say the same thing. Reply with JSON only.",
    prompt: `Brief: ${clip(briefBlock(c), 4000)}
Uploaded brief documents: ${clip(docs, 4000, 6)}
Brand read: ${clip({ positioning: brand.positioning, audience: brand.audience, proof_points: brand.proof_points }, 2500)}
Past content read: ${clip({ what_worked: past.what_worked, white_space: past.white_space, category_habits: past.category_habits }, 3000)}
${demand.length ? `What people search for on this subject (from the uploaded keyword file; demand = search volume or Search Console impressions, position = where the brand ranks now): ${clip(demand, 7000, 70)}` : ""}
Outputs to plan (${base.length} × ${k.unit}): ${clip(base, 6000, 60)}

Return JSON:
{"working_objective": "one paragraph: what this content must achieve, for whom, and how we will know",
 "reader": "who reads it — their situation, what they already know, what they want",
 "purpose": "inform | persuade | convert | reassure | entertain | rank — and why this one",
 "takeaway": "the one thing the reader should remember or do",
 "success_measure": "how success is judged, in the brief's own terms",
 "why_this_content": "the reason this content exists now",
 "angle_rules": ["3-6 rules that keep every output on the objective"],
 "items": [{"idx": 1, "topic": "the specific subject of this output — different from every other output", "angle": "the particular way in: a claim, a case, a question, a comparison", "reader_question": "the question this output answers", "target_keyword": "${demand.length ? "the one search keyword from the list above this output is built to win, copied exactly; a different one for every output; '' if none fits" : ""}"}]}
${demand.length ? "Build the topics on the search demand above: each output takes one distinct subject people actually search for, so that between them the outputs cover the brief's subject without two competing for the same search. Prefer subjects with real demand where the brand is within reach (positions 4-20) or has lost ground." : ""}
Give one entry in "items" for every output listed, keeping its idx. Topics must stay inside the brief's subject and must differ from one another in substance, not just wording. For website pages and metadata keep the page as the topic.`,
  });

  const items = base.map((b) => {
    const m = objList(read?.items, 60).find((x) => Number(x.idx) === b.idx);
    return { idx: b.idx, label: b.label, topic: asStr(m?.topic, 300) || b.topic, angle: asStr(m?.angle, 500), reader_question: asStr(m?.reader_question, 300), target_keyword: asStr(m?.target_keyword, 200).toLowerCase(), platform: b.platform, format: b.format, page: b.page, scheduled_date: b.scheduled_date };
  });
  const out = read ?? {
    working_objective: c.objective, reader: c.content_spec?.audience ?? "", purpose: "", takeaway: "", success_measure: "", angle_rules: [],
  };
  const md = [
    `## Objective`,
    asStr(out.working_objective, 1500),
    out.reader ? `**Reader.** ${asStr(out.reader, 700)}` : "",
    out.purpose ? `**Purpose.** ${asStr(out.purpose, 500)}` : "",
    out.takeaway ? `**Takeaway.** ${asStr(out.takeaway, 500)}` : "",
    out.success_measure ? `**Measure of success.** ${asStr(out.success_measure, 500)}` : "",
    strList(out.angle_rules).length ? `### Rules for every output\n${bullets(strList(out.angle_rules))}` : "",
    `### The ${items.length} output${items.length === 1 ? "" : "s"}\n${mdTable(["#", "Output", "Topic", "Angle"], items.map((i) => [i.idx, i.label, i.topic, i.angle || "—"]))}`,
    read ? "" : "_No model was available: the objective is the brief as written and each output keeps the brief's topic. With a model key, every output is given its own angle._",
  ].filter(Boolean).join("\n\n");
  return { mode: read ? "llm" : "rules", markdown: md, output: { ...out, items } };
}
