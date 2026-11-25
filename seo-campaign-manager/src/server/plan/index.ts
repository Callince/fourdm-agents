import "server-only";
import { campaignMonths } from "@/lib/seo";
import { tx } from "../db";
import type { Campaign } from "../campaigns";
import { asArr, asNum, asStr, obj, strList } from "../agents/shared";
import type { AgentKey } from "../agents/types";
import { normPage, rollup, WS_LABEL, type PlanItem } from "./sequence";

export type WorkItem = {
  id: string; sort: number; workstream: string; agent: string; action_id: string; title: string; detail: string; how_to: string; cluster: string; keywords: string[]; page: string; owner: string;
  effort_hours: number | null; impact: { metric: string; value: number | null; low?: number | null; high?: number | null; basis: string } | null; priority: number; start_month: string | null; end_month: string | null;
  depends_on: string; journey_stage: string; kpi: string; kpi_target: string; fits_capacity: boolean; status: "todo" | "doing" | "done" | "dropped"; done_at: string | null; evidence: { id?: string; kind?: string; ref?: string; note?: string }[];
};
const COLS = `id, sort, workstream, agent, action_id, title, detail, how_to, cluster, keywords, page, owner, effort_hours, impact, priority, start_month, end_month, depends_on, journey_stage, kpi, kpi_target, fits_capacity, status, done_at, evidence`;

export const workItems = (tenantId: string, campaignId: string) =>
  tx([tenantId], (q) => q.q<WorkItem>(`select ${COLS} from work_items where campaign_id = $1 order by sort`, [campaignId]));

export type RunRow = { agent: AgentKey; status: string; output: Record<string, unknown> | null; markdown: string | null; mode: string | null; model: string | null; finished_at: string | null };
export const agentOutputs = (tenantId: string, campaignId: string) =>
  tx([tenantId], (q) => q.q<RunRow>(`select agent, status, output, markdown, mode, model, finished_at from agent_runs where campaign_id = $1`, [campaignId]));

/** Replace the campaign's work plan. A re-run keeps the status a person already set on an item (matched by agent + action id). */
export async function saveWorkItems(tenantId: string, campaignId: string, items: PlanItem[]) {
  await tx([tenantId], async (q) => {
    const old = await q.q<{ agent: string; action_id: string; status: string; done_at: string | null }>(`select agent, action_id, status, done_at from work_items where campaign_id = $1 and status <> 'todo'`, [campaignId]);
    const keep = new Map(old.map((o) => [`${o.agent}|${o.action_id}`, o]));
    await q.q(`delete from work_items where campaign_id = $1`, [campaignId]);
    const rows = items.map((i) => {
      const k = keep.get(`${i.agent}|${i.action_id}`);
      return { ...i, keywords: i.keywords, impact: i.impact, evidence: i.evidence, status: k?.status ?? "todo", done_at: k?.done_at ?? null };
    });
    for (let at = 0; at < rows.length; at += 500)
      await q.q(
        `insert into work_items (tenant_id, campaign_id, sort, workstream, agent, action_id, title, detail, how_to, cluster, keywords, page, owner, effort_hours, impact, priority, start_month, end_month, depends_on, journey_stage, kpi, kpi_target, fits_capacity, status, done_at, evidence)
         select $1, $2, x.sort, x.workstream, x.agent, x.action_id, x.title, x.detail, x.how_to, x.cluster, coalesce(x.keywords,'[]'::jsonb), x.page, x.owner, x.effort_hours, x.impact, x.priority, nullif(x.start_month,''), nullif(x.end_month,''), x.depends_on, x.journey_stage, x.kpi, x.kpi_target, x.fits_capacity, x.status, x.done_at, coalesce(x.evidence,'[]'::jsonb)
         from jsonb_to_recordset($3::jsonb) as x(sort int, workstream text, agent text, action_id text, title text, detail text, how_to text, cluster text, keywords jsonb, page text, owner text, effort_hours float8, impact jsonb, priority int,
           start_month text, end_month text, depends_on text, journey_stage text, kpi text, kpi_target text, fits_capacity boolean, status text, done_at timestamptz, evidence jsonb)`,
        [tenantId, campaignId, JSON.stringify(rows.slice(at, at + 500))]);
  });
}

/** Status only — the app records what a person did; it changes nothing on the website. */
export async function setItemStatus(tenantId: string, campaignId: string, id: string, status: WorkItem["status"]) {
  return tx([tenantId], (q) => q.one<WorkItem>(
    `update work_items set status = $3, done_at = case when $3 = 'done' then coalesce(done_at, now()) else null end where id = $1 and campaign_id = $2 returning ${COLS}`, [id, campaignId, status]));
}

