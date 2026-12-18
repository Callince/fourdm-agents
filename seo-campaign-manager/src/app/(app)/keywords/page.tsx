"use client";
import * as React from "react";
import Link from "next/link";
import { CalendarDays, Gauge, KeyRound, RefreshCw, SlidersHorizontal, Target, Workflow } from "lucide-react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { PageHeader } from "@/components/page-header";
import { Progress } from "@/components/ui/progress";
import { Async, LoadingBlock } from "@/components/ui/states";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { api, useApi, type ApiClientError } from "@/lib/api";
import { CampaignPicker, NoCampaign, useCampaign } from "@/lib/campaign";
import { KEYWORD_TYPES, WINDOWS, type WindowDays } from "@/lib/seo";
import { fmtInt } from "@/lib/utils";
import { StatusBoard, Thresholds } from "./board";
import { Gaps, Section, type Rec } from "./kit";

type BoardApi = {
  campaign: { id: string; name: string; brand: string; is_demo: boolean; status: string };
  board: Rec & { window: 30 | 60; as_of: string | null; has_data: boolean; tolerance: Rec; by_cluster: Rec[]; tracked: number; cap: number; sources: string[]; gaps: string[]; worded: number };
  tabs: Record<string, { winning: number; lost: number; retention: number; ai: number }>;
  tracked_types: { kw_type: string; n: number }[];
  rank_sources: { source: string; last: string | null; n: number }[];
};
const TYPE_LABEL = Object.fromEntries(KEYWORD_TYPES.map((t) => [t.key, t.label])) as Record<string, string>;
const SOURCE_LABEL: Record<string, string> = { gsc: "Search Console", dataforseo: "DataForSEO", ahrefs: "Ahrefs", demo: "Demo world (synthetic)" };

