import "server-only";
import { tx } from "./db";
import { writePlanItems } from "./plan";
import { parseAmount } from "@/lib/amount";

/**
 * Plan review. After the plan is built the user writes what they think of it — remarks, where it
 * deviated from the requirement, what it must adhere to — and the plan is rebuilt by the campaign
 * architect at its usual place in the chain, with the same code computing every rupee and projection.
 *
 * What a model does: reads the remarks, redesigns the lines, and lists each requirement it found.
 * What code does (never the model): enforce exclusions and budget-share limits, check every numeric
 * target against the benchmarks, say plainly when a target cannot be reached on this budget, and move
 * budget towards the lower-cost lead lines to get as near to it as a working funnel allows.
 */

export type ReqKind = "cpl_max" | "cpa_max" | "leads_min" | "sales_min" | "share_min" | "share_max" | "exclude" | "other";
export type Scope = "platform" | "stage" | "medium";
export type Requirement = {
  text: string; kind: ReqKind; value: number | null; scope: Scope | null; name: string; source: "model" | "pattern";
  how_addressed?: string; achievable?: "yes" | "partly" | "no"; why_not?: string; nearest?: string;
};
export type VerdictStatus = "met" | "nearest" | "not_achievable" | "addressed" | "needs_input" | "recorded";
export type Verdict = { text: string; kind: ReqKind; status: VerdictStatus; target: string | null; achieved: string | null; best_possible: string | null; explanation: string; checked_by: "code" | "model" | "none" };
export type ReviewRound = { round: number; remarks: string; deviations: string; must_adhere: string };
/** pending: this build is the rebuild for the newest round — its plan is a proposal, not yet the plan. */
export type ReviewCtx = { id: string; round: number; rounds: ReviewRound[]; text: string; previous: unknown; pending: boolean };
export type Line = { platform: string; medium: string; campaign_type: string; campaign_name: string; funnel_stage: string; is_retargeting: boolean };

const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
const STAGE_WORDS: Record<string, string> = { awareness: "awareness", "top of funnel": "awareness", tofu: "awareness", "upper funnel": "awareness", consideration: "consideration", "mid funnel": "consideration", mofu: "consideration", conversion: "conversion", "bottom of funnel": "conversion", bofu: "conversion", "lower funnel": "conversion", retention: "retention", retargeting: "retargeting", remarketing: "retargeting" };
const platformKey = (p: string) => {
  const s = norm(p);
  if (/meta|facebook|instagram/.test(s)) return "meta";
  if (/google|youtube|search|pmax|performance max|display|gdn/.test(s)) return "google";
  if (/programmatic|dv360|ctv|ott|dooh|dsp/.test(s)) return "programmatic";
  if (/whatsapp|chatbot/.test(s)) return "whatsapp";
  if (/bing|microsoft|yahoo/.test(s)) return "microsoft";
  if (/linkedin/.test(s)) return "linkedin";
  return s.split(" ")[0] || s;
};
const PLATFORM_NAME = /^(meta|facebook|instagram|fb|ig|google|programmatic|dv360|microsoft|bing|linkedin)( ads)?$/;

/** Does this plan line fall under the thing the requirement names? */
export function matches(l: Line, scope: Scope | null, name: string): boolean {
  const n = norm(name).replace(/^fb\b/, "facebook").replace(/^ig\b/, "instagram");
  if (!n) return false;
  if (scope === "stage" || (!scope && STAGE_WORDS[n])) {
    const st = STAGE_WORDS[n] ?? n;
    return st === "retargeting" ? l.is_retargeting : l.funnel_stage.toLowerCase() === st;
  }
  const platform = norm(l.platform), rest = norm(`${l.medium} ${l.campaign_type} ${l.campaign_name}`);
  const asPlatform = platform.includes(n) || platformKey(n) === platformKey(l.platform);
  if (scope === "platform") return asPlatform;
  if (scope === "medium") return rest.includes(n);
  // No scope given: the placement if a line's medium names it, otherwise the platform.
  return rest.includes(n) || platform.includes(n) || (PLATFORM_NAME.test(n) && asPlatform);
}

const AMT = String.raw`(?:₹|rs\.?|inr)?\s*(\d+(?:\.\d+)?)(?!\d)\s*(k|lakhs?|lacs?|l|cr|crores?)?(?![a-z%])(?!\s*%)`;
const NAME = String.raw`([a-z][a-z0-9 /&()-]{1,48}?)(?=\s*(?:[.,;:\n]|$| and | but | so | because | as | instead| rather| line| lines| campaign))`;
const amount = (num: string, unit?: string) => parseAmount(`${num}${unit ?? ""}`);