export function capacityOf(c: Pick<Campaign, "platform">) {
  const n = (v: unknown) => (typeof v === "number" && isFinite(v) && v >= 0 ? v : null);
  return { content_per_month: n(c.platform?.content_per_month), dev_hours_per_month: n(c.platform?.dev_hours_per_month) };
}

/** Months the plan runs over: the brief's period, or — when the brief has none — six months from today (said so in the plan). */
export function planMonths(c: Pick<Campaign, "start_date" | "end_date">): { months: string[]; assumed: boolean } {
  const m = campaignMonths(c);
  if (m.length) return { months: m, assumed: false };
  const now = new Date(), out: string[] = [];
  for (let i = 0; i < 6; i++) {
    const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + i, 1));
    out.push(`${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`);
  }
  return { months: out, assumed: true };
}

export async function planView(tenantId: string, c: Campaign) {
  const [items, runs] = await Promise.all([workItems(tenantId, c.id), agentOutputs(tenantId, c.id)]);
  const arch = runs.find((r) => r.agent === "architect");
  const o = obj(arch?.output);
  const { months, assumed } = planMonths(c);
  // Roll-ups always come from the rows as they are now — never from a stored copy.
  const roll = rollup(items.filter((i) => i.status !== "dropped").map((i) => ({ ...i, effort_hours: i.effort_hours ?? 0, start_month: i.start_month ?? "", end_month: i.end_month ?? "", workstream: i.workstream as PlanItem["workstream"] })), months, capacityOf(c));
  const live = items.filter((i) => i.fits_capacity && i.status !== "dropped");
  const hours = (xs: WorkItem[]) => Math.round(xs.reduce((s, i) => s + (i.effort_hours ?? 0), 0) * 100) / 100;
  return {
    campaign: { id: c.id, name: c.name, brand: c.brand, status: c.status, start_date: c.start_date, end_date: c.end_date, platform: c.platform, is_demo: c.is_demo },
    built_at: arch?.status === "done" ? arch.finished_at : null, mode: arch?.mode ?? null, model: arch?.model ?? null, months_assumed: assumed, month_list: months,
    items, ...roll,
    progress: {
      total: live.length, done: live.filter((i) => i.status === "done").length, doing: live.filter((i) => i.status === "doing").length, todo: live.filter((i) => i.status === "todo").length,
      hours_total: hours(live), hours_done: hours(live.filter((i) => i.status === "done")),
    },
    strategy: asStr(o.strategy, 4000), measurement: asArr(o.measurement), risks: strList(o.risks, 20, 600), merged: asArr(o.merged).length,
    audit: obj(runs.find((r) => r.agent === "auditor")?.output).totals ?? null,
    agents_done: runs.filter((r) => r.status === "done").map((r) => r.agent),
  };
}

// ───────────────────────── change document (decision 2: recommend only) ─────────────────────────

export type Change = {
  owner: string; page: string; kind: string; what: string; current: string; new_value: string; why: string; effort_hours: number | null; effort_basis: string; priority: number; month: string; source: string; evidence: string;
};
const OWNER_ORDER = ["developer", "writer", "seo", "pr", "designer"];
export const OWNER_LABEL: Record<string, string> = { developer: "Developer", writer: "Content writer", seo: "SEO specialist", pr: "PR / outreach", designer: "Designer" };

/**
 * Everything a person must change by hand, grouped by owner then page / template. Built only from what the agents
 * stored: the work plan (every action's how-to) plus the exact values — metadata rewrites, alt text, JSON-LD,
 * redirects, internal links and content briefs. The app itself never changes the site.
 */
