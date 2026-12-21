import "server-only";
import { clearEvidence, putEvidence } from "@fourdm/core/evidence";
import { tx } from "@/server/db";
import { LLMUnavailable, llmStatus, runLLM, type LLMResult, type Provider } from "@/server/llm";
import { briefBlock, asArr, asStr, obj } from "@/server/agents/shared";
import { guardText, type GuardCells } from "@/server/qa/guard";
import type { Campaign } from "@/server/campaigns";
import type { CouncilFinding, CouncilRun, CouncilSection, Fact, Period } from "@/lib/measure";

/**
 * The insight council. Several models from different labs read the SAME fact pack, each through a different
 * professional lens, and write findings independently. A chair merges them and records how many analysts raised each
 * point; a model from another lab then checks every finding against the facts. A point raised by one analyst is not
 * dropped — it is shown as a minority view.
 *
 * Rules that make the result trustworthy:
 *  · Models receive computed facts only (label + printed value), never rows. They never write a number: a figure is
 *    cited as {{fact_id}} and the app prints it. Text with a figure that is not a fact is rejected (guardText).
 *  · A finding must cite at least one fact that exists.
 *  · With no model reachable the run is written from the module's own rule-based findings and marked mode "rules".
 */

type Seat = { seat: string; lens: string; provider: Provider; model: string };

/** The default bench: five labs. Each seat reads the facts as a different specialist so the views are independent. */
const BENCH_ALL: Seat[] = [
  { seat: "Brand strategist", provider: "anthropic", model: "claude-opus-5-5", lens: "a brand strategist: what the numbers say about how well the brand is known, sought and chosen, and what that means for positioning" },
  { seat: "Performance marketer", provider: "openrouter", model: "openai/gpt-5.6-luna", lens: "a performance marketer: efficiency of spend, where the next rupee works hardest, what to scale and what to cut" },
  { seat: "Data analyst", provider: "openrouter", model: "google/gemini-4-hydrogen", lens: "a measurement analyst: what is statistically solid, what is too thin to act on, and what the comparison period shows" },
  { seat: "Sceptic", provider: "openrouter", model: "deepseek/deepseek-v4-pro-0813", lens: "a sceptical reviewer: the weakest claims, alternative explanations, risks hiding behind good averages" },
  { seat: "Customer advocate", provider: "openrouter", model: "qwen/qwen3.8-max-0902", lens: "the voice of the customer: what the audience's behaviour says they want, where the journey loses them, how to nurture them" },
];
/** The bench when the brand keeps its data on Anthropic only: four Claude models, same lenses. */
const BENCH_ANTHROPIC: Seat[] = [
  { ...BENCH_ALL[0] },
  { ...BENCH_ALL[1], provider: "anthropic", model: "claude-sonnet-5-5" },
  { ...BENCH_ALL[3], provider: "anthropic", model: "claude-fable-5-2" },
  { ...BENCH_ALL[4], provider: "anthropic", model: "claude-haiku-5-5" },
];
const CHAIR = { provider: "anthropic" as Provider, model: "claude-fable-5-2" };

export type CouncilMode = "all_labs" | "anthropic_only";
export async function councilSettings(tenantId: string): Promise<{ mode: CouncilMode }> {
  const r = await tx([tenantId], (q) => q.one<{ settings: { council?: { mode?: string } } | null }>(`select settings from tenants where id = $1`, [tenantId])).catch(() => null);
  return { mode: r?.settings?.council?.mode === "anthropic_only" ? "anthropic_only" : "all_labs" };
}
export async function saveCouncilSettings(tenantId: string, mode: CouncilMode) {
  await tx([tenantId], (q) => q.q(`update tenants set settings = jsonb_set(coalesce(settings,'{}'::jsonb), '{council}', $2::jsonb, true) where id = $1`, [tenantId, JSON.stringify({ mode })]));
}

