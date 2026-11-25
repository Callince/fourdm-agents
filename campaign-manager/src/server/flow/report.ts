import "server-only";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { tx } from "../db";
import type { Campaign } from "../campaigns";
import { LLMUnavailable, runLLM } from "../llm";
import { runPy } from "../py";
import { clip } from "../agents/shared";
import type { Finding, SegmentFlow } from "./index";

/**
 * The downloadable audience-flow report (.xlsx or .pdf): the desired flow and the website audit, once as a
 * picture (architecture map, a flow per segment) and once as line items.
 *
 * A model writes only the words that turn findings into a plan — the summary, a plain-language reading per
 * segment and the ordered action plan. It must cite findings by their reference (F1, F2…); an action that cites
 * none that exist is dropped, and every blocker or high finding it left out is added back by rule, so the plan
 * can neither invent work nor lose a serious finding. The narrative is cached until the design or audit changes.
 */

type Action = { finding_ids: string[]; action: string; owner: string; effort: string; when: string; outcome: string };
export type Narrative = { mode: "llm" | "rules"; model: string | null; headline: string; executive_summary: string; segments: { id: string; plain: string; readiness: string }[]; action_plan: Action[]; what_good_looks_like: string[] };

const RANK = { blocker: 0, high: 1, medium: 2, low: 3 } as const;
const owner = (f: Finding) => /pixel|tag|analytics|ga4|utm|source|conversion|thank-you/i.test(f.issue) ? "Analytics / tagging" : /load|viewport|phones|sideways|script|tap|sticky/i.test(f.issue) ? "Developer" : /proof|headline|offer|copy|content|faq/i.test(`${f.issue} ${f.fix}`) ? "Content" : /form|page|call to action|privacy|consent|whatsapp|call/i.test(f.issue) ? "Developer + designer" : "Web team";
const ruleAction = (f: Finding & { ref: string }): Action => ({
  finding_ids: [f.ref], action: f.fix, owner: owner(f), effort: /build this page|rebuild|install/i.test(f.fix) ? "1–3 days" : "under a day",
  when: f.severity === "blocker" || f.severity === "high" ? "before launch" : f.severity === "medium" ? "first week" : "later", outcome: `Closes the finding: ${f.issue.charAt(0).toLowerCase()}${f.issue.slice(1)}`,
});

async function sources(tenantId: string, campaignId: string) {
  const rows = await tx([tenantId], (q) => q.q<{ kind: string; output: Record<string, unknown> | null; finished_at: string | null }>(`select kind, output, finished_at::text from flow_docs where campaign_id = $1 and kind in ('design','audit') and output is not null`, [campaignId]));
  const design = rows.find((r) => r.kind === "design"), audit = rows.find((r) => r.kind === "audit");
  return { design: design?.output ?? null, audit: audit?.output ?? null, stamp: `r3|${design?.finished_at ?? ""}|${audit?.finished_at ?? ""}` };
}