/** Numeric and structural requirements that can be read without a model. Deliberately narrow: anything it is not sure of is left to the model. */
export function extractPatterns(raw: string): Requirement[] {
  const text = raw.toLowerCase().replace(/(\d),(?=\d)/g, "$1").replace(/[“”]/g, '"');
  const out: Requirement[] = [];
  const sentence = (i: number) => {
    const a = Math.max(text.lastIndexOf(".", i - 1), text.lastIndexOf("\n", i - 1)) + 1;
    const e = [text.indexOf(".", i + 1), text.indexOf("\n", i + 1)].filter((x) => x >= 0);
    return raw.replace(/(\d),(?=\d)/g, "$1").slice(a, e.length ? Math.min(...e) : undefined).trim().slice(0, 300);
  };
  const add = (r: Omit<Requirement, "source" | "text">, at: number) => {
    // The same requirement stated again later (a later round, a corrected figure) replaces the earlier one.
    const k = out.findIndex((o) => o.kind === r.kind && norm(o.name) === norm(r.name));
    const next: Requirement = { ...r, text: sentence(at), source: "pattern" };
    if (k >= 0) out[k] = next; else out.push(next);
  };
  let m: RegExpExecArray | null;
  const each = (re: RegExp, f: (m: RegExpExecArray) => void) => { while ((m = re.exec(text))) f(m); };
  each(new RegExp(String.raw`\b(?:cpl|cost per lead)\b[^\d\n.₹]{0,40}?${AMT}`, "g"), (m) => { const v = amount(m[1], m[2]); if (v) add({ kind: "cpl_max", value: v, scope: null, name: "" }, m.index); });
  each(new RegExp(String.raw`\b(?:cpa|cost per (?:acquisition|sale|customer|booking))\b[^\d\n.₹]{0,40}?${AMT}`, "g"), (m) => { const v = amount(m[1], m[2]); if (v) add({ kind: "cpa_max", value: v, scope: null, name: "" }, m.index); });
  each(/(\d+(?:\.\d+)?)(?!\d)\s*(k|lakhs?|lacs?|l|cr|crores?)?\s*\+?\s*(?:qualified |quality |total |new )?leads\b/g, (m) => { const v = amount(m[1], m[2]); if (v && v >= 10) add({ kind: "leads_min", value: v, scope: null, name: "" }, m.index); });
  each(/(\d+(?:\.\d+)?)(?!\d)\s*(k|lakhs?|lacs?|l|cr|crores?)?\s*\+?\s*(?:final |total |unit |new )?(?:sales|bookings|customers|orders|conversions)\b(?!\s*conversion)/g, (m) => { const v = amount(m[1], m[2]); if (v && v >= 1) add({ kind: "sales_min", value: v, scope: null, name: "" }, m.index); });
  const SHARE = String.raw`\s*(\d+(?:\.\d+)?)\s*%\s*(?:of (?:the )?(?:total )?(?:budget|spend|spends|plan|money)\s*)?(?:on|to|for|in|towards|into)\s+(?:the\s+)?${NAME}`;
  each(new RegExp(String.raw`(?:at ?least|min(?:imum)?(?: of)?|not less than|no less than)${SHARE}`, "g"), (m) => add({ kind: "share_min", value: Number(m[1]), scope: null, name: m[2].trim() }, m.index));
  each(new RegExp(String.raw`(?:at ?most|max(?:imum)?(?: of)?|not more than|no more than|cap(?:ped)?(?: at)?|not exceed|within)${SHARE}`, "g"), (m) => add({ kind: "share_max", value: Number(m[1]), scope: null, name: m[2].trim() }, m.index));
  each(new RegExp(String.raw`(?:\bremove|\bdrop|\bexclude|\bdo not (?:use|run|include)|\bdon'?t (?:use|run|include)|\bno need (?:of|for)|\bwithout)\s+(?:the\s+|any\s+)?${NAME}`, "g"), (m) => add({ kind: "exclude", value: null, scope: null, name: m[1].trim() }, m.index));
  return out.filter((r) => (r.kind !== "share_min" && r.kind !== "share_max") || (r.value! > 0 && r.value! <= 100));
}

