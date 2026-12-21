import "server-only";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { z } from "zod";
import { tx } from "@/server/db";
import { bad, notFound, unprocessable } from "@/server/http";
import { runPy, PyError } from "@/server/py";
import { STAGES, stageOf } from "@/lib/measure";
import type { Scope } from "../period";
import { FINEST_LEVEL, runFill } from "./data";
import type { MatchRules, PlanSegment, SegmentInput, Suggestion } from "./types";

// ───────────── the planned segments of a brief (audience_plan) ─────────────
const COLS = `id, name, funnel_stage, platform, available_size::float8 available_size, size_basis, size_source, planned_reach::float8 planned_reach,
  planned_budget::float8 planned_budget, match, notes, sort, origin, updated_at`;

const strList = z.array(z.string().trim().max(200)).max(40).optional();
const MatchSchema = z.object({
  platforms: strList, funnel_stages: strList, audience_types: strList, campaign_like: strList, adset_like: strList, audience_like: strList, non_overlapping: z.boolean().optional(),
}).partial();
const size = z.number().finite().positive().max(1e11).nullable().optional();
export const SegmentSchema = z.object({
  name: z.string().trim().min(1, "Give the segment a name").max(140),
  funnel_stage: z.string().trim().max(40).optional(),
  platform: z.string().trim().max(40).optional(),
  available_size: size,
  size_basis: z.enum(["observed", "estimated", "assumed"]).optional(),
  size_source: z.string().trim().max(200).optional(),
  planned_reach: size, planned_budget: size,
  match: MatchSchema.optional(),
  notes: z.string().trim().max(600).optional(),
  sort: z.number().int().min(0).max(100000).optional(),
  origin: z.enum(["manual", "suggested", "import", "demo"]).optional(),
});
export const SegmentPatchSchema = SegmentSchema.partial();

/** "retention" (the plan's own word) and any other spelling → one of the four funnel stages. */
export function normStage(v: string | null | undefined): string {
  const t = String(v ?? "").trim().toLowerCase();
  if (stageOf(t)) return t;
  if (/retarget|remarket|retention|loyal|crm|rtg/.test(t)) return "retargeting";
  if (/aware|tofu|reach|top/.test(t)) return "awareness";
  if (/consider|mofu|traffic|engage|mid/.test(t)) return "consideration";
  if (/conver|bofu|lead|sale|purchase|perform|bottom/.test(t)) return "conversion";
  return "awareness";
}
function cleanMatch(m: MatchRules | undefined | null): MatchRules {
  const out: MatchRules = {};
  const list = (v: string[] | undefined, keepEmpty = false) => [...new Set((v ?? []).map((x) => String(x ?? "").trim()).filter((x) => keepEmpty || x))];
  const put = (k: "platforms" | "funnel_stages" | "audience_types" | "campaign_like" | "adset_like" | "audience_like", v: string[]) => { if (v.length) out[k] = v; };
  put("platforms", list(m?.platforms).map((x) => x.toLowerCase()));
  put("funnel_stages", list(m?.funnel_stages).map((x) => normStage(x)));
  put("audience_types", list(m?.audience_types, true).map((x) => x.toLowerCase()));
  put("campaign_like", list(m?.campaign_like));
  put("adset_like", list(m?.adset_like));
  put("audience_like", list(m?.audience_like));
  if (m?.non_overlapping) out.non_overlapping = true;
  return out;
}
const rowOf = (s: SegmentInput, sort: number) => ({
  name: s.name.trim().slice(0, 140), funnel_stage: normStage(s.funnel_stage), platform: (s.platform ?? "").trim().toLowerCase(),
  available_size: s.available_size != null && s.available_size > 0 ? s.available_size : null,
  size_basis: s.available_size != null && s.available_size > 0 ? s.size_basis ?? "assumed" : "assumed",
  size_source: (s.size_source ?? "").slice(0, 200),
  planned_reach: s.planned_reach != null && s.planned_reach > 0 ? s.planned_reach : null,
  planned_budget: s.planned_budget != null && s.planned_budget > 0 ? s.planned_budget : null,
  match: JSON.stringify(cleanMatch(s.match)), notes: (s.notes ?? "").slice(0, 600), sort: s.sort ?? sort, origin: s.origin ?? "manual",
});

export const listPlan = (tenantId: string, campaignId: string) =>
  tx([tenantId], (q) => q.q<PlanSegment>(`select ${COLS} from audience_plan where campaign_id = $1 order by sort, created_at, name`, [campaignId]));

