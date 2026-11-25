"use client";
import * as React from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { AlertTriangle, ArrowDownRight, ArrowUpRight, BellRing, CheckCircle2, Info, LayoutDashboard, Loader2, Plus, Sparkles, X, FlaskConical, Building2 } from "lucide-react";
import { toast } from "sonner";
import { PageHeader } from "@/components/page-header";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Async, EmptyState, Skeleton } from "@/components/ui/states";
import { BarList, Chart, Funnel, Sparkline } from "@/components/ui/charts";
import { api, useApi } from "@/lib/api";
import { ago, cn, compact, fmtInt, pct } from "@/lib/utils";
import { useShell } from "@/components/shell/app-shell";
import { NewBrandDialog } from "@/components/shell/new-brand";
import { IntelligenceStrip } from "@/components/overview/intelligence";

type Kpi = { key: string; label: string; value: number | null; prev: number | null; unit: "count" | "%"; spark: number[]; hint: string; href: string };
type Alert = { id: string; kind: string; severity: "critical" | "warning" | "info"; title: string; detail: string; link: string };
type Overview = {
  range: { days: number };
  kpis: Kpi[];
  trend: { label: string; sessions: number; conversions: number }[];
  channels: { label: string; value: number; conv: number }[];
  stages: { label: string; value: number }[];
  recentLeads: { id: string; name: string; city: string; product_interest: string; status: string; combined_score: number | null; score_band: string | null; created_at: string; dealer: string | null }[];
  alerts: Alert[];
  lastRollupAt: string | null;
};

const RANGES = [7, 30, 60, 90];
const KPI_COLORS = ["var(--c1)", "var(--c2)", "var(--c4)", "var(--c7)", "var(--c5)", "var(--c3)"];
const BAND: Record<string, string> = { hot: "danger", warm: "warning", cool: "info", cold: "muted" };

function KpiCard({ k, i }: { k: Kpi; i: number }) {
  const v = k.unit === "%" ? pct(k.value) : k.value != null && k.value >= 10000 ? compact(k.value) : fmtInt(k.value);
  const delta = k.value != null && k.prev != null && k.prev !== 0 ? (k.unit === "%" ? k.value - k.prev : (k.value - k.prev) / k.prev) : null;
  const up = (delta ?? 0) >= 0;
  return (
    <Link href={k.href} className="group">
      <Card className="relative h-full overflow-hidden p-5 transition hover:-translate-y-0.5 hover:shadow-lg animate-fade-up" style={{ animationDelay: `${i * 40}ms` }}>
        <div className="absolute inset-x-0 top-0 h-1" style={{ background: KPI_COLORS[i] }} />
        <p className="text-[13px] font-semibold text-muted-foreground">{k.label}</p>
        <div className="mt-2 flex items-end justify-between gap-2">
          <p className="font-display text-3xl font-bold tabular tracking-tight">{v}</p>
          {delta != null && (
            <span className={cn("mb-1 inline-flex items-center gap-0.5 rounded-full px-1.5 py-0.5 text-xs font-bold", up ? "bg-emerald-500/12 text-emerald-600 dark:text-emerald-300" : "bg-rose-500/12 text-rose-600 dark:text-rose-300")}>
              {up ? <ArrowUpRight className="size-3.5" /> : <ArrowDownRight className="size-3.5" />}
              {k.unit === "%" ? `${(Math.abs(delta) * 100).toFixed(1)} pts` : `${(Math.abs(delta) * 100).toFixed(0)}%`}
            </span>
          )}
        </div>
        <div className="mt-3">{k.spark.length > 1 ? <Sparkline data={k.spark} color={KPI_COLORS[i]} /> : <p className="h-9 pt-2 text-xs text-muted-foreground">{k.hint}</p>}</div>
        {k.spark.length > 1 && <p className="mt-1 truncate text-xs text-muted-foreground">{k.hint}</p>}
      </Card>
    </Link>
  );
}

function Alerts({ alerts, onDismiss }: { alerts: Alert[]; onDismiss: (id: string) => void }) {
  if (!alerts.length)
    return (
      <div className="flex items-center gap-3 rounded-2xl border border-emerald-500/25 bg-emerald-500/5 p-4 text-sm">
        <CheckCircle2 className="size-5 text-emerald-600 dark:text-emerald-400" />
        <span><b>All clear.</b> No SLA breaches, consent drift or sync failures right now.</span>
      </div>
    );
  return (
    <ul className="grid gap-2">
      {alerts.map((a) => {
        const Icon = a.severity === "info" ? Info : AlertTriangle;
        const tone = a.severity === "critical" ? "border-rose-500/30 bg-rose-500/5" : a.severity === "warning" ? "border-amber-500/30 bg-amber-500/5" : "border-sky-500/25 bg-sky-500/5";
        const ic = a.severity === "critical" ? "text-rose-600 dark:text-rose-400" : a.severity === "warning" ? "text-amber-600 dark:text-amber-400" : "text-sky-600 dark:text-sky-400";
        const stored = /^[0-9a-f-]{36}$/.test(a.id);
        return (
          <li key={a.id} className={cn("flex items-start gap-3 rounded-2xl border p-3.5", tone)}>
            <Icon className={cn("mt-0.5 size-5 shrink-0", ic)} />
            <div className="min-w-0 flex-1">
              <p className="text-sm font-semibold">{a.title}</p>
              {a.detail && <p className="mt-0.5 text-sm text-muted-foreground">{a.detail}</p>}
            </div>
            {a.link && <Button asChild size="sm" variant="outline"><Link href={a.link}>Open</Link></Button>}
            {stored && <button onClick={() => onDismiss(a.id)} className="rounded-lg p-1.5 text-muted-foreground hover:bg-muted" aria-label="Dismiss"><X className="size-4" /></button>}
          </li>
        );
      })}
    </ul>
  );
}

