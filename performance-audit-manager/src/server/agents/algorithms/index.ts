import { parseJson } from "../../llm";
import { kbState, PLATFORM_LABEL, rulePlatforms, rulesFor, STALE_DAYS, type AlgoRule } from "../../algo";
import type { Cell } from "../../cells";
import { asArr, asStr, briefBlock, bullets, clip, mdTable, obj, STYLE } from "../shared";
import { AGENT_META, type AgentCtx, type AgentResult, type Action, type Evidence, type Gate } from "../types";

/**
 * S1 · Algorithm intelligence. Reads the versioned rule base for the platforms in the brief; every rule keeps the
 * platform's own page and the date it was last confirmed. Rules with a machine check become `checks_for_s5`, which the
 * Algorithm Alignment Score is computed from. Soft gate: a rule older than 90 days is flagged, and stays flagged in the report.
 */
export async function run(ctx: AgentCtx): Promise<AgentResult> {
  const c = ctx.campaign;
  const platforms = rulePlatforms(c.platforms ?? []);
  const rules = await rulesFor(c.platforms ?? []);
  const kb = await kbState();
  ctx.log(`Rule base v${kb.kb_version}: ${rules.length} active rule(s) for ${platforms.map((p) => PLATFORM_LABEL[p] ?? p).join(", ")}${kb.last_refresh ? `; last re-read against the sources on ${kb.last_refresh}` : "; not yet re-read by the monthly refresh since it was shipped"}.`);

  const stale = rules.filter((r) => r.stale);
  const observed = rules.filter((r) => r.basis === "observed");
  const checks = rules.filter((r) => r.check_def).map((r) => ({
    rule_key: r.rule_key, platform: r.platform, metric: r.check_def!.metric, level: r.check_def!.level, op: r.check_def!.op, threshold: r.check_def!.threshold,
    window_days: r.check_def!.window_days ?? null, unit: r.check_def!.unit ?? "", applies_to: r.check_def!.applies_to ?? null, basis: r.basis, title: r.title, stale: r.stale,
  }));
  const oldest = rules.reduce((m, r) => Math.max(m, r.age_days), 0);

  const cells: Cell[] = [
    { id: "S1.rules.count", label: "Platform rules in force for this audit", value: rules.length, unit: "count", source: "algo_rules" },
    { id: "S1.rules.checks", label: "Rules with a machine check", value: checks.length, unit: "count", source: "algo_rules" },
    { id: "S1.rules.stale", label: `Rules older than ${STALE_DAYS} days`, value: stale.length, unit: "count", source: "algo_rules" },
    { id: "S1.rules.observed", label: "Rules that are practice, not documented by the platform", value: observed.length, unit: "count", source: "algo_rules" },
    { id: "S1.rules.oldest_days", label: "Age of the oldest rule", value: oldest, unit: "days", source: "algo_rules" },
    ...checks.map((k) => ({ id: `S1.threshold.${k.rule_key}`, label: `Threshold: ${k.title}`, value: k.threshold, unit: (k.unit === "pct" ? "" : k.unit === "x" ? "x" : k.unit === "ratio" ? "ratio" : k.unit === "count" ? "count" : "") as Cell["unit"],
      display: k.unit === "pct" ? `${k.threshold}%` : k.unit === "ratio" ? `${Math.round(k.threshold * 100)}%` : k.unit === "seconds" ? `${k.threshold} seconds` : k.unit === "ms" ? `${k.threshold} ms` : undefined,
      source: rules.find((r) => r.rule_key === k.rule_key)?.source_url ?? "", as_of: rules.find((r) => r.rule_key === k.rule_key)?.as_of })),
    // A rule's wording carries the platform's own figures ("about 50 results"). It is registered as a text cell, so the document quotes it by token and no figure in it is ever retyped.
    ...rules.flatMap((r): Cell[] => [
      { id: `S1.rule.${r.rule_key}.title`, label: `Rule: ${r.rule_key}`, text: r.title, display: r.title, source: r.source_url, as_of: r.as_of },
      { id: `S1.rule.${r.rule_key}.statement`, label: `Rule statement: ${r.rule_key}`, text: r.statement, display: r.statement, source: r.source_url, as_of: r.as_of },
    ]),
  ];
  await ctx.cells(cells);

  // The rules that matter most for THIS account. Code picks them (rules with a check first); a model may re-order and say why.
  const byKey = new Map(rules.map((r) => [r.rule_key, r]));
  let focus: { rule_key: string; why: string }[] = rules.filter((r) => r.check_def && r.basis === "documented").slice(0, 8).map((r) => ({ rule_key: r.rule_key, why: `It has a threshold that can be checked against this account's own data (${r.area.toLowerCase()}).` }));
  let mode: "llm" | "rules" = "rules";
  if (rules.length) {
    const r = await ctx.llm({
      json: true,
      system: `${STYLE}\nFrom the platform rules given, choose the 6 to 8 that matter most for auditing THIS brand's campaigns, most important first, and say why in one sentence each, in terms of this brief (objective, platforms, category). Use no figures at all in "why" — the rule's own statement carries its number. Choose only from the rule_key values given. Reply as JSON: {"focus": [{"rule_key": string, "why": string}]}.`,
      prompt: `BRIEF\n${clip(briefBlock(c), 4000)}\n\nRULES\n${clip(rules.map((x) => ({ rule_key: x.rule_key, platform: x.platform, area: x.area, title: x.title, statement: x.statement, checkable: !!x.check_def, basis: x.basis })), 14000, 80)}`,
    });
    if (r) {
      const picked = asArr(obj(parseJson(r.text)).focus).map((x) => ({ rule_key: asStr(obj(x).rule_key, 80), why: asStr(obj(x).why, 320) })).filter((x) => byKey.has(x.rule_key) && x.why && !/\d/.test(x.why));
      const seen = new Set<string>();
      const clean = picked.filter((x) => !seen.has(x.rule_key) && seen.add(x.rule_key));
      if (clean.length >= 4) { focus = clean.slice(0, 8); mode = "llm"; }
      else ctx.log("The model's choice of rules could not be used (unknown rule keys, or figures in the reasons) — the list is the code's own: checkable, documented rules first.");
    }
  }

  const gate: Gate = {
    name: AGENT_META.algorithms.gate, hard: false, passed: stale.length === 0 && rules.length > 0,
    reason: !rules.length ? "The rule base holds no active rule for the platforms in this brief — the Algorithm Alignment Score cannot be computed."
      : stale.length ? `${stale.length} of the ${rules.length} platform rules used here were last confirmed against their source more than ${STALE_DAYS} days ago (the oldest ${oldest} days). They are still applied, and each is flagged as stale in the report; the monthly refresh re-reads the sources.` : "",
    checks: [
      { check: "The rule base has rules for the platforms in the brief", passed: rules.length > 0, value: rules.length },
      { check: `No rule is older than ${STALE_DAYS} days`, passed: stale.length === 0, value: stale.length, limit: 0, note: stale.slice(0, 6).map((r) => r.rule_key).join(", ") },
      { check: "Every rule carries a source page and a date", passed: rules.every((r) => r.source_url && r.as_of), value: rules.filter((r) => !r.source_url).length, limit: 0 },
    ],
  };

  const evidence: Evidence[] = [...new Map(rules.map((r) => [r.source_url, r])).values()].map((r, i) => ({ id: `E-${String(i + 1).padStart(3, "0")}`, kind: "rule" as const, ref: r.rule_key, note: r.source_title, url: r.source_url, pulled: r.as_of }));
  const actions: Action[] = stale.length ? [{
    id: "A-001", title: "Re-read the stale platform rules against their sources", detail: `{{S1.rules.stale}} rule(s) in this audit were last confirmed more than ${STALE_DAYS} days ago.`,
    how_to: "The scheduler re-reads every source page on the 1st of each month and re-stamps the rules whose page still says the same. Open each stale rule's source link below and check the wording; a rule whose page changed must be reviewed by a person before it is relied on.",
    kind: "tracking", when: "now", effort: "minutes", impact: null, priority: 4, evidence_ids: [],
  }] : [];

  const rows = (list: AlgoRule[]) => list.map((r) => [`{{S1.rule.${r.rule_key}.title}}`, `{{S1.rule.${r.rule_key}.statement}}`, r.check_def ? `${r.check_def.metric} ${r.check_def.op} {{S1.threshold.${r.rule_key}}}` : "guidance", r.basis === "observed" ? "practice" : "documented", `[${r.source_title.replace(/^Practice; related: |^Practice, derived from: /, "")}](${r.source_url})`, `${r.as_of}${r.stale ? " · stale" : ""}`]);
  const markdown = [
    `## How the platforms rank and deliver — the rules this audit applies`,
    `The rule base (version ${kb.kb_version}) holds {{S1.rules.count}} rules for the platforms in this brief: ${platforms.map((p) => PLATFORM_LABEL[p] ?? p).join(", ")}. {{S1.rules.checks}} of them carry a threshold that the next stages check against this account's own data; the rest are guidance the verdicts are read against. ` +
      `{{S1.rules.observed}} are common practice rather than something the platform states — they are marked “practice” and never presented as the platform's word.`,
    `Every rule names the platform's own page and the date that page was last read and found to still say it. ${kb.last_refresh ? `The sources were last re-read on ${kb.last_refresh}.` : "The monthly refresh has not run since the rule base was shipped; the dates below are the dates the rules were confirmed when written."}`,
    `### The rules that matter most for this account`,
    bullets(focus.map((f) => { const r = byKey.get(f.rule_key)!; return `**{{S1.rule.${r.rule_key}.title}}** (${PLATFORM_LABEL[r.platform] ?? r.platform}) — {{S1.rule.${r.rule_key}.statement}} _${f.why}_`; })),
    ...platforms.filter((p) => rules.some((r) => r.platform === p)).map((p) => `### ${PLATFORM_LABEL[p] ?? p}\n${mdTable(["Rule", "What the platform says", "Check", "Basis", "Source", "Confirmed"], rows(rules.filter((r) => r.platform === p)))}`),
    `## Gate`,
    gate.passed ? `No rule used here is older than ${STALE_DAYS} days (the oldest is {{S1.rules.oldest_days}} old).` : gate.reason,
  ].join("\n\n");

  return {
    output: {
      rules: rules.map((r) => ({ rule_key: r.rule_key, platform: r.platform, area: r.area, title: r.title, statement: r.statement, check_def: r.check_def, source_title: r.source_title, source_url: r.source_url, as_of: r.as_of, age_days: r.age_days, stale: r.stale, basis: r.basis, last_status: r.last_status })),
      stale_count: stale.length, platforms, checks_for_s5: checks, kb_version: kb.kb_version, last_refresh: kb.last_refresh, focus,
      actions, evidence, coverage: { sources: [`Platform rule base v${kb.kb_version} (${rules.length} rules, ${new Set(rules.map((r) => r.source_url)).size} source pages)`], gaps: [...(stale.length ? [`${stale.length} rule(s) are older than ${STALE_DAYS} days`] : []), ...(!kb.last_refresh ? ["The monthly source refresh has not run yet in this installation"] : [])] },
    },
    markdown, mode, gate,
  };
}