export default function KeywordBoardPage() {
  const { campaign, campaigns, campaignId, loading, withC } = useCampaign();
  const [win, setWin] = React.useState<WindowDays>(30);
  const [busy, setBusy] = React.useState(false);
  const state = useApi<BoardApi>(campaignId ? withC(`/api/keywords?window=${win}`) : null);

  const refresh = async () => {
    setBusy(true);
    try {
      const r = await api.post<{ gsc: number; dataforseo: number; demo: number; messages: string[] }>(withC("/api/keywords/refresh"));
      toast.success(`Positions refreshed: ${fmtInt(r.gsc)} from Search Console${r.dataforseo ? `, ${fmtInt(r.dataforseo)} from DataForSEO` : ""}${r.demo ? `, ${fmtInt(r.demo)} demo` : ""}`, { description: r.messages.join(" ") });
      state.reload();
    } catch (e) {
      toast.error((e as ApiClientError).message);
    } finally {
      setBusy(false);
    }
  };

  if (loading) return <LoadingBlock rows={6} />;
  if (!campaign) return <NoCampaign what="the keyword board" />;
  return (
    <div className="space-y-6">
      <PageHeader title="Keyword board" icon={KeyRound} accent="var(--m-keywords)"
        description="Every keyword the brand owns, classed Winning, Lost, Retention or AI from its position history — rebuilt from Search Console and the rank history whenever new data arrives."
        actions={<><CampaignPicker campaigns={campaigns} campaign={campaign} /><Button variant="outline" onClick={refresh} loading={busy}><RefreshCw /> Refresh positions</Button></>} />

      <Tabs value={String(win)} onValueChange={(v) => setWin(Number(v) === 60 ? 60 : 30)}>
        <TabsList aria-label="Comparison window">
          {WINDOWS.map((w) => {
            const c = state.data?.tabs?.[String(w)];
            return (
              <TabsTrigger key={w} value={String(w)}>
                <CalendarDays /> {w} days
                {c && <span className="ml-1 hidden items-center gap-1 text-[11px] font-semibold tabular sm:inline-flex"><span className="text-emerald-600 dark:text-emerald-400">{c.winning}</span>/<span className="text-rose-600 dark:text-rose-400">{c.lost}</span>/<span>{c.retention}</span></span>}
              </TabsTrigger>
            );
          })}
        </TabsList>
      </Tabs>

      <Async state={state} loading={<LoadingBlock rows={8} />}>
        {(d) => {
          const b = d.board;
          const used = b.cap ? (b.tracked / b.cap) * 100 : 0;
          return (
            <div className="space-y-6 animate-fade-up">
              <div className="grid gap-4 lg:grid-cols-3">
                <Card className="glow-card lg:col-span-2" style={{ "--glow": "var(--m-keywords)" } as React.CSSProperties}>
                  <CardContent className="p-5">
                    <div className="flex flex-wrap items-end justify-between gap-3">
                      <div>
                        <p className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wide text-muted-foreground"><Target className="size-4" style={{ color: "var(--m-keywords)" }} /> Tracked keywords</p>
                        <p className="mt-2 font-display text-3xl font-bold tabular leading-none">{fmtInt(b.tracked)} <span className="text-base font-semibold text-muted-foreground">of {fmtInt(b.cap)}</span></p>
                      </div>
                      <div className="flex flex-wrap gap-1.5">
                        {d.tracked_types.filter((t) => t.kw_type).slice(0, 10).map((t) => <Badge key={t.kw_type} variant="outline">{TYPE_LABEL[t.kw_type] ?? t.kw_type} <b className="tabular text-foreground">{t.n}</b></Badge>)}
                      </div>
                    </div>
                    <Progress className="mt-4" value={used} color="var(--m-keywords)" />
                    <p className="mt-2 text-xs text-muted-foreground">
                      {b.tracked ? `The portfolio keywords first, then the brand's top owned keywords by clicks, up to the cap of ${fmtInt(b.cap)} for this brand.` : "Nothing is tracked yet — the list is filled when the keyword-selection agent runs in the campaign builder."}
                      {" "}{d.campaign.status === "live" ? "The campaign is live: paid rank checks run daily." : "Paid rank checks start only when the campaign is set live; Search Console positions are always used."}
                    </p>
                  </CardContent>
                </Card>
                <Card>
                  <CardContent className="p-5">
                    <p className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wide text-muted-foreground"><Gauge className="size-4" style={{ color: "var(--c3)" }} /> Position data</p>
                    <p className="mt-2 text-sm">{b.as_of ? <>Latest day with data: <b className="tabular">{b.as_of}</b></> : "No ranking data stored yet."}</p>
                    <ul className="mt-2 space-y-1 text-[13px] text-muted-foreground">
                      {d.rank_sources.length ? d.rank_sources.map((r) => <li key={r.source} className="flex justify-between gap-3"><span>{SOURCE_LABEL[r.source] ?? r.source}</span><span className="tabular">{fmtInt(r.n)} rows · to {r.last ?? "—"}</span></li>) : <li>Rank history is empty — Search Console rows are read directly.</li>}
                    </ul>
                    {d.campaign.is_demo && <Badge className="mt-3" variant="muted">Demo brand — synthetic data</Badge>}
                    {!b.tracked && <Button asChild size="sm" variant="brand" className="mt-3"><Link href={withC("/builder")}><Workflow /> Open the campaign builder</Link></Button>}
                  </CardContent>
                </Card>
              </div>

              <StatusBoard w={b} window={b.window} byCluster={b.by_cluster} />

              <Section title="How keywords are classified" icon={SlidersHorizontal} color="var(--c4)" description="The thresholds behind every status on this page. Classification is done in code from position history; a reason is marked evidence only when a check fired on stored data.">
                <Thresholds tolerance={b.tolerance} />
                {b.worded > 0 && <p className="mt-3 text-xs text-muted-foreground">{b.worded} reason{b.worded === 1 ? " was" : "s were"} worded by the keyword analyser&apos;s model and are reused while the keyword&apos;s status and finding are unchanged.</p>}
              </Section>
              <Gaps coverage={{ sources: b.sources, gaps: b.gaps }} />
            </div>
          );
        }}
      </Async>
    </div>
  );
}