function NoBrand() {
  const router = useRouter();
  const shell = useShell();
  const me = useApi<{ demo: { state: string; error?: string } }>("/api/me", { poll: 3000 });
  const [open, setOpen] = React.useState(false);
  const demo = me.data?.demo;
  React.useEffect(() => {
    if (demo?.state === "done") router.refresh();
  }, [demo?.state, router]);
  async function loadDemo() {
    try {
      await api.post("/api/demo");
      me.reload();
    } catch (e) {
      toast.error((e as Error).message);
    }
  }
  if (demo?.state === "running")
    return (
      <Card className="mx-auto mt-10 max-w-xl p-10 text-center">
        <Loader2 className="mx-auto size-10 animate-spin text-primary" />
        <h2 className="mt-5 font-display text-2xl font-bold">Preparing your demo brand…</h2>
        <p className="mt-2 text-muted-foreground">Generating a year of consented traffic for Voltra Motors — festival seasons, dealer outcomes, search visibility and mentions — then running it through the real Rollup Engine and lead scoring. This takes about a minute.</p>
      </Card>
    );
  return (
    <div className="mx-auto mt-6 max-w-3xl">
      <PageHeader title={`Welcome, ${shell.user.name.split(" ")[0]}`} description="Add your first brand to start collecting consented first-party data — or explore with a fully populated demo brand." icon={LayoutDashboard} />
      <div className="grid gap-4 sm:grid-cols-2">
        <Card className="p-6">
          <span className="grid size-11 place-items-center rounded-2xl bg-secondary"><Building2 className="size-5 text-primary" /></span>
          <h3 className="mt-4 font-display text-lg font-semibold">Add a real brand</h3>
          <p className="mt-1 text-sm text-muted-foreground">Connect a domain via CNAME, pick the events to track, and we'll generate the consent notice for you.</p>
          <Button className="mt-5" variant="brand" onClick={() => setOpen(true)} disabled={shell.user.role !== "agency_admin"}><Plus /> Add brand</Button>
        </Card>
        <Card className="p-6">
          <span className="grid size-11 place-items-center rounded-2xl bg-secondary"><FlaskConical className="size-5 text-primary" /></span>
          <h3 className="mt-4 font-display text-lg font-semibold">Explore the demo</h3>
          <p className="mt-1 text-sm text-muted-foreground">A sample EV brand with visitors, segments, dealer leads and outcomes — every screen populated.</p>
          <Button className="mt-5" variant="outline" onClick={loadDemo} disabled={shell.user.role !== "agency_admin"}><Sparkles /> Load demo brand</Button>
          {demo?.state === "failed" && <p className="mt-3 text-sm text-destructive">Demo failed: {demo.error}</p>}
        </Card>
      </div>
      <NewBrandDialog open={open} onOpenChange={setOpen} />
    </div>
  );
}

