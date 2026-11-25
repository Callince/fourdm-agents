"use client";
import * as React from "react";
import { Brain, Clock, Flame, Handshake, Inbox, KanbanSquare, Plus, ShieldCheck, Store, Target, Trophy } from "lucide-react";
import { PageHeader } from "@/components/page-header";
import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/states";
import { Sparkline } from "@/components/ui/charts";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Tip } from "@/components/ui/tooltip";
import { useApi, type ApiState } from "@/lib/api";
import { cn, fmt, pct } from "@/lib/utils";
import { BoardTab } from "./_c/board";
import { LeadDrawer } from "./_c/drawer";
import { LeaderboardTab } from "./_c/leaderboard";
import { DealersTab } from "./_c/dealers";
import { ModelTab } from "./_c/model";
import { NewLeadDialog } from "./_c/dialogs";
import { ParkedBanner } from "./_c/reroute";
import { OutcomesTab } from "@/components/outcomes/outcomes-tab";
import { useRole, type Dealer } from "./_c/shared";

type Stats = {
  byStatus: Record<string, number>; byBand: Record<string, number>; todayCount: number; yesterdayCount: number; hotWaiting: number; overdueNow: number;
  escalatedToBrand: number; sla: { measured: number; met: number; compliance: number | null }; medianFirstResponseMins: number | null;
  outcomes: number; winRate30d: number | null; daily: { day: string; n: number; hot: number }[]; parked: Record<string, number>; products: string[];
};

function Kpi({ icon: Icon, label, value, sub, tone, spark, alert, tip }: {
  icon: React.ComponentType<{ className?: string; style?: React.CSSProperties }>; label: string; value: React.ReactNode; sub?: React.ReactNode; tone: string; spark?: number[]; alert?: boolean; tip?: string;
}) {
  const body = (
    <Card className={cn("relative h-full overflow-hidden p-4", alert && "border-rose-500/40")}>
      <div className="flex items-center gap-2">
        <Icon className="size-4" style={{ color: tone }} />
        <p className="text-[12.5px] font-semibold text-muted-foreground">{label}</p>
      </div>
      <p className={cn("mt-1.5 font-display text-2xl font-bold tabular tracking-tight", alert && "text-rose-600 dark:text-rose-400")}>{value}</p>
      {spark && spark.length > 1 ? <div className="mt-1"><Sparkline data={spark} color={tone} height={24} /></div> : null}
      {sub && <p className="mt-0.5 truncate text-xs text-muted-foreground">{sub}</p>}
    </Card>
  );
  return tip ? <Tip content={tip}><div>{body}</div></Tip> : body;
}

function KpiStrip({ stats }: { stats: ApiState<Stats> }) {
  const s = stats.data;
  if (!s) {
    if (stats.error) return <p className="rounded-xl border border-destructive/30 bg-destructive/5 px-4 py-2.5 text-sm">Couldn&apos;t load lead KPIs — {stats.error.message}</p>;
    return <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">{[0, 1, 2, 3].map((i) => <Skeleton key={i} className="h-[112px] rounded-2xl" />)}</div>;
  }
  const delta = s.todayCount - s.yesterdayCount;
  return (
    <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
      <Kpi icon={Inbox} label="New today" value={fmt(s.todayCount)} tone="var(--m-leads)" spark={s.daily.map((d) => d.n)} sub={`${delta >= 0 ? "+" : ""}${delta} vs yesterday · 14-day trend`} />
      <Kpi
        icon={Flame} label="Hot leads waiting" value={fmt(s.hotWaiting)} tone="#e11d48" alert={s.hotWaiting > 0}
        sub={s.overdueNow ? `${s.overdueNow} overdue · ${s.escalatedToBrand} escalated to brand` : "none overdue"}
        tip="Hot leads not yet contacted by a dealer"
      />
      <Kpi icon={ShieldCheck} label="SLA compliance · 30d" value={pct(s.sla.compliance, 0)} tone="var(--c5)" sub={`${s.sla.met} of ${s.sla.measured} contacted in time`} tip="Share of assigned leads first contacted before the dealer's SLA deadline" />
      <Kpi icon={Clock} label="Median first response" value={s.medianFirstResponseMins == null ? "—" : s.medianFirstResponseMins >= 90 ? `${fmt(s.medianFirstResponseMins / 60, 1)}h` : `${fmt(s.medianFirstResponseMins)}m`} tone="var(--c6)" sub={`enquiry → first contact · win rate ${pct(s.winRate30d, 0)}`} />
    </div>
  );
}

