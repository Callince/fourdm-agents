import "server-only";
import type { TaskKey } from "../llm";
import type { AgentCtx, AgentResult } from "./types";
import { asNum, bullets, mdTable, num, objList, pool, warmPool } from "./shared";
import { buildPack, dedupe, materialBlock, writeOne as writeWhole, writerSystem, type Written } from "./compose";
import { clearOutputs, saveDraft } from "./outputs";
import { economyApplies, economyKit, writeOneEconomy } from "./economy";

/** The content writer and the social writer: one output at a time on its own blueprint, measured, then de-duplicated. */
export async function runWriter(ctx: AgentCtx, writer: "writer" | "social", task: TaskKey): Promise<AgentResult> {
  const c = ctx.campaign;
  const p = await buildPack(ctx);
  const system = writerSystem(p, ctx);
  const material = materialBlock(p, ctx);
  // Economy mode (long-form only): the writing model plans, a small model writes the sections, the writing model finishes.
  const economy = writer === "writer" && economyApplies(p, ctx);
  const kit = economy ? await economyKit(ctx, p) : null;
  if (economy) ctx.log(`Economy writer: each output is planned, written section by section by the small model, measured, and finished only where the checks say so`);
  const writeOne: typeof writeWhole = (c2, p2, it, t2, s2, m2, extra) => (kit ? writeOneEconomy(c2, p2, it, s2, m2, kit, extra) : writeWhole(c2, p2, it, t2, s2, m2, extra));
  ctx.log(`Writing ${p.items.length} ${p.kind.unit}${p.items.length === 1 ? "" : "s"}${p.kind.key === "meta" ? "" : ` of about ${p.wordTarget} words`}, three at a time`);
  await clearOutputs(ctx.tenantId, c.id);

  const save = (w: Written) => saveDraft(ctx.tenantId, c.id, { idx: w.item.idx, kind: p.kind.key, label: w.item.label, writer, blueprint: w.blueprint, title: w.draft.title, draft_md: w.draft.body, meta: w.draft.meta, words: w.check.words, model: w.model });
  // One output that cannot be written never costs the others: it is tried again by itself once the rest are done,
  // and only if that fails too is it reported as missing (the outputs that were written are kept).
  const failed: { idx: number; label: string; why: string }[] = [];
  const attempt = async (it: (typeof p.items)[number]): Promise<Written | null> => {
    try {
      const w = await writeOne(ctx, p, it, task, system, material);
      await save(w);
      return w;
    } catch (e) {
      if (ctx.stopped() || /No writing model answered/.test((e as Error).message)) throw e;
      ctx.log(`Output ${it.idx} could not be written: ${(e as Error).message}`);
      return null;
    }
  };
  const firstPass = await warmPool(p.items, 3, attempt);
  let written: Written[] = [];
  for (let i = 0; i < p.items.length; i++) {
    let w = firstPass[i];
    if (!w) {
      ctx.log(`Output ${p.items[i].idx}: trying once more by itself`);
      try { w = await writeOne(ctx, p, p.items[i], task, system, material); await save(w); }
      catch (e) { if (ctx.stopped()) throw e; failed.push({ idx: p.items[i].idx, label: p.items[i].label, why: (e as Error).message }); w = null; }
    }
    if (w) written.push(w);
  }
  if (!written.length) throw new Error(failed[0]?.why ?? "Nothing could be written.");
  const dd = await dedupe(ctx, p, written, async (w, extra) => {
    const fresh = await writeOne(ctx, p, w.item, task, system, material, extra);
    await save(fresh);
    return fresh;
  });
  written = dd.written;

  const max = dd.similarity ? objList([dd.similarity.max], 1)[0] : null;
  const gates = written.map((w) => asNum(w.check.gate?.score)).filter((x): x is number => x != null);
  const md = [
    `## ${writer === "social" ? "Social content" : "Content"} written`,
    `${written.length} ${p.kind.unit}${written.length === 1 ? "" : "s"} drafted${gates.length ? `; first-draft gate score averages ${num(gates.reduce((s, x) => s + x, 0) / gates.length, 0)} before Human Pro` : ""}.${dd.rebuilt.length ? ` ${dd.rebuilt.length} rebuilt for reading too much like another output.` : ""}${max ? ` The closest pair now (#${max.a} and #${max.b}) scores ${num(asNum(max.combined), 2)} on similarity.` : ""}`,
    mdTable(["#", "Output", "Title", "Words", "Gate", "Keywords", "Built as"], written.map((w) => [w.item.idx, w.item.label, w.draft.title.slice(0, 80), w.check.words, w.check.gate?.score == null ? "—" : String(w.check.gate.score), w.check.kw?.score == null ? "n/a" : String(w.check.kw.score), String((w.blueprint.construction as { structure: string }).structure).slice(0, 70)])),
    failed.length ? `### Not written\n${bullets(failed.map((f) => `#${f.idx} ${f.label}: ${f.why}`))}\n\nRun this agent again to write ${failed.length === 1 ? "it" : "them"}.` : "",
    written.some((w) => w.check.problems.length) ? `### Left for Human Pro\n${bullets(written.filter((w) => w.check.problems.length).map((w) => `#${w.item.idx}: ${w.check.problems.slice(0, 3).join(" ")}`))}` : "",
  ].filter(Boolean).join("\n\n");

  return {
    mode: "llm",
    markdown: md,
    output: {
      writer_mode: economy ? "economy" : "standard",
      outputs: written.map((w) => ({ idx: w.item.idx, label: w.item.label, title: w.draft.title, words: w.check.words, gate: w.check.gate?.score ?? null, keywords: w.check.kw?.score ?? null, problems: w.check.problems, revisions: w.revisions, construction: w.blueprint.construction })),
      gaps: failed.map((f) => `Output ${f.idx} (${f.label}) was not written: ${f.why}`),
      similarity: dd.similarity ? { max: dd.similarity.max ?? null } : null, rebuilt: dd.rebuilt, word_target: p.kind.key === "meta" ? null : p.wordTarget,
    },
  };
}