const KINDS: ReqKind[] = ["cpl_max", "cpa_max", "leads_min", "sales_min", "share_min", "share_max", "exclude", "other"];
/** The model's own list of the requirements it found, normalised. */
export function modelRequirements(v: unknown): Requirement[] {
  if (!Array.isArray(v)) return [];
  const s = (x: unknown, n = 500) => (typeof x === "string" ? x.trim().slice(0, n) : "");
  return v.slice(0, 30).map((x) => (x && typeof x === "object" ? (x as Record<string, unknown>) : {})).map((x) => {
    const kind = KINDS.includes(s(x.kind) as ReqKind) ? (s(x.kind) as ReqKind) : "other";
    const num = typeof x.value === "number" && isFinite(x.value) ? x.value : typeof x.value === "string" ? parseAmount(x.value) : null;
    const ach: Requirement["achievable"] = x.achievable === true || x.achievable === "yes" ? "yes" : x.achievable === false || x.achievable === "no" ? "no" : x.achievable === "partly" ? "partly" : undefined;
    const scope = (["platform", "stage", "medium"] as Scope[]).includes(s(x.scope) as Scope) ? (s(x.scope) as Scope) : null;
    return { text: s(x.text), kind: kind !== "other" && kind !== "exclude" && num == null ? "other" : kind, value: num, scope, name: s(x.name, 80), source: "model" as const, how_addressed: s(x.how_addressed, 700), achievable: ach, why_not: s(x.why_not, 700), nearest: s(x.nearest, 700) };
  }).filter((r) => r.text);
}

/** Model list first (it read the whole text); patterns fill in any numeric requirement the model did not structure. */
export function mergeRequirements(model: Requirement[], pattern: Requirement[]): Requirement[] {
  const out = [...model];
  for (const p of pattern) {
    const same = out.find((o) => o.kind === p.kind && (norm(o.name) === norm(p.name) || !p.name));
    if (same) { if (same.value == null) same.value = p.value; continue; }
    out.push(p);
  }
  return out;
}

/** Scale weights so every "at least / at most N% on X" holds. Returns the lines those rules pin. */
export function applyShares(weights: number[], lines: Line[], reqs: Requirement[]): { weights: number[]; locked: Set<number> } {
  let w = weights.map((x) => Math.max(0, x));
  const locked = new Set<number>();
  const rules = reqs.filter((r) => (r.kind === "share_min" || r.kind === "share_max") && r.value != null);
  for (let pass = 0; pass < 3; pass++) {
    for (const r of rules) {
      const sum = w.reduce((s, x) => s + x, 0);
      if (!sum) break;
      const idx = lines.map((l, i) => (matches(l, r.scope, r.name) ? i : -1)).filter((i) => i >= 0);
      if (!idx.length || idx.length === lines.length) continue;
      idx.forEach((i) => locked.add(i));
      const cur = idx.reduce((s, i) => s + w[i], 0) / sum, want = Math.min(0.98, r.value! / 100);
      if ((r.kind === "share_min" && cur >= want - 1e-9) || (r.kind === "share_max" && cur <= want + 1e-9)) continue;
      const inSet = new Set(idx);
      // A group the plan gave nothing to still has to reach its minimum: split it evenly.
      const grow = cur > 0 ? want / cur : 0, shrink = (1 - want) / Math.max(1e-9, 1 - cur);
      w = w.map((x, i) => (inSet.has(i) ? (cur > 0 ? x * grow : (want * sum) / idx.length) : x * shrink));
    }
  }
  return { weights: w, locked };
}

/** The leads the numeric targets ask for, whichever is the most demanding. */
export function requiredLeads(reqs: Requirement[], total: number, convPct: number | null): number | null {
  const conv = convPct && convPct > 0 ? convPct / 100 : null;
  const need: number[] = [];
  for (const r of reqs) {
    if (r.value == null || r.value <= 0) continue;
    if (r.kind === "leads_min") need.push(r.value);
    if (r.kind === "cpl_max") need.push(total / r.value);
    if (r.kind === "sales_min" && conv) need.push(r.value / conv);
    if (r.kind === "cpa_max" && conv) need.push(total / (r.value * conv));
  }
  return need.length ? Math.max(...need) : null;
}

/**
 * Move budget towards the cheapest lead lines until the plan projects `required` leads — the "nearest
 * plan" when the designed split falls short. Limits that keep it a campaign and not a single line:
 * no line gives up more than half its designed budget, none grows beyond twice it, pinned lines stay.
 */