export default function OverviewPage() {
  const shell = useShell();
  const [days, setDays] = React.useState(30);
  const state = useApi<Overview>(shell.tenantId ? `/api/overview?days=${days}` : null, { poll: 60000 });
  if (!shell.tenantId) return <NoBrand />;
  const brand = shell.tenants.find((t) => t.id === shell.tenantId);

  async function dismiss(id: string) {
    try {
      await api.del(`/api/alerts/${id}`);
      state.reload();
    } catch (e) {
      toast.error((e as Error).message);
    }
  }

  return (
    <>
      <PageHeader
        title={<>Command center <span className="text-muted-foreground font-medium">· {brand?.name}</span></>}
        description="The pulse of your audience and your dealer network, from one consented data layer."
        icon={LayoutDashboard}
        accent="var(--m-overview)"
        actions={
          <div className="flex items-center gap-1 rounded-xl bg-muted p-1" role="radiogroup" aria-label="Date range">
            {RANGES.map((r) => (
              <button key={r} role="radio" aria-checked={days === r} onClick={() => setDays(r)}
                className={cn("rounded-lg px-3 py-1.5 text-sm font-semibold transition", days === r ? "bg-card shadow-sm" : "text-muted-foreground hover:text-foreground")}>
                {r}d
              </button>
            ))}
          </div>
        }
      />
      <Async
        state={state}
        loading={
          <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
            {Array.from({ length: 6 }).map((_, i) => <Skeleton key={i} className="h-40 rounded-2xl" />)}
          </div>
        }
      >
        {(d) => (
          <div className="flex flex-col gap-6">
            <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
              {d.kpis.map((k, i) => <KpiCard key={k.key} k={k} i={i} />)}
            </div>

            <IntelligenceStrip />

            <section>
              <div className="mb-3 flex items-center gap-2">
                <BellRing className="size-4 text-muted-foreground" />
                <h2 className="font-display text-lg font-semibold">Alerts</h2>
                {d.alerts.length > 0 && <Badge variant="danger">{d.alerts.length}</Badge>}
              </div>
              <Alerts alerts={d.alerts} onDismiss={dismiss} />
            </section>

            <div className="grid gap-4 lg:grid-cols-3">
              <Card className="lg:col-span-2">
                <CardHeader>
                  <CardTitle>Traffic & conversions</CardTitle>
                  <CardDescription>Daily sessions and sessions that ended in an enquiry{d.lastRollupAt ? ` · rollups updated ${ago(d.lastRollupAt)}` : ""}</CardDescription>
                </CardHeader>
                <CardContent>
                  {d.trend.length ? (
                    <Chart spec={{ type: "area", data: d.trend, x: "label", series: [{ key: "sessions", label: "Sessions" }, { key: "conversions", label: "Conversions", color: "var(--c2)" }], height: 260 }} />
                  ) : (
                    <EmptyState title="No traffic in this period" body="Install the SDK on your site or open the demo site to generate events." action={<Button asChild size="sm" variant="outline"><Link href="/settings?tab=install">Install tracking</Link></Button>} />
                  )}
                </CardContent>
              </Card>
              <Card>
                <CardHeader>
                  <CardTitle>Audience funnel</CardTitle>
                  <CardDescription>Visitors who reached each stage or went further</CardDescription>
                </CardHeader>
                <CardContent>
                  {d.stages.length ? <Funnel steps={d.stages.map((s) => ({ label: s.label[0].toUpperCase() + s.label.slice(1), value: s.value }))} /> : <EmptyState title="No visitor profiles yet" />}
                </CardContent>
              </Card>
            </div>

            <div className="grid gap-4 lg:grid-cols-2">
              <Card>
                <CardHeader>
                  <CardTitle>Channels</CardTitle>
                  <CardDescription>Sessions by first-touch source, with enquiries</CardDescription>
                </CardHeader>
                <CardContent>
                  {d.channels.length ? (
                    <BarList items={d.channels.map((c) => ({ label: c.label === "(none)" ? "direct" : c.label, value: c.value, sub: `${c.conv} enquiries · ${c.value ? ((c.conv / c.value) * 100).toFixed(1) : 0}%` }))} color="var(--c1)" />
                  ) : (
                    <EmptyState title="No channel data yet" />
                  )}
                </CardContent>
              </Card>
              <Card>
                <CardHeader className="flex-row items-center justify-between">
                  <div>
                    <CardTitle>Latest leads</CardTitle>
                    <CardDescription>Scored and routed in real time</CardDescription>
                  </div>
                  <Button asChild size="sm" variant="ghost"><Link href="/leads">Open board</Link></Button>
                </CardHeader>
                <CardContent>
                  {d.recentLeads.length ? (
                    <ul className="divide-y">
                      {d.recentLeads.map((l) => (
                        <li key={l.id} className="flex items-center gap-3 py-2.5">
                          <span className="grid size-10 shrink-0 place-items-center rounded-full text-sm font-bold tabular" style={{ background: "color-mix(in oklab, var(--m-leads) 14%, transparent)", color: "var(--m-leads)" }}>
                            {l.combined_score != null ? Math.round(l.combined_score) : "–"}
                          </span>
                          <div className="min-w-0 flex-1">
                            <p className="truncate text-sm font-semibold">{l.name ?? "Unnamed"} <span className="font-normal text-muted-foreground">· {l.city ?? "—"}</span></p>
                            <p className="truncate text-xs text-muted-foreground">{l.product_interest ?? "—"} · {l.dealer ?? "unassigned"} · {ago(l.created_at)}</p>
                          </div>
                          {l.score_band && <Badge variant={BAND[l.score_band] as "danger"}>{l.score_band}</Badge>}
                        </li>
                      ))}
                    </ul>
                  ) : (
                    <EmptyState title="No leads yet" body="Leads appear here as soon as one arrives — from a form on your site, a WhatsApp or lead-ads webhook, or a CSV import." />
                  )}
                </CardContent>
              </Card>
            </div>
          </div>
        )}
      </Async>
    </>
  );
}