export async function changeDocument(tenantId: string, c: Campaign): Promise<{ changes: Change[]; by_owner: { owner: string; label: string; changes: number; hours: number | null }[]; sources: string[]; missing: string[] }> {
  const [items, runs] = await Promise.all([workItems(tenantId, c.id), agentOutputs(tenantId, c.id)]);
  const out = (k: AgentKey) => obj(runs.find((r) => r.agent === k && r.status === "done")?.output);
  const have = (k: AgentKey) => runs.some((r) => r.agent === k && r.status === "done");
  const changes: Change[] = [];
  const pagePr = new Map<string, { priority: number; month: string }>();
  for (const i of items) {
    if (i.status === "dropped") continue;
    const p = normPage(i.page);
    if (p && (!pagePr.has(p) || pagePr.get(p)!.priority > i.priority)) pagePr.set(p, { priority: i.priority, month: i.start_month ?? "" });
    changes.push({
      owner: i.owner || "seo", page: i.page || "(site-wide / template)", kind: `${WS_LABEL[i.workstream as keyof typeof WS_LABEL] ?? i.workstream} task`, what: i.title, current: "", new_value: i.how_to || "(the agent gave no step-by-step — see the agent's report)",
      why: [i.detail, i.kpi_target && !/^not quantified/.test(i.kpi_target) ? `Expected: ${i.kpi_target}.` : ""].filter(Boolean).join(" "),
      effort_hours: i.effort_hours, effort_basis: "work plan", priority: i.priority, month: i.fits_capacity ? i.start_month ?? "" : "beyond capacity", source: `${i.agent} ${i.action_id}`,
      evidence: i.evidence.map((e) => [e.id, e.ref].filter(Boolean).join(": ")).filter(Boolean).slice(0, 4).join(" · "),
    });
  }
  const meta = (page: string, fallback: number) => pagePr.get(normPage(page)) ?? { priority: fallback, month: "" };
  const add = (x: Omit<Change, "priority" | "month" | "effort_basis"> & { fallback: number }) => {
    const m = meta(x.page, x.fallback);
    const { fallback: _f, ...rest } = x;
    void _f;
    changes.push({ ...rest, priority: m.priority, month: m.month, effort_basis: "assumed — typical time for this kind of change" });
  };

  const onpage = out("onpage"), technical = out("technical"), architecture = out("architecture");
  for (const r of asArr(obj(onpage.metadata).rewrites).slice(0, 1500)) {
    const x = obj(r), url = asStr(x.url, 400);
    if (!url) continue;
    for (const [label, now, next, eff] of [["Title tag", x.title_now, x.title_new, 0.2], ["Meta description", x.desc_now, x.desc_new, 0.2], ["H1 heading", x.h1_now, x.h1_new, 0.15]] as const) {
      const nv = asStr(next, 600);
      if (!nv || nv === asStr(now, 600)) continue;
      add({ owner: "writer", page: url, kind: label, what: `Replace the ${label.toLowerCase()}`, current: asStr(now, 600) || "(missing)", new_value: nv, why: asStr(x.why, 400) || `On-page audit: the current ${label.toLowerCase()} is missing, duplicated, too long or does not carry the target keyword.`, effort_hours: eff, source: "onpage metadata", evidence: `crawl_pages url=${url}`, fallback: 3 });
    }
  }
  for (const r of asArr(obj(onpage.alt).rewrites).slice(0, 2000)) {
    const x = obj(r), url = asStr(x.url, 400), alt = asStr(x.alt_new, 300);
    if (!url || !alt) continue;
    add({ owner: "writer", page: url, kind: "Image alt text", what: `Add alt text to ${asStr(x.src, 300) || "the image"}`, current: asStr(x.alt_now, 300) || "(missing)", new_value: alt, why: "The image has no usable alt text — it cannot rank in image search and fails accessibility.", effort_hours: 0.05, source: "onpage alt", evidence: `crawl_pages url=${url}`, fallback: 4 });
  }
  for (const r of asArr(onpage.briefs).slice(0, 400)) {
    const x = obj(r), page = asStr(x.page, 400);
    if (!page && !asStr(x.keyword)) continue;
    const parts = [
      asStr(x.title) && `Title: ${asStr(x.title)}`, asStr(x.description) && `Meta description: ${asStr(x.description)}`, asStr(x.keyword) && `Primary keyword: ${asStr(x.keyword)} (${asStr(x.intent) || "intent not stated"})`,
      strList(x.outline, 30).length && `Outline:\n${strList(x.outline, 30).map((s) => `  • ${s}`).join("\n")}`, strList(x.questions, 20).length && `Questions to answer:\n${strList(x.questions, 20).map((s) => `  • ${s}`).join("\n")}`,
      strList(x.proof, 12).length && `Proof to include:\n${strList(x.proof, 12).map((s) => `  • ${s}`).join("\n")}`, strList(x.internal_links, 20).length && `Internal links:\n${strList(x.internal_links, 20).map((s) => `  • ${s}`).join("\n")}`,
      strList(x.schema, 10).length && `Schema: ${strList(x.schema, 10).join(", ")}`,
    ].filter(Boolean);
    add({ owner: "writer", page: page || `(new page for “${asStr(x.keyword)}”)`, kind: "Content brief", what: asStr(x.page_action) === "create" ? "Write and publish this new page" : "Rewrite this page to the brief", current: asStr(x.page_action) === "create" ? "(page does not exist)" : "(existing page)",
      new_value: parts.join("\n"), why: `Target keyword “${asStr(x.keyword)}”${asStr(x.cluster) ? ` in the “${asStr(x.cluster)}” cluster` : ""}.`, effort_hours: null, source: `onpage brief ${asStr(x.id, 30)}`.trim(), evidence: asStr(x.id, 30), fallback: 2 });
  }
  for (const r of asArr(obj(technical.schema).missing).slice(0, 200)) {
    const x = obj(r), type = asStr(x.type, 80);
    if (!type) continue;
    const code = typeof x.jsonld === "string" ? x.jsonld : x.jsonld ? JSON.stringify(x.jsonld, null, 2) : "";
    add({ owner: "developer", page: `${asStr(x.page_type, 80) || "template"} template`, kind: "JSON-LD to add", what: `Add ${type} structured data`, current: "(none on this template)", new_value: code.slice(0, 8000) || `(the technical report names ${type} but stored no code)`,
      why: asStr(x.why, 500) || `${type} markup is missing on this page type.`, effort_hours: 1, source: "technical schema", evidence: "crawl_pages schema_types", fallback: 2 });
  }
  for (const r of asArr(architecture.redirects).slice(0, 1000)) {
    const x = obj(r), from = asStr(x.from, 400), to = asStr(x.to, 400);
    if (!from || !to) continue;
    add({ owner: "developer", page: from, kind: "301 redirect", what: "Add a permanent (301) redirect", current: from, new_value: to, why: asStr(x.why, 500) || "Consolidates a duplicate or retired URL.", effort_hours: 0.25, source: "architecture redirects", evidence: `crawl_pages url=${from}`, fallback: 2 });
  }
  for (const r of asArr(architecture.internal_links).slice(0, 2000)) {
    const x = obj(r), from = asStr(x.from, 400), to = asStr(x.to, 400);
    if (!from || !to) continue;
    add({ owner: "writer", page: from, kind: "Internal link", what: "Add an internal link in the body copy", current: "(no link to the target)", new_value: `Link to ${to} with the anchor text “${asStr(x.anchor, 200) || "(anchor not given)"}”`, why: asStr(x.why, 500) || "Passes internal authority to a target page.", effort_hours: 0.15, source: "architecture internal links", evidence: `crawl_pages url=${from}`, fallback: 3 });
  }
  // Technical issues are normally already in the work plan as actions; list them only when the plan carries none.
  if (!items.some((i) => i.agent === "technical"))
    for (const r of asArr(technical.issues).slice(0, 400)) {
      const x = obj(r), fix = asStr(x.fix, 3000);
      if (!fix) continue;
      const sev = asStr(x.severity);
      changes.push({ owner: "developer", page: asStr(x.template, 200) ? `${asStr(x.template, 200)} template` : strList(x.sample_urls, 1)[0] ?? "(site-wide)", kind: "Technical fix", what: asStr(x.check, 300), current: `Failing on ${asNum(x.urls_affected) ?? "an unknown number of"} URL(s)${strList(x.sample_urls, 3).length ? `, e.g. ${strList(x.sample_urls, 3).join(", ")}` : ""}`,
        new_value: fix, why: asStr(x.why, 800), effort_hours: asNum(x.effort_hours), effort_basis: "technical issue register", priority: sev === "critical" ? 1 : sev === "high" ? 2 : sev === "medium" ? 3 : 4, month: "", source: `technical ${asStr(x.id, 30)}`, evidence: strList(x.sample_urls, 2).join(" · ") });
    }

  changes.sort((a, b) => OWNER_ORDER.indexOf(a.owner) - OWNER_ORDER.indexOf(b.owner) || a.page.localeCompare(b.page) || a.priority - b.priority || a.kind.localeCompare(b.kind));
  const owners = [...new Set(changes.map((x) => x.owner))].sort((a, b) => OWNER_ORDER.indexOf(a) - OWNER_ORDER.indexOf(b));
  const missing = [
    !have("architect") && "The campaign architect has not run — the work plan part of this document is empty.",
    !have("onpage") && "The on-page agent has no finished run — no metadata rewrites, alt text or content briefs.",
    !have("technical") && "The technical agent has no finished run — no JSON-LD or technical fixes.",
    !have("architecture") && "The architecture agent has no finished run — no redirects or internal links.",
  ].filter((x): x is string => !!x);
  return {
    changes, missing,
    by_owner: owners.map((o) => {
      const xs = changes.filter((x) => x.owner === o);
      return { owner: o, label: OWNER_LABEL[o] ?? o, changes: xs.length, hours: xs.some((x) => x.effort_hours != null) ? Math.round(xs.reduce((s, x) => s + (x.effort_hours ?? 0), 0) * 100) / 100 : null };
    }),
    sources: [...new Set(changes.map((x) => x.source.split(" ")[0]))],
  };
}
