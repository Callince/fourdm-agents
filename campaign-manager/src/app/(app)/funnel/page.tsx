"use client";
import * as React from "react";
import { toast } from "sonner";
import { Filter, RefreshCw } from "lucide-react";
import { api, useApi, type ApiClientError } from "@/lib/api";
import { CampaignPicker, NoCampaign, useCampaign } from "@/lib/campaign";
import { PageHeader } from "@/components/page-header";
import { ErrorState } from "@/components/ui/states";
import type { FunnelPayload, HistoryPoint } from "@/server/firstparty/types";
import { Dashboard, NothingConnected, PageSkeleton } from "./dashboard";

const ACCENT = "var(--m-funnel)";

function FunnelInner() {
  const { campaign, campaignId, campaigns, loading, error, withC } = useCampaign();
  const state = useApi<FunnelPayload>(campaignId ? withC("/api/funnel") : null, { poll: 60_000 });
  const history = useApi<{ points: HistoryPoint[] }>(campaignId ? withC("/api/funnel/history") : null, { poll: 120_000 });
  const [busy, setBusy] = React.useState(false);
  const [failed, setFailed] = React.useState<ApiClientError | null>(null);
  const auto = React.useRef<string | null>(null);

  const refresh = React.useCallback(async (quiet = false) => {
    if (!campaignId) return;
    setBusy(true);
    setFailed(null);
    try {
      const r = await api.post<{ ok: boolean; has_data: boolean; messages: string[] }>(withC("/api/funnel/refresh"));
      if (!quiet) toast.success(r.has_data ? "Funnel re-analysed" : "Analysed — no first-party rows stored", { description: r.messages[0] });
      state.reload();
      history.reload();
    } catch (e) {
      const err = e as ApiClientError;
      setFailed(err);
      toast.error(err.message, { description: err.hint });
    } finally {
      setBusy(false);
    }
  }, [campaignId, withC, state, history]);

  // Rows are stored but no dashboard snapshot exists yet (first visit before the scheduler's first run): analyse once.
  const p = state.data;
  React.useEffect(() => {
    if (p && !p.snapshot && !p.refreshing && p.rows.ga4 + p.rows.gsc > 0 && auto.current !== p.campaign.id) {
      auto.current = p.campaign.id;
      void refresh(true);
    }
  }, [p, refresh]);

  const header = (
    <PageHeader title="Live funnel" icon={Filter} accent={ACCENT}
      description="First-party audience analysis from GA4 and Search Console: the funnel, the audience buckets it fills, and who to target now. Analysed every hour while the campaign runs; this dashboard refreshes every two hours."
      actions={<CampaignPicker campaigns={campaigns} campaign={campaign} />} />
  );

  if (loading) return <>{header}<PageSkeleton /></>;
  if (error && !campaign) return <>{header}<ErrorState error={error} /></>;
  if (!campaign) return <>{header}<NoCampaign what="the live funnel" /></>;
  if (state.loading && !p) return <>{header}<PageSkeleton /></>;
  if (state.error && !p) return <>{header}<ErrorState error={state.error} onRetry={state.reload} /></>;
  if (!p) return <>{header}<PageSkeleton /></>;

  const a = p.snapshot;
  if (!a && failed && !busy) return <>{header}<ErrorState error={failed} onRetry={() => refresh()} /></>;
  if (!a && (busy || p.refreshing || p.rows.ga4 + p.rows.gsc > 0)) {
    return <>{header}<div className="mb-4 flex items-center gap-3 rounded-2xl border p-4 text-sm"><RefreshCw className="size-4 animate-spin text-primary" /> Running the first analysis of the stored GA4 and Search Console rows…</div><PageSkeleton /></>;
  }
  if (!a || !a.has_data) return <>{header}<NothingConnected p={p} onRefresh={() => refresh()} busy={busy} /></>;
  return <>{header}<Dashboard p={p} a={a} history={history} onRefresh={() => refresh()} busy={busy} /></>;
}

export default function FunnelPage() {
  return <React.Suspense fallback={<PageSkeleton />}><FunnelInner /></React.Suspense>;
}
