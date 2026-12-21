import "server-only";
import { tx } from "@/server/db";
import { bad, notFound } from "@/server/http";
import { isIsoDate } from "@/lib/measure";
import type { WorkItem } from "@/components/measure/seo/types";

/**
 * SEO work that shipped (`seo_work_log`): the "what we did" side of an achievement. Logged by hand or imported from
 * the SEO Campaign Manager's work plan (keywords.ts → importUpload reads the file; rows land here).
 */
export type WorkInput = { done_on?: string | null; workstream?: string | null; title: string; detail?: string | null; page?: string | null; keywords?: string[] | null; status?: string | null };
const COLS = `id::int id, to_char(done_on,'YYYY-MM-DD') done_on, workstream, title, detail, page, coalesce(keywords, '[]'::jsonb) keywords, status, origin`;

const clean = (w: WorkInput) => ({
  done_on: isIsoDate(w.done_on) ? w.done_on : null, workstream: String(w.workstream ?? "").trim().toLowerCase().slice(0, 80), title: String(w.title ?? "").trim().slice(0, 300),
  detail: String(w.detail ?? "").trim().slice(0, 2000), page: String(w.page ?? "").trim().slice(0, 600), keywords: JSON.stringify((w.keywords ?? []).map((k) => String(k).toLowerCase().trim()).filter(Boolean).slice(0, 30)),
  status: String(w.status ?? "done").trim().toLowerCase() || "done",
});

export const listWork = (tenantId: string, campaignId: string) =>
  tx([tenantId], (q) => q.q<WorkItem>(`select ${COLS} from seo_work_log where campaign_id = $1 order by done_on desc nulls last, id desc`, [campaignId]));

/** Add items. An item with the same title and date as one already logged is skipped, so a file can be imported twice. */
export async function addWork(tenantId: string, campaignId: string, items: WorkInput[], origin: "manual" | "import" = "manual"): Promise<{ added: number; skipped: number }> {
  const rows = items.map(clean).filter((w) => w.title);
  if (!rows.length) throw bad("Nothing to log", "Give the item a title.");
  return tx([tenantId], async (q) => {
    const r = await q.q<{ n: number }>(
      `with ins as (
         insert into seo_work_log (tenant_id, campaign_id, done_on, workstream, title, detail, page, keywords, status, origin)
         select $1::uuid, $2::uuid, x.done_on, x.workstream, x.title, x.detail, x.page, x.keywords::jsonb, x.status, $4
           from jsonb_to_recordset($3::jsonb) as x(done_on date, workstream text, title text, detail text, page text, keywords text, status text)
          where not exists (select 1 from seo_work_log w where w.campaign_id = $2 and w.title = x.title and w.done_on is not distinct from x.done_on)
         returning 1)
       select count(*)::int n from ins`, [tenantId, campaignId, JSON.stringify(rows), origin]);
    const added = r[0]?.n ?? 0;
    return { added, skipped: rows.length - added };
  });
}

export async function updateWork(tenantId: string, campaignId: string, id: number, patch: Partial<WorkInput>): Promise<WorkItem> {
  const cur = await tx([tenantId], (q) => q.one<WorkItem>(`select ${COLS} from seo_work_log where campaign_id = $1 and id = $2`, [campaignId, id]));
  if (!cur) throw notFound("Work item");
  const n = clean({ ...cur, ...patch, title: patch.title ?? cur.title });
  if (!n.title) throw bad("The item needs a title");
  const row = await tx([tenantId], (q) => q.one<WorkItem>(
    `update seo_work_log set done_on = $3::date, workstream = $4, title = $5, detail = $6, page = $7, keywords = $8::jsonb, status = $9 where campaign_id = $1 and id = $2 returning ${COLS}`,
    [campaignId, id, n.done_on, n.workstream, n.title, n.detail, n.page, n.keywords, n.status]));
  return row!;
}

export async function removeWork(tenantId: string, campaignId: string, id: number): Promise<{ removed: number }> {
  const r = await tx([tenantId], (q) => q.q(`delete from seo_work_log where campaign_id = $1 and id = $2 returning id`, [campaignId, id]));
  return { removed: r.length };
}
