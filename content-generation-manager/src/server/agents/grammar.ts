import "server-only";
import { HUMAN_PASS } from "@/lib/content";
import type { AgentCtx, AgentResult } from "./types";
import { askJson, asNum, asStr, bullets, mdTable, num, objList, pool, strList, tryPy, wordCount } from "./shared";
import { buildPack, type Pack } from "./compose";
import { trimGate } from "./humanpro";
import { listOutputs, saveFinal, type OutputRow } from "./outputs";

type Issue = Record<string, unknown>;
const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

async function check(ctx: AgentCtx, p: Pack, o: OutputRow) {
  const before = o.human_md ?? o.draft_md ?? "";
  const known = p.allow;
  const auto = await tryPy<{ text: string; applied: Issue[]; remaining: Issue[]; tools: Issue[] }>(ctx, "grammar_auto", { text: before, language: p.english, known_words: known, online: true }, 180_000);
  if (!auto) {
    await saveFinal(ctx.tenantId, ctx.campaign.id, o.idx, { final_md: before, title: o.title, meta: o.meta, gate: o.gate, words: wordCount(before), grammar: { checked: false, note: "The grammar tools could not run on this output.", found: null, fixed: 0, remaining: [], tools: [] } });
    return { idx: o.idx, label: o.label, found: null as number | null, fixed: 0, model_fixed: 0, remaining: null as number | null, tools: [] as Issue[], checked: false };
  }
  let text = auto.text || before;
  const applied = objList(auto.applied, 200);
  let remaining = objList(auto.remaining, 200);
  let modelFixed = 0;
  const reverted: string[] = [];

  // What the tools could not settle on their own goes to a model, which may only make the smallest edit that fixes it.
  const open = remaining.filter((i) => i.category !== "style" || i.confidence !== "low").slice(0, 30);
  if (open.length && !ctx.stopped()) {
    const r = await askJson(ctx, {
      task: "grammar", maxTokens: 3000,
      system: `You are a proofreader working in ${p.english}. You fix spelling, grammar and punctuation errors with the smallest possible edit. You never rephrase for style, never change a fact, a name, a keyword or a deliberate fragment, and you leave alone anything that is a matter of taste. Brand and product names are correct as written: ${known.slice(0, 60).join(", ")}. Reply with JSON only.`,
      prompt: `TEXT:\n${text}\n\nISSUES THE TOOLS RAISED (some are false alarms):\n${open.map((i, n) => `${n + 1}. [${asStr(i.category)}] "${asStr(i.text, 80)}" in "…${asStr(i.context, 120)}…": ${asStr(i.message, 200)}${strList(i.replacements, 3).length ? ` Suggested: ${strList(i.replacements, 3).join(" / ")}` : ""}`).join("\n")}\n\nReturn JSON: {"fixes": [{"find": "the exact words in the text, long enough to occur once (5-12 words)", "replace": "the same words with only the error corrected", "why": "the rule, briefly"}], "false_alarms": ["issue numbers that are not errors, with a word on why"]}\nAlso fix any clear error you see that the tools missed. No style changes.`,
    });
    for (const f of objList(r?.fixes, 40)) {
      const find = asStr(f.find, 400), rep = asStr(f.replace, 400);
      if (!find || find === rep || !rep) continue;
      const n = text.split(find).length - 1;
      // only an edit that lands in exactly one place and barely changes the wording is taken
      if (n !== 1 || Math.abs(rep.length - find.length) > Math.max(12, find.length * 0.35)) continue;
      text = text.replace(find, rep);
      applied.push({ from: find, to: rep, rule: asStr(f.why, 160) || "model proofreading", by: "model" });
      modelFixed++;
    }
    if (modelFixed) {
      const again = await tryPy<{ issues: Issue[] }>(ctx, "grammar_check", { text, language: p.english, known_words: known, online: false }, 120_000);
      if (again) remaining = objList(again.issues, 200);
    }
  }

  // Proofreading must not cost the gate: re-measure, and if the score fell below the pass mark, the model's edits are undone.
  let gate = await tryPy<Record<string, unknown>>(ctx, "gate_scan", { text, kind: p.kind.key, platform: o.meta.platform, allow: p.allow, banned_terms: p.banned, voice: p.voice ?? undefined, threshold: HUMAN_PASS }, 60_000);
  const prev = asNum(o.gate?.score);
  if (modelFixed && gate && prev != null && (asNum(gate.score) ?? 0) < Math.min(prev, HUMAN_PASS)) {
    text = auto.text || before;
    reverted.push(`The model's ${modelFixed} edit${modelFixed === 1 ? "" : "s"} lowered the gate score (${prev} → ${gate.score}) and were undone.`);
    modelFixed = 0;
    remaining = objList(auto.remaining, 200);
    gate = await tryPy<Record<string, unknown>>(ctx, "gate_scan", { text, kind: p.kind.key, platform: o.meta.platform, allow: p.allow, banned_terms: p.banned, voice: p.voice ?? undefined, threshold: HUMAN_PASS }, 60_000);
  }
  // Meta fields that quote the body follow the body's spelling fixes.
  const meta = { ...o.meta };
  for (const a of applied) {
    const from = asStr(a.from, 400), to = asStr(a.to, 400);
    if (!from || !to || from.length < 3) continue;
    const re = new RegExp(`(?<![\\p{L}\\p{N}])${esc(from)}(?![\\p{L}\\p{N}])`, "gu");
    for (const k of ["meta_title", "meta_description", "h1", "hook", "cta"] as const) if (typeof meta[k] === "string") meta[k] = (meta[k] as string).replace(re, to);
  }
  const title = applied.reduce((t, a) => { const from = asStr(a.from, 400); return from.length >= 3 ? t.replace(new RegExp(`(?<![\\p{L}\\p{N}])${esc(from)}(?![\\p{L}\\p{N}])`, "gu"), asStr(a.to, 400)) : t; }, o.title);
  const found = applied.length + remaining.length;
  const keepGate = gate ? { ...(trimGate(gate) ?? {}), first_score: o.gate?.first_score ?? null, second_opinion: o.gate?.second_opinion ?? null } : o.gate;
  await saveFinal(ctx.tenantId, ctx.campaign.id, o.idx, {
    final_md: text, title, meta, gate: keepGate, words: wordCount(text),
    grammar: { checked: true, language: p.english, found, fixed: applied.length, fixed_by_model: modelFixed, applied: applied.slice(0, 60), remaining: remaining.slice(0, 40).map((i) => ({ text: asStr(i.text, 80), message: asStr(i.message, 240), category: asStr(i.category, 30), context: asStr(i.context, 160), replacements: strList(i.replacements, 3, 80), confidence: asStr(i.confidence, 10), source: asStr(i.source, 20) })), remaining_count: remaining.length, tools: objList(auto.tools, 8), notes: reverted },
  });
  ctx.log(`Output ${o.idx}: ${found} issue${found === 1 ? "" : "s"} found, ${applied.length} fixed, ${remaining.length} left`);
  return { idx: o.idx, label: o.label, found, fixed: applied.length, model_fixed: modelFixed, remaining: remaining.length, tools: objList(auto.tools, 8), checked: true };
}