/** The seats that can actually be filled with the keys this brand has. */
export async function bench(tenantId: string): Promise<{ seats: Seat[]; mode: CouncilMode; keys: { openrouter: boolean; anthropic: boolean; off: boolean } }> {
  const [{ mode }, keys] = await Promise.all([councilSettings(tenantId), llmStatus(tenantId)]);
  if (keys.off || (!keys.openrouter && !keys.anthropic)) return { seats: [], mode, keys };
  if (mode === "anthropic_only") return { seats: keys.anthropic ? BENCH_ANTHROPIC : [], mode, keys };
  if (keys.openrouter && keys.anthropic) return { seats: BENCH_ALL, mode, keys };
  if (keys.anthropic) return { seats: BENCH_ANTHROPIC, mode, keys };
  // OpenRouter only: the Claude seat runs through OpenRouter too.
  return { seats: BENCH_ALL.map((s) => (s.provider === "anthropic" ? { ...s, provider: "openrouter" as Provider, model: "anthropic/claude-opus-5.5" } : s)), mode, keys };
}

const RULES =
  "You never do arithmetic and never write a figure yourself. Every number you use must be one of the supplied facts, written as its token {{fact_id}} exactly as given — the app prints the value. " +
  "Do not write any other digits: no percentages, amounts, counts or multiples of your own (dates and names are fine). " +
  "Use only what the facts show; where something is not in the facts, say it is not available. A fact marked estimated or assumed must be called that. " +
  "Be specific to this brand, category, geography and period — no generic advice, no filler, no exclamation marks. Plain Indian English, British spellings, short sentences. " +
  "The app only recommends: every action is for a person to carry out.";

const factTable = (facts: Fact[]) => facts.map((f) => `{{${f.id}}} | ${f.group ? f.group + " · " : ""}${f.label} | ${f.display}${f.basis && f.basis !== "observed" ? ` (${f.basis})` : ""}`).join("\n");

type RawFinding = { title: string; body: string; evidence: string[]; kind: CouncilFinding["kind"]; confidence: CouncilFinding["confidence"]; action: string; horizon: CouncilFinding["horizon"] };
const KINDS = ["win", "risk", "opportunity", "learning"] as const;
const CONF = ["high", "medium", "low"] as const;
const HORIZ = ["now", "next", "later"] as const;
const pick = <T extends string>(v: unknown, set: readonly T[], d: T): T => (set.includes(v as T) ? (v as T) : d);

/** Keep a finding only when its text passes the number guard and it cites at least one real fact. Tokens are filled here. */
function cleanFinding(raw: unknown, cells: GuardCells, ids: Set<string>, allow: string[]): { finding: RawFinding | null; why?: string } {
  const o = obj(raw);
  const title = guardText(asStr(o.title, 160), cells, { allow });
  const body = guardText(asStr(o.body ?? o.claim, 900), cells, { allow });
  const action = guardText(asStr(o.action, 400), cells, { allow });
  if (!title.text || body.text.length < 20) return { finding: null, why: "empty" };
  if (!title.ok || !body.ok || !action.ok) return { finding: null, why: `figure not in the facts: ${[...title.problems, ...body.problems, ...action.problems].map((p) => p.figure).slice(0, 3).join(", ")}` };
  const evidence = [...new Set([...asArr(o.evidence).map((e) => asStr(e, 120).replace(/[{}]/g, "").trim()), ...title.used, ...body.used, ...action.used])].filter((id) => ids.has(id));
  if (!evidence.length) return { finding: null, why: "cites no fact" };
  return { finding: { title: title.text, body: body.text, evidence, kind: pick(o.kind, KINDS, "learning"), confidence: pick(o.confidence, CONF, "medium"), action: action.text, horizon: pick(o.horizon, HORIZ, "next") } };
}

export type CouncilInput = {
  tenantId: string; campaign: Campaign; section: CouncilSection; period: Period; question?: string;
  /** Everything the analysts may cite. Keep it under ~250 facts; group them (`group`) so the table reads well. */
  facts: Fact[];
  /** What the numbers alone say, written by code — used as the whole result when no model can be reached, and given to the chair as a floor. */
  rules: { headline: string; findings: Omit<CouncilFinding, "agree" | "of">[] };
  /** Names that contain digits (campaign names, URLs) and must not be read as figures. */
  allow?: string[];
  userId?: string | null;
  log?: (line: string) => void;
};

