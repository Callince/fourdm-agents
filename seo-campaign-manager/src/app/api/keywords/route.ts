import { query, tenantRoute } from "@/server/http";
import { tx } from "@/server/db";
import { activeCampaign } from "@/server/campaigns";
import { statusBoard } from "@/server/keywords";

/** Keyword board: the status board for one window (30 or 60 days), plus the other window's counts for the tabs. */
export const GET = tenantRoute(async ({ auth, req }) => {
  const { c, window } = query(req);
  const campaign = await activeCampaign(auth.tenantId, c);
  const w: 30 | 60 = window === "60" ? 60 : 30;
  const board = await statusBoard(auth.tenantId, campaign.id, w);
  const other = await statusBoard(auth.tenantId, campaign.id, w === 30 ? 60 : 30);
  const [types, last] = await tx([auth.tenantId], async (q) => [
    await q.q<{ kw_type: string; n: number }>(`select kw_type, count(*)::int n from tracked_keywords where campaign_id = $1 group by 1 order by 2 desc`, [campaign.id]),
    await q.q<{ source: string; last: string | null; n: number }>(`select source, to_char(max(date),'YYYY-MM-DD') "last", count(*)::int n from rank_history where campaign_id = $1 group by 1`, [campaign.id]),
  ] as const);
  return {
    campaign: { id: campaign.id, name: campaign.name, brand: campaign.brand, is_demo: campaign.is_demo, status: campaign.status },
    board, tabs: { [String(w)]: board.counts, [String(other.window)]: other.counts }, tracked_types: types, rank_sources: last,
  };
});
