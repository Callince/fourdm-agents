import { WORKSTREAMS, type Workstream } from "@/lib/seo";
import { asArr, asNum, asStr, obj, strList } from "../agents/shared";
import { AGENT_META, AGENT_ORDER, type Action, type AgentKey, type Evidence, type Prior } from "../agents/types";

/** An upstream action, validated field by field, with the agent it came from and the evidence rows it cites. */
export type GAction = Action & { agent: AgentKey; evidence: Evidence[]; missing_evidence: string[] };

const OWNERS = ["developer", "writer", "seo", "pr", "designer"] as const;
const STAGES = ["awareness", "consideration", "decision", "local action", "retention"] as const;
const AGENT_WS: Partial<Record<AgentKey, Workstream>> = {
  technical: "technical", international: "technical", onpage: "content", media: "content", architecture: "architecture", backlinks: "authority", eeat: "authority",
  ai: "ai", local: "local", sales: "conversion", tracking: "tracking", forecast: "tracking", objective: "tracking",
};
const WS_OWNER: Record<Workstream, Action["owner"]> = { technical: "developer", content: "writer", architecture: "seo", authority: "pr", ai: "seo", local: "seo", conversion: "seo", tracking: "seo" };

export function cleanAction(agent: AgentKey, raw: unknown, n: number, evidence: Map<string, Evidence>): GAction | null {
  const a = obj(raw);
  const title = asStr(a.title, 300);
  if (!title) return null;
  const workstream = (WORKSTREAMS as readonly string[]).includes(String(a.workstream)) ? (a.workstream as Workstream) : AGENT_WS[agent] ?? "content";
  const owner = (OWNERS as readonly string[]).includes(String(a.owner)) ? (a.owner as Action["owner"]) : WS_OWNER[workstream];
  const eff = asNum(a.effort_hours);
  const im = obj(a.impact);
  const impact = a.impact && typeof a.impact === "object" && asStr(im.metric)
    ? { metric: asStr(im.metric, 80), value: asNum(im.value), low: asNum(im.low), high: asNum(im.high), basis: (["observed", "estimated", "assumed"].includes(String(im.basis)) ? im.basis : "estimated") as "observed" | "estimated" | "assumed" }
    : null;
  const pr = asNum(a.priority);
  const ids = strList(a.evidence_ids, 20, 40);
  return {
    agent, id: asStr(a.id, 40) || `${agent.slice(0, 3).toUpperCase()}-${String(n).padStart(3, "0")}`, title, detail: asStr(a.detail, 2000), how_to: asStr(a.how_to, 6000), workstream, owner,
    page: asStr(a.page, 400) || undefined, cluster: asStr(a.cluster, 120) || undefined, keywords: strList(a.keywords, 40, 120),
    effort_hours: eff != null && eff > 0 ? eff : null, impact, priority: (pr != null && pr >= 1 && pr <= 4 ? Math.round(pr) : 3) as 1 | 2 | 3 | 4,
    journey_stage: (STAGES as readonly string[]).includes(String(a.journey_stage)) ? (a.journey_stage as Action["journey_stage"]) : undefined,
    evidence_ids: ids, evidence: ids.map((i) => evidence.get(i)).filter((e): e is Evidence => !!e), missing_evidence: ids.filter((i) => !evidence.has(i)),
  };
}

/** Every action recommended by the finished upstream agents (absent / failed / out-of-scope agents contribute nothing). */
export function gatherActions(prior: Prior, skip: AgentKey[] = ["architect", "tracking", "auditor"]): GAction[] {
  const out: GAction[] = [];
  for (const agent of AGENT_ORDER) {
    if (skip.includes(agent)) continue;
    const o = prior[agent]?.output;
    if (!o) continue;
    const ev = new Map<string, Evidence>();
    for (const e of asArr(o.evidence)) {
      const x = obj(e);
      const id = asStr(x.id, 40);
      if (id) ev.set(id, { id, kind: (asStr(x.kind, 20) || "computed") as Evidence["kind"], ref: asStr(x.ref, 500), note: asStr(x.note, 500) });
    }
    const seen = new Set<string>();
    asArr(o.actions).forEach((raw, i) => {
      const a = cleanAction(agent, raw, i + 1, ev);
      if (!a || seen.has(a.id)) return;
      seen.add(a.id);
      out.push(a);
    });
  }
  return out;
}

export const agentLabel = (a: string) => AGENT_META[a as AgentKey]?.label ?? a;
