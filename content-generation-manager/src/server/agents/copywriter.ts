import "server-only";
import type { TaskKey } from "../llm";
import type { AgentCtx, AgentResult } from "./types";
import { askJson, asNum, asStr, clip, mdTable, num, objList, pool } from "./shared";
import { askDraft, bodyFirst, buildPack, checkDraft, dedupe, itemBrief, materialBlock, parseTagged, writerSystem, type Pack, type Written } from "./compose";
import type { Item } from "./items";
import { clearOutputs, saveDraft } from "./outputs";

const TEAM: { task: TaskKey; seat: string; bent: string }[] = [
  { task: "copy_a", seat: "Writer A", bent: "You go for the human truth: the small real observation about how people live with this product that makes a line land." },
  { task: "copy_b", seat: "Writer B", bent: "You go for wit and surprise: wordplay that a native speaker would grin at, a turn the reader did not see coming. Never a pun for its own sake." },
  { task: "copy_c", seat: "Writer C", bent: "You go for the plain, hard-working line: the benefit said so simply and concretely that it needs no cleverness." },
];

const SPEC = (it: Item, target: number) => `Reply in exactly this shape and nothing else:
<title>${it.format ?? "Copy"}: a four-to-seven word name for this set's idea</title>
<meta>{"format": "${it.format ?? ""}", "idea": "the one thought behind the set, in a sentence", "lines": [{"line": "a finished line", "note": "where it would run, or why it works, in under 15 words"}]}</meta>
<body>
Markdown, about ${target} words in all: the finished lines as a plain list (one per line, no bold lead-ins), and where the format needs more than lines (ad copy, a script, an email) the short body copy under them.
</body>`;

async function oneSet(ctx: AgentCtx, p: Pack, it: Item, system: string, material: string, extra = ""): Promise<Written> {
  const b = itemBrief(p, ctx, it);
  const target = b.target ?? 120;
  const pitches = (await Promise.all(TEAM.map(async (t) => {
    const r = await askJson(ctx, {
      task: t.task, maxTokens: 2500,
      system: `${system}\n\nYou are ${t.seat} in a three-person creative team pitching to a creative director. ${t.bent} Reply with JSON only.`,
      prompt: `${material}\n\n${b.text}\n${extra}\n\nPitch 8 ${it.format ?? "lines"} for this brief. Each must be a line a person would say out loud, true to the product, and unlike the other seven. Return JSON: {"lines": [{"line": "", "thinking": "the thought behind it, under 20 words"}], "territory": "the idea your lines share, in a sentence"}`,
    });
    const lines = objList(r?.lines, 12).map((l) => ({ line: asStr(l.line, 400), thinking: asStr(l.thinking, 200) })).filter((l) => l.line);
    if (lines.length) ctx.log(`Set ${it.idx}: ${t.seat} pitched ${lines.length} lines`);
    return lines.length ? { seat: t.seat, territory: asStr(r?.territory, 300), lines } : null;
  }))).filter((x): x is NonNullable<typeof x> => !!x);
  if (!pitches.length) ctx.log(`Set ${it.idx}: no team model answered, so the creative director writes this set alone`);
  else if (pitches.length < TEAM.length) ctx.log(`Set ${it.idx}: ${pitches.length} of ${TEAM.length} team models answered`);

  const spec = bodyFirst(SPEC(it, target));
  const got = await askDraft(ctx, {
    what: `Copy set ${it.idx}`,
    task: "copy_director", maxTokens: 5000,
    system: `${system}\n\nYou are the creative director. Your team has pitched. You choose with taste, you are hard on anything generic, and you finish the work yourself: sharpen the wording, cut every spare word, make each line sound like a native speaker of the voice asked for. A line that any brand in the category could run is rejected.`,
    prompt: `${material}\n\n${b.text}\n${extra}\n\nTHE PITCHES: ${clip(pitches, 9000, 12)}\n\nPick the strongest idea (or fuse two), then write the finished set: 5-8 lines that belong together but do not repeat each other's shape, plus body copy where the format needs it.\n\n${spec}`,
  });
  if (got === "no-model") throw new Error("The creative director model did not answer. Add an Anthropic key (or an OpenRouter key) in Settings → Keys; copy is never written by rules.");
  if (!got) throw new Error(`Copy set ${it.idx}: the creative director answered three times without any usable text. Its replies are in the work log; choose a different model for the copy director in Settings → Models and run the agent again.`);
  const dir = { model: got.model };
  let draft = got.draft;
  let check = await checkDraft(ctx, p, it, draft, target, b.alloc);
  let revisions = 0;
  if (check.problems.length && !ctx.stopped()) {
    const r = await ctx.llm({ task: "copy_director", maxTokens: 3500, system, prompt: `${b.text}\n\nYOUR SET:\n<title>${draft.title}</title>\n<body>\n${draft.body}\n</body>\n<meta>${JSON.stringify(draft.meta)}</meta>\n\nMeasured in code, it has these problems. Fix each and change nothing else:\n${check.problems.map((x) => `- ${x}`).join("\n")}\n\n${spec}` });
    const again = r ? parseTagged(r.text) : null;
    if (again) {
      const c2 = await checkDraft(ctx, p, it, again, target, b.alloc);
      if (c2.problems.length <= check.problems.length) { draft = again; check = c2; revisions = 1; }
    }
  }
  draft.meta.format = it.format;
  ctx.log(`Set ${it.idx} "${draft.title.slice(0, 60)}": ${objList(draft.meta.lines).length} lines · ${check.words} words · gate ${check.gate?.score ?? "n/a"}`);
  return { item: it, draft, check, blueprint: { ...b.blueprint, team: pitches.map((x) => ({ seat: x.seat, territory: x.territory, lines: x.lines.length })) }, model: dir.model, revisions };
}