export default function LeadsPage() {
  const { canMove } = useRole();
  const [tab, setTab] = React.useState("board");
  const [open, setOpen] = React.useState<string | null>(null);
  const [adding, setAdding] = React.useState(false);
  const [signal, setSignal] = React.useState(0);
  const stats = useApi<Stats>("/api/leads/stats", { poll: 10000 });
  const dealers = useApi<{ items: Dealer[] }>("/api/dealers", { poll: 60000 });

  // Deep link: /leads?lead=<id> (alerts and the Overview page link here).
  React.useEffect(() => {
    const sp = new URLSearchParams(window.location.search);
    const id = sp.get("lead");
    // eslint-disable-next-line react-hooks/set-state-in-effect -- one-time read of the URL (external) after hydration
    if (id && /^[0-9a-f-]{36}$/i.test(id)) setOpen(id);
    const t = sp.get("tab");
    if (t && ["board", "leaderboard", "dealers", "model", "outcomes"].includes(t)) setTab(t);
  }, []);
  const openLead = React.useCallback((id: string | null) => {
    setOpen(id);
    const url = new URL(window.location.href);
    if (id) url.searchParams.set("lead", id);
    else url.searchParams.delete("lead");
    window.history.replaceState(null, "", url.toString());
  }, []);

  const { reload: reloadStats } = stats;
  const { reload: reloadDealers } = dealers;
  const changed = React.useCallback(() => {
    reloadStats();
    reloadDealers();
    setSignal((n) => n + 1);
  }, [reloadStats, reloadDealers]);

  const productList = stats.data?.products ?? [];
  const parked = Object.values(stats.data?.parked ?? {}).reduce((a, b) => a + b, 0);

  return (
    <div className="flex flex-col gap-5">
      <PageHeader
        title="Lead Intelligence"
        description="Every enquiry scored twice — what they said and what they did — routed to the right dealer and chased until someone calls."
        icon={Target}
        accent="var(--m-leads)"
        actions={canMove ? <Button onClick={() => setAdding(true)}><Plus />Add lead</Button> : undefined}
        className="mb-0"
      />
      <KpiStrip stats={stats} />
      {parked > 0 && <ParkedBanner parked={stats.data!.parked} onChanged={changed} />}
      <Tabs value={tab} onValueChange={setTab}>
        <TabsList>
          <TabsTrigger value="board"><KanbanSquare />Board</TabsTrigger>
          <TabsTrigger value="leaderboard"><Trophy />Leaderboard</TabsTrigger>
          <TabsTrigger value="dealers"><Store />Dealers</TabsTrigger>
          <TabsTrigger value="model"><Brain />Scoring model</TabsTrigger>
          <TabsTrigger value="outcomes"><Handshake />Outcomes</TabsTrigger>
        </TabsList>
        <TabsContent value="board"><BoardTab dealers={dealers.data?.items ?? []} onOpen={openLead} refreshSignal={signal} onChanged={changed} /></TabsContent>
        <TabsContent value="leaderboard"><LeaderboardTab /></TabsContent>
        <TabsContent value="dealers"><DealersTab state={dealers} onChanged={changed} /></TabsContent>
        <TabsContent value="model"><ModelTab onRetrained={changed} /></TabsContent>
        <TabsContent value="outcomes"><OutcomesTab onOpenLead={openLead} refreshSignal={signal} /></TabsContent>
      </Tabs>
      <LeadDrawer key={open ?? "closed"} id={open} onClose={() => openLead(null)} dealers={dealers.data?.items ?? []} onChanged={changed} />
      <NewLeadDialog open={adding} onOpenChange={setAdding} products={productList} onCreated={(id) => { changed(); openLead(id); }} />
    </div>
  );
}
