import "server-only";
import { HUMAN_PASS } from "@/lib/content";
import type { AgentCtx, AgentResult } from "./types";
import { askJson, asNum, asStr, bullets, mdTable, num, objList, strList, warmPool, tryPy, wordCount } from "./shared";
import { autofix, buildPack, faqsOf, parseTagged, writerSystem, type Draft, type Pack } from "./compose";
import { parseSpans, spanPlan, spliceBlocks } from "./spans";
import { listOutputs, saveHuman, type OutputMeta, type OutputRow } from "./outputs";

const MAX_ROUNDS = 3;
type Gate = Record<string, unknown>;
type Round = { round: number; score: number | null; blocking: number; hits: number; reader: number; action: string };

const scan = (ctx: AgentCtx, p: Pack, o: OutputRow, text: string) =>
  tryPy<Gate>(ctx, "gate_scan", { text, kind: p.kind.key, platform: o.meta.platform, allow: p.allow, banned_terms: p.banned, voice: p.voice ?? undefined, threshold: HUMAN_PASS }, 60_000);

/** Keep the gate result small enough to store and show. */
export const trimGate = (g: Gate | null) => g && {
  score: g.score ?? null, pass: g.pass ?? null, threshold: g.threshold ?? HUMAN_PASS, words: g.words ?? null, categories: g.categories ?? null,
  blocking: objList(g.blocking, 12), hits: objList(g.hits, 14), flagged_sentences: objList(g.flagged_sentences, 14), rhythm: g.rhythm ?? null, paragraphs: g.paragraphs ?? null,
  headings: g.headings ?? null, voice_distance: g.voice_distance ?? null, notes: strList(g.notes, 10, 300), verdict: asStr(g.verdict, 400),
};