export async function runCouncil(input: CouncilInput): Promise<CouncilRun> {
  const t0 = Date.now();
  const log = input.log ?? (() => {});
  const facts = input.facts.filter((f) => f && f.id && f.display != null).slice(0, 300);
  const cells: GuardCells = new Map(facts.map((f) => [f.id, { display: f.display }]));
  const ids = new Set(facts.map((f) => f.id));
  const allow = [...(input.allow ?? []), input.campaign.brand, ...input.campaign.brand_terms].filter(Boolean);
  const { seats, mode } = await bench(input.tenantId);
  const anthropicOnly = mode === "anthropic_only";
  const brief = JSON.stringify(briefBlock(input.campaign));
  const ask = input.question?.trim() ? `\nThe team's question: ${input.question.trim().slice(0, 600)}` : "";
  const panel: CouncilRun["panel"] = [];
  const bySeat: { seat: string; findings: RawFinding[] }[] = [];
  let cost = 0;

  if (seats.length && facts.length) {
    log(`Briefing ${seats.length} analysts on ${facts.length} facts`);
    const results = await Promise.all(seats.map(async (s) => {
      const t = Date.now();
      try {
        const r: LLMResult = await runLLM({
          tenantId: input.tenantId, campaignId: input.campaign.id, task: "council_analyst", json: true, anthropicOnly,
          override: { provider: s.provider, model: s.model },
          system: `You are ${s.lens}. You are one of several independent analysts reading the same measured facts about a brand's marketing for one period. ${RULES}`,
          prompt:
            `BRIEF\n${brief}\n\nPERIOD ${input.period.from} to ${input.period.to} · SECTION ${input.section}${ask}\n\n` +
            `FACTS (token | what it is | printed value)\n${factTable(facts)}\n\n` +
            `Write the 4 to 7 findings that matter most from your point of view. Return JSON:\n` +
            `{"findings":[{"title":"under 12 words, no figures","body":"2-4 sentences; cite figures only as {{tokens}}","evidence":["fact_id",…],"kind":"win|risk|opportunity|learning","confidence":"high|medium|low","action":"one concrete next step for the team","horizon":"now|next|later"}]}`,
        });
        cost += r.costUsd ?? 0;
        const kept: RawFinding[] = []; const dropped: string[] = [];
        for (const f of asArr(obj(r.json).findings).slice(0, 9)) {
          const c = cleanFinding(f, cells, ids, allow);
          if (c.finding) kept.push(c.finding); else if (c.why) dropped.push(c.why);
        }
        log(`${s.seat} (${r.model}): ${kept.length} findings kept${dropped.length ? `, ${dropped.length} rejected (${dropped[0]})` : ""}`);
        return { seat: s, ok: kept.length > 0, ms: Date.now() - t, cost: r.costUsd, model: r.model, provider: r.provider, findings: kept, error: kept.length ? undefined : dropped[0] ?? "no usable findings" };
      } catch (e) {
        const msg = e instanceof LLMUnavailable ? e.message : e instanceof Error ? e.message : String(e);
        log(`${s.seat}: not available — ${msg.slice(0, 160)}`);
        return { seat: s, ok: false, ms: Date.now() - t, cost: null, model: s.model, provider: s.provider, findings: [] as RawFinding[], error: msg.slice(0, 300) };
      }
    }));
    // Two seats that ended up on the same model (a fallback) count as one voice.
    const seen = new Set<string>();
    for (const r of results) {
      const dup = r.ok && seen.has(r.model);
      if (r.ok && !dup) { seen.add(r.model); bySeat.push({ seat: r.seat.seat, findings: r.findings }); }
      panel.push({ seat: r.seat.seat, provider: r.provider, model: r.model, ok: r.ok && !dup, ms: r.ms, cost_usd: r.cost ?? null, findings: dup ? 0 : r.findings.length, error: dup ? "Same model as another seat after a fallback — counted once" : r.error });
    }
  }

  const answered = bySeat.length;
  // A module may write its rule findings with {{fact_id}} tokens instead of the printed figures: fill them the same way.
  const fill = (t: string) => (t || "").replace(/\{\{\s*([^{}\s]+)\s*\}\}/g, (_, id: string) => cells.get(id)?.display ?? "not available");
  input.rules.headline = fill(input.rules.headline);
  const rulesFindings: CouncilFinding[] = input.rules.findings.map((f) => ({ ...f, title: fill(f.title), body: fill(f.body), action: fill(f.action), agree: 0, of: answered }));
  let synthesis: CouncilRun["synthesis"] = null;
  let verification: CouncilRun["verification"] = null;

  if (answered >= 1) {
    // ── Chair: merge, count agreement, keep dissent ──
    const flat = bySeat.flatMap((s, si) => s.findings.map((f, fi) => ({ ref: `A${si + 1}.${fi + 1}`, seat: s.seat, ...f })));
    const byRef = new Map(flat.map((f) => [f.ref, f]));
    log(`Chair is merging ${flat.length} findings from ${answered} analyst${answered === 1 ? "" : "s"}`);
    let merged: CouncilFinding[] = [];
    let headline = "", summary = "", decisions: string[] = [], watchouts: string[] = [];
    try {
      const r = await runLLM({
        tenantId: input.tenantId, campaignId: input.campaign.id, task: "council_chair", json: true, anthropicOnly, override: CHAIR,
        system: `You chair a panel of independent analysts who read the same measured facts about a brand's marketing. Merge their findings into one clear read for the brand team. Group findings that make the same point; never invent a point no analyst made; keep a point made by only one analyst if it is well evidenced, as a minority view. Where analysts disagree, say so in "dissent". ${RULES}`,
        prompt:
          `BRIEF\n${brief}\n\nPERIOD ${input.period.from} to ${input.period.to} · SECTION ${input.section}${ask}\n\n` +
          `FACTS (token | what it is | printed value)\n${factTable(facts)}\n\n` +
          `ANALYST FINDINGS (ref | analyst | kind | confidence | title | body | action)\n` +
          flat.map((f) => `${f.ref} | ${f.seat} | ${f.kind} | ${f.confidence} | ${f.title} | ${f.body.replace(/\n/g, " ")} | ${f.action.replace(/\n/g, " ")}`).join("\n") +
          `\n\nThe figures in the analyst findings are already printed; in YOUR text cite figures only as {{tokens}} from the FACTS table.\nReturn JSON:\n` +
          `{"headline":"one sentence, no figures","summary_md":"120-200 words of markdown for a brand head; figures as {{tokens}}",` +
          `"findings":[{"title":"…","body":"2-4 sentences, figures as {{tokens}}","refs":["A1.2","A3.1"],"evidence":["fact_id"],"kind":"win|risk|opportunity|learning","confidence":"high|medium|low","dissent":"who disagreed and why, or empty","action":"…","horizon":"now|next|later"}],` +
          `"decisions":["up to 5 decisions the team should take, most important first"],"watchouts":["up to 4 things the data cannot tell us or that need checking"]}\n6 to 10 findings, most important first.`,
      });
      cost += r.costUsd ?? 0;
      const j = obj(r.json);
      for (const raw of asArr(j.findings).slice(0, 12)) {
        const c = cleanFinding(raw, cells, ids, allow);
        if (!c.finding) continue;
        const refs = asArr(obj(raw).refs).map((x) => asStr(x, 12)).filter((x) => byRef.has(x));
        const voices = new Set(refs.map((x) => byRef.get(x)!.seat));
        if (!voices.size) continue; // a point no analyst made
        const dissent = guardText(asStr(obj(raw).dissent, 300), cells, { allow });
        merged.push({ ...c.finding, agree: voices.size, of: answered, dissent: dissent.ok && dissent.text ? dissent.text : undefined });
      }
      const h = guardText(asStr(j.headline, 220), cells, { allow }), sm = guardText(asStr(j.summary_md, 2400), cells, { allow });
      headline = h.ok ? h.text : ""; summary = sm.ok ? sm.text : "";
      const list = (v: unknown, n: number) => asArr(v).map((x) => guardText(asStr(x, 320), cells, { allow })).filter((g) => g.ok && g.text).map((g) => g.text).slice(0, n);
      decisions = list(j.decisions, 5); watchouts = list(j.watchouts, 4);
      panel.push({ seat: "Chair", provider: r.provider, model: r.model, ok: merged.length > 0, ms: r.ms, cost_usd: r.costUsd, findings: merged.length });
      log(`Chair (${r.model}): ${merged.length} merged findings`);
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      log(`Chair not available — ${msg.slice(0, 160)}; using the analysts' findings as they are`);
      panel.push({ seat: "Chair", provider: CHAIR.provider, model: CHAIR.model, ok: false, ms: 0, cost_usd: null, findings: 0, error: msg.slice(0, 300) });
    }
    if (!merged.length) merged = flat.slice(0, 10).map((f) => ({ title: f.title, body: f.body, evidence: f.evidence, kind: f.kind, confidence: f.confidence, action: f.action, horizon: f.horizon, agree: 1, of: answered }));

    // ── Verifier: another lab checks each finding against the facts ──
    try {
      const r = await runLLM({
        tenantId: input.tenantId, campaignId: input.campaign.id, task: "verifier", json: true, anthropicOnly,
        system: "You check findings against a table of facts. A finding fails only when a fact it relies on contradicts it, when it claims a direction (up, down, better, worse) the facts do not show, or when it states something the facts cannot support. Do not judge style. Reply with JSON only.",
        prompt: `FACTS (id | what it is | printed value)\n${facts.map((f) => `${f.id} | ${f.label} | ${f.display}`).join("\n")}\n\nFINDINGS\n${merged.map((f, i) => `${i + 1}. ${f.title} — ${f.body} [evidence: ${f.evidence.join(", ")}]`).join("\n")}\n\nReturn {"rejected":[{"n":<finding number>,"reason":"which fact contradicts it, in one sentence"}]} — an empty list when all hold.`,
      });
      cost += r.costUsd ?? 0;
      const rejected = asArr(obj(r.json).rejected).map((x) => ({ n: Number(obj(x).n), reason: asStr(obj(x).reason, 300) })).filter((x) => Number.isInteger(x.n) && x.n >= 1 && x.n <= merged.length && x.reason);
      const drop = new Set(rejected.map((x) => x.n - 1));
      verification = { checked: merged.length, rejected: rejected.map((x) => ({ finding: merged[x.n - 1].title, reason: x.reason })), by: { provider: r.provider, model: r.model } };
      // Never let the verifier empty the page: if it rejects more than half, keep them but lower confidence.
      if (drop.size && drop.size <= merged.length / 2) merged = merged.filter((_, i) => !drop.has(i));
      else if (drop.size) merged = merged.map((f, i) => (drop.has(i) ? { ...f, confidence: "low" as const, dissent: [f.dissent, `Verifier: ${rejected.find((x) => x.n - 1 === i)?.reason}`].filter(Boolean).join(" ") } : f));
      log(`Verifier (${r.model}): ${rejected.length} of ${verification.checked} findings questioned`);
    } catch (e) {
      log(`Verifier not available — ${(e instanceof Error ? e.message : String(e)).slice(0, 160)}`);
      verification = { checked: 0, rejected: [], by: null };
    }
    synthesis = {
      headline: headline || input.rules.headline,
      summary_md: summary || merged.slice(0, 4).map((f) => `- **${f.title}.** ${f.body}`).join("\n"),
      findings: merged, decisions: decisions.length ? decisions : merged.filter((f) => f.horizon === "now" && f.action).slice(0, 5).map((f) => f.action), watchouts,
    };
  } else {
    log(seats.length ? "No analyst could be reached — writing the read from the computed numbers alone" : "No model key is configured — writing the read from the computed numbers alone");
    synthesis = {
      headline: input.rules.headline,
      summary_md: rulesFindings.slice(0, 5).map((f) => `- **${f.title}.** ${f.body}`).join("\n"),
      findings: rulesFindings, decisions: rulesFindings.filter((f) => f.action).slice(0, 5).map((f) => f.action),
      watchouts: ["This read was written by rules from the computed numbers; no model reviewed it. Add a model key in Settings → Keys for the full council."],
    };
  }

  const run: Omit<CouncilRun, "id" | "created_at"> = {
    section: input.section, from: input.period.from, to: input.period.to, question: input.question?.trim() ?? "", mode: answered >= 1 ? "council" : "rules",
    facts, panel, synthesis, verification, cost_usd: answered >= 1 ? Math.round(cost * 10000) / 10000 : null, ms: Date.now() - t0,
  };
  const row = await tx([input.tenantId], (q) => q.one<{ id: string; created_at: string }>(
    `insert into insight_runs (tenant_id, campaign_id, section, from_date, to_date, question, mode, facts, panel, synthesis, verification, cost_usd, ms, created_by)
     values ($1,$2,$3,$4,$5,$6,$7,$8::jsonb,$9::jsonb,$10::jsonb,$11::jsonb,$12,$13,$14) returning id, created_at`,
    [input.tenantId, input.campaign.id, run.section, run.from, run.to, run.question, run.mode, JSON.stringify(facts), JSON.stringify(panel), JSON.stringify(synthesis), JSON.stringify(verification), run.cost_usd, run.ms, input.userId ?? null]));
  // DigitalWorkFactory step 0.8: the facts this read was built on, copied to the factory's one evidence register. Never throws.
  const evScope = { app: "brand-measurement", appTenantId: input.tenantId, scope: input.campaign.id }, evStage = `measure.${run.section}`;
  await clearEvidence(evScope, evStage);
  await putEvidence(evScope, facts.map((f) => ({
    key: f.id, stage: evStage, label: f.label, group: f.group, value: f.value ?? null, unit: f.unit, display: f.display, basis: f.basis, source: f.source, kind: "fact",
    periodFrom: run.from, periodTo: run.to, asOf: run.to,
  })));
  return { ...run, id: row?.id ?? "", created_at: row?.created_at ?? new Date().toISOString() };
}

