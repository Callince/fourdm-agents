import "server-only";
import type { Campaign } from "../campaigns";
import type { StoredCell, Cell } from "../cells";
import { DEPTHS, OBJECTIVES, PILLAR_LABEL, PLATFORMS, TIERS, VERDICTS, type Pillar } from "@/lib/audit";
import { AGENT_META, AGENT_ORDER, type AgentKey, type Gate, type Prior } from "../agents/types";
import { asArr, asNum, asStr, obj, strList } from "../agents/shared";
import { guardText } from "../qa/guard";
import { Register, slug } from "../qa/register";
import { human } from "../strategy/build";

/**
 * The report model (S10): ONE structure, built from the stages' stored outputs and the numbers register, that the
 * report (.docx), the deck (.pptx) and the workbook (.xlsx) are all rendered from — so the three files cannot disagree.
 * Every sentence passes the number guard here; a sentence from an upstream stage that fails it is left out and the
 * templated sentence is used instead (recorded in `replaced`). Python only lays the model out.
 */

type R = Record<string, unknown>;
export type Block =
  | { t: "p"; text: string } | { t: "h"; text: string } | { t: "bullets"; items: string[] } | { t: "callout"; kind: "info" | "warn" | "good" | "bad"; text: string }
  | { t: "table"; title?: string; headers: string[]; rows: (string | number | null)[][]; widths?: number[]; align?: ("l" | "r")[]; note?: string } | { t: "chart"; name: string; caption?: string };
export type Slide = { kind: "title" | "kpis" | "chart" | "table" | "bullets" | "two_col"; title: string; kicker?: string; subtitle?: string; kpis?: { label: string; value: string; note?: string }[]; chart?: string; bullets?: string[];
  table?: { headers: string[]; rows: (string | number | null)[][] }; left?: { heading: string; bullets: string[] }; right?: { heading: string; bullets: string[] }; note?: string; empty?: string };
export type Sheet = { name: string; title: string; note?: string; tab?: string; freeze_cols?: number; columns: { header: string; fmt?: "text" | "int" | "num" | "num2" | "pct" | "currency"; width?: number; wrap?: boolean }[]; rows: (string | number | null | boolean)[][] };
export type Source = { title: string; url: string; pulled: string | null };
export type RunRow = { agent: AgentKey; status: string; mode: string | null; gate: Gate | null; finished_at: string | null };
export type ModelRow = { kind: string; status: string; method: string; minimum_rule: string; fallback: string | null };
export type IndexRow = { index_key: string; level: string; entity_key: string; platform: string; value: number | null; unit: string; benchmark_own: number | null; benchmark_category: number | null; benchmark_note: string; score: number | null; status: string; ci_low: number | null; ci_high: number | null; significant: boolean | null; basis: string; reason_na: string | null };
export type FactRow = { platform: string; campaign: string; funnel_stage: string; spend: number; impressions: number; clicks: number; leads: number; conversions: number; purchases: number; installs: number; revenue: number; days: number };
export type PullRow = { competitor_key: string; kind: string; pulled: string; items: number; source: string; ok: boolean };
export type Extra = { runs: RunRow[]; models: ModelRow[]; indexRows: IndexRow[]; facts: FactRow[]; pulls: PullRow[]; summary?: { headline?: string; paragraphs?: string[]; actions?: string[]; mode?: string } | null };

export type ReportModel = {
  meta: R; glance: { label: string; value: string; note?: string }[]; summary: { headline: string; paragraphs: string[]; actions: string[]; mode: "llm" | "rules" };
  sections: { id: string; n: number; title: string; lead: string; blocks: Block[] }[]; appendix: { title: string; blocks: Block[] }[];
  sources: Source[]; overridden_gates: { stage: string; gate: string; by: string; at: string }[]; stale_rules: R[];
  charts: R[]; deck: Slide[]; workbook: { sheets: Sheet[] }; cells: StoredCell[]; narratives: { where: string; text: string; cells_used: string[]; band_elsewhere?: boolean }[];
  external_claims: { where: string; claim: string; url?: string; source?: string; pulled?: string | null }[]; allow: string[];
  replaced: { where: string; why: string }[]; dropped: { where: string; why: string; text: string }[]; own: Cell[]; score: number | null; pillars: R[]; lessons: { lesson: string }[]; corrections: R[]; kpis: R;
  summary_facts: R; summary_template: { headline: string; paragraphs: string[]; actions: string[] };
};