async function refine(ctx: AgentCtx, p: Pack, system: string, o: OutputRow) {
  const alloc = p.allocation.find((a) => Number(a.idx) === o.idx) ?? null;
  const kws = alloc ? [asStr(alloc.primary, 200), ...strList(alloc.secondary, 12, 200), ...strList(alloc.long_tail, 12, 200)].filter(Boolean) : [];
  let text = o.draft_md ?? "", title = o.title, meta: OutputMeta = { ...o.meta };
  const history: Round[] = [];
  const economy = ctx.campaign.content_spec?.writer_mode === "economy" && !p.social;
  let gate = await scan(ctx, p, o, text);
  const first = asNum(gate?.score);
  // What code can correct by rule is corrected before any model is asked (and kept only if the gate does not fall).
  let ruleFixes = 0;
  {
    const af = await autofix(ctx, p, o.meta.platform, text);
    if (af.fixes) {
      const g1 = await scan(ctx, p, o, af.text);
      if (g1 && (asNum(g1.score) ?? 0) >= (first ?? 0)) { text = af.text; gate = g1; ruleFixes = af.fixes; ctx.log(`Output ${o.idx}: ${af.fixes} tell${af.fixes === 1 ? "" : "s"} corrected by rule, gate ${first ?? "n/a"} → ${g1.score}`); }
    }
  }
  let spanRounds = 0;
  let modelUsed = false, noModel = false;
  let judge: Record<string, unknown> | null = null;

  for (let round = 1; round <= MAX_ROUNDS && !ctx.stopped(); round++) {
    // A second lab reads for what code cannot count: sentences that are grammatical, on-topic and still sound generated.
    const reader = await askJson(ctx, {
      task: "human_detect", maxTokens: 2500,
      system: "You are an editor who has read thousands of machine-written drafts and can hear them: the safe generality, the balanced both-sides sentence, the tidy moral at the end of a paragraph, the adjective that adds nothing, the sentence that explains what the previous one already said. You are shown a text. Quote only passages that truly read as machine-written; a plain, specific sentence is not a tell. Reply with JSON only.",
      prompt: `Kind of content: ${p.kind.label}${o.meta.platform ? ` for ${o.meta.platform}` : ""}. Brand: ${ctx.campaign.brand}.\n\nTEXT:\n${text}\n\nReturn JSON: {"reads_as": "human | mostly human | mixed | machine", "passages": [{"quote": "the exact words from the text, up to 30 words", "why": "what gives it away", "fix": "what a person would have written instead, described"}]}\nAt most 8 passages. An empty list is a valid answer.`,
    });
    const passages = objList(reader?.passages, 8).map((x) => ({ quote: asStr(x.quote, 400), why: asStr(x.why, 240), fix: asStr(x.fix, 240) })).filter((x) => x.quote && text.includes(x.quote.slice(0, Math.min(40, x.quote.length))));
    const blocking = objList(gate?.blocking, 20), hits = objList(gate?.hits, 30), flagged = objList(gate?.flagged_sentences, 40);
    const score = asNum(gate?.score);
    const clean = !!gate?.pass && passages.length === 0;
    if (clean) { history.push({ round, score, blocking: 0, hits: hits.length, reader: 0, action: "passed" }); break; }
    if (!gate && !reader) { history.push({ round, score: null, blocking: 0, hits: 0, reader: 0, action: "could not be checked" }); break; }

    // Only the paragraphs that hold a flagged sentence go to the model; code puts them back. A piece that is flagged
    // nearly everywhere, or only for its overall shape, gets one whole rewrite instead.
    let spanDraft: Draft | null = null;
    const plan = spanPlan(text, [...flagged.map((f) => asStr(f.sentence, 400)), ...passages.map((x) => x.quote), ...blocking.map((h) => asStr(h.example, 220)), ...hits.map((h) => asStr(h.example, 220))].filter(Boolean));
    if (plan) {
      const reasons = (b: string) => [...flagged.filter((f) => spanPlan(b, [asStr(f.sentence, 400)])).flatMap((f) => strList(f.reasons, 3, 140)), ...passages.filter((x) => spanPlan(b, [x.quote])).map((x) => `${x.why}. ${x.fix}`)].slice(0, 6);
      const sr = await ctx.llm({
        task: economy && round === 1 ? "section_writer" : "human_rewrite", cache: true,
        maxTokens: Math.min(12000, Math.round(plan.idx.reduce((t, i) => t + wordCount(plan.blocks[i]), 0) * 3.2) + 1500),
        system: `${system}\n\nYou are now the rewriting editor at the AI check gate. You are shown only the paragraphs of a piece that were flagged. You rewrite each so a person wrote it: specific where it was general, uneven where it was regular, plain where it was ornate. You add no new facts and never swap one stock phrase for another.`,
        prompt: `THE PIECE: "${title}" (output #${o.idx}, ${o.label}). Its headings: ${(text.match(/^#{1,3}\s+.+$/gm) ?? []).map((h) => h.replace(/^#+\s+/, "")).slice(0, 14).join(" | ")}

GATE SCORE: ${score ?? "n/a"} of 100 (pass mark ${HUMAN_PASS}).
${blocking.length ? `MUST GO wherever it appears: ${blocking.map((h) => `"${asStr(h.term, 80)}" — ${asStr(h.fix, 160)}`).join("; ")}` : ""}

PARAGRAPHS TO REWRITE (each with what was flagged in it):
${plan.idx.map((i) => `<p n="${i}">${plan.blocks[i]}</p>\n${reasons(plan.blocks[i]).map((r) => `  - ${r}`).join("\n")}`).join("\n\n")}

RULES
- Rewrite every paragraph above, and only those. Keep each one's facts, figures, names, links with their URLs, and its length within 15%.
- A heading stays a heading; a paragraph stays one paragraph.
${kws.length ? `- These keywords stay wherever they already are, in natural sentences: ${kws.join("; ")}.` : ""}
- Vary sentence length inside each paragraph; do not add filler.
Reply with the rewritten paragraphs only, each as <p n="the same number">…</p>, and nothing else.`,
      });
      const got = sr ? parseSpans(sr.text) : new Map<number, string>();
      const sp = spliceBlocks(text, new Map([...got].filter(([i]) => plan.idx.includes(i))));
      if (sp.replaced) {
        const m2 = { ...meta }, fq = faqsOf(sp.text);
        if (fq.length && Array.isArray((m2 as Record<string, unknown>).faqs)) (m2 as Record<string, unknown>).faqs = fq;
        spanDraft = { title, body: sp.text, meta: m2 };
        spanRounds++;
        modelUsed = true;
        ctx.log(`Output ${o.idx}: ${sp.replaced} of ${text.split(/\n{2,}/).length} paragraphs rewritten (the rest untouched)`);
      }
    }
    const rewrite = spanDraft ? null : await ctx.llm({
      task: economy && round === 1 ? "section_writer" : "human_rewrite", cache: true, maxTokens: Math.min(20000, Math.round(wordCount(text) * 3.4) + 2600),
      system: `${system}\n\nYou are now the rewriting editor at the AI check gate. A draft has been measured. You change the flagged passages so a person wrote them: specific where they were general, uneven where they were regular, plain where they were ornate. You do not polish what was not flagged, you add no new facts, and you never swap one stock phrase for another.`,
      prompt: `THE DRAFT (output #${o.idx}, ${o.label}):\n<title>${title}</title>\n<meta>${JSON.stringify(meta)}</meta>\n<body>\n${text}\n</body>\n
GATE SCORE: ${score ?? "n/a"} of 100 (pass mark ${HUMAN_PASS}). ${asStr(gate?.verdict, 300)}
${blocking.length ? `MUST GO (blocking): ${blocking.map((h) => `"${asStr(h.term, 80)}" — ${asStr(h.fix, 160)}`).join("; ")}` : ""}
${hits.length ? `PATTERNS FOUND:\n${hits.slice(0, 16).map((h) => `- [${asStr(h.kind)}] "${asStr(h.term, 80)}" ×${h.count ?? 1}: ${asStr(h.why, 160)} Fix: ${asStr(h.fix, 160)}${h.example ? ` e.g. "${asStr(h.example, 200)}"` : ""}`).join("\n")}` : ""}
${flagged.length ? `SENTENCES TO REWRITE:\n${flagged.slice(0, 24).map((f) => `- "${asStr(f.sentence, 260)}" (${strList(f.reasons, 4, 100).join("; ")})`).join("\n")}` : ""}
${passages.length ? `A HUMAN EDITOR ALSO MARKED:\n${passages.map((x) => `- "${x.quote}" — ${x.why}. ${x.fix}`).join("\n")}` : ""}
RHYTHM: ${JSON.stringify(gate?.rhythm ?? {})}. ${strList(gate?.notes, 6, 240).join(" ")}

RULES FOR THIS REWRITE
- Keep every fact, figure, name, link and its URL, and the order of sections. Keep the length within 5% (${wordCount(text)} words now).
- Keep the headings unless a heading itself is flagged.
${kws.length ? `- These keywords must each still appear as often as they do now, in natural sentences: ${kws.join("; ")}.` : ""}
- Where the rhythm is flagged, split or join sentences so lengths vary; do not add filler.
- Update "meta" only where the body text it quotes has changed (hook, faqs, h1).
Reply in exactly this shape and nothing else:\n<title>…</title>\n<body>\n…\n</body>\n<meta>{…}</meta>`,
    });
    if (!rewrite && !spanDraft) { noModel = !modelUsed; history.push({ round, score, blocking: blocking.length, hits: hits.length, reader: passages.length, action: "no rewriting model answered" }); break; }
    modelUsed = true;
    const d0 = spanDraft ?? parseTagged(rewrite!.text);
    const d = d0 ? { ...d0, body: (await autofix(ctx, p, o.meta.platform, d0.body)).text } : null;
    if (!d) { history.push({ round, score, blocking: blocking.length, hits: hits.length, reader: passages.length, action: "rewrite unreadable, kept the previous text" }); continue; }
    const g2 = await scan(ctx, p, o, d.body);
    const s2 = asNum(g2?.score), w0 = wordCount(text), w2 = wordCount(d.body);
    const keptKeywords = kws.every((k) => { const re = new RegExp(k.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/\s+/g, "\\s+"), "i"); return !re.test(text) || re.test(d.body); });
    const better = s2 != null && (score == null || s2 > score || (s2 === score && objList(g2?.blocking).length < blocking.length) || (s2 >= HUMAN_PASS && passages.length > 0));
    const sized = Math.abs(w2 - w0) / Math.max(1, w0) <= 0.15;
    if (better && sized && keptKeywords) {
      text = d.body; title = d.title || title; meta = { ...meta, ...d.meta }; gate = g2;
      history.push({ round, score, blocking: blocking.length, hits: hits.length, reader: passages.length, action: `rewritten → ${s2}` });
    } else history.push({ round, score, blocking: blocking.length, hits: hits.length, reader: passages.length, action: !sized ? `rewrite changed the length too much (${w0} → ${w2}), kept the previous text` : !keptKeywords ? "rewrite dropped a planned keyword, kept the previous text" : `rewrite did not score higher (${s2 ?? "n/a"}), kept the previous text` });
  }

  // A third lab gives its own reading. It is recorded beside the code score, never used in place of it.
  if (modelUsed || !noModel) {
    judge = await askJson(ctx, {
      task: "human_judge", maxTokens: 900,
      system: "You judge whether a text reads as written by a person or generated by a language model. Be strict and honest; you gain nothing from either answer. Reply with JSON only.",
      prompt: `TEXT:\n${text}\n\nReturn JSON: {"reads_as": "human | mostly human | mixed | machine", "confidence": 0-100, "tells": ["up to 4 short quotes that still sound generated, or none"], "strongest_human_trait": "what in it sounds most like a person"}`,
    });
  }
  const final = asNum(gate?.score);
  await saveHuman(ctx.tenantId, ctx.campaign.id, o.idx, {
    human_md: text, title, meta, words: wordCount(text), gate_history: history,
    gate: { ...(trimGate(gate) ?? {}), first_score: first, second_opinion: judge ? { reads_as: asStr(judge.reads_as, 40), confidence: asNum(judge.confidence), tells: strList(judge.tells, 4, 200), strongest_human_trait: asStr(judge.strongest_human_trait, 240) } : null },
  });
  ctx.log(`Output ${o.idx}: gate ${first ?? "n/a"} → ${final ?? "n/a"} in ${history.length} round${history.length === 1 ? "" : "s"}${gate?.pass ? " · passed" : " · not passed"}${judge ? ` · second opinion: ${asStr(judge.reads_as, 30)}` : ""}`);
  return { idx: o.idx, label: o.label, title, first, final, pass: !!gate?.pass, rounds: history, judge: judge ? asStr(judge.reads_as, 40) : null, noModel, left: objList(gate?.hits, 4).map((h) => asStr(h.term, 60)) };
}