export async function narrative(tenantId: string, c: Campaign, design: Record<string, unknown>, audit: Record<string, unknown> | null, stamp: string): Promise<Narrative> {
  const cached = await tx([tenantId], (q) => q.one<{ narrative: Narrative; stamp: string }>(`select narrative, stamp from flow_reports where campaign_id = $1`, [c.id]));
  if (cached?.stamp === stamp) return cached.narrative;
  const segs = (design.segments ?? []) as SegmentFlow[];
  const findings = [...(((audit?.findings ?? []) as Finding[]))].sort((a, b) => RANK[a.severity] - RANK[b.severity]).map((f, i) => ({ ...f, ref: `F${i + 1}` }));
  const ready = (audit?.readiness ?? null) as { score: number; verdict: string; blockers: number; high: number; medium: number; low: number } | null;
  const rules: Narrative = {
    mode: "rules", model: null,
    headline: !audit ? `${segs.length} audience journeys are designed; the website has not been audited against them yet.` : ready!.blockers ? `The website is not ready: ${ready!.blockers} blocker${ready!.blockers === 1 ? "" : "s"} must be fixed before the campaign starts.` : ready!.high ? `The website can take traffic, but ${ready!.high} high-priority fix${ready!.high === 1 ? "" : "es"} will cost leads until done.` : ready!.medium ? `The website can take the campaign's traffic; ${ready!.medium} medium-priority fix${ready!.medium === 1 ? "" : "es"} would make it convert better.` : "The website meets the designed journeys.",
    executive_summary: !audit ? `This report sets out the journey each of the ${segs.length} audience segments in the media plan needs on the website, from the page it lands on to the conversion. Run the website audit to check the live site against it.`
      : `The media plan has ${segs.length} audience segments. Each was given a journey on the website, and the live site was walked in a phone browser against those journeys. It scores ${ready!.score} out of 100: ${ready!.blockers} blocker(s), ${ready!.high} high, ${ready!.medium} medium and ${ready!.low} low-priority findings. ${findings[0] ? `The most serious is: ${findings[0].issue.toLowerCase()} (${findings[0].page}).` : ""} The action plan lists every fix in the order to do it.`,
    segments: segs.map((s) => {
      const fs = findings.filter((f) => f.segments.includes(s.name));
      const worst = fs[0]?.severity;
      return { id: s.id, readiness: !audit ? "not audited" : worst === "blocker" ? "not ready" : worst === "high" ? "partly ready" : "ready", plain: `${s.mindset} They should land on ${s.new_page_needed ? `a new page (${s.entry_page})` : s.entry_url} and reach “${s.conversion_action}” in ${s.steps.length} steps.${fs.length ? ` Today ${fs.length} finding${fs.length === 1 ? "" : "s"} stand in the way.` : audit ? " Nothing found against this journey." : ""}` };
    }),
    action_plan: findings.map(ruleAction), what_good_looks_like: [],
  };
  let out = rules;
  if (process.env.PCM_LLM !== "off") {
    try {
      const r = await runLLM({ tenantId, campaignId: c.id, task: "flow_report", json: true,
        system: "You write the client-facing summary of a website-readiness report for a paid-media campaign. The reader is a marketing head and their web team: write so both understand it and can act on it the same day. Plain words, short sentences, no jargon left unexplained, no filler. Use ONLY the supplied facts and quote numbers exactly. " +
          "Findings carry references (F1, F2…). The action plan must be ordered the way the work should be done (what blocks the launch first, then what loses the most leads), may merge findings that one piece of work closes, and every action must list the finding references it closes — never an action with no reference, never a reference that is not in the list. Every blocker and high finding must be covered. British/Indian English. " +
          'Return JSON: {"headline":string (one sentence a director would repeat),"executive_summary":string (120-170 words: what was checked, the verdict, the two or three things that matter most, what happens if they are not fixed),' +
          '"segments":[{"id":string,"plain":string (2-3 sentences: who this is, what they need on the site, and what stands in their way today),"readiness":"ready"|"partly ready"|"not ready"|"not audited"}],' +
          '"action_plan":[{"finding_ids":string[],"action":string (exactly what to build or change, one or two sentences),"owner":"Developer"|"Designer"|"Content"|"Analytics / tagging"|"Media team"|"Developer + designer","effort":"under a day"|"1–3 days"|"a week or more","when":"before launch"|"first week"|"later","outcome":string (what improves, in the visitor\'s terms)}],' +
          '"what_good_looks_like":string[] (3-5 short statements describing the site once the plan is done)}',
        prompt: clip({ brand: c.brand, objective: c.objective, period: `${c.start_date} to ${c.end_date}`, website: c.brand_url, readiness: ready ?? "the website audit has not been run",
          segments: segs.map((s) => ({ id: s.id, name: s.name, stage: s.stage, audience: s.audience, mindset: s.mindset, entry: s.new_page_needed ? `NEW PAGE NEEDED: ${s.entry_page}` : s.entry_url, steps: s.steps.map((x) => x.action), conversion: s.conversion_action })),
          findings: findings.map((f) => ({ ref: f.ref, severity: f.severity, kind: f.kind, page: f.page, issue: f.issue, evidence: f.evidence, fix: f.fix, segments: f.segments, measured: f.source === "code" })),
          journeys_walked: ((audit?.journeys ?? []) as { entry: string; reached_form: boolean; steps_to_form: number | null }[]).map((j) => ({ entry: j.entry, reached_form: j.reached_form, steps_to_form: j.steps_to_form })) }, 60000, 60) });
      const j = (r.json ?? {}) as Record<string, unknown>;
      const s = (v: unknown, n = 600) => (typeof v === "string" ? v.trim().slice(0, n) : "");
      const refs = new Set(findings.map((f) => f.ref));
      const plan: Action[] = (Array.isArray(j.action_plan) ? j.action_plan : []).map((x) => (x && typeof x === "object" ? (x as Record<string, unknown>) : {})).map((x) => ({
        finding_ids: (Array.isArray(x.finding_ids) ? x.finding_ids : []).filter((q): q is string => typeof q === "string" && refs.has(q)), action: s(x.action, 500), owner: s(x.owner, 40) || "Web team", effort: s(x.effort, 30) || "under a day", when: s(x.when, 30) || "first week", outcome: s(x.outcome, 300),
      })).filter((x) => x.action && (x.finding_ids.length || !findings.length));
      // No serious finding may fall out of the plan: add back whatever the model did not cover.
      const covered = new Set(plan.flatMap((x) => x.finding_ids));
      const missed = findings.filter((f) => !covered.has(f.ref) && (f.severity === "blocker" || f.severity === "high")).map(ruleAction);
      const WHEN: Record<string, number> = { "before launch": 0, "first week": 1, later: 2 };
      const full = [...plan, ...missed].map((x, i) => ({ x, i })).sort((a, b) => (WHEN[a.x.when] ?? 1) - (WHEN[b.x.when] ?? 1) || a.i - b.i).map((q) => q.x);
      if (s(j.executive_summary, 2000) && (full.length || !findings.length)) {
        const by = new Map((Array.isArray(j.segments) ? j.segments : []).map((x) => (x && typeof x === "object" ? (x as Record<string, unknown>) : {})).map((x) => [s(x.id, 10), x]));
        out = { mode: "llm", model: r.model, headline: s(j.headline, 300) || rules.headline, executive_summary: s(j.executive_summary, 1600),
          segments: rules.segments.map((q) => ({ id: q.id, plain: s(by.get(q.id)?.plain, 600) || q.plain, readiness: q.readiness })), // readiness stays the measured one
          action_plan: full, what_good_looks_like: (Array.isArray(j.what_good_looks_like) ? j.what_good_looks_like : []).filter((x): x is string => typeof x === "string").slice(0, 6).map((x) => x.slice(0, 240)) };
      }
    } catch (e) {
      if (!(e instanceof LLMUnavailable)) console.error("[flow report] narrative:", (e as Error).message);
    }
  }
  await tx([tenantId], (q) => q.q(`insert into flow_reports (campaign_id, tenant_id, stamp, narrative, updated_at) values ($1,$2,$3,$4::jsonb,now()) on conflict (campaign_id) do update set stamp = $3, narrative = $4::jsonb, updated_at = now()`, [c.id, tenantId, stamp, JSON.stringify(out)]));
  return out;
}

export async function exportFlow(tenantId: string, c: Campaign, format: "xlsx" | "pdf"): Promise<{ bytes: Buffer; filename: string; narrative: Narrative } | null> {
  const src = await sources(tenantId, c.id);
  if (!src.design) return null;
  const n = await narrative(tenantId, c, src.design, src.audit, src.stamp);
  const out = path.join(os.tmpdir(), `pcm-flow-${c.id}-${Date.now()}.${format}`);
  try {
    await runPy("flow_report", { format, out, campaign: { brand: c.brand, name: c.name, brand_url: c.brand_url, landing_url: c.landing_url, start_date: c.start_date, end_date: c.end_date }, design: src.design, audit: src.audit, narrative: n,
      generated_at: new Date().toISOString().slice(0, 16).replace("T", " ") + " UTC" }, { timeoutMs: 90_000 });
    const safe = `${c.brand} - audience flow and website audit`.replace(/[^\w\- .]+/g, "").trim().replace(/\s+/g, " ");
    return { bytes: fs.readFileSync(out), filename: `${safe}.${format}`, narrative: n };
  } finally {
    fs.rmSync(out, { force: true });
  }
}
