import "server-only";
import { HUMAN_PASS, SCORE_PARTS, SIMILARITY_LIMIT } from "@/lib/content";
import type { AgentCtx, AgentResult } from "./types";
import { asNum, asStr, bullets, clip, hostOf, mdTable, num, obj, objList, pool, prior, warmPool, strList, tryPy, wordCount } from "./shared";
import { buildPack, factCheck, parseTagged, writerSystem } from "./compose";
import { listOutputs, saveFinal, saveScores, textOf, type OutputMeta } from "./outputs";

/** Every part of the score is held to this floor: an output with a part under it is revised at the final gate. */
const PART_FLOOR = 80;
const TUNE_ROUNDS = 3;
const TUNED = ["keywords", "voice", "originality", "seo", "brief"] as const;

export async function run(ctx: AgentCtx): Promise<AgentResult> {
  const c = ctx.campaign;
  const outs = (await listOutputs(ctx.tenantId, c.id)).filter((o) => textOf(o).trim());
  if (!outs.length) throw new Error("No output has been written yet. Run the writing agent first.");
  const p = await buildPack(ctx);
  const weights = Object.fromEntries(SCORE_PARTS.map((s) => [s.key, s.weight]));
  ctx.log(`Scoring ${outs.length} output${outs.length === 1 ? "" : "s"} in code: human, SEO, keywords, brief fit, voice, originality, grammar`);
  const label = (idx: unknown) => outs.find((o) => o.idx === Number(idx))?.label ?? `#${idx}`;
  type Cur = { title: string; text: string; meta: OutputMeta; grammarLeft: number | null };
  const cur = new Map<number, Cur>(outs.map((o) => [o.idx, { title: o.title, text: textOf(o), meta: o.meta, grammarLeft: o.grammar && o.grammar.checked !== false ? asNum(o.grammar.remaining_count) : null }]));
  const ownKeys = strList(prior(ctx, "brand").own_keys, 4).length ? strList(prior(ctx, "brand").own_keys, 4) : ["brand"];
  const scoreAll = (state: Map<number, Cur>) => ctx.py<Record<string, unknown>>("content_score", {
    outputs: outs.map((o) => { const x = state.get(o.idx)!; return {
      idx: o.idx, title: x.title, text: x.text, meta: x.meta, kind: p.kind.key, platform: o.meta.platform ?? null,
      item: p.allocation.find((a) => Number(a.idx) === o.idx) ?? null,
      word_target: p.kind.key === "meta" ? null : p.wordTarget,
      grammar_remaining: x.grammarLeft,
    }; }),
    density: p.density, requirements: p.requirements, voice: p.voice ?? undefined, allow: p.allow, banned_terms: p.banned,
    must_include: c.content_spec?.must_include ?? [], call_to_action: c.content_spec?.call_to_action || undefined, brand_domain: hostOf(c.brand_url) || undefined,
    cache_dir: ctx.cacheDir, competitor_keys: strList(prior(ctx, "past").competitor_keys, 12), own_keys: ownKeys, threshold: HUMAN_PASS, similarity_limit: SIMILARITY_LIMIT, weights,
  }, 300_000);
  let res = await scoreAll(cur);

  // ---- Revise to the floor --------------------------------------------------------------------------------------
  // Any output with a part under 80 is revised against exactly what the measurement found, then everything is measured
  // again. A revision is kept only if the weak parts rose, nothing that was at 80 fell under it and the human score held.
  const partsOf = (s: Record<string, unknown> | undefined) => obj(s?.parts);
  const deficit = (s: Record<string, unknown> | undefined) => TUNED.reduce((t, k) => { const v = asNum(partsOf(s)[k]); return t + (v == null ? 0 : Math.max(0, PART_FLOOR - v)); }, 0);
  const weakOf = (s: Record<string, unknown>) => TUNED.filter((k) => { const v = asNum(partsOf(s)[k]); return v != null && v < PART_FLOOR; });
  const tuning: { idx: number; round: number; parts: string[]; before: Record<string, unknown>; after: Record<string, unknown> | null; kept: boolean; why: string }[] = [];
  const system = writerSystem(p, ctx);
  let noModel = false;
  for (let round = 1; round <= TUNE_ROUNDS && !ctx.stopped() && !noModel; round++) {
    const now = objList(res.outputs, 60);
    const weak = now.filter((s) => weakOf(s).length && (cur.get(Number(s.idx))?.text ?? "").trim());
    if (!weak.length) break;
    ctx.log(`Round ${round}: ${weak.length} output${weak.length === 1 ? " has" : "s have"} a part under ${PART_FLOOR} — revising against what was measured`);
    const cand = new Map<number, Cur>();
    await warmPool(weak, 3, async (s) => {
      const idx = Number(s.idx), x = cur.get(idx)!, d = obj(s.detail), w = weakOf(s);
      const alloc = p.allocation.find((a) => Number(a.idx) === idx) ?? null;
      const kws = alloc ? [asStr(alloc.primary, 200), ...strList(alloc.secondary, 12, 200), ...strList(alloc.long_tail, 12, 200)].filter(Boolean) : [];
      const near = obj(d.nearest), v = obj(d.voice), kw = obj(d.keywords), seo = obj(d.seo), ov = objList(d.competitor_overlap, 3);
      const notes: string[] = [];
      if (w.includes("voice")) notes.push(`BRAND VOICE scored ${partsOf(s).voice} against ${asStr(v.reference, 120) || "the brand's own writing"}. Move each of these measures towards the brand's figure, across the whole text, not in one paragraph:\n${objList(v.gaps, 6).map((g) => `- ${asStr(g.label, 80)}: yours ${g.yours}, the brand's ${g.brand}. ${asStr(g.advice, 240)}`).join("\n")}`);
      if (w.includes("keywords")) notes.push(`KEYWORDS scored ${partsOf(s).keywords}.\n${strList(kw.notes, 12, 300).map((n) => `- ${n}`).join("\n")}\n${objList(kw.keywords, 40).filter((k) => k.status && k.status !== "ok").map((k) => `- "${asStr(k.keyword, 120)}" (${asStr(k.group, 20)}): used ${k.count}, wanted ${k.min}-${k.max}`).join("\n")}\n${objList(kw.forced, 5).map((f) => `- reads forced: "${asStr(f.sentence, 200)}"`).join("\n")}\nPut each keyword in a sentence that would be there anyway; where the plan names a place (title, first 100 words, a heading, the meta description), put the primary keyword there.`);
      if (w.includes("originality")) notes.push(`ORIGINALITY scored ${partsOf(s).originality}. ${near.idx != null ? `It reads too much like ${label(near.idx)}.` : ""}${ov.length ? ` It also overlaps ${ov.map((o) => asStr(o.url, 160)).join(", ")}.` : ""}\n${strList(near.shared_phrases, 14, 120).length ? `Phrases both texts use, to be said another way or dropped here (keep a keyword that is in your own plan): ${strList(near.shared_phrases, 14, 120).map((x) => `"${x}"`).join("; ")}.` : ""}\n${near.same_opening_type ? "Both open the same way: open this one differently (a scene, a number, a direct answer, a question — whichever the other did not use)." : ""}\n${strList(near.other_outline, 14, 120).length ? `The other text's headings, not to be mirrored: ${strList(near.other_outline, 14, 120).join(" | ")}.` : ""}\nDo not restate facts about the brand that the other output already covers unless this subject needs them; say what only this output can say.`);
      if (w.includes("seo")) notes.push(`SEO scored ${partsOf(s).seo}.\n${objList(seo.checks, 40).filter((k) => k.status === "fail" || k.status === "warn").map((k) => `- ${asStr(k.check, 80)}: ${asStr(k.note, 240)}${k.target ? ` (target ${asStr(k.target, 80)})` : ""}`).join("\n")}`);
      if (w.includes("brief")) notes.push(`BRIEF FIT scored ${partsOf(s).brief}. ${clip(d.brief, 1500, 12)}`);
      const words = wordCount(x.text);
      const r = await ctx.llm({
        task: c.content_spec?.writer_mode === "economy" && round === 1 ? "section_writer" : "human_rewrite", cache: true, maxTokens: Math.min(20000, Math.round(words * 3.4) + 2600), system: `${system}\n\nYou are now the finishing editor. A finished text was measured in code and some measures fell short. You revise it so those measures are met, and it still reads as one person's writing. You add no fact that is not already in the text.`,
        prompt: `THE TEXT (output #${idx}):\n<title>${x.title}</title>\n<body>\n${x.text}\n</body>\n<meta>${JSON.stringify(x.meta)}</meta>\n\nWHAT THE MEASUREMENT FOUND\n${notes.join("\n\n")}\n\nRULES\n- Fix what is listed. Leave alone what is not.\n- Keep every fact, figure, name, link and URL. Keep the length within 5% (${words} words now).\n${kws.length ? `- Planned keywords, which must stay in natural sentences: ${kws.join("; ")}.\n` : ""}- Everything in your system instructions about how a person writes still holds.\n\nReply in this order: <title>…</title> then <body>…the full revised text…</body> then <meta>{the same JSON keys, updated only where a fix needs it}</meta>.`,
      });
      if (!r) { noModel = true; return; }
      const got = parseTagged(r.text);
      if (!got || Math.abs(wordCount(got.body) - words) / Math.max(1, words) > 0.15) return;
      cand.set(idx, { title: got.title || x.title, text: got.body, meta: { ...x.meta, ...got.meta }, grammarLeft: x.grammarLeft });
    });
    if (!cand.size) break;
    // spelling and grammar on the new text, so a revision cannot quietly add errors
    await pool([...cand.entries()], 3, async ([, x]) => {
      const auto = await tryPy<{ text: string; remaining: unknown[] }>(ctx, "grammar_auto", { text: x.text, language: p.english, known_words: p.allow, online: false }, 180_000);
      if (auto?.text) { x.text = auto.text; x.grammarLeft = Array.isArray(auto.remaining) ? auto.remaining.length : x.grammarLeft; }
    });
    const trial = new Map(cur); for (const [k, v] of cand) trial.set(k, v);
    const res2 = await scoreAll(trial);
    const after = new Map(objList(res2.outputs, 60).map((s) => [Number(s.idx), s]));
    let kept = 0;
    for (const s of weak) {
      const idx = Number(s.idx); if (!cand.has(idx)) continue;
      const a = after.get(idx), pb = partsOf(s), pa = partsOf(a);
      const h1 = asNum(pb.human), h2 = asNum(pa.human);
      const humanOk = h1 == null || h2 == null || h2 >= Math.min(h1, HUMAN_PASS);
      const fell = SCORE_PARTS.map((x) => x.key).filter((k) => k !== "human" && (asNum(pb[k]) ?? 0) >= PART_FLOOR && asNum(pa[k]) != null && (asNum(pa[k]) as number) < PART_FLOOR);
      const better = deficit(a) < deficit(s) - 0.5;
      const ok = better && humanOk && !fell.length;
      tuning.push({ idx, round, parts: weakOf(s), before: pb, after: pa, kept: ok, why: ok ? "kept" : !better ? "the weak parts did not rise" : !humanOk ? `the human score fell (${h1} → ${h2})` : `${fell.join(", ")} fell under ${PART_FLOOR}` });
      if (ok) { cur.set(idx, cand.get(idx)!); kept++; }
      ctx.log(`Output ${idx}: ${weakOf(s).map((k) => `${k} ${pb[k]} → ${pa[k]}`).join(", ")} — ${ok ? "revision kept" : `revision not kept (${tuning[tuning.length - 1].why})`}`);
    }
    if (!kept) break;
    res = kept === cand.size ? res2 : await scoreAll(cur);
  }
  // Save every text that changed, with its new measurements.
  for (const o of outs) {
    const x = cur.get(o.idx)!;
    if (x.text === textOf(o)) continue;
    const d = obj(objList(res.outputs, 60).find((s) => Number(s.idx) === o.idx)?.detail);
    const g = obj(d.gate);
    await saveFinal(ctx.tenantId, c.id, o.idx, {
      final_md: x.text, title: x.title, meta: x.meta, words: wordCount(x.text),
      gate: { ...(o.gate ?? {}), ...(g.score != null ? { score: g.score, pass: (asNum(g.score) ?? 0) >= HUMAN_PASS, blocking: objList(g.blocking, 12), hits: objList(g.hits, 14) } : {}) },
      grammar: { ...(o.grammar ?? {}), remaining_count: x.grammarLeft, revised_at_final_gate: true },
    });
  }
  const scored = objList(res.outputs, 60);
  // Figures: every price, percentage, weight, ratio, year and count in each text is looked up in the brand's fact table and the brief.
  const figureNotes: string[] = [];
  if (p.factFigures) await pool(scored, 4, async (s) => {
    const fc = await factCheck(ctx, p, cur.get(Number(s.idx))?.text ?? "");
    if (!fc) return;
    (s.detail as Record<string, unknown>) = { ...obj(s.detail), facts: { checked: fc.checked, supported: fc.supported, unsupported: fc.unsupported } };
    for (const u of fc.unsupported.slice(0, 6)) figureNotes.push(`${label(s.idx)}: "${u.figure}" — ${u.sentence.slice(0, 180)}`);
  });
  for (const s of scored) await saveScores(ctx.tenantId, c.id, Number(s.idx), s);
  const summary = obj(res.summary);
  const sim = obj(res.similarity), max = obj(sim.max);
  const part = (s: Record<string, unknown>, k: string) => { const v = asNum(obj(s.parts)[k]); return v == null ? "n/a" : String(Math.round(v)); };
  const failed = scored.filter((s) => !s.pass);
  const stillLow = scored.flatMap((s) => SCORE_PARTS.filter((x) => { const v = asNum(obj(s.parts)[x.key]); return v != null && v < PART_FLOOR; }).map((x) => `${label(s.idx)}: ${x.label} ${Math.round(asNum(obj(s.parts)[x.key]) as number)}`));
  const md = [
    `## Final gate and content score`,
    `${num(summary.passed)} of ${num(summary.outputs)} output${summary.outputs === 1 ? "" : "s"} passed the final gate. Average score ${num(asNum(summary.average), 0)}; average human score ${num(asNum(summary.human_average), 0)} (pass mark ${HUMAN_PASS}).`,
    mdTable(["#", "Output", "Overall", "Human", "SEO", "Keywords", "Brief", "Voice", "Original", "Grammar", "Gate"], scored.map((s) => [Number(s.idx), label(s.idx), num(asNum(s.overall), 0), part(s, "human"), part(s, "seo"), part(s, "keywords"), part(s, "brief"), part(s, "voice"), part(s, "originality"), part(s, "grammar"), s.pass ? "passed" : "held"])),
    max.combined != null ? `**No two alike.** The closest pair is ${label(max.a)} and ${label(max.b)} at ${num(asNum(max.combined), 2)} similarity (limit ${SIMILARITY_LIMIT}): text, structure and opening compared for every pair.` : outs.length === 1 ? "" : "The pairwise similarity could not be computed.",
    tuning.length ? `### Revised at the gate\nEvery part is held to ${PART_FLOOR}. ${tuning.filter((t) => t.kept).length} revision${tuning.filter((t) => t.kept).length === 1 ? " was" : "s were"} kept, ${tuning.filter((t) => !t.kept).length} discarded.\n${mdTable(["#", "Round", "Part", "Before", "After", "Result"], tuning.flatMap((t) => t.parts.map((k) => [t.idx, t.round, k, String(t.before[k] ?? "—"), String(t.after?.[k] ?? "—"), t.kept ? "kept" : `not kept: ${t.why}`])))}` : "",
    stillLow.length ? `### Still under ${PART_FLOOR}\n${bullets(stillLow)}\nThese are measured shortfalls, shown as they are. Open the output on the score page to see exactly which measure is short.` : "",
    p.factFigures ? (figureNotes.length ? `### Figures to check\nThese figures are not on the brand's pages or in the brief. Confirm each one or remove it before publishing.\n${bullets(figureNotes.slice(0, 30))}` : `**Figures.** Every price, percentage, weight, ratio, year and count in the outputs was found on the brand's own pages or in the brief (${p.factFigures} distinct figures in the fact table).`) : "",
    failed.length ? `### Held at the gate\n${bullets(failed.map((s) => `${label(s.idx)}: ${strList(s.fail_reasons, 4, 240).join("; ") || "below the pass mark"}`))}` : "",
    `### How the score is made\n${mdTable(["Part", "Weight", "What it measures"], SCORE_PARTS.map((s) => [s.label, `${Math.round(s.weight * 100)}%`, s.what]))}\nEvery part is computed in code from the text. A part that does not apply to this kind of content is left out and the weights are rescaled. No model gives or adjusts a score.`,
  ].filter(Boolean).join("\n\n");
  return {
    mode: tuning.length ? "llm" : "rules", markdown: md,
    output: { summary, similarity: { max: sim.max ?? null, nearest: sim.nearest ?? null, pairs: objList(sim.pairs, 400).map((x) => ({ a: x.a, b: x.b, combined: x.combined, text_similarity: x.text_similarity, structure_similarity: x.structure_similarity, opening_similarity: x.opening_similarity })) },
      outputs: scored.map((s) => ({ idx: s.idx, label: label(s.idx), overall: s.overall, pass: s.pass, parts: s.parts, fail_reasons: s.fail_reasons, words: s.words })), tuning, part_floor: PART_FLOOR, still_under_floor: stillLow, threshold: HUMAN_PASS, similarity_limit: SIMILARITY_LIMIT, weights },
  };
}