export async function run(ctx: AgentCtx): Promise<AgentResult> {
  const outs = (await listOutputs(ctx.tenantId, ctx.campaign.id)).filter((o) => (o.draft_md ?? "").trim());
  if (!outs.length) throw new Error("No output has been written yet. Run the writing agent first (it needs a model key in Settings → Keys).");
  const p = await buildPack(ctx);
  const system = writerSystem(p, ctx);
  ctx.log(`The AI check gate: ${outs.length} output${outs.length === 1 ? "" : "s"}, pass mark ${HUMAN_PASS}, up to ${MAX_ROUNDS} rewrite rounds each`);
  const res = await warmPool(outs, 3, (o) => refine(ctx, p, system, o));
  const passed = res.filter((r) => r.pass).length;
  const noModel = res.every((r) => r.noModel);
  const avg = (k: "first" | "final") => { const v = res.map((r) => r[k]).filter((x): x is number => x != null); return v.length ? v.reduce((s, x) => s + x, 0) / v.length : null; };
  const why = objList(p.rules.why_ai_is_predictable, 14);
  const md = [
    `## Human Pro: the AI check gate`,
    `${passed} of ${res.length} output${res.length === 1 ? "" : "s"} passed at ${HUMAN_PASS} or above. Average gate score ${num(avg("first"), 0)} → ${num(avg("final"), 0)}.${noModel ? " No rewriting model was available, so the drafts were measured but not rewritten." : ""}`,
    mdTable(["#", "Output", "Before", "After", "Rounds", "Gate", "Second opinion", "Still flagged"], res.map((r) => [r.idx, r.label, r.first ?? "—", r.final ?? "—", r.rounds.length, r.pass ? "passed" : "not passed", r.judge ?? "—", r.left.join(", ") || "—"])),
    `_The score is this app's own measure, computed in code from the patterns below. It is not a guarantee about any third-party AI detector: those tools use their own models and disagree with each other._`,
    why.length ? `### How the gate works: why machine text is predictable\n${mdTable(["Pattern", "Why a model writes it", "What a person writes instead"], why.map((w) => [asStr(w.pattern, 160), asStr(w.why, 260), asStr(w.instead, 220)]))}` : "",
    res.some((r) => !r.pass) ? `### Not passed\n${bullets(res.filter((r) => !r.pass).map((r) => `#${r.idx} ${r.label}: ${r.final ?? "n/a"} after ${r.rounds.length} round${r.rounds.length === 1 ? "" : "s"} (${r.rounds[r.rounds.length - 1]?.action ?? ""}). Run Human Pro again or edit the flagged sentences on the Content score page.`))}` : "",
  ].filter(Boolean).join("\n\n");
  return {
    mode: noModel ? "rules" : "llm", markdown: md,
    output: { outputs: res, passed, failed: res.length - passed, average_before: avg("first"), average_after: avg("final"), threshold: HUMAN_PASS, max_rounds: MAX_ROUNDS,
      rules: { why_ai_is_predictable: why, never_use: strList(p.rules.never_use, 300, 60), avoid: strList(p.rules.avoid, 300, 60), constructions: strList(p.rules.constructions, 40, 240), rhythm_rules: strList(p.rules.rhythm_rules, 20, 240), structure_rules: strList(p.rules.structure_rules, 20, 240), platform_rules: strList(p.rules.platform_rules, 20, 240) } },
  };
}