/** Add segments to the plan (after the existing ones), or replace the whole plan. */
export async function addSegments(tenantId: string, campaignId: string, segments: SegmentInput[], opts: { replace?: boolean } = {}): Promise<PlanSegment[]> {
  if (segments.length > 200) throw bad("A plan can hold at most 200 segments");
  return tx([tenantId], async (q) => {
    if (opts.replace) await q.q(`delete from audience_plan where campaign_id = $1`, [campaignId]);
    const base = opts.replace ? 0 : ((await q.one<{ n: number }>(`select coalesce(max(sort) + 1, 0)::int n from audience_plan where campaign_id = $1`, [campaignId]))?.n ?? 0);
    const rows = segments.map((s, i) => rowOf({ ...s, sort: undefined }, base + i));
    if (rows.length)
      await q.q(
        `insert into audience_plan (tenant_id, campaign_id, name, funnel_stage, platform, available_size, size_basis, size_source, planned_reach, planned_budget, match, notes, sort, origin)
         select $1, $2, x.name, x.funnel_stage, x.platform, x.available_size, x.size_basis, x.size_source, x.planned_reach, x.planned_budget, x.match::jsonb, x.notes, x.sort, x.origin
           from jsonb_to_recordset($3::jsonb) as x(name text, funnel_stage text, platform text, available_size float8, size_basis text, size_source text, planned_reach float8, planned_budget float8,
                                                    match text, notes text, sort int, origin text)`,
        [tenantId, campaignId, JSON.stringify(rows)]);
    return q.q<PlanSegment>(`select ${COLS} from audience_plan where campaign_id = $1 order by sort, created_at, name`, [campaignId]);
  });
}

export async function updateSegment(tenantId: string, campaignId: string, id: string, patch: Partial<SegmentInput>): Promise<PlanSegment> {
  return tx([tenantId], async (q) => {
    const cur = await q.one<PlanSegment>(`select ${COLS} from audience_plan where campaign_id = $1 and id = $2`, [campaignId, id]);
    if (!cur) throw notFound("Planned segment");
    const next = rowOf({ ...cur, ...patch, name: patch.name ?? cur.name, match: patch.match ?? cur.match, sort: patch.sort ?? cur.sort, origin: (patch.origin ?? cur.origin) as SegmentInput["origin"] }, cur.sort);
    const row = await q.one<PlanSegment>(
      `update audience_plan set name = $3, funnel_stage = $4, platform = $5, available_size = $6, size_basis = $7, size_source = $8, planned_reach = $9, planned_budget = $10,
              match = $11::jsonb, notes = $12, sort = $13, updated_at = now()
        where campaign_id = $1 and id = $2 returning ${COLS}`,
      [campaignId, id, next.name, next.funnel_stage, next.platform, next.available_size, next.size_basis, next.size_source, next.planned_reach, next.planned_budget, next.match, next.notes, next.sort]);
    return row!;
  });
}

export async function deleteSegment(tenantId: string, campaignId: string, id: string): Promise<{ deleted: number }> {
  const rows = await tx([tenantId], async (q) => {
    const r = await q.q<{ id: string }>(`delete from audience_plan where campaign_id = $1 and id = $2 returning id`, [campaignId, id]);
    // dataVersion() reads max(updated_at): touch what is left so cached results of the old plan are not served again.
    await q.q(`update audience_plan set updated_at = now() where campaign_id = $1`, [campaignId]);
    await q.q(`delete from measure_cache where campaign_id = $1 and module = 'funnel'`, [campaignId]);
    return r;
  });
  if (!rows.length) throw notFound("Planned segment");
  return { deleted: rows.length };
}

/** Put the segments in the order given. Order matters: delivery belongs to the first segment whose rules match. */
export async function reorderPlan(tenantId: string, campaignId: string, ids: string[]): Promise<PlanSegment[]> {
  return tx([tenantId], async (q) => {
    await q.q(
      `update audience_plan p set sort = x.sort, updated_at = now() from jsonb_to_recordset($2::jsonb) as x(id uuid, sort int) where p.campaign_id = $1 and p.id = x.id`,
      [campaignId, JSON.stringify(ids.map((id, sort) => ({ id, sort })))]);
    return q.q<PlanSegment>(`select ${COLS} from audience_plan where campaign_id = $1 order by sort, created_at, name`, [campaignId]);
  });
}

// ───────────── suggest a plan from what actually ran ─────────────
const AUD_LABEL: Record<string, string> = { broad: "Broad", interest: "Interest", lookalike: "Lookalike", retargeting: "Retargeting", custom: "Custom list", keyword: "Search keywords", automated: "Automated", "": "Other targeting" };
const PLATFORM_LABEL: Record<string, string> = { meta: "Meta", google_ads: "Google Ads", linkedin: "LinkedIn", bing: "Microsoft Ads", tiktok: "TikTok", snapchat: "Snapchat Ads", pinterest: "Pinterest Ads", x: "X (Twitter) Ads", reddit: "Reddit Ads", dv360: "Display & Video 360", amazon_ads: "Amazon Ads" };

/**
 * Proposed segments: one per platform × funnel stage × audience type that delivered in the period, with its spend and
 * reach, so the user only has to type the available audience. Nothing is saved.
 */