const PL = Object.fromEntries(PLATFORMS.map((p) => [p.key, p.label])) as Record<string, string>;
const plat = (k: string) => PL[k] ?? (k ? k.replace(/_/g, " ").replace(/\b\w/g, (m) => m.toUpperCase()) : "—");
const cap = (s: string) => (s ? s.charAt(0).toUpperCase() + s.slice(1) : s);
const tokId = (t: string | null | undefined) => (t && t.startsWith("{{") ? t.slice(2, -2) : null);
const frac100 = (v: number | null) => (v == null ? null : Math.abs(v) <= 1 ? v * 100 : v);
const words = ["no", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten", "eleven", "twelve"];

export function buildModel(c: Campaign, currency: string, prior: Prior, stored: StoredCell[], x: Extra): ReportModel {
  const today = new Date().toISOString().slice(0, 10);
  const reg = new Register(stored.filter((s) => s.stage !== "S10"), currency, "S10", today);
  const P = (k: AgentKey): R => obj(prior[k]?.output);
  const narratives: ReportModel["narratives"] = [], replaced: ReportModel["replaced"] = [], dropped: ReportModel["dropped"] = [];
  const allow = new Set<string>([c.brand, c.objective, c.audit_question, c.name, ...c.competitors.map((k) => k.name)].filter(Boolean));   // names and the brief's own words are quoted, not computed
  const S6 = P("forensics"), S5 = P("indices"), S7 = P("audience"), S8 = P("competitors"), S9 = P("strategy"), S1 = P("algorithms"), S3 = P("market"), S4 = P("features"), S2 = P("ingest");
  const fc = asArr(S6.campaigns).map(obj);
  for (const r of fc) if (asStr(r.campaign)) allow.add(asStr(r.campaign));
  for (const f of x.facts) allow.add(f.campaign);
  for (const s of asArr(S7.segments).map(obj)) if (asStr(s.name)) allow.add(asStr(s.name));
  for (const a of strList(S9.allow, 200, 200)) allow.add(a);
  const gopts = () => ({ allow: [...allow] });

  /** A sentence this stage wrote. It must pass the guard; one that does not is a bug — it is left out and reported. */
  const seenText = new Set<string>();
  const record = (where: string, text: string, used: string[], band: boolean) => { if (seenText.has(text)) return; seenText.add(text); narratives.push({ where, text, cells_used: used, ...(band ? { band_elsewhere: true } : {}) }); };
  /** QA rule (c): a sentence that prints a modelled figure says so. When the writer did not, the label is put after the figure. */
  const labelled = (text: string, used: string[]): string => {
    if (/modelled|estimate|expected/i.test(text)) return text;
    for (const id of used) { const k = reg.get(id); if (k?.basis === "modelled" && k.display && text.includes(k.display)) return text.replace(k.display, `${k.display} (modelled)`); }
    return text;
  };
  const N = (where: string, text: string | null | undefined, band_elsewhere = false): string | null => {
    if (!text || !text.trim()) return null;
    const g = guardText(text.trim(), reg.guard, gopts());
    if (!g.ok) { dropped.push({ where, why: g.problems.map((p) => `${p.kind}: ${p.figure}`).join("; "), text: g.text.slice(0, 300) }); return null; }
    const out = labelled(g.text, g.used);
    record(where, out, g.used, band_elsewhere);
    return out;
  };
  /** A sentence an upstream stage (or a model) wrote: used only when every figure in it is a registered cell. */
  const U = (where: string, text: unknown, band_elsewhere = true): string | null => {
    const s = asStr(text, 1800);
    if (s.length < 12) return null;
    const g = guardText(s, reg.guard, gopts());
    if (!g.ok) { replaced.push({ where, why: g.problems.map((p) => p.figure).slice(0, 4).join(", ") }); return null; }
    const out = labelled(g.text, g.used);
    record(where, out, g.used, band_elsewhere);
    return out;
  };
  const keep = <T,>(xs: (T | null | undefined | false)[]): T[] => xs.filter((v): v is T => !!v);
  const P_ = (where: string, text: string | null | undefined, band = false): Block | null => { const t = N(where, text, band); return t ? { t: "p", text: t } : null; };
  const d = (id: string | null | undefined) => reg.display(id);
  const fmt = (v: number | null | undefined, unit: Cell["unit"] = "") => reg.fmt(v, unit);
  const count = (id: string, label: string, n: number) => reg.put({ id: `S10.count.${id}`, label, value: n, unit: "count", source: "counted from the stage outputs" });
  const charts: R[] = [];
  const claims: ReportModel["external_claims"] = [];
  /** A modelled figure with its label and, when the register holds one, its range. */
  const band = (tok: string | null): string => {
    const id = tokId(tok), cl = id ? reg.get(id) : null;
    if (!tok || !id || !cl) return tok ?? "not available";
    if (cl.low == null || cl.high == null) return `${tok} (modelled)`;
    const mk = (end: "low" | "high", v: number) => reg.ref(`${id}.${end}`, { id: `S10.band.${id}.${end}`, label: `${cl.label} — ${end} end of the range`, value: v, unit: cl.unit as Cell["unit"], basis: "modelled", source: cl.source });
    return `${tok} (modelled, range ${mk("low", cl.low)} to ${mk("high", cl.high)})`;
  };

  // ── headline facts ──
  const resultName = asStr(obj(S9.kpi_tree).result) || asStr(obj(S4.totals).result_name) || (c.objective_type === "sales" ? "purchases" : c.objective_type === "app_installs" ? "installs" : c.objective_type === "awareness" ? "impressions" : "leads");
  const one = resultName.replace(/s$/, "");
  const ft = obj(S4.totals);
  const sumF = (k: keyof FactRow) => x.facts.reduce((s, f) => s + (Number(f[k]) || 0), 0);
  const factResults = resultName === "purchases" ? sumF("purchases") : resultName === "installs" ? sumF("installs") : resultName === "conversions" ? sumF("conversions") : resultName === "impressions" ? sumF("impressions") : (sumF("leads") || sumF("conversions"));
  const spendV = asNum(ft.spend) ?? (x.facts.length ? sumF("spend") : null), resV = asNum(ft.results) ?? (x.facts.length ? factResults : null);
  const T = {
    spend: reg.ref("S9.base.spend", { id: "S10.total.spend", label: "Spend in the audit window", value: spendV, unit: "currency", source: "S4 daily facts" }),
    results: reg.ref("S9.base.results", { id: "S10.total.results", label: `${cap(resultName)} in the audit window`, value: resV, unit: "count", source: "S4 daily facts" }),
    cpa: reg.ref("S9.base.cpa", { id: "S10.total.cpa", label: `Cost per ${one} in the audit window`, value: spendV != null && resV ? spendV / resV : null, unit: "currency", source: "S4 daily facts" }),
  };
  const scoreObj = obj(S5.score);
  const scoreV = asNum(scoreObj.value);
  const scoreTok = scoreV != null ? reg.ref(asStr(scoreObj.cell_id), { id: "S10.score", label: "Audit score (objective-weighted, out of 100)", value: scoreV, unit: "score", source: "S5 indices" }) : null;
  const pillars = asArr(scoreObj.pillars).map(obj).filter((p) => asNum(p.score) != null).map((p) => ({ pillar: asStr(p.pillar), label: asStr(p.label) || PILLAR_LABEL[asStr(p.pillar) as Pillar] || asStr(p.pillar), score: asNum(p.score)!, weight: asNum(p.weight),
    tok: reg.put({ id: `S10.pillar.${asStr(p.pillar)}`, label: `Pillar score — ${asStr(p.label) || asStr(p.pillar)}`, value: asNum(p.score), unit: "score", source: "S5 indices" }) }));
  const objective = OBJECTIVES.find((o) => o.key === c.objective_type)?.label.toLowerCase() ?? c.objective_type;

  // ── campaigns (S6) ──
  const verdictOf = (r: R) => (["scale", "fix", "stop", "insufficient"].includes(asStr(r.verdict)) ? (asStr(r.verdict) as keyof typeof VERDICTS) : "insufficient");
  const ranked = [...fc].sort((a, b) => (asNum(a.rank) ?? 999) - (asNum(b.rank) ?? 999) || (asNum(b.score) ?? -1) - (asNum(a.score) ?? -1));
  const cellOf = (r: R, keys: string[], fb: () => Cell | null): string | null => {
    const cm = obj(r.cells);
    for (const k of keys) if (reg.has(asStr(cm[k]))) return `{{${asStr(cm[k])}}}`;
    const f = fb();
    return f && f.value != null && isFinite(f.value) ? reg.put(f) : null;
  };
  const ek = (r: R) => slug(asStr(r.entity_key) || `${asStr(r.platform)}|${asStr(r.campaign)}`);
  const cTok = (r: R) => ({
    score: cellOf(r, ["score"], () => ({ id: `S10.c.${ek(r)}.score`, label: `Score — ${asStr(r.campaign)}`, value: asNum(r.score), unit: "score", source: "S6 forensics" })),
    spend: cellOf(r, ["spend"], () => ({ id: `S10.c.${ek(r)}.spend`, label: `Spend — ${asStr(r.campaign)}`, value: asNum(r.spend), unit: "currency", source: "S6 forensics" })),
    results: cellOf(r, ["results"], () => ({ id: `S10.c.${ek(r)}.results`, label: `${cap(resultName)} — ${asStr(r.campaign)}`, value: asNum(r.results), unit: "count", source: "S6 forensics" })),
    cpa: cellOf(r, ["cpa"], () => ({ id: `S10.c.${ek(r)}.cpa`, label: `Cost per ${one} — ${asStr(r.campaign)}`, value: asNum(r.cpa), unit: "currency", source: "S6 forensics" })),
    prev: cellOf(r, ["cpa_prev"], () => ({ id: `S10.c.${ek(r)}.cpa_prev`, label: `Cost per ${one}, first half — ${asStr(r.campaign)}`, value: asNum(r.cpa_prev), unit: "currency", source: "S6 forensics" })),
    change: cellOf(r, ["cpa_change_pct", "cpa_change", "change"], () => ({ id: `S10.c.${ek(r)}.cpa_change`, label: `Change in cost per ${one} — ${asStr(r.campaign)}`, value: asNum(r.cpa_change_pct), unit: "pct", source: "S6 forensics" })),
    save: reg.has(asStr(r.could_save_cell)) ? `{{${asStr(r.could_save_cell)}}}` : cellOf(r, ["could_save"], () => ({ id: `S10.c.${ek(r)}.could_save`, label: `What fixing the main lever would have saved — ${asStr(r.campaign)}`, value: asNum(r.could_save), unit: "currency", basis: "modelled", source: "S6 forensics" })),
  });
  const nV = (v: string) => fc.filter((r) => verdictOf(r) === v).length;
  const counts = { all: fc.length, scale: nV("scale"), fix: nV("fix"), stop: nV("stop"), insufficient: nV("insufficient") };
  const cntTok = { all: count("campaigns", "Campaigns judged", counts.all), scale: count("scale", "Campaigns to scale", counts.scale), fix: count("fix", "Campaigns to fix", counts.fix), stop: count("stop", "Campaigns to stop", counts.stop), insufficient: count("insufficient", "Campaigns with too little delivery to judge", counts.insufficient) };
  const numWord = (n: number, tok: string) => (n <= 12 ? words[n] : tok);

  // ══ 1 · Which campaigns worked ══
  const s1: Block[] = [];
  const best = ranked.find((r) => verdictOf(r) === "scale") ?? ranked[0];
  if (fc.length) {
    s1.push(...keep([P_("1 intro", `${cap(numWord(counts.all, cntTok.all))} campaign${counts.all === 1 ? " was" : "s were"} judged on the objective-weighted score for a ${objective} objective: ${numWord(counts.scale, cntTok.scale)} to scale, ${numWord(counts.fix, cntTok.fix)} to fix and ${numWord(counts.stop, cntTok.stop)} to stop${counts.insufficient ? `, with ${numWord(counts.insufficient, cntTok.insufficient)} that had too little delivery to judge` : ""}. The account as a whole spent ${T.spend} for ${T.results} ${resultName} at ${T.cpa} each.`)]));
    s1.push({ t: "table", title: "Campaigns ranked by the objective-weighted score", headers: ["Rank", "Campaign", "Platform", "Stage", "Verdict", "Confidence", "Score", "Spend", cap(resultName), `Cost per ${one}`], align: ["l", "l", "l", "l", "l", "l", "r", "r", "r", "r"], widths: [0.05, 0.27, 0.09, 0.09, 0.08, 0.08, 0.06, 0.1, 0.08, 0.1],
      rows: ranked.map((r, i) => { const t = cTok(r); return [asNum(r.rank) ?? i + 1, asStr(r.campaign), plat(asStr(r.platform)), cap(asStr(r.funnel_stage)) || "—", VERDICTS[verdictOf(r)].label, cap(asStr(r.confidence)) || "—", d(tokId(t.score)), d(tokId(t.spend)), d(tokId(t.results)), d(tokId(t.cpa))]; }),
      note: "Scale: efficient and not yet saturated. Fix: worth keeping once the named lever is repaired. Stop: costs more than it returns and no single fix closes the gap." });
    charts.push({ name: "scores", type: "hbar", title: "Objective-weighted score by campaign", labels: ranked.slice(0, 14).map((r) => asStr(r.campaign)), values: ranked.slice(0, 14).map((r) => asNum(r.score)), colors: ranked.slice(0, 14).map((r) => verdictOf(r)),
      legend: Object.fromEntries((["scale", "fix", "stop", "insufficient"] as const).filter((v) => counts[v]).map((v) => [v, VERDICTS[v].label])) });
    s1.push({ t: "chart", name: "scores", caption: "Score out of a hundred, coloured by verdict" });
    s1.push({ t: "h", text: "Why each of the leading and trailing campaigns landed where it did" });
    const explain = [...ranked.slice(0, 4), ...ranked.slice(4).filter((r) => verdictOf(r) === "stop").slice(0, 3)];
    for (const r of explain) {
      const t = cTok(r), v = verdictOf(r);
      const tpl = `\`${asStr(r.campaign)}\` — ${VERDICTS[v].label.toLowerCase()}${asStr(r.confidence) ? ` (${asStr(r.confidence)} confidence)` : ""}. ${t.score ? `Score ${t.score}; ` : ""}${t.spend ? `it spent ${t.spend}` : "spend not available"}${t.cpa ? ` at ${t.cpa} per ${one}, against ${T.cpa} for the account` : ""}.`;
      const why = U(`1 why ${asStr(r.campaign)}`, r.why);
      const line = N(`1 verdict ${asStr(r.campaign)}`, tpl);
      if (line) s1.push({ t: "p", text: why ? `${line} ${why}` : line });
    }
  } else s1.push({ t: "callout", kind: "warn", text: "Campaign forensics (S6) produced no verdicts for this audit, so the ranking is not available. The stage log on the audit page says why." });

  // ══ 2 · What could have been better ══
  const s2: Block[] = [];
  const withDecomp = ranked.filter((r) => asNum(obj(r.decomposition).total_pct) != null || asNum(r.could_save) != null).sort((a, b) => (asNum(b.could_save) ?? 0) - (asNum(a.could_save) ?? 0));
  const totalSave = fc.reduce((s, r) => s + Math.max(0, asNum(r.could_save) ?? 0), 0);
  const leverName: Record<string, string> = { cpm: "CPM (the price of media)", ctr: "CTR (the creative and the audience match)", cvr: "conversion rate (the landing page and the offer)" };
  const saveTok = totalSave > 0 ? reg.put({ id: "S10.could_save.total", label: "What fixing the main lever of each campaign would have saved, summed", value: totalSave, unit: "currency", basis: "modelled", source: "S6 forensics, sum of the campaign estimates" }) : null;
  if (withDecomp.length) {
    s2.push(...keep([P_("2 intro", `For each campaign the change in cost per ${one} is split into three effects: the price of media (CPM), the click-through rate (CTR) and the conversion rate. The lever that cost the most is then named.${saveTok ? ` Across the account, repairing the main lever of each campaign would have saved about ${saveTok} (modelled: the sum of the campaign estimates, not a forecast).` : ""}`)]));
    const dec = (r: R, k: "cpm_pts" | "ctr_pts" | "cvr_pts", lab: string) => cellOf(r, [k, k.replace("_pts", "")], () => ({ id: `S10.c.${ek(r)}.${k}`, label: `${lab} effect on cost per ${one}, points — ${asStr(r.campaign)}`, value: asNum(obj(r.decomposition)[k]), unit: "", display: asNum(obj(r.decomposition)[k]) == null ? undefined : `${asNum(obj(r.decomposition)[k])! > 0 ? "+" : ""}${Math.round(asNum(obj(r.decomposition)[k])!)}`, source: "S6 forensics" }));
    s2.push({ t: "table", title: `Where the cost per ${one} moved, and what repairing it was worth`, headers: ["Campaign", "Earlier", "Later", "Change", "CPM effect", "CTR effect", "Conversion effect", "Significant", "Main lever", "Could have saved (modelled)"], align: ["l", "r", "r", "r", "r", "r", "r", "l", "l", "r"], widths: [0.24, 0.08, 0.08, 0.07, 0.07, 0.07, 0.09, 0.08, 0.09, 0.13],
      rows: withDecomp.slice(0, 20).map((r) => { const t = cTok(r), dc = obj(r.decomposition); return [asStr(r.campaign), d(tokId(t.prev)), d(tokId(t.cpa)), d(tokId(t.change)), d(tokId(dec(r, "cpm_pts", "CPM"))), d(tokId(dec(r, "ctr_pts", "CTR"))), d(tokId(dec(r, "cvr_pts", "Conversion-rate"))), dc.significant === true ? "Yes" : dc.significant === false ? "Not significant" : "—", asStr(r.lever).toUpperCase() || "—", d(tokId(t.save))]; }),
      note: "Effects are in percentage points of the change in cost per result (log decomposition). A change whose bootstrap interval crosses zero is labelled not significant." });
    const dch = withDecomp.filter((r) => asNum(obj(r.decomposition).cpm_pts) != null).slice(0, 10);
    charts.push({ name: "decomp", type: "stacked_h", title: `What moved the cost per ${one}, by campaign`, unit: "pts", labels: dch.map((r) => asStr(r.campaign)),
      series: [{ name: "CPM effect", key: "c1", color: "#7c3aed", values: dch.map((r) => asNum(obj(r.decomposition).cpm_pts)) }, { name: "CTR effect", color: "#06b6d4", values: dch.map((r) => asNum(obj(r.decomposition).ctr_pts)) }, { name: "Conversion-rate effect", color: "#f59e0b", values: dch.map((r) => asNum(obj(r.decomposition).cvr_pts)) }] });
    s2.push({ t: "chart", name: "decomp", caption: "Points of the change in cost per result explained by each effect; bars to the right raised the cost" });
    for (const r of withDecomp.filter((q) => asStr(q.lever) || asNum(q.could_save) != null || obj(q.decomposition).significant === true).slice(0, 6)) {
      const t = cTok(r), dc = obj(r.decomposition), lever = asStr(r.lever);
      const a = dec(r, "cpm_pts", "CPM"), b = dec(r, "ctr_pts", "CTR"), cv = dec(r, "cvr_pts", "Conversion-rate");
      const tpl = `\`${asStr(r.campaign)}\`: ${t.change ? `cost per ${one} changed by ${t.change}${t.prev && t.cpa ? `, from ${t.prev} to ${t.cpa}` : ""}. ` : ""}${a && b && cv ? `CPM accounts for ${a} points of that, CTR for ${b} and the conversion rate for ${cv}. ` : ""}${dc.significant === false ? "The interval around the change crosses zero, so it is not significant. " : ""}${lever ? `The lever that cost the most was ${leverName[lever] ?? lever}` : "No single lever stands out"}${t.save ? `; repairing it would have saved about ${band(t.save)}.` : "."}`;
      const line = N(`2 ${asStr(r.campaign)}`, tpl);
      const better = U(`2 better ${asStr(r.campaign)}`, r.better);
      if (line) s2.push({ t: "p", text: better ? `${line} ${better}` : line });
    }
  } else s2.push({ t: "callout", kind: "warn", text: "No campaign had enough delivery in both halves of the window for the cost decomposition, so this section has nothing to report." });

  // ══ 3 · Strengths and weaknesses ══
  const s3: Block[] = [];
  const acct = asArr(S5.account).map(obj);
  const idxTok = (r: R) => (asNum(r.value) == null ? null : reg.ref(asStr(r.cell_id), { id: `S10.index.${asStr(r.index_key)}`, label: asStr(r.label), value: asNum(r.value), unit: (asStr(r.unit) as Cell["unit"]) || "", display: asStr(r.display) || undefined, basis: (asStr(r.basis) as Cell["basis"]) || "observed", source: "S5 indices" }));
  if (scoreTok) {
    const hi = [...pillars].sort((a, b) => b.score - a.score)[0], lo = [...pillars].sort((a, b) => a.score - b.score)[0];
    s3.push(...keep([P_("3 score", `The audit score is ${scoreTok} out of a hundred, weighted for a ${objective} objective.${hi && lo && hi !== lo ? ` The strongest pillar is ${hi.label.toLowerCase()} at ${hi.tok}; the weakest is ${lo.label.toLowerCase()} at ${lo.tok}.` : ""} Each index is read against the brand's own previous six months and, where enough brands exist, the category median — never as a raw number.`)]));
    if (pillars.length) { charts.push({ name: "pillars", type: "hbar", title: "Score by pillar", labels: pillars.map((p) => p.label), values: pillars.map((p) => p.score), colors: pillars.map((p) => (p.score >= 67 ? "good" : p.score >= 40 ? "watch" : "poor")) }); s3.push({ t: "chart", name: "pillars", caption: "Pillar scores out of a hundred; the headline score weights them for the audit's objective", }); }
  }
  const lst = (where: string, v: unknown) => keep(asArr(v).map((it) => U(where, typeof it === "string" ? it : asStr(obj(it).text) || asStr(obj(it).title) || asStr(obj(it).finding))));
  let strengths = lst("3 strengths", S6.strengths), weaknesses = lst("3 weaknesses", S6.weaknesses);
  const fromIdx = (status: string) => keep(acct.filter((r) => r.status === status).slice(0, 6).map((r) => { const t = idxTok(r); return t ? N(`3 index ${asStr(r.index_key)}`, `${asStr(r.label)} stands at ${t}${asStr(r.tells) ? `: ${asStr(r.tells).charAt(0).toLowerCase()}${asStr(r.tells).slice(1)}` : ""}.`, true) : null; }));
  if (!strengths.length) strengths = fromIdx("good");
  if (!weaknesses.length) weaknesses = fromIdx("poor");
  if (strengths.length) s3.push({ t: "h", text: "Strengths" }, { t: "bullets", items: strengths });
  if (weaknesses.length) s3.push({ t: "h", text: "Weaknesses" }, { t: "bullets", items: weaknesses });
  if (acct.length) {
    const bm = (r: R, k: "benchmark_own" | "benchmark_category") => (asNum(r[k]) == null ? "—" : fmt(asNum(r[k]), (asStr(r.unit) as Cell["unit"]) || ""));
    s3.push({ t: "table", title: "The measurement indices at account level", headers: ["Index", "Value", "Own previous six months", "Category median", "Status", "What it tells"], align: ["l", "r", "r", "r", "l", "l"], widths: [0.2, 0.1, 0.13, 0.12, 0.09, 0.36],
      rows: acct.map((r) => [asStr(r.label), asNum(r.value) == null ? `not computed — ${asStr(r.reason_na) || "no data"}` : d(tokId(idxTok(r))), bm(r, "benchmark_own"), bm(r, "benchmark_category"), cap(asStr(r.status)) || "—", asStr(r.tells)]),
      note: asStr(obj(obj(S5.benchmarks).category).note) || undefined });
  } else s3.push({ t: "callout", kind: "warn", text: "The measurement indices (S5) are not available for this audit." });
  const na = asArr(S5.na).map(obj);
  if (na.length) s3.push({ t: "table", title: "Indices that could not be computed, and why", headers: ["Index", "Reason"], widths: [0.3, 0.7], rows: na.map((r) => [asStr(r.label) || asStr(r.index_key), asStr(r.reason)]) });
  const rules = asArr(S1.rules).map(obj);
  const stale = rules.filter((r) => r.stale === true);
  if (rules.length) {
    const nr = count("rules", "Platform rules read by the audit", rules.length), ns = count("stale_rules", "Platform rules past their freshness limit", stale.length);
    s3.push(...keep([P_("3 rules", `Algorithm alignment was checked against ${numWord(rules.length, nr)} platform rule${rules.length === 1 ? "" : "s"}, each with its source and the date it was last confirmed.${stale.length ? ` ${cap(numWord(stale.length, ns))} of them ${stale.length === 1 ? "is" : "are"} past the freshness limit and listed at the end of this report.` : ""}`)]));
    for (const r of rules) claims.push({ where: "S1 rule", claim: asStr(r.title), url: asStr(r.source_url), source: asStr(r.source_title), pulled: asStr(r.as_of) || null });
  }

  // ══ 4 · Audience behaviour ══
  const s4: Block[] = [];
  const tiers = obj(S7.tiers), funnel = obj(S7.funnel), ov = obj(tiers.overall);
  const depth = asStr(S7.depth);
  const tierKeys = ["bounced", "browsing", "evaluating", "high_intent"] as const;
  if (depth) s4.push({ t: "callout", kind: depth === "user_level" ? "good" : "info", text: depth === "user_level" ? "Data depth: user level. Tiers are scored per user from the GA4 BigQuery export." : "Data depth: aggregate. Tiers are derived from GA4 aggregates by campaign; they are not scored session by session, and paths are reconstructed rather than observed." });
  const tierTok = (row: R, k: string, id: string, label: string) => { const ids = obj(row.ids); if (reg.has(asStr(ids[k]))) return `{{${asStr(ids[k])}}}`; const v = asNum(row[k]); return v == null ? null : reg.put({ id, label, value: frac100(v), unit: "pct", source: "S7 audience" }); };
  const share4 = (row: R) => { const vals = tierKeys.map((k) => asNum(row[k]) ?? 0); const s = vals.reduce((a, b) => a + b, 0); return s > 0 ? vals.map((v) => (v / s) * 100) : null; };
  if (Object.keys(ov).length && share4(ov)) {
    const tk = tierKeys.map((k) => tierTok(ov, k, `S10.tier.${k}`, `${TIERS[k].label} share of paid sessions`));
    if (tk.every(Boolean)) s4.push(...keep([P_("4 tiers", `Of the paid traffic that reached the site, ${tk[0]} bounced, ${tk[1]} browsed without intent, ${tk[2]} evaluated the product and ${tk[3]} showed high intent through a key event.`)]));
    const byC = asArr(tiers.by_campaign).map(obj).filter((r) => share4(r)).sort((a, b) => (asNum(b.sessions) ?? 0) - (asNum(a.sessions) ?? 0)).slice(0, 10);
    if (byC.length) {
      charts.push({ name: "tiers", type: "stacked_h", title: "Intent tiers of paid sessions, by campaign", unit: "%", labels: byC.map((r) => asStr(r.campaign)),
        series: tierKeys.map((k, i) => ({ name: TIERS[k].label, color: ["#f43f5e", "#f59e0b", "#3b82f6", "#10b981"][i], values: byC.map((r) => share4(r)![i]) })) });
      s4.push({ t: "chart", name: "tiers", caption: "Share of each campaign's paid sessions by intent tier" });
      s4.push({ t: "table", title: "Intent tiers by campaign", headers: ["Campaign", "Platform", "Sessions", ...tierKeys.map((k) => TIERS[k].label)], align: ["l", "l", "r", "r", "r", "r", "r"], widths: [0.34, 0.12, 0.12, 0.1, 0.1, 0.11, 0.11],
        rows: byC.map((r) => [asStr(r.campaign), plat(asStr(r.platform)), reg.has(asStr(obj(r.ids).sessions)) ? d(asStr(obj(r.ids).sessions)) : fmt(asNum(r.sessions), "count"), ...share4(r)!.map((v, i) => (reg.has(asStr(obj(r.ids)[tierKeys[i]])) ? d(asStr(obj(r.ids)[tierKeys[i]])) : fmt(v, "pct")))]),
        note: asStr(tiers.method) ? `Method: ${asStr(tiers.method).split(/(?<=[.;])\s/)[0].slice(0, 220).replace(/[.;]$/, "")}. Cut-offs come from the brand's own distribution.` : undefined });
    }
  }
  const stages = asArr(funnel.stages).map(obj).filter((s) => asNum(s.value) != null);
  if (stages.length) {
    const sc = (s: R, what: "value" | "rate") => { const id = `S7.funnel.${asStr(s.stage)}.${what}`; return reg.has(id) ? `{{${id}}}` : what === "value" ? reg.put({ id: `S10.funnel.${asStr(s.stage)}.value`, label: `${asStr(s.label)} — volume`, value: asNum(s.value), unit: "count", source: "S7 funnel" }) : asNum(s.rate_from_prev) == null ? null : reg.put({ id: `S10.funnel.${asStr(s.stage)}.rate`, label: `${asStr(s.label)} as a share of the stage before`, value: frac100(asNum(s.rate_from_prev)), unit: "pct", source: "S7 funnel" }); };
    const pctCell = (v: unknown) => (asNum(v) == null ? "—" : fmt(frac100(asNum(v)), "pct"));
    s4.push({ t: "h", text: "The funnel, and where it leaked" });
    s4.push({ t: "table", headers: ["Stage", "Volume", "Share of the stage before", "Own previous six months", "Category", "Gap, points"], align: ["l", "r", "r", "r", "r", "r"], widths: [0.3, 0.14, 0.16, 0.16, 0.12, 0.12],
      rows: stages.map((s) => [`${asStr(s.label) || asStr(s.stage)}${asStr(s.stage) === asStr(funnel.worst_stage) ? "  ◀ largest leak" : ""}`, d(tokId(sc(s, "value"))), d(tokId(sc(s, "rate"))), pctCell(s.benchmark_own), pctCell(s.benchmark_category), asNum(s.gap_pts) == null ? "—" : `${asNum(s.gap_pts)! > 0 ? "+" : ""}${asNum(s.gap_pts)!.toFixed(1)}`]) });
    charts.push({ name: "funnel", type: "funnel", title: "The paid funnel in the audit window", labels: stages.map((s) => asStr(s.label) || asStr(s.stage)), values: stages.map((s) => asNum(s.value)) });
    s4.push({ t: "chart", name: "funnel", caption: "Volume at each stage and the share that carried on from the stage before" });
    const w = stages.find((s) => asStr(s.stage) === asStr(funnel.worst_stage));
    if (w) { const rt = sc(w, "rate"); s4.push(...keep([P_("4 leak", `The largest leak is at "${asStr(w.label) || asStr(w.stage)}"${rt ? `: ${rt} of the people at the stage before carried on` : ""}${asNum(w.gap_pts) != null && asNum(w.benchmark_own) != null ? ", below the brand's own previous six months" : ""}. That step is the first thing to repair before more traffic is bought.`)])); }
  } else s4.push({ t: "callout", kind: "warn", text: "No funnel could be built: GA4 was not connected, or S4 could not match GA4 traffic to the platform campaigns." });
  const seenCode = new Map<string, number>();
  const fRows = asArr(S7.findings).map(obj).filter((f) => !["DEPTH", "TIER_MIX", "WORST_STAGE"].includes(asStr(f.code))).filter((f) => { const k = asStr(f.code), n2 = (seenCode.get(k) ?? 0) + 1; seenCode.set(k, n2); return n2 <= 3; }).slice(0, 7);
  const findings = keep(fRows.map((f) => U(`4 finding ${asStr(f.code)}`, f.text)));
  // The stage's reading is printed when a model wrote it; a templated reading only repeats the findings listed here.
  const reading = prior.audience?.mode === "llm" || !findings.length ? U("4 reading", S7.reading) : null;
  if (reading) s4.push({ t: "h", text: "What the behaviour says" }, { t: "p", text: reading });
  if (findings.length) s4.push(...(reading ? [] : [{ t: "h", text: "What the behaviour says" } as Block]), { t: "bullets", items: findings });
  const pathsO = obj(S7.paths);
  if (asStr(pathsO.source) && asStr(pathsO.source) !== "none") s4.push({ t: "callout", kind: "info", text: asStr(pathsO.source) === "bigquery" ? "Path flows come from the GA4 BigQuery export and are exact. They are shown on the live dashboard." : "Path flows are reconstructed from GA4 aggregates: an approximation of the common routes, not a record of sessions. They are shown on the live dashboard." });
  const segs = asArr(S7.segments).map(obj);
  if (segs.length) s4.push({ t: "table", title: "Segments to save for targeting and retargeting", headers: ["Segment", "Definition", "Size", "Recency", "Where to build it", "Use next"], align: ["l", "l", "r", "r", "l", "l"], widths: [0.16, 0.28, 0.09, 0.08, 0.14, 0.25],
    rows: segs.slice(0, 16).map((s) => [asStr(s.name), asStr(s.definition, 220), reg.has(asStr(s.size_cell)) ? d(asStr(s.size_cell)) : fmt(asNum(s.size), "count") + (asStr(s.size_basis) === "modelled" ? " (modelled)" : ""), asNum(s.recency_days) != null ? `${asNum(s.recency_days)} days` : "—", human(asStr(s.destination)), asStr(s.use_next, 220)]) });
  const att = obj(S7.attribution);
  if (att.available === false && asStr(att.note)) s4.push({ t: "callout", kind: "info", text: `Path attribution (Markov removal effect) was not run: it needs the GA4 BigQuery export. ${/bigquery/i.test(asStr(att.note)) ? "" : U("4 attribution", att.note) ?? ""}`.trim() });

  // ══ 5 · Competitors ══
  const s5: Block[] = [];
  const comps = asArr(S8.competitors).map(obj);
  const sov = obj(S8.sov);
  const model = obj(S8.model);
  const pullDate = (key: string, kinds: string[]) => x.pulls.filter((p) => p.competitor_key === key && kinds.includes(p.kind)).map((p) => p.pulled).sort().pop() ?? null;
  const LIB: Record<string, [string, string]> = { meta_ads: ["Meta Ad Library", "https://www.facebook.com/ads/library/"], google_ads: ["Google Ads Transparency Center", "https://adstransparency.google.com/"], seo: ["DataForSEO Labs (search presence)", "https://dataforseo.com/apis/dataforseo-labs-api"], serp: ["DataForSEO SERP", "https://dataforseo.com/apis/serp-api"],
    fb_posts: ["Facebook page posts (public)", "https://www.facebook.com/"], fb_comments: ["Facebook comments (public)", "https://www.facebook.com/"], ig_posts: ["Instagram Business Discovery", "https://developers.facebook.com/docs/instagram-api/guides/business-discovery"], youtube: ["YouTube Data API", "https://developers.google.com/youtube/v3"] };
  const sources: Source[] = [];
  const nameOfKey = new Map(comps.map((k) => [asStr(k.key), asStr(k.name)]));
  for (const p of x.pulls) { const [title, url] = LIB[p.kind] ?? [p.kind, ""]; sources.push({ title: `${title} — ${nameOfKey.get(p.competitor_key) ?? p.competitor_key}${c.is_demo ? " (demo data)" : ""}`, url, pulled: p.pulled }); }
  if (comps.length) {
    const notice = U("5 notice", S8.notice);
    s5.push({ t: "callout", kind: "info", text: notice ?? "Competitor figures come from public sources. What is observed (ads seen, themes, formats) is exact; spend and traffic are modelled ranges with a measured accuracy, never single figures." });
    const spendCell = (k: R) => {
      const sp = obj(k.spend);
      if (sp.shown === false || asNum(sp.low) == null || asNum(sp.high) == null) return `not shown — ${asStr(sp.why_not) || "the model is not calibrated"}`;
      return `${fmt(asNum(sp.low), "currency")}–${fmt(asNum(sp.high), "currency")} (modelled)`;
    };
    s5.push({ t: "table", title: "What each competitor ran", headers: ["Competitor", "Meta ads live", "New per week", "Median run", "Google ads live", "Leading themes", "Spend in the window"], align: ["l", "r", "r", "r", "r", "l", "l"], widths: [0.15, 0.09, 0.09, 0.09, 0.1, 0.25, 0.23],
      rows: comps.map((k) => { const m = obj(k.meta), g = obj(k.google); return [asStr(k.name), fmt(asNum(m.active_ads), "count"), fmt(asNum(m.new_per_week), ""), asNum(m.run_days_median) != null ? `${Math.round(asNum(m.run_days_median)!)} days` : "—", fmt(asNum(g.active_ads), "count"),
        asArr(k.themes).map(obj).slice(0, 3).map((t) => human(asStr(t.theme))).filter(Boolean).join(", ") || "—", spendCell(k)]; }),
      note: "Ad counts, run lengths and themes are observed in the public ad libraries. Spend is a modelled range; where the model is not calibrated no range is shown." });
    // The audit's own period: ads that ran in it, from how many advertiser accounts, and the share of voice on that basis.
    const per = comps.map((k) => ({ k, p: obj(k.period) })).filter((v) => asNum(v.p.ads) != null);
    if (per.length) {
      const p0 = per[0].p, sp = asArr(sov.period).map(obj);
      const shareOf = (key: string, f: "share" | "share_versions") => { const v = asNum(sp.find((q) => asStr(q.key) === key)?.[f]); return v == null ? "—" : fmt(v * 100, "pct"); };
      s5.push({ t: "table", title: `Advertising seen in the audit period (${asStr(p0.start)} to ${asStr(p0.end)})`, headers: ["Competitor", "Ads live in the period", "Creative versions", "Meta pages", "Started in the period", "New per week", "Median run", "Share of ads"], align: ["l", "r", "r", "r", "r", "r", "r", "r"], widths: [0.2, 0.12, 0.12, 0.1, 0.12, 0.1, 0.12, 0.12],
        rows: per.map(({ k, p }) => [asStr(k.name), fmt(asNum(p.ads), "count"), fmt(asNum(p.versions), "count"), fmt(asNum(p.pages_total) ?? asArr(p.pages).length, "count"), fmt(asNum(p.new_ads), "count"), fmt(asNum(p.new_per_week), ""),
          asNum(obj(p.outcomes).median_run_days) != null ? `${Math.round(asNum(obj(p.outcomes).median_run_days)!)} days` : "—", shareOf(asStr(k.key), "share")]),
        note: "An ad counts when it ran on at least one day of the period, on the brand's own Page or a dealer or regional page carrying its name. A creative version is one of the variants Meta groups under one library entry. Campaign structure, targeting and results are not published for commercial ads; the competitor stage lists what can be inferred from the ads themselves." });
    }
    for (const k of comps) claims.push({ where: "S8 competitor", claim: `${asStr(k.name)}: public ad footprint`, source: "public ad libraries", url: LIB.meta_ads[1], pulled: pullDate(asStr(k.key), ["meta_ads", "google_ads"]) ?? (asStr(obj(S3.serp).date) || null) });
    const adSov = asArr(sov.ad).map(obj).filter((r) => asNum(r.share) != null);
    if (adSov.length) {
      const tot = adSov.reduce((s, r) => s + (asNum(r.share) ?? 0), 0);
      const sh = (r: R) => (tot <= 1.5 ? (asNum(r.share) ?? 0) * 100 : asNum(r.share) ?? 0);
      const sorted = [...adSov].sort((a, b) => sh(b) - sh(a));
      charts.push({ name: "sov", type: "hbar", title: "Share of ads seen in the public libraries", unit: "%", labels: sorted.map((r) => asStr(r.name)), values: sorted.map(sh), colors: sorted.map((r) => (r.is_brand ? "brand" : "other")), legend: { brand: c.brand, other: "Competitors" } });
      s5.push({ t: "chart", name: "sov", caption: "Ad share of voice: observed in the Meta Ad Library and the Google Ads Transparency Center" });
      const lead = sorted[0], own = sorted.find((r) => r.is_brand);
      const lt = reg.put({ id: `S10.sov.ad.${slug(asStr(lead.name))}`, label: `Ad share of voice — ${asStr(lead.name)}`, value: sh(lead), unit: "pct", source: "public ad libraries" });
      const ot = own && own !== lead ? reg.put({ id: "S10.sov.ad.brand", label: `Ad share of voice — ${c.brand}`, value: sh(own), unit: "pct", source: "public ad libraries" }) : null;
      s5.push(...keep([P_("5 sov", `${asStr(lead.name)} holds the largest share of the ads seen, at ${lt}${ot ? `; ${c.brand} holds ${ot}` : lead.is_brand ? " — the brand leads the paid presence in this set" : ""}. This counts ads observed in the public libraries, not money spent.`)]));
      const names = [...new Set([...adSov, ...asArr(sov.search).map(obj), ...asArr(sov.social).map(obj)].map((r) => asStr(r.name)))].filter(Boolean);
      const shOf = (list: unknown, nme: string) => { const rows = asArr(list).map(obj); const t2 = rows.reduce((s, r) => s + (asNum(r.share) ?? 0), 0); const r = rows.find((q) => asStr(q.name) === nme); return r && asNum(r.share) != null ? fmt(t2 <= 1.5 ? asNum(r.share)! * 100 : asNum(r.share)!, "pct") : "—"; };
      s5.push({ t: "table", title: "Share of voice", headers: ["Brand", "Ads (observed)", "Organic search", "Organic social"], align: ["l", "r", "r", "r"], widths: [0.4, 0.2, 0.2, 0.2], rows: names.map((nme) => [nme, shOf(sov.ad, nme), shOf(sov.search, nme), shOf(sov.social, nme)]) });
    }
    const acc = obj(S8.accuracy);
    const accRows = Object.entries(acc).map(([k, v]) => [cap(k.replace(/_/g, " ")), asNum(obj(v).target) == null ? "—" : fmt(frac100(asNum(obj(v).target)), "pct"), asNum(obj(v).measured) == null ? "not measured" : fmt(frac100(asNum(obj(v).measured)), "pct"), cap(asStr(obj(v).label).replace(/_/g, " ")) || "—"]);
    if (accRows.length) s5.push({ t: "table", title: "How accurate each competitor metric is", headers: ["Metric", "Target", "Measured on held-out brands", "Label"], align: ["l", "r", "r", "l"], widths: [0.3, 0.15, 0.3, 0.25], rows: accRows,
      note: "Accuracy is measured by leaving one client brand out at a time and predicting it from the rest. A metric below its target is directional; it is never promised." });
    const st = asStr(model.status);
    if (st) s5.push({ t: "callout", kind: st === "ready" ? "good" : "warn", text: st === "ready" ? `Spend model: calibrated on the client base and validated ${asStr(model.validation) || "leave-one-brand-out"}. Method: ${asStr(model.method) || "not recorded"}.` : st === "paused" ? "Spend model: paused — its accuracy drifted beyond the allowed band, so no spend range is shown until it is recalibrated." : "Spend model: not calibrated — too few client brands to fit it, so no spend range is shown." });
    for (const k of comps.slice(0, 6)) {
      const offers = strList(k.offers, 3, 120).map(human), hooks = strList(k.hooks, 3, 120).map((h) => human(h).toLowerCase());
      for (const q of [...offers, ...hooks]) allow.add(q);   // quoted from their public ads: observed copy, not a computed figure
      const line = U(`5 ${asStr(k.name)}`, `**${asStr(k.name)}.** ${asStr(k.tone) ? `Tone: ${asStr(k.tone).toLowerCase()}. ` : ""}${offers.length ? `Offers seen in their ads: ${offers.join("; ").replace(/\.$/, "")}. ` : ""}${hooks.length ? `Hooks: ${hooks.join("; ").replace(/\.$/, "")}.` : ""}`.trim(), true);
      if (line && (offers.length || hooks.length)) s5.push({ t: "p", text: line });
    }
    if (S8.partial === true) s5.push({ t: "callout", kind: "warn", text: "The competitor section is partial: at least one public pull did not complete. The affected competitors show fewer ads than are live." });
  } else s5.push({ t: "callout", kind: "warn", text: "No competitor data is available for this audit: the public pulls did not run or returned nothing. The stage log on the audit page gives the reason." });

  // ══ 6 · Course corrections now ══
  const s6: Block[] = [];
  const nowActs = asArr(S6.actions).map(obj).filter((a) => asStr(a.title)).sort((a, b) => (asNum(a.priority) ?? 9) - (asNum(b.priority) ?? 9));
  const impactOf = (a: R) => { const im = obj(a.impact); if (reg.has(asStr(im.cell_id))) return `${d(asStr(im.cell_id))}${im.basis === "modelled" ? " (modelled)" : ""}`; const v = asNum(im.value); return v == null ? "—" : `${fmt(v, asStr(im.unit) === "currency" || /cost|spend|sav/i.test(asStr(im.metric)) ? "currency" : asStr(im.unit) === "pct" ? "pct" : "")}${im.basis === "modelled" ? " (modelled)" : ""}`; };
  if (nowActs.length) {
    const first = nowActs.filter((a) => asNum(a.priority) === 1).length;
    const na2 = count("corrections", "Course corrections that can be made now", nowActs.length), nf = count("corrections_first", "Course corrections of first priority", first);
    s6.push(...keep([P_("6 intro", `${cap(numWord(nowActs.length, na2))} change${nowActs.length === 1 ? "" : "s"} can be made now, inside the live campaigns${first ? `; ${numWord(first, nf)} ${first === 1 ? "is" : "are"} first priority` : ""}. The app only recommends: each change is for a person to make in the ad account.`)]));
    s6.push({ t: "table", headers: ["Priority", "What to do", "Where", "Effort", "Expected effect"], align: ["l", "l", "l", "l", "r"], widths: [0.08, 0.5, 0.14, 0.1, 0.18],
      rows: nowActs.slice(0, 30).map((a) => [asNum(a.priority) ?? "—", asStr(a.title, 220), plat(asStr(a.platform)), cap(asStr(a.effort)) || "—", impactOf(a)]) });
    s6.push({ t: "h", text: "How to make the first changes" });
    for (const a of nowActs.slice(0, 6)) {
      const title = U(`6 title`, a.title), detail = U("6 detail", a.detail), how = U("6 how", a.how_to);
      if (title) s6.push({ t: "p", text: `**${title.replace(/\.$/, "")}.** ${detail ?? ""}${how ? ` How: ${how}` : ""}`.trim() });
    }
  } else s6.push({ t: "p", text: "Campaign forensics listed no change to make inside the live campaigns." });

  // ══ 7 · The next campaign ══
  const s7: Block[] = [];
  const kt = obj(S9.kpi_tree), bud = obj(S9.budget), nar = obj(S9.narrative), nw = obj(S9.next_window);
  const split = asArr(bud.split).map(obj), curves = asArr(bud.curves).map(obj);
  const lessons = asArr(S9.lessons).map(obj);
  const hasPlan = split.length > 0;
  if (hasPlan) {
    const head = U("7 headline", nar.headline, false);
    if (head) s7.push({ t: "callout", kind: "good", text: head });
    s7.push(...keep([P_("7 window", `The plan covers ${asStr(nw.start) || "the next flight"} to ${asStr(nw.end) || "its end"} and a budget of ${reg.has("S9.next.budget") ? "{{S9.next.budget}}" : "not available"}${asStr(bud.basis) === "assumed" ? " — assumed from the audit window's run-rate because the brief gives none" : ""}.`)]));
    const ls = keep(lessons.map((l) => U("7 lesson", l.lesson)));
    if (ls.length) s7.push({ t: "h", text: "Lessons carried forward" }, { t: "bullets", items: ls });
    const prevL = strList(obj(S9.previous_lessons).lessons, 6, 500);
    const pl = keep(prevL.map((l) => U("7 previous lesson", l)));
    if (pl.length) s7.push({ t: "h", text: "From the previous audit of this brand" }, { t: "bullets", items: pl });
    const rowsK = [obj(kt.north_star), ...asArr(kt.branches).map(obj)].filter((b) => asStr(b.kpi));
    if (rowsK.length) s7.push({ t: "h", text: "KPI tree" }, { t: "table", headers: ["KPI", "Baseline", "Target", "How the target is set"], align: ["l", "r", "r", "l"], widths: [0.24, 0.13, 0.13, 0.5],
      rows: rowsK.map((b, i) => [`${asStr(b.kpi)}${i === 0 ? " (north star)" : ""}`, d(asStr(obj(b.cells).baseline)), d(asStr(obj(b.cells).target)), asStr(b.basis)]), note: "Every target is a rule applied to a baseline computed from this account's own data." });
    s7.push({ t: "h", text: "Budget split" });
    const rat = U("7 rationale", nar.budget_rationale, true);
    if (rat) s7.push({ t: "p", text: rat });
    const cid = (r: R, k: string) => tokId(asStr(obj(r.cells)[k]));
    s7.push({ t: "table", title: `Recommended split — ${asStr(bud.method_label) || asStr(bud.method)}`, headers: ["Channel", "Share last period", "Recommended share", "Budget", `Expected ${resultName}`, "Range", "Cost of the next result", "Basis"], align: ["l", "r", "r", "r", "r", "r", "r", "l"], widths: [0.2, 0.1, 0.11, 0.12, 0.1, 0.13, 0.11, 0.13],
      rows: split.map((r) => [asStr(r.label) || `${plat(asStr(r.platform))} · ${cap(asStr(r.funnel_stage))}`, d(cid(r, "was")), d(cid(r, "share")), d(cid(r, "amount")), d(cid(r, "expected")), cid(r, "expected_low") ? `${d(cid(r, "expected_low"))}–${d(cid(r, "expected_high"))}` : "—", d(cid(r, "mcpa")), r.held ? "Held at last share" : cap(asStr(r.basis))]),
      note: asStr(bud.method) === "proportional" ? "Expected results assume the audit window's cost per result holds; no curve could be fitted." : "Expected results and the cost of the next result are modelled from the fitted curves; ranges are the middle four-fifths of the curve's own error." });
    const dv = (id: string | null) => (id ? reg.get(id)?.value ?? null : null);
    charts.push({ name: "split", type: "group", title: "Budget share by channel: audit window against the recommendation", unit: "%", labels: split.slice(0, 10).map((r) => asStr(r.label) || asStr(r.channel)),
      series: [{ name: "Audit window", color: "#94a3b8", values: split.slice(0, 10).map((r) => dv(cid(r, "was")) ?? frac100(asNum(r.was_share))) }, { name: "Recommended", color: "#7c3aed", values: split.slice(0, 10).map((r) => dv(cid(r, "share")) ?? frac100(asNum(r.share))) }] });
    s7.push({ t: "chart", name: "split", caption: "Share of budget by channel, last period against the plan" });
    if (curves.length) {
      const sym = currency === "INR" ? "₹" : currency === "USD" ? "$" : "";
      charts.push({ name: "curves", type: "curves", title: `Response curves: weekly spend against weekly ${resultName} (modelled)`, unit: sym, xlabel: "Weekly spend",
        panels: curves.slice(0, 6).map((v) => { const pts = asArr(v.points).map(obj); const at = (xv: number | null) => { if (xv == null || !pts.length) return null; let bestP = pts[0]; for (const p of pts) if (Math.abs((asNum(p.spend) ?? 0) - xv) < Math.abs((asNum(bestP.spend) ?? 0) - xv)) bestP = p; return asNum(bestP.results); };
          return { title: asStr(v.label) || asStr(v.channel), x: pts.map((p) => asNum(p.spend) ?? 0), y: pts.map((p) => asNum(p.results) ?? 0), marks: [{ x: asNum(v.current_weekly), y: at(asNum(v.current_weekly)), label: "Last period's share" }, { x: asNum(v.recommended_weekly), y: at(asNum(v.recommended_weekly)), label: "Recommended" }] }; }) });
      s7.push({ t: "chart", name: "curves", caption: "Fitted curves with last period's weekly spend and the recommended weekly spend marked" });
    }
    const tests = asArr(S9.test_plan).map(obj);
    if (tests.length) s7.push({ t: "h", text: "Test plan" }, { t: "table", headers: ["Test", "Hypothesis", "Metric", "Baseline", "Detects", "Sample per arm", "Duration", "Media needed"], align: ["l", "l", "l", "r", "r", "r", "r", "r"], widths: [0.05, 0.33, 0.14, 0.08, 0.08, 0.12, 0.09, 0.11],
      rows: tests.map((t) => [asStr(t.id), asStr(t.hypothesis, 300), asStr(t.metric), d(asStr(obj(t.cells).baseline)), `${d(asStr(obj(t.cells).mde))} relative`, obj(t.cells).n ? `${d(asStr(obj(t.cells).n))} ${asStr(t.sample_unit)}` : "—", d(asStr(obj(t.cells).days)), d(asStr(obj(t.cells).budget))]),
      note: "Sample sizes come from a two-proportion power analysis, two-sided, at the usual five per cent significance level and eighty per cent power. Do not read a test before both arms reach the sample." });
    const auds = asArr(S9.audiences).map(obj);
    if (auds.length) s7.push({ t: "h", text: "Audience and retargeting plan" }, { t: "table", headers: ["Segment", "Role", "Where", "Size", "Exclusions"], align: ["l", "l", "l", "r", "l"], widths: [0.2, 0.24, 0.16, 0.1, 0.3],
      rows: auds.map((a) => [asStr(a.segment), asStr(a.role), asStr(a.platform), asStr(a.cell) ? `${d(asStr(a.cell))}${asStr(a.size_basis) === "modelled" ? " (modelled)" : ""}` : "—", strList(a.exclusions, 5, 200).join("; ") || "none needed"]) });
    const cr = asArr(S9.creative_direction).map(obj);
    const crItems = keep(cr.map((k) => { const why = U("7 creative", k.why); return why ? `**${asStr(k.theme)}.** ${why}` : null; }));
    if (crItems.length) s7.push({ t: "h", text: "Creative direction" }, { t: "bullets", items: crItems });
    const cz = obj(S9.causal);
    const czc = obj(cz.cells);
    s7.push({ t: "h", text: "Did awareness spend move demand" });
    s7.push(...keep([cz.status === "ready" && asStr(czc.effect) ? P_("7 causal", `Brand-search clicks during the awareness flight were ${`{{${asStr(czc.effect)}}}`} ${(asNum(cz.effect) ?? 0) >= 0 ? "above" : "below"} the counterfactual built from non-brand search (modelled${asStr(czc.low) && asStr(czc.high) ? `; interval of the change {{${asStr(czc.low)}}} to {{${asStr(czc.high)}}}` : ""}). ${cz.significant ? "The interval excludes zero." : "The interval includes zero, so the lift is not significant."} Method: ${asStr(cz.method).toLowerCase()} — a simpler stand-in for a Bayesian structural time series.`)
      : { t: "p", text: `No causal read was made. ${U("7 causal note", cz.note) ?? "The minimum data was not there."} The method that would be used is a ${(asStr(cz.method) || "pre/post regression against a control series").toLowerCase()}.${acct.some((r) => asStr(r.index_key) === "brand_lift" && asNum(r.value) != null) ? " The Brand Search Lift index in section three reports the observed change in brand search during the flights; it is a comparison, not a causal estimate." : ""}` } as Block]));
  } else s7.push({ t: "callout", kind: "warn", text: "The next-campaign plan (S9) is not available for this audit. Run S9 after S4 has built the daily facts." });

  // ══ 8 · Campaign management ══
  const s8: Block[] = [];
  const cad = obj(S9.cadence);
  const wk = keep(strList(cad.weekly, 10, 400).map((l) => U("8 weekly", l)));
  const kill = keep(strList(cad.kill_rules, 8, 500).map((l) => U("8 kill", l))), scl = keep(strList(cad.scale_rules, 8, 500).map((l) => U("8 scale", l)));
  const alerts = asArr(cad.alerts).map(obj).map((a) => ({ metric: asStr(a.metric), threshold: U("8 alert", `${asStr(a.metric)}: ${asStr(a.threshold)}`) })).filter((a) => a.threshold);
  if (wk.length) s8.push({ t: "h", text: "Weekly optimisation cadence" }, { t: "bullets", items: wk });
  if (kill.length) s8.push({ t: "h", text: "Kill rules" }, { t: "bullets", items: kill });
  if (scl.length) s8.push({ t: "h", text: "Scale rules" }, { t: "bullets", items: scl });
  if (alerts.length) s8.push({ t: "h", text: "Alert thresholds" }, { t: "bullets", items: alerts.map((a) => a.threshold!) });
  if (!s8.length) s8.push({ t: "callout", kind: "warn", text: "No cadence is available because the next-campaign plan (S9) did not run." });

  // ── how the audit was done ──
  const gateRows = AGENT_ORDER.map((a) => { const r = x.runs.find((q) => q.agent === a); const g = r?.gate ?? prior[a]?.gate ?? null; const st = !r && !prior[a] ? "Not run" : g?.overridden ? "Overridden" : g ? (g.passed ? "Passed" : g.hard ? "Failed" : "Flag") : "—";
    return [AGENT_META[a].code, AGENT_META[a].label, g?.name || AGENT_META[a].gate, st, g && !g.passed ? asStr(g.reason, 300) : "", r?.mode === "llm" ? "Model + code" : r || prior[a] ? "Code only" : "—"]; });
  const cov = AGENT_ORDER.filter((a) => a !== "report").map((a) => { const cv = obj(P(a).coverage); return [AGENT_META[a].code, AGENT_META[a].label, strList(cv.sources, 8, 200).join("; ") || "—", strList(cv.gaps, 8, 300).join("; ") || "none"]; });
  const appendix: ReportModel["appendix"] = [{ title: "How this audit was done", blocks: keep<Block>([
    P_("A method", "The audit is a fixed pipeline of eleven stages, each ending in a gate. Every figure in this report was computed in code from the brand's own accounts or from public sources, registered with its source, and only then written about; a model never supplies a number. Modelled figures are estimates and carry their range."),
    { t: "table", title: "Stages and their gates", headers: ["Stage", "What it does", "Gate", "Result", "Note", "Written by"], widths: [0.06, 0.2, 0.26, 0.09, 0.27, 0.12], rows: gateRows },
    { t: "table", title: "What each stage read, and what it could not", headers: ["Stage", "Name", "Read", "Gaps"], widths: [0.06, 0.18, 0.38, 0.38], rows: cov },
    x.models.length ? { t: "table", title: "Models used, with their minimum-data rules", headers: ["Model", "Status", "Method actually used", "Minimum data", "Fallback"], widths: [0.14, 0.11, 0.33, 0.24, 0.18], rows: x.models.map((m) => [cap(m.kind.replace(/_/g, " ")), cap(m.status.replace(/_/g, " ")), m.method, m.minimum_rule, m.fallback ?? "—"]) } : null,
    { t: "h", text: "What the data cannot tell us" },
    { t: "bullets", items: keep([...strList(nar.cannot_tell, 4, 600), ...strList(nar.risks, 4, 600)].map((l) => U("A limits", l))).concat(keep([depth === "aggregate" ? N("A depth", "GA4 was read at aggregate depth, so intent tiers and paths are derived rather than observed per session.") : null, N("A attribution", "Platform-reported results use each platform's own attribution window; they are compared with GA4 and the lead sheet side by side, never summed.")])) },
  ]) }];

  // ── sources, overrides, stale rules ──
  for (const r of rules) if (asStr(r.source_url) || asStr(r.source_title)) sources.push({ title: `${plat(asStr(r.platform))}: ${asStr(r.source_title) || asStr(r.title)}`, url: asStr(r.source_url), pulled: asStr(r.as_of) || null });
  for (const a of AGENT_ORDER) for (const e of asArr(P(a).evidence).map(obj)) {
    if (asStr(e.url)) { sources.push({ title: asStr(e.note, 160) || asStr(e.ref, 160), url: asStr(e.url), pulled: asStr(e.pulled) || null }); claims.push({ where: `${AGENT_META[a].code} evidence`, claim: asStr(e.note, 160) || asStr(e.ref), url: asStr(e.url), pulled: asStr(e.pulled) || null }); }
    else if (asStr(e.kind) === "web") claims.push({ where: `${AGENT_META[a].code} evidence`, claim: asStr(e.note, 160) || asStr(e.ref), source: "", pulled: asStr(e.pulled) || null });
  }
  const seen = new Set<string>();
  const srcOut = sources.filter((s) => { const k = `${s.title}|${s.url}`; if (seen.has(k)) return false; seen.add(k); return true; }).slice(0, 150);
  const overridden = x.runs.filter((r) => r.gate?.overridden).map((r) => ({ stage: AGENT_META[r.agent].code, gate: r.gate!.name || AGENT_META[r.agent].gate, by: r.gate!.overridden_by ?? "a user", at: (r.gate!.overridden_at ?? "").slice(0, 10) }));
  const staleOut = stale.map((r) => ({ platform: plat(asStr(r.platform)), title: asStr(r.title), as_of: asStr(r.as_of), source_title: asStr(r.source_title), age_days: asNum(r.age_days) }));

  // ── the executive summary (templated here; the stage may replace it with a model's, field by field) ──
  const worstStage = stages.find((s) => asStr(s.stage) === asStr(funnel.worst_stage));
  const sumTpl = {
    headline: `${c.brand} spent ${T.spend} for ${T.results} ${resultName} at ${T.cpa} each${scoreTok ? `, and scores ${scoreTok} out of a hundred on this audit` : ""}.`,
    paragraphs: keep([
      fc.length ? `Of the ${numWord(counts.all, cntTok.all)} campaigns judged, ${numWord(counts.scale, cntTok.scale)} should be scaled, ${numWord(counts.fix, cntTok.fix)} repaired and ${numWord(counts.stop, cntTok.stop)} stopped.${best ? ` The best performer was \`${asStr(best.campaign)}\`${cTok(best).cpa ? ` at ${cTok(best).cpa} per ${one}` : ""}.` : ""}` : null,
      saveTok ? `Repairing the main lever of each campaign would have saved about ${saveTok} over the window (modelled: the sum of the campaign estimates, not a forecast).` : null,
      worstStage ? `On site, the funnel leaks most at "${asStr(worstStage.label) || asStr(worstStage.stage)}"; that step should be repaired before more traffic is bought.` : null,
      comps.length ? `Against ${numWord(comps.length, count("competitors", "Competitors read", comps.length))} named competitor${comps.length === 1 ? "" : "s"}, the figures on their activity are observed and those on their spend are modelled ranges with a measured accuracy.` : null,
      hasPlan && reg.has("S9.next.budget") ? `For the next campaign, the plan splits {{S9.next.budget}} by ${asStr(bud.method) === "mmm" ? "a regression mix model" : asStr(bud.method) === "response_curves" ? "fitted response curves" : "cost per result"}${reg.has("S9.target.results") ? ` and expects {{S9.target.results}} ${resultName} (${asStr(obj(bud.expected).basis) === "assumed" ? "assumed" : "modelled"}${reg.has("S9.target.results.low") && reg.has("S9.target.results.high") ? ", range {{S9.target.results.low}} to {{S9.target.results.high}}" : ""})` : ""}.` : null,
    ]),
    actions: [...nowActs.slice(0, 3).map((a) => asStr(a.title, 200)), ...(hasPlan ? ["Set the next campaign's budget split as planned and hold it for two full weeks before the first review."] : [])],
  };
  const useSum = x.summary && x.summary.mode === "llm";
  const sHead = (useSum ? U("summary headline", x.summary!.headline, false) : null) ?? N("summary headline", sumTpl.headline) ?? `${c.brand}: performance audit.`;
  let sParas = useSum ? keep((x.summary!.paragraphs ?? []).map((p) => U("summary", p, false))) : [];
  if (sParas.length < 2) sParas = keep(sumTpl.paragraphs.map((p) => N("summary", p)));
  let sActs = useSum ? keep((x.summary!.actions ?? []).map((p) => U("summary action", p))) : [];
  if (!sActs.length) sActs = keep(sumTpl.actions.map((p) => U("summary action", p)));

  // ── the deck: one message per slide ──
  const msg = (where: string, text: string, fb: string) => N(`deck ${where}`, text) ?? fb;
  const tbl = (b: Block | undefined, cols: number[], maxRows = 60) => (b && b.t === "table" ? { headers: cols.map((i) => b.headers[i]), rows: b.rows.slice(0, maxRows).map((r) => cols.map((i) => r[i])) } : undefined);
  const findT = (blocks: Block[], titleStart: string) => blocks.find((b) => b.t === "table" && (b.title ?? "").startsWith(titleStart)) ?? blocks.find((b) => b.t === "table");
  const verdictLine = fc.length ? `${counts.scale} to scale · ${counts.fix} to fix · ${counts.stop} to stop` : "";
  const glance = keep([scoreTok ? { label: "Audit score", value: d(tokId(scoreTok)), note: "out of a hundred" } : null, { label: "Spend", value: d(tokId(T.spend)), note: "audit window" }, { label: cap(resultName), value: d(tokId(T.results)), note: "platform-reported" }, { label: `Cost per ${one}`, value: d(tokId(T.cpa)) }, verdictLine ? { label: "Campaign verdicts", value: `${counts.scale} · ${counts.fix} · ${counts.stop}`, note: "scale · fix · stop" } : null]).filter((g) => g.value && g.value !== "—");
  const fixTop = withDecomp[0];
  const deck: Slide[] = [
    { kind: "title", title: c.audit_question || c.name, subtitle: `${c.start_date ?? "—"} to ${c.end_date ?? "—"}\nPrepared ${today}${c.is_demo ? "\nDemo brand — every figure is synthetic" : ""}` },
    { kind: "kpis", kicker: "The answer", title: sHead, kpis: glance.slice(0, 4), bullets: sParas.slice(0, 3) },
    { kind: "chart", kicker: "Which campaigns worked", title: best && fc.length ? msg("scores", `\`${asStr(best.campaign)}\` leads the account; ${numWord(counts.stop, cntTok.stop)} campaign${counts.stop === 1 ? "" : "s"} should stop`, "The campaigns, ranked by the objective-weighted score") : "Campaign verdicts are not available for this audit", chart: "scores",
      bullets: keep(ranked.slice(0, 3).map((r) => { const t = cTok(r); return N("deck scores bullet", `\`${asStr(r.campaign)}\`: ${VERDICTS[verdictOf(r)].label.toLowerCase()}${t.cpa ? `, ${t.cpa} per ${one}` : ""}`); })), empty: "Campaign forensics (S6) produced no verdicts." },
    { kind: "table", kicker: "Which campaigns worked", title: "The ranking, with the verdict and the confidence on each campaign", table: tbl(findT(s1, "Campaigns ranked"), [0, 1, 4, 5, 6, 7, 9], 24), empty: "Campaign forensics (S6) produced no verdicts." },
    { kind: "chart", kicker: "What could have been better", title: fixTop && cTok(fixTop).save ? msg("decomp", `Repairing one lever on \`${asStr(fixTop.campaign)}\` would have saved about ${band(cTok(fixTop).save)}`, "What moved the cost per result, campaign by campaign") : "What moved the cost per result, campaign by campaign", chart: "decomp",
      bullets: keep([saveTok ? N("deck decomp total", `Across the account: about ${saveTok} (modelled, the sum of the campaign estimates)`) : null, "CPM is the price of media, CTR the creative and audience match, conversion rate the page and the offer"]), empty: "No campaign had enough delivery in both halves of the window for the decomposition." },
    { kind: "two_col", kicker: "Strengths and weaknesses", title: scoreTok ? msg("score", `The account scores ${scoreTok} out of a hundred for a ${objective} objective`, "Strengths and weaknesses of the account") : "Strengths and weaknesses of the account", left: { heading: "Strengths", bullets: strengths.slice(0, 5) }, right: { heading: "Weaknesses", bullets: weaknesses.slice(0, 5) } },
    { kind: "chart", kicker: "Audience behaviour", title: Object.keys(ov).length && reg.has(asStr(obj(ov.ids).high_intent)) ? msg("tiers", `{{${asStr(obj(ov.ids).high_intent)}}} of paid traffic showed high intent; {{${asStr(obj(ov.ids).bounced)}}} bounced`, "How serious the paid traffic was, campaign by campaign") : "How serious the paid traffic was, campaign by campaign", chart: "tiers",
      note: depth === "aggregate" ? "Aggregate GA4 depth: tiers are derived by campaign, not scored session by session." : undefined, empty: "Intent tiers are not available: GA4 was not connected or could not be matched to campaigns." },
    { kind: "chart", kicker: "Audience behaviour", title: worstStage ? `The funnel leaks most at "${asStr(worstStage.label) || asStr(worstStage.stage)}" — repair it before buying more traffic` : "The paid funnel in the audit window", chart: "funnel", empty: "No funnel could be built for this audit." },
    { kind: "chart", kicker: "Competitors", title: comps.length ? "Paid presence against the named competitors — observed ads, not money spent" : "Competitor data is not available for this audit", chart: "sov",
      bullets: comps.slice(0, 4).map((k) => `${asStr(k.name)}: ${asArr(k.themes).map(obj).slice(0, 2).map((t) => human(asStr(t.theme)).toLowerCase()).filter(Boolean).join(", ") || "themes not tagged"}`),
      note: "Ad counts and themes are observed. Spend is a modelled range with a measured accuracy; where the model is not calibrated no range is shown.", empty: "The public pulls did not run or returned nothing." },
    { kind: "table", kicker: "Course corrections now", title: nowActs.length ? "Changes to make this week, inside the live campaigns" : "No change inside the live campaigns was listed", table: tbl(s6.find((b) => b.t === "table"), [0, 1, 2, 4], 12), empty: "Campaign forensics listed no change to make now.", note: "The app only recommends: each change is for a person to make in the ad account." },
    { kind: "table", kicker: "The next campaign", title: "Every target traces to a baseline from this account's own data", table: tbl(s7.find((b) => b.t === "table" && b.headers[0] === "KPI"), [0, 1, 2, 3], 8), empty: "The next-campaign plan (S9) is not available." },
    { kind: "chart", kicker: "The next campaign", title: hasPlan && reg.has("S9.next.budget") ? msg("split", `How {{S9.next.budget}} should be split${reg.has("S9.target.results") ? ` to return {{S9.target.results}} ${resultName} (${asStr(obj(bud.expected).basis) === "assumed" ? "assumed" : "modelled"}${reg.has("S9.target.results.low") ? ", range {{S9.target.results.low}} to {{S9.target.results.high}}" : ""})` : ""}`, "The recommended budget split") : "The recommended budget split is not available", chart: "split",
      bullets: split.filter((r) => Math.abs(asNum(r.change_pts) ?? 0) >= 2 && !r.held).slice(0, 4).map((r) => `${asStr(r.label)}: ${d(tokId(asStr(obj(r.cells).was)))} → ${d(tokId(asStr(obj(r.cells).share)))}`), note: asStr(bud.method_label) || undefined, empty: "The next-campaign plan (S9) is not available." },
    ...(curves.length ? [{ kind: "chart" as const, kicker: "The next campaign", title: "Where each channel flattens: the fitted response curves (modelled)", chart: "curves", note: "Curves describe only the spend range this account has visited; beyond it they are an extrapolation." }] : []),
    { kind: "table", kicker: "The next campaign", title: "The tests to run, sized so that a result can be trusted", table: tbl(s7.find((b) => b.t === "table" && b.headers[0] === "Test"), [0, 1, 3, 5, 6], 6), empty: "No test could be sized.", note: "Two-proportion power analysis, two-sided. Do not read a test before both arms reach the sample." },
    { kind: "two_col", kicker: "Campaign management", title: "A weekly rhythm with rules that stop and scale, agreed before launch", left: { heading: "Kill rules", bullets: kill.slice(0, 3) }, right: { heading: "Scale rules and alerts", bullets: [...scl.slice(0, 2), ...alerts.slice(0, 2).map((a) => a.threshold!)] } },
    { kind: "bullets", kicker: "Method", title: "How this audit was done, and what it cannot tell", bullets: keep([
      "Every figure was computed in code from the brand's own accounts or public sources, registered, and only then written about.",
      "Each index is read against the brand's own previous six months and the category median, never as a raw number.",
      "Competitor spend and the expected results of the plan are modelled; they are ranges, with their accuracy measured.",
      depth === "aggregate" ? "GA4 was read at aggregate depth: tiers and paths are derived, not observed per session." : null,
      overridden.length ? "At least one gate was overridden by a person in this run; the report lists which." : null,
      "Sources and the dates they were pulled are listed at the end of the written report.",
    ]) },
  ];

  // ── the workbook ──
  const cellsAll: StoredCell[] = [...stored.filter((s) => s.stage !== "S10"), ...reg.own.map((o) => ({ cell_id: o.id, stage: "S10", label: o.label, value: o.value ?? null, text_value: o.text ?? null, unit: o.unit ?? "", display: o.display ?? "", basis: o.basis ?? "observed", low: o.low ?? null, high: o.high ?? null, source: o.source ?? "", as_of: o.as_of ?? today }))];
  const idxLabel = new Map(acct.map((r) => [asStr(r.index_key), asStr(r.label)]));
  const sheets: Sheet[] = [
    { name: "Read me", title: `${c.brand} — performance audit data`, note: `Audit window ${c.start_date} to ${c.end_date}. Generated ${today}.${c.is_demo ? " Demo brand: every figure is synthetic." : ""}`, tab: "6D28D9", columns: [{ header: "Sheet", width: 26 }, { header: "What it holds", width: 110 }],
      rows: [["Score", "The headline score and its pillars, with weights for the audit's objective"], ["Index values", "Every index at every level (account, platform, campaign, ad set, creative) with both benchmarks, the interval and the basis"], ["Campaigns", "The forensic verdict, decomposition and saving per campaign"], ["Campaign facts", "Spend and delivery per campaign in the audit window, from the canonical daily facts"],
        ["Tiers", "Intent tiers of paid sessions per campaign"], ["Funnel", "The funnel stages with their benchmarks"], ["Segments", "Segments to build, with sizes and destinations"], ["Segment overlap", "Pairs of segments, their overlap and the exclusion rule"], ["Competitors", "Observed public footprint and modelled ranges per competitor"], ["Share of voice", "Ad, search and social share of voice"],
        ["Budget split", "The next campaign's split by channel with expected results"], ["Response curves", "The fitted curve points per channel"], ["KPI tree", "Baselines and targets"], ["Test plan", "Tests with sample sizes"], ["Actions", "Every recommended change from every stage"], ["Numbers register", "Every figure that may be printed, exactly as displayed, with its basis and source"], ["Sources", "External sources with the date pulled"], ["Gates", "Each stage's gate and its result"],
        ["Basis", "observed = measured in the brand's accounts or seen in a public source; modelled = an estimate with a range; assumed = a planning input"]] },
    { name: "Score", title: "Audit score and pillars", columns: [{ header: "Pillar" }, { header: "Score", fmt: "num" }, { header: "Weight", fmt: "num2" }], rows: [["Headline score", scoreV, null], ...pillars.map((p) => [p.label, p.score, p.weight] as (string | number | null)[])] },
    { name: "Index values", title: "Every index at every level", note: "benchmark_own = the brand's own six months before the audit window; benchmark_category = the category median across the client base (needs at least three brands)", freeze_cols: 3,
      columns: [{ header: "Index" }, { header: "Level" }, { header: "Entity", width: 44 }, { header: "Platform" }, { header: "Value", fmt: "num2" }, { header: "Unit" }, { header: "Own benchmark", fmt: "num2" }, { header: "Category benchmark", fmt: "num2" }, { header: "Score", fmt: "num" }, { header: "Status" }, { header: "Interval low", fmt: "num2" }, { header: "Interval high", fmt: "num2" }, { header: "Significant" }, { header: "Basis" }, { header: "Why not computed", width: 50 }, { header: "Benchmark note", width: 40 }],
      rows: x.indexRows.map((r) => [idxLabel.get(r.index_key) ?? r.index_key, r.level, r.entity_key, r.platform, r.value, r.unit, r.benchmark_own, r.benchmark_category, r.score, r.status, r.ci_low, r.ci_high, r.significant == null ? null : r.significant ? "yes" : "no", r.basis, r.reason_na, r.benchmark_note]) },
    { name: "Campaigns", title: "Campaign forensics", freeze_cols: 2, columns: [{ header: "Rank", fmt: "int" }, { header: "Campaign", width: 46 }, { header: "Platform" }, { header: "Funnel stage" }, { header: "Verdict" }, { header: "Confidence" }, { header: "Score", fmt: "num" }, { header: "Spend", fmt: "currency" }, { header: cap(resultName), fmt: "int" }, { header: `Cost per ${one}`, fmt: "currency" }, { header: "Earlier cost", fmt: "currency" }, { header: "Change %", fmt: "pct" },
        { header: "CPM effect (pts)", fmt: "num" }, { header: "CTR effect (pts)", fmt: "num" }, { header: "CVR effect (pts)", fmt: "num" }, { header: "Interval low", fmt: "num" }, { header: "Interval high", fmt: "num" }, { header: "Significant" }, { header: "Main lever" }, { header: "Could have saved (modelled)", fmt: "currency" }],
      rows: ranked.map((r, i) => { const dc = obj(r.decomposition); return [asNum(r.rank) ?? i + 1, asStr(r.campaign), plat(asStr(r.platform)), asStr(r.funnel_stage), VERDICTS[verdictOf(r)].label, asStr(r.confidence), asNum(r.score), asNum(r.spend), asNum(r.results), asNum(r.cpa), asNum(r.cpa_prev), asNum(r.cpa_change_pct), asNum(dc.cpm_pts), asNum(dc.ctr_pts), asNum(dc.cvr_pts), asNum(dc.ci_low), asNum(dc.ci_high), dc.significant == null ? null : dc.significant ? "yes" : "no", asStr(r.lever), asNum(r.could_save)]; }) },
    { name: "Campaign facts", title: "Delivery per campaign in the audit window", note: "From the canonical daily facts (S4), in the audit's currency", freeze_cols: 2, columns: [{ header: "Platform" }, { header: "Campaign", width: 46 }, { header: "Funnel stage" }, { header: "Days", fmt: "int" }, { header: "Spend", fmt: "currency" }, { header: "Impressions", fmt: "int" }, { header: "Clicks", fmt: "int" }, { header: "CTR %", fmt: "pct" }, { header: "CPM", fmt: "currency" }, { header: "Leads", fmt: "int" }, { header: "Conversions", fmt: "int" }, { header: "Purchases", fmt: "int" }, { header: "Installs", fmt: "int" }, { header: "Revenue", fmt: "currency" }],
      rows: x.facts.map((f) => [plat(f.platform), f.campaign, f.funnel_stage, f.days, f.spend, f.impressions, f.clicks, f.impressions ? (f.clicks / f.impressions) * 100 : null, f.impressions ? (f.spend / f.impressions) * 1000 : null, f.leads, f.conversions, f.purchases, f.installs, f.revenue]) },
    { name: "Tiers", title: "Intent tiers by campaign", note: asStr(tiers.method) || undefined, freeze_cols: 2, columns: [{ header: "Platform" }, { header: "Campaign", width: 46 }, { header: "Sessions", fmt: "int" }, ...tierKeys.map((k) => ({ header: `${TIERS[k].label} %`, fmt: "pct" as const }))],
      rows: asArr(tiers.by_campaign).map(obj).map((r) => [plat(asStr(r.platform)), asStr(r.campaign), asNum(r.sessions), ...(share4(r) ?? [null, null, null, null])]) },
    { name: "Funnel", title: "Funnel stages", columns: [{ header: "Scope" }, { header: "Stage", width: 30 }, { header: "Volume", fmt: "int" }, { header: "Share of stage before %", fmt: "pct" }, { header: "Own benchmark %", fmt: "pct" }, { header: "Category %", fmt: "pct" }, { header: "Gap (pts)", fmt: "num" }],
      rows: [...asArr(funnel.stages).map(obj).map((s) => ["All paid", asStr(s.label) || asStr(s.stage), asNum(s.value), frac100(asNum(s.rate_from_prev)), frac100(asNum(s.benchmark_own)), frac100(asNum(s.benchmark_category)), asNum(s.gap_pts)]),
        ...asArr(funnel.by_platform).map(obj).flatMap((p) => asArr(p.stages).map(obj).map((s) => [plat(asStr(p.platform)), asStr(s.label) || asStr(s.stage), asNum(s.value), frac100(asNum(s.rate_from_prev)), frac100(asNum(s.benchmark_own)), frac100(asNum(s.benchmark_category)), asNum(s.gap_pts)]))] },
    { name: "Segments", title: "Segments to build", columns: [{ header: "Key" }, { header: "Segment", width: 30 }, { header: "Definition", width: 60, wrap: true }, { header: "Size", fmt: "int" }, { header: "Size basis" }, { header: "Recency (days)", fmt: "int" }, { header: "Destination", width: 26 }, { header: "Use next", width: 60, wrap: true }],
      rows: segs.map((s) => [asStr(s.key), asStr(s.name), asStr(s.definition, 600), asNum(s.size), asStr(s.size_basis), asNum(s.recency_days), asStr(s.destination), asStr(s.use_next, 600)]) },
    { name: "Segment overlap", title: "Segment overlap and exclusion rules", columns: [{ header: "Segment A", width: 28 }, { header: "Segment B", width: 28 }, { header: "Overlap %", fmt: "pct" }, { header: "Rule", width: 70 }], rows: asArr(S7.overlap).map(obj).map((o) => [asStr(o.a), asStr(o.b), asNum(o.pct), asStr(o.rule)]) },
    { name: "Competitors", title: "Competitors — observed footprint and modelled ranges", note: "Spend and traffic are modelled ranges; blank where the model is not calibrated", freeze_cols: 1, columns: [{ header: "Competitor", width: 24 }, { header: "Domain", width: 26 }, { header: "Meta ads live", fmt: "int" }, { header: "Meta ads seen", fmt: "int" }, { header: "New per week", fmt: "num" }, { header: "Median run (days)", fmt: "num" }, { header: "Google ads live", fmt: "int" }, { header: "Themes", width: 50 }, { header: "Offers", width: 40 }, { header: "Spend low (modelled)", fmt: "currency" }, { header: "Spend high (modelled)", fmt: "currency" }, { header: "Spend shown" }, { header: "Why not shown", width: 40 }, { header: "Traffic low (modelled)", fmt: "int" }, { header: "Traffic high (modelled)", fmt: "int" }, { header: "Completeness" }],
      rows: comps.map((k) => { const m = obj(k.meta), g = obj(k.google), sp = obj(k.spend), tr = obj(k.traffic); return [asStr(k.name), asStr(k.domain), asNum(m.active_ads), asNum(m.total_ads), asNum(m.new_per_week), asNum(m.run_days_median), asNum(g.active_ads), asArr(k.themes).map(obj).map((t) => asStr(t.theme)).join(", "), strList(k.offers, 6, 100).join("; "), sp.shown === false ? null : asNum(sp.low), sp.shown === false ? null : asNum(sp.high), sp.shown === false ? "no" : "yes", asStr(sp.why_not), asNum(tr.low), asNum(tr.high), typeof k.completeness === "number" ? k.completeness : asStr(k.completeness)]; }) },
    { name: "Share of voice", title: "Share of voice", columns: [{ header: "Kind" }, { header: "Brand", width: 28 }, { header: "Share", fmt: "num2" }, { header: "Is the audited brand" }], rows: (["ad", "search", "social"] as const).flatMap((kd) => asArr(sov[kd]).map(obj).map((r) => [kd, asStr(r.name), asNum(r.share), r.is_brand ? "yes" : "no"])) },
    { name: "Budget split", title: "Next campaign — budget split", note: asStr(bud.method_label) || undefined, columns: [{ header: "Channel", width: 30 }, { header: "Platform" }, { header: "Funnel stage" }, { header: "Share last period %", fmt: "pct" }, { header: "Recommended share %", fmt: "pct" }, { header: "Budget", fmt: "currency" }, { header: `Expected ${resultName}`, fmt: "int" }, { header: "Low", fmt: "int" }, { header: "High", fmt: "int" }, { header: "Cost of the next result", fmt: "currency" }, { header: "Basis" }, { header: "Held" }, { header: "Why held", width: 50 }],
      rows: split.map((r) => [asStr(r.label), plat(asStr(r.platform)), asStr(r.funnel_stage), frac100(asNum(r.was_share)), frac100(asNum(r.share)), asNum(r.amount), asNum(r.expected_results), asNum(r.expected_low), asNum(r.expected_high), asNum(r.marginal_cpa), asStr(r.basis), r.held ? "yes" : "no", asStr(r.held_why)]) },
    { name: "Response curves", title: "Fitted response curves (modelled)", columns: [{ header: "Channel", width: 30 }, { header: "Weekly spend", fmt: "currency" }, { header: `Weekly ${resultName}`, fmt: "num" }, { header: "Ceiling (vmax)", fmt: "num" }, { header: "Half-saturation spend (k)", fmt: "currency" }, { header: "Slope (s)", fmt: "num2" }, { header: "R²", fmt: "num2" }],
      rows: curves.flatMap((v) => asArr(v.points).map(obj).map((p) => [asStr(v.label) || asStr(v.channel), asNum(p.spend), asNum(p.results), asNum(v.vmax), asNum(v.k), asNum(v.s), asNum(v.r2)])) },
    { name: "KPI tree", title: "KPI tree", columns: [{ header: "KPI", width: 40 }, { header: "Baseline", fmt: "num2" }, { header: "Target", fmt: "num2" }, { header: "Unit" }, { header: "Drives" }, { header: "How the target is set", width: 90 }], rows: [obj(kt.north_star), ...asArr(kt.branches).map(obj)].filter((b) => asStr(b.kpi)).map((b) => [asStr(b.kpi), asNum(b.baseline), asNum(b.target), asStr(b.unit), asStr(b.driver_of), asStr(b.basis, 400)]) },
    { name: "Test plan", title: "Test plan", columns: [{ header: "Test" }, { header: "Hypothesis", width: 80, wrap: true }, { header: "Metric", width: 28 }, { header: "Baseline rate", fmt: "num2" }, { header: "Relative change detected", fmt: "num2" }, { header: "Sample per arm", fmt: "int" }, { header: "Sample unit" }, { header: "Duration (days)", fmt: "int" }, { header: "Media needed", fmt: "currency" }, { header: "Note", width: 50 }],
      rows: asArr(S9.test_plan).map(obj).map((t) => [asStr(t.id), asStr(t.hypothesis, 400), asStr(t.metric), asNum(t.baseline), asNum(t.mde_rel), asNum(t.sample_per_arm), asStr(t.sample_unit), asNum(t.duration_days), asNum(t.budget), asStr(t.note)]) },
    { name: "Actions", title: "Every recommended change", note: "The app only recommends; a person makes each change in the ad account", freeze_cols: 3, columns: [{ header: "Stage" }, { header: "Id" }, { header: "Title", width: 60 }, { header: "When" }, { header: "Priority", fmt: "int" }, { header: "Kind" }, { header: "Platform" }, { header: "Effort" }, { header: "Detail", width: 80, wrap: true }, { header: "How to", width: 80, wrap: true }, { header: "Impact metric" }, { header: "Impact value", fmt: "num2" }, { header: "Impact basis" }],
      rows: AGENT_ORDER.filter((a) => a !== "report").flatMap((a) => asArr(P(a).actions).map(obj).filter((q) => asStr(q.title) && !(a === "strategy" && asStr(q.id).startsWith("CC-"))).map((q) => [AGENT_META[a].code, asStr(q.id), asStr(q.title, 300), asStr(q.when), asNum(q.priority), asStr(q.kind), plat(asStr(q.platform)), asStr(q.effort), guardText(asStr(q.detail, 1200), reg.guard).text, guardText(asStr(q.how_to, 1200), reg.guard).text, asStr(obj(q.impact).metric), asNum(obj(q.impact).value), asStr(obj(q.impact).basis)])) },
    { name: "Numbers register", title: "The numbers register", note: "Every figure that may be printed in the report, the deck or the dashboard, exactly as displayed", freeze_cols: 1, tab: "DB2777", columns: [{ header: "Cell id", width: 52 }, { header: "Stage" }, { header: "Label", width: 60 }, { header: "Display", width: 22 }, { header: "Value", fmt: "num2" }, { header: "Unit" }, { header: "Basis" }, { header: "Low", fmt: "num2" }, { header: "High", fmt: "num2" }, { header: "Source", width: 44 }, { header: "As of" }],
      rows: cellsAll.map((k) => [k.cell_id, k.stage, k.label, k.display, k.value, k.unit, k.basis, k.low, k.high, k.source, k.as_of]) },
    { name: "Sources", title: "External sources", columns: [{ header: "Source", width: 70 }, { header: "URL", width: 70 }, { header: "Pulled" }], rows: srcOut.map((s) => [s.title, s.url, s.pulled]) },
    { name: "Gates", title: "Stage gates", columns: [{ header: "Stage" }, { header: "Name", width: 34 }, { header: "Gate", width: 60 }, { header: "Result" }, { header: "Note", width: 80, wrap: true }, { header: "Written by" }], rows: gateRows },
  ].map((s) => s as Sheet).filter((s) => s.name === "Read me" || s.rows.length > 0);

  const lead = ["Ranked by the objective-weighted score, with the reason for each", "The lever that cost the most in each campaign, and what repairing it would have saved", "Setup, algorithm alignment, creative, audience and landing pages", "Intent tiers, the funnel and where it leaked", "What they ran, how heavily, which themes, and the share of voice — each with its accuracy label", "Changes to make inside the live campaigns", "KPI tree, budget split, audiences, creative direction and the test plan", "A weekly cadence, kill and scale rules, and alert thresholds"];
  const titles = ["Which campaigns worked, and why", "What could have been better", "Strengths and weaknesses of the account", "How the audience behaved on site", "Competitors", "Course corrections to make now", "The next campaign", "Campaign management"];
  const all = [s1, s2, s3, s4, s5, s6, s7, s8];
  // Everything printed as prose passes the guard: table titles, headings, call-outs, captions and every line of the deck.
  // A line that fails is left out (and listed in `dropped`) — it can never reach a file.
  const clean = (where: string, blocks: Block[]): Block[] => blocks.flatMap((b): Block[] => {
    if (b.t === "table") return [{ ...b, title: b.title ? N(`${where} table title`, b.title, true) ?? undefined : undefined }];
    if (b.t === "h") { const t = N(`${where} heading`, b.text, true); return t ? [{ ...b, text: t }] : []; }
    if (b.t === "callout") { const t = N(`${where} callout`, b.text, true); return t ? [{ ...b, text: t }] : []; }
    if (b.t === "chart") return [{ ...b, caption: b.caption ? N(`${where} caption`, b.caption, true) ?? undefined : undefined }];
    if (b.t === "p") { const t = N(`${where} paragraph`, b.text, true); return t ? [{ ...b, text: t }] : []; }
    if (b.t === "bullets") { const items = keep(b.items.map((i) => N(`${where} bullet`, i, true))); return items.length ? [{ ...b, items }] : []; }
    return [b];
  });
  const sections = all.map((blocks, i) => clean(String(i + 1), blocks));
  for (const ap of appendix) ap.blocks = clean("A", ap.blocks);
  const line = (t: string | undefined) => (t ? N("deck text", t, true) ?? undefined : undefined);
  const lines = (xs: string[] | undefined) => (xs ? keep(xs.map((t) => N("deck text", t, true))) : undefined);
  const deckOut: Slide[] = deck.map((sl, i) => ({ ...sl, title: N("deck title", sl.title, true) ?? (i === 0 ? "Performance audit" : sl.kicker ?? "Performance audit"), bullets: lines(sl.bullets), note: line(sl.note), empty: line(sl.empty),
    left: sl.left ? { heading: sl.left.heading, bullets: lines(sl.left.bullets) ?? [] } : undefined, right: sl.right ? { heading: sl.right.heading, bullets: lines(sl.right.bullets) ?? [] } : undefined }));

  const depthLabel = DEPTHS[c.depth]?.label ?? c.depth;
  return {
    meta: { brand: c.brand, title: c.name, window: { start: c.start_date, end: c.end_date }, generated: today, currency, is_demo: c.is_demo, objective: c.objective, objective_type: c.objective_type, category: c.category, geography: c.geography, audit_question: c.audit_question, depth: c.depth, depth_label: depthLabel },
    glance, summary: { headline: sHead, paragraphs: sParas, actions: sActs, mode: useSum && sParas.length >= 2 ? "llm" : "rules" },
    sections: sections.map((blocks, i) => ({ id: `q${i + 1}`, n: i + 1, title: titles[i], lead: lead[i], blocks })), appendix,
    sources: srcOut, overridden_gates: overridden, stale_rules: staleOut, charts, deck: deckOut, workbook: { sheets }, cells: cellsAll, narratives, external_claims: claims, allow: [...allow].filter((a) => a && /\d/.test(a)).slice(0, 400),
    replaced, dropped, own: reg.own, score: scoreV, pillars: pillars.map((p) => ({ pillar: p.pillar, label: p.label, score: p.score, weight: p.weight })), lessons: lessons.map((l) => ({ lesson: guardText(asStr(l.lesson, 900), reg.guard).text })),
    corrections: nowActs.slice(0, 30).map((a) => ({ id: asStr(a.id), title: asStr(a.title, 300), platform: asStr(a.platform), priority: asNum(a.priority), entity_key: asStr(a.entity_key) })),
    kpis: { spend: spendV, results: resV, cpa: spendV != null && resV ? spendV / resV : null, result: resultName, north_star: obj(kt.north_star) },
    summary_facts: { brand: c.brand, result: resultName, cells: Object.fromEntries([...new Set(narratives.filter((n) => n.where.startsWith("summary") || n.where.startsWith("1 intro") || n.where.startsWith("deck")).flatMap((n) => n.cells_used))].map((id) => [id, reg.display(id)])),
      verdicts: counts, best: best ? asStr(best.campaign) : null, worst_stage: worstStage ? asStr(worstStage.label) : null, competitors: comps.map((k) => asStr(k.name)), plan_method: asStr(bud.method_label), s2: obj(S2.window) },
    summary_template: sumTpl,
  };
}