export async function run(ctx: AgentCtx): Promise<AgentResult> {
  const c = ctx.campaign;
  const p = await buildPack(ctx);
  const system = writerSystem(p, ctx);
  const material = materialBlock(p, ctx);
  ctx.log(`${p.items.length} copy set${p.items.length === 1 ? "" : "s"}: three models pitch, the creative director finishes`);
  await clearOutputs(ctx.tenantId, c.id);
  const save = (w: Written) => saveDraft(ctx.tenantId, c.id, { idx: w.item.idx, kind: p.kind.key, label: w.item.label, writer: "copywriter", blueprint: w.blueprint, title: w.draft.title, draft_md: w.draft.body, meta: w.draft.meta, words: w.check.words, model: w.model });
  let written = await pool(p.items, 2, async (it) => {
    const w = await oneSet(ctx, p, it, system, material);
    await save(w);
    return w;
  });
  const dd = await dedupe(ctx, p, written, async (w, extra) => {
    const fresh = await oneSet(ctx, p, w.item, system, material, extra);
    await save(fresh);
    return fresh;
  });
  written = dd.written;
  const md = [
    `## Copy written`,
    `${written.length} set${written.length === 1 ? "" : "s"}. Each began as pitches from up to three models from three labs; the creative director chose, sharpened and finished.${dd.rebuilt.length ? ` ${dd.rebuilt.length} rebuilt for reading too much like another set.` : ""}`,
    mdTable(["#", "Format", "Idea", "Lines", "Gate"], written.map((w) => [w.item.idx, w.item.format ?? "", asStr(w.draft.meta.idea, 160) || w.draft.title, objList(w.draft.meta.lines).length, w.check.gate?.score == null ? "—" : num(asNum(w.check.gate.score))])),
    ...written.map((w) => `### ${w.item.idx}. ${w.draft.title}\n${objList(w.draft.meta.lines, 8).map((l) => `- ${asStr(l.line, 300)}`).join("\n")}`),
  ].join("\n\n");
  return {
    mode: "llm", markdown: md,
    output: { outputs: written.map((w) => ({ idx: w.item.idx, label: w.item.label, title: w.draft.title, words: w.check.words, gate: w.check.gate?.score ?? null, problems: w.check.problems, team: w.blueprint.team })), rebuilt: dd.rebuilt, similarity: dd.similarity ? { max: dd.similarity.max ?? null } : null },
  };
}