export async function suggestPlan(s: Scope): Promise<{ segments: Suggestion[]; gaps: string[] }> {
  const groups = await tx([s.tenantId], (q) => q.q<{ platform: string; funnel_stage: string; audience_type: string; spend: number; campaigns: string[]; audiences: string[] }>(
    `with e as (
       select platform, campaign, adset, max(funnel_stage) funnel_stage, max(audience_type) audience_type, max(audience) audience
         from dim_entity d where campaign_id = $1 and ${FINEST_LEVEL} group by 1,2,3),
     f as (
       select platform, campaign, adset, sum(spend)::float8 spend from fact_daily where campaign_id = $1 and date between $2 and $3 group by 1,2,3)
     select e.platform, e.funnel_stage, lower(e.audience_type) audience_type, sum(f.spend)::float8 spend,
            (array_agg(distinct e.campaign))[1:6] campaigns, (array_agg(distinct e.audience) filter (where e.audience <> ''))[1:4] audiences
       from e join f on f.platform = e.platform and f.campaign = e.campaign and f.adset = e.adset
      group by 1,2,3 having sum(f.spend) > 0 order by 1, 2, 4 desc`, [s.campaignId, s.period.from, s.period.to]));
  if (!groups.length) return { segments: [], gaps: [`No paid delivery is stored for ${s.period.from} to ${s.period.to}, so there is nothing to suggest from. Pick dates inside the data, or refresh the data.`] };
  const order = (st: string) => { const i = STAGES.findIndex((x) => x.key === st); return i < 0 ? 9 : i; };
  const drafts = groups
    .map((g) => {
      const stage = stageOf(g.funnel_stage) ? g.funnel_stage : "";
      // A retargeting audience is its own stage whatever the campaign was filed under.
      const planStage = g.audience_type === "retargeting" ? "retargeting" : stage || "awareness";
      const match: MatchRules = { platforms: [g.platform], audience_types: [g.audience_type] };
      if (stage) match.funnel_stages = [stage];
      return {
        name: `${PLATFORM_LABEL[g.platform] ?? g.platform} · ${stageOf(planStage)?.label ?? "Unclassified"} · ${AUD_LABEL[g.audience_type] ?? g.audience_type}`,
        funnel_stage: planStage, platform: g.platform, available_size: null, size_basis: "assumed" as const, size_source: "", planned_reach: null, planned_budget: null, match,
        notes: g.audiences?.length ? `Targeting seen: ${g.audiences.join("; ")}`.slice(0, 600) : "", origin: "suggested" as const,
        campaigns: g.campaigns ?? [], audiences: g.audiences ?? [], _spend: g.spend,
      };
    })
    .sort((a, b) => order(a.funnel_stage) - order(b.funnel_stage) || b._spend - a._spend);
  const fill = await runFill(s.tenantId, s.campaignId, drafts.map((d, i) => ({ id: `s${i}`, name: d.name, funnel_stage: d.funnel_stage, platform: d.platform, available_size: null, match: d.match, sort: i })), { now: s.period }, { curves: false });
  const by = new Map(fill.now.segments.map((x) => [x.id, x]));
  const segments: Suggestion[] = drafts.map(({ _spend, ...d }, i) => {
    const f = by.get(`s${i}`);
    return { ...d, sort: i, spend: f?.spend ?? _spend, impressions: f?.impressions ?? 0, reached: f?.reached ?? { value: null, basis: "estimated" } };
  });
  return { segments, gaps: ["A suggestion has no available audience: take it from the platform's audience estimate (Ads Manager, Reach Planner, Keyword Planner) and type it in."] };
}

// ───────────── import a media plan ─────────────
export type ImportedPlan = { segments: SegmentInput[]; warnings: string[]; source: "media_plan_export" | "table"; sheet: string; rows: number };

/**
 * Read a media plan (.xlsx / .csv): a table with name, stage, platform, available audience, planned reach, budget — or the
 * media-plan workbook the Performance Campaign Manager exports. Returns the segments it found; nothing is saved.
 */
export async function importPlan(file: File | { path: string; filename: string }): Promise<ImportedPlan> {
  let tmp: string | null = null;
  let src: string, filename: string;
  if ("path" in file) { src = file.path; filename = file.filename; }
  else {
    filename = file.name || "plan";
    if (!/\.(xlsx|xlsm|csv|tsv|txt)$/i.test(filename)) throw bad("Upload an .xlsx or .csv file", "Export the media plan as Excel or CSV.");
    if (file.size > 15 * 1024 * 1024) throw bad("The file is over 15 MB", "A media plan is a small table: remove the other sheets and try again.");
    tmp = path.join(os.tmpdir(), `bmm-plan-${crypto.randomUUID()}${path.extname(filename).toLowerCase()}`);
    await fs.promises.writeFile(tmp, Buffer.from(await file.arrayBuffer()));
    src = tmp;
  }
  try {
    const out = await runPy<ImportedPlan>("funnelfill_parse_plan", { path: src, filename }, { timeoutMs: 60_000 });
    const segments = out.segments.map((x) => SegmentSchema.safeParse(x)).filter((r) => r.success).map((r) => r.data as SegmentInput);
    if (!segments.length) throw unprocessable("No plan rows could be read from this file");
    return { ...out, segments };
  } catch (e) {
    if (e instanceof PyError) throw unprocessable("This file could not be read as a media plan", e.message.replace(/^ValueError:\s*/, "").replace(/\s*\([^()]*:\d+\)$/, ""));
    throw e;
  } finally {
    if (tmp) await fs.promises.rm(tmp, { force: true }).catch(() => {});
  }
}