export function tilt(amounts: number[], cpl: (number | null)[], required: number, locked: Set<number>, step = 100) {
  const a = [...amounts], orig = [...amounts];
  const rate = (i: number) => (cpl[i] ? 1 / cpl[i]! : 0);
  const leads = () => a.reduce((s, v, i) => s + v * rate(i), 0);
  const free = a.map((_, i) => i).filter((i) => !locked.has(i) && orig[i] > 0);
  const receivers = free.filter((i) => cpl[i]).sort((x, y) => cpl[x]! - cpl[y]!);
  const donors = [...free].sort((x, y) => rate(x) - rate(y));
  const floor = (i: number) => Math.ceil((orig[i] * 0.5) / step) * step, cap = (i: number) => Math.floor((orig[i] * 2) / step) * step;
  const want = required + 1;
  for (let guard = 0; guard < 5000 && leads() < want; guard++) {
    let moved = false;
    for (const r of receivers) {
      if (a[r] >= cap(r)) continue;
      const d = donors.find((i) => i !== r && rate(i) < rate(r) - 1e-12 && a[i] > floor(i));
      if (d == null) continue;
      const need = Math.ceil((want - leads()) / (rate(r) - rate(d)) / step) * step;
      const x = Math.min(need, a[d] - floor(d), cap(r) - a[r]);
      if (x <= 0) continue;
      a[d] -= x; a[r] += x; moved = true;
      break;
    }
    if (!moved) break;
  }
  const moves = a.map((v, i) => ({ i, from: orig[i], to: v })).filter((m) => m.from !== m.to);
  return { amounts: a, moves, reached: leads() >= required };
}

type Item = Line & { budget: number; est_leads: number | null; cpl: number | null };
const inr = (n: number, cur: string) => `${({ INR: "₹", USD: "$", EUR: "€", GBP: "£" } as Record<string, string>)[cur] ?? cur + " "}${new Intl.NumberFormat(cur === "INR" ? "en-IN" : "en", { maximumFractionDigits: n < 100 ? 2 : 0 }).format(n)}`;
const int = (n: number) => Math.round(n).toLocaleString("en-IN");