export async function run(ctx: AgentCtx): Promise<AgentResult> {
  const outs = (await listOutputs(ctx.tenantId, ctx.campaign.id)).filter((o) => (o.human_md ?? o.draft_md ?? "").trim());
  if (!outs.length) throw new Error("No output has been written yet. Run the writing agent first.");
  const p = await buildPack(ctx);
  ctx.log(`Grammar and spelling in ${p.english}: LanguageTool, the spell checker and the online dictionary on ${outs.length} output${outs.length === 1 ? "" : "s"}`);
  // LanguageTool's public service allows about 20 requests a minute, so outputs go two at a time.
  const res = await pool(outs, 2, (o) => check(ctx, p, o));
  const tools = new Map<string, { ok: number; fail: number; note: string }>();
  for (const r of res) for (const t of r.tools) {
    const k = asStr(t.tool, 40), e = tools.get(k) ?? { ok: 0, fail: 0, note: "" };
    if (t.ok) e.ok++; else { e.fail++; e.note = asStr(t.note, 200); }
    tools.set(k, e);
  }
  const sum = (k: "found" | "fixed" | "remaining") => res.reduce((s, r) => s + (r[k] ?? 0), 0);
  const usedModel = res.some((r) => r.model_fixed > 0);
  const gaps = [...tools.entries()].filter(([, v]) => v.fail).map(([k, v]) => `${k} could not check ${v.fail} of ${v.ok + v.fail} output${v.ok + v.fail === 1 ? "" : "s"}${v.note ? ` (${v.note})` : ""}.`);
  if (res.some((r) => !r.checked)) gaps.push(`${res.filter((r) => !r.checked).length} output(s) could not be checked at all.`);
  const md = [
    `## Grammar and spelling`,
    `${num(sum("found"))} issue${sum("found") === 1 ? "" : "s"} found across ${res.length} output${res.length === 1 ? "" : "s"}; ${num(sum("fixed"))} fixed, ${num(sum("remaining"))} left for a person to decide (mostly matters of style the tools are unsure about).`,
    mdTable(["#", "Output", "Found", "Fixed", "Left"], res.map((r) => [r.idx, r.label, r.found ?? "—", r.fixed, r.remaining ?? "—"])),
    tools.size ? `### Tools\n${mdTable(["Tool", "Outputs checked", "Could not check"], [...tools.entries()].map(([k, v]) => [k, v.ok, v.fail]))}` : "",
    `_No checker can promise that nothing was missed. What it can do is show every issue it raised and what became of it; the issues left are listed per output on the Content score page._`,
    gaps.length ? `### Not available\n${bullets(gaps)}` : "",
  ].filter(Boolean).join("\n\n");
  return { mode: usedModel ? "llm" : "rules", markdown: md, output: { outputs: res.map(({ tools: _t, ...r }) => r), found: sum("found"), fixed: sum("fixed"), remaining: sum("remaining"), language: p.english, tools: Object.fromEntries(tools), gaps } };
}
