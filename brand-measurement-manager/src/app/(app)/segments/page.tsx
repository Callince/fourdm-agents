"use client";
import * as React from "react";
import Link from "next/link";
import { RefreshCw, UsersRound } from "lucide-react";
import { PageHeader } from "@/components/page-header";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Async, EmptyState, LoadingBlock, NothingYet } from "@/components/ui/states";
import { useIsClient } from "@/components/shell/app-shell";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { api, useApi } from "@/lib/api";
import { NoCampaign } from "@/lib/campaign";
import { MeasureBar, periodLabel, useMeasure, type MeasureState } from "@/lib/period";
import { ago, fmtInt, pct } from "@/lib/utils";
import type { Board } from "@/components/measure/segments/types";
import { ACCENT, DepthBanner, JobLog, LearningsList, MethodPanel, NurtureProgramme, PropensityPanel, SegmentCard, SegmentMap, TIER } from "@/components/measure/segments/ui";

export default function SegmentsPage() {
  const m = useMeasure();
  const state = useApi<Board>(m.withP("/api/measure/segments"));
  const running = state.data?.job?.status === "running";
  const { reload } = state;
  React.useEffect(() => {
    if (!running) return;
    const t = window.setInterval(reload, 1500);
    return () => window.clearInterval(t);
  }, [running, reload]);
  const [starting, setStarting] = React.useState(false);
  const [err, setErr] = React.useState<string | null>(null);
  const fitUrl = m.withP("/api/measure/segments/fit");
  const fit = async () => {
    if (!fitUrl) return;
    setStarting(true); setErr(null);
    try { await api.post(fitUrl, {}); reload(); }
    catch (e) { setErr(e instanceof Error ? e.message : "The fit could not be started"); }
    finally { setStarting(false); }
  };
  const canFit = !!state.data?.can_edit && !!state.data.depth.sessions;
  const header = (
    <PageHeader icon={UsersRound} accent={ACCENT} title="Segments & nurture"
      description="Who the audience is by behaviour, how each group is moving, what the data teaches, and what to do with each group next."
      actions={<div className="flex flex-wrap items-center gap-2"><MeasureBar m={m} />{canFit && <Button onClick={() => void fit()} loading={starting || running}><RefreshCw className="size-4" /> {state.data?.fitted ? "Refit segments" : "Fit segments"}</Button>}</div>} />
  );
  if (!m.loading && !m.campaign) return <>{header}<NoCampaign what="Segments & nurture" /></>;
  return (
    <div>
      {header}
      {err && <p className="mb-3 rounded-xl bg-rose-500/10 p-3 text-sm text-rose-700 dark:text-rose-300">{err}</p>}
      <Async state={state} loading={<LoadingBlock rows={10} />}>{(b) => <Body b={b} m={m} reload={reload} onFit={canFit ? () => void fit() : null} busy={starting || running} />}</Async>
    </div>
  );
}

function Body({ b, m, reload, onFit, busy }: { b: Board; m: MeasureState; reload: () => void; onFit: (() => void) | null; busy: boolean }) {
  const r = b.result;
  const showJob = b.job && (b.job.status !== "done" || !b.fitted);
  const unfitted = !r?.fitted || !r.overall;
  // A client sees no reasons and no buttons where nothing is fitted; staff read the reason once, in the empty state.
  if (useIsClient() && unfitted) return <NothingYet />;
  const gaps = [...new Set(b.gaps)].filter((g) => !(unfitted && g === b.gaps[0]));
  return (
    <div>
      <DepthBanner b={b} />
      {showJob && b.job && <JobLog job={b.job} />}
      {!r?.fitted || !r.overall ? (
        <EmptyState icon={UsersRound} title={b.depth.sessions ? "Segments have not been fitted for this period" : "No data for this period"}
          body={b.gaps[0] ?? "Fit the segments to see who the audience is by behaviour."}
          action={<div className="flex flex-wrap justify-center gap-2">
            {onFit && <Button onClick={onFit} loading={busy}><RefreshCw className="size-4" /> Fit segments</Button>}
            {!b.depth.sessions && <Button asChild variant="outline"><Link href={m.href("/connect")}>Connect accounts</Link></Button>}
          </div>} />
      ) : (
        <Tabs defaultValue="segments">
          <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
            <TabsList className="max-w-full overflow-x-auto">
              <TabsTrigger value="segments">Segments</TabsTrigger>
              <TabsTrigger value="method">Map &amp; method</TabsTrigger>
              <TabsTrigger value="learnings">Learnings{r.learnings?.learnings.length ? ` (${r.learnings.learnings.length})` : ""}</TabsTrigger>
              <TabsTrigger value="nurture">Nurture programme</TabsTrigger>
            </TabsList>
            <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
              {b.campaign.is_demo && <Badge variant="warning">Demo brand · synthetic data</Badge>}
              <Badge variant="outline">{b.fit?.chosen === "autoencoder" ? "Autoencoder + k-means" : "K-means baseline"}</Badge>
              {b.fit && <span>fitted {ago(b.fit.created_at)}{b.fit.ms ? ` in ${(b.fit.ms / 1000).toFixed(0)} s` : ""}</span>}
            </div>
          </div>
          <TabsContent value="segments">
            <p className="mb-3 text-sm text-muted-foreground">
              {r.segments.length} segments over {fmtInt(r.overall.size)} {r.overall.size_unit} between {periodLabel(b.period)}. Overall key-event rate {pct(r.overall.key_event_rate, 2)}, engaged-session rate {pct(r.overall.engaged_rate)}.
              {" "}{(Object.keys(TIER) as (keyof typeof TIER)[]).filter((k) => r.segments.some((g) => g.tier === k)).map((k) => `${TIER[k].label}: ${TIER[k].read}`).join(" ")}
            </p>
            <div className="grid gap-4 md:grid-cols-2 2xl:grid-cols-3">
              {[...r.segments].sort((a, c) => (c.share ?? 0) - (a.share ?? 0)).map((g) => (
                <SegmentCard key={g.idx} g={g} unit={r.overall!.size_unit} canEdit={b.can_edit} renameUrl={g.id ? m.withP(`/api/measure/segments/${g.id}`) : null} onRenamed={reload} />
              ))}
            </div>
          </TabsContent>
          <TabsContent value="method"><div className="space-y-4"><SegmentMap r={r} /><MethodPanel r={r} /><PropensityPanel p={r.propensity} /></div></TabsContent>
          <TabsContent value="learnings"><LearningsList l={r.learnings} /></TabsContent>
          <TabsContent value="nurture"><NurtureProgramme n={r.nurture} /></TabsContent>
        </Tabs>
      )}
      {gaps.length > 0 && (
        <div className="mt-5 rounded-2xl border bg-card p-4 text-sm">
          <p className="mb-1 font-semibold">What could not be measured</p>
          <ul className="list-disc space-y-1 pl-5 text-muted-foreground">{gaps.map((g) => <li key={g}>{g}</li>)}</ul>
        </div>
      )}
    </div>
  );
}