/** Check every requirement against the rebuilt plan. Numeric and structural ones are decided here, in code. */
export function verify(reqs: Requirement[], items: Item[], o: { cur: string; convPct: number | null; tilted: boolean; removed: Map<Requirement, number>; usedModel: boolean }): Verdict[] {
  const total = items.reduce((s, i) => s + i.budget, 0);
  const leads = items.reduce((s, i) => s + (i.est_leads ?? 0), 0);
  const conv = o.convPct && o.convPct > 0 ? o.convPct / 100 : null;
  const leadLines = items.filter((i) => i.cpl && i.cpl > 0);
  const cheapest = leadLines.length ? leadLines.reduce((a, b) => (a.cpl! <= b.cpl! ? a : b)) : null;
  const ceiling = cheapest ? total / cheapest.cpl! : 0;
  const cheapName = cheapest ? `${cheapest.platform} · ${cheapest.medium} at ${inr(cheapest.cpl!, o.cur)} per lead` : "";
  const moved = o.tilted ? " Budget was moved towards the lower-cost lead lines to get there." : "";

  return reqs.map((r): Verdict => {
    const base = { text: r.text, kind: r.kind };
    if (r.kind === "cpl_max" || r.kind === "cpa_max" || r.kind === "leads_min" || r.kind === "sales_min") {
      const needsConv = r.kind === "cpa_max" || r.kind === "sales_min";
      const label = r.kind === "cpl_max" ? "plan CPL" : r.kind === "cpa_max" ? "plan CPA" : r.kind === "leads_min" ? "leads" : "sales";
      const fmt = (leadCount: number) => r.kind === "cpl_max" ? inr(total / leadCount, o.cur) : r.kind === "cpa_max" ? inr(total / (leadCount * conv!), o.cur) : r.kind === "leads_min" ? int(leadCount) : int(leadCount * conv!);
      const target = r.kind === "cpl_max" || r.kind === "cpa_max" ? `${label} at or below ${inr(r.value!, o.cur)}` : `at least ${int(r.value!)} ${label}`;
      if (needsConv && !conv) return { ...base, status: "needs_input", target, achieved: null, best_possible: null, checked_by: "code", explanation: "Enter the final sales conversion % of leads on the media plan — sales and CPA cannot be worked out without it." };
      if (!leads || !cheapest) return { ...base, status: "not_achievable", target, achieved: null, best_possible: null, checked_by: "code", explanation: "The plan has no line with a cost-per-lead benchmark, so leads cannot be projected. Run the Cost benchmarks agent, then rebuild." };
      const need = requiredLeads([r], total, o.convPct)!;
      const achieved = `${fmt(leads)} ${r.kind === "cpl_max" || r.kind === "cpa_max" ? "" : label}`.trim(), best = `${fmt(ceiling)} ${r.kind === "cpl_max" || r.kind === "cpa_max" ? "" : label}`.trim();
      if (leads >= need - 0.5) return { ...base, status: "met", target, achieved, best_possible: best, checked_by: "code", explanation: `Met: the rebuilt plan projects ${achieved}${r.kind.endsWith("max") ? ` ${label}` : ""}.${moved}` };
      if (need > ceiling + 0.5)
        return { ...base, status: "not_achievable", target, achieved, best_possible: best, checked_by: "code",
          explanation: `Not achievable on this budget at the benchmark costs. Even with every rupee on the cheapest lead medium (${cheapName}) the best possible is ${best}. The plan was reworked as near as it can go while keeping a working funnel: ${achieved}. To reach the target the budget would have to be about ${inr((need / ceiling) * total, o.cur)}, or the cost per lead lower than any benchmark supports.` };
      return { ...base, status: "nearest", target, achieved, best_possible: best, checked_by: "code",
        explanation: `Not fully reachable while keeping a working funnel: it would mean cutting lines to under half their designed budget or pushing one line past double. Nearest plan: ${achieved}. The theoretical limit, with everything on ${cheapName}, is ${best}.` };
    }
    if (r.kind === "share_min" || r.kind === "share_max") {
      const hit = items.filter((i) => matches(i, r.scope, r.name));
      const share = total ? hit.reduce((s, i) => s + i.budget, 0) / total : 0;
      const target = `${r.kind === "share_min" ? "at least" : "at most"} ${r.value}% of the budget on ${r.name}`, achieved = `${(share * 100).toFixed(1)}% (${inr(hit.reduce((s, i) => s + i.budget, 0), o.cur)}, ${hit.length} line${hit.length === 1 ? "" : "s"})`;
      if (!hit.length && r.kind === "share_min") return { ...base, status: "not_achievable", target, achieved, best_possible: null, checked_by: "code", explanation: `No line in the plan is on "${r.name}", so there is nothing to give that share to. ${o.usedModel ? "The architect did not add one — name the exact platform or placement" : "Add it to the mediums in the brief (or add a model key so the architect can add the line)"} and rebuild.` };
      const ok = r.kind === "share_min" ? share >= r.value! / 100 - 0.002 : share <= r.value! / 100 + 0.002;
      return { ...base, status: ok ? "met" : "nearest", target, achieved, best_possible: null, checked_by: "code", explanation: ok ? `Met: ${r.name} now carries ${achieved}.` : `Held as near as the other share rules allow: ${r.name} carries ${achieved}. Two of the share requirements pull against each other.` };
    }
    if (r.kind === "exclude") {
      const n = o.removed.get(r) ?? 0, left = items.filter((i) => matches(i, r.scope, r.name)).length;
      if (n && !left) return { ...base, status: "met", target: `no ${r.name}`, achieved: `${n} line${n === 1 ? "" : "s"} removed`, best_possible: null, checked_by: "code", explanation: `Met: ${n} line${n === 1 ? "" : "s"} on ${r.name} removed and the budget re-spread across the remaining lines.` };
      if (left) return { ...base, status: "not_achievable", target: `no ${r.name}`, achieved: `${left} line(s) kept`, best_possible: null, checked_by: "code", explanation: `Removing ${r.name} would leave no plan at all, so it was kept. Say what should replace it.` };
      return { ...base, status: "met", target: `no ${r.name}`, achieved: "not in the plan", best_possible: null, checked_by: "code", explanation: `The rebuilt plan has no line on ${r.name}.` };
    }
    if (r.source === "model") {
      const status: VerdictStatus = r.achievable === "no" ? "not_achievable" : r.achievable === "partly" ? "nearest" : "addressed";
      return { ...base, status, target: null, achieved: null, best_possible: null, checked_by: "model", explanation: [r.how_addressed, r.achievable !== "yes" && r.why_not, r.achievable !== "yes" && r.nearest && `Nearest: ${r.nearest}`].filter(Boolean).join(" ") || "Taken into the redesign." };
    }
    return { ...base, status: "recorded", target: null, achieved: null, best_possible: null, checked_by: "none", explanation: "Recorded." };
  });
}

// ───────────── storage ─────────────

type Row = ReviewRound & { id: string; status: string; before: unknown; result: unknown; created_at: string; finished_at: string | null; created_by: string | null };