const RUN_COLS = `id, section, to_char(from_date,'YYYY-MM-DD') "from", to_char(to_date,'YYYY-MM-DD') "to", question, mode, facts, panel, synthesis, verification, cost_usd::float8 cost_usd, ms, created_at`;
/** The newest council read of a section for exactly this period (and question), or null. */
export const latestRun = (tenantId: string, campaignId: string, section: string, period: Period, question = "") =>
  tx([tenantId], (q) => q.one<CouncilRun>(`select ${RUN_COLS} from insight_runs where campaign_id = $1 and section = $2 and from_date = $3 and to_date = $4 and question = $5 order by created_at desc limit 1`, [campaignId, section, period.from, period.to, question]));
export const listRuns = (tenantId: string, campaignId: string, limit = 40) =>
  tx([tenantId], (q) => q.q<Pick<CouncilRun, "id" | "section" | "from" | "to" | "question" | "mode" | "cost_usd" | "created_at"> & { headline: string | null; analysts: number }>(
    `select id, section, to_char(from_date,'YYYY-MM-DD') "from", to_char(to_date,'YYYY-MM-DD') "to", question, mode, cost_usd::float8 cost_usd, created_at, synthesis->>'headline' headline,
            (select count(*)::int from jsonb_array_elements(panel) p where (p->>'ok')::boolean and p->>'seat' <> 'Chair') analysts
       from insight_runs where campaign_id = $1 order by created_at desc limit $2`, [campaignId, limit]));
export const getRun = (tenantId: string, id: string) => tx([tenantId], (q) => q.one<CouncilRun>(`select ${RUN_COLS} from insight_runs where id = $1`, [id]));