export const listReviews = (tenantId: string, campaignId: string) =>
  tx([tenantId], (q) => q.q<Row>(`select id, round, remarks, deviations, must_adhere, status, before, result, created_by, created_at, finished_at from plan_reviews where campaign_id = $1 order by round`, [campaignId]));

/**
 * Every round the user applied stays in force until they clear them — a later rebuild must not undo an earlier
 * requirement. The round being rebuilt right now is added on top; a proposal not applied (or discarded) is not.
 */
export async function activeReview(tenantId: string, campaignId: string): Promise<ReviewCtx | null> {
  const all = await listReviews(tenantId, campaignId);
  const latest = all[all.length - 1];
  const pending = latest?.status === "running";
  const rows = all.filter((r) => r.status === "done" || (pending && r === latest));
  if (!rows.length) return null;
  const last = rows[rows.length - 1];
  const part = (label: string, v: string) => (v.trim() ? `${label}:\n${v.trim()}` : "");
  const text = rows.map((r) => [part("Remarks", r.remarks), part("Where the plan deviated from the requirement", r.deviations), part("What the plan must adhere to", r.must_adhere)].filter(Boolean).join("\n")).filter(Boolean).join("\n");
  return { id: last.id, round: last.round, rounds: rows.map(({ round, remarks, deviations, must_adhere }) => ({ round, remarks, deviations, must_adhere })), text, previous: last.before, pending };
}

export async function createReview(tenantId: string, campaignId: string, input: { remarks: string; deviations: string; must_adhere: string }, before: unknown, by: string | null) {
  return tx([tenantId], async (q) => {
    // A round whose rebuild never finished is replaced, not stacked.
    await q.q(`delete from plan_reviews where campaign_id = $1 and status <> 'done'`, [campaignId]);
    const n = (await q.one<{ n: number }>(`select coalesce(max(round), 0)::int n from plan_reviews where campaign_id = $1`, [campaignId]))!.n;
    return (await q.one<{ id: string; round: number }>(
      `insert into plan_reviews (tenant_id, campaign_id, round, remarks, deviations, must_adhere, before, created_by) values ($1,$2,$3,$4,$5,$6,$7::jsonb,$8) returning id, round`,
      [tenantId, campaignId, n + 1, input.remarks, input.deviations, input.must_adhere, JSON.stringify(before ?? null), by]))!;
  });
}

export const finishReview = (tenantId: string, id: string, result: unknown) =>
  tx([tenantId], (q) => q.q(`update plan_reviews set status = 'done', result = $2::jsonb, finished_at = now() where id = $1`, [id, JSON.stringify(result)]));

/** The rebuild for a round: its verdicts and the whole rebuilt plan, held until the user applies or discards it. */
export const proposeReview = (tenantId: string, id: string, result: unknown) =>
  tx([tenantId], (q) => q.q(`update plan_reviews set status = 'proposed', result = $2::jsonb, finished_at = now() where id = $1`, [id, JSON.stringify(result)]));

/** The user's answer to a proposal: apply it (it becomes the plan and its remarks stay in force) or keep the plan they had. */
export async function decideReview(tenantId: string, campaignId: string, id: string, apply: boolean) {
  return tx([tenantId], async (q) => {
    const r = await q.one<{ result: { proposal?: { items: unknown[]; output: unknown; markdown: string; mode: string } } | null }>(
      `select result from plan_reviews where id = $1 and campaign_id = $2 and status = 'proposed'`, [id, campaignId]);
    const p = r?.result?.proposal;
    if (!p) return false;
    if (apply) {
      await writePlanItems(q, tenantId, campaignId, p.items);
      await q.q(`update agent_runs set output = $2::jsonb, markdown = $3, mode = $4, finished_at = now() where campaign_id = $1 and agent = 'architect'`, [campaignId, JSON.stringify(p.output), p.markdown, p.mode]);
    }
    await q.q(`update plan_reviews set status = $2, result = result - 'proposal', finished_at = now() where id = $1`, [id, apply ? "done" : "discarded"]);
    return true;
  });
}

export const failReviews = (tenantId: string, campaignId: string) =>
  tx([tenantId], (q) => q.q(`update plan_reviews set status = 'error', finished_at = now() where campaign_id = $1 and status = 'running'`, [campaignId]));

export const clearReviews = (tenantId: string, campaignId: string) => tx([tenantId], (q) => q.q(`delete from plan_reviews where campaign_id = $1`, [campaignId]));
