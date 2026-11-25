"use client";
import * as React from "react";
import { AlertTriangle, CalendarClock, Clock, Gauge, Handshake, Inbox, PlugZap, Settings2, Store } from "lucide-react";
import { toast } from "sonner";
import { useShell } from "@/components/shell/app-shell";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { BarList, Chart } from "@/components/ui/charts";
import { Field, Input } from "@/components/ui/form";
import { Async, EmptyState, LoadingBlock } from "@/components/ui/states";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Tip } from "@/components/ui/tooltip";
import { api, useApi, type ApiClientError } from "@/lib/api";
import { cn, dateShort, fmt, pct } from "@/lib/utils";
import { CsvImport } from "./csv-import";
import { DealerLinks, Reminders } from "./dealer-links";
import { OutcomeInbox } from "./inbox";
import { LearningLoop } from "./learning-loop";
import { WebhookCard } from "./webhook-card";
import { HEALTH, type CoverageData } from "./types";

/**
 * Leads → Outcomes. Outcome coverage as a first-class health metric, the learning loop, per-dealer
 * close-out links (copy / WhatsApp / rotate / revoke), the overdue list, and the two bulk channels
 * (DMS webhook, CSV import) plus the inbox for outcomes that matched no lead.
 */
export function OutcomesTab({ onOpenLead, refreshSignal = 0 }: { onOpenLead?: (id: string) => void; refreshSignal?: number }) {
  const shell = useShell();
  const role = (shell?.tenants.find((t) => t.id === shell.tenantId)?.role ?? "viewer") as "admin" | "analyst" | "dealer_ops" | "viewer";
  const brand = shell?.tenants.find((t) => t.id === shell.tenantId)?.name ?? "Brand";
  const canAct = role !== "viewer";
  const state = useApi<CoverageData>("/api/outcomes/coverage", { poll: 60000 });
  const { reload } = state;
  const [sub, setSub] = React.useState("coverage");

  React.useEffect(() => {
    if (refreshSignal) reload();
  }, [refreshSignal, reload]);

  return (
    <Async state={state} loading={<LoadingBlock rows={8} />}>
      {(d) => {
        const h = HEALTH[d.totals.health];
        return (
          <div className="flex flex-col gap-4">
            <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
              <Kpi icon={Handshake} label="Outcome coverage" tone={h.color} alert={d.totals.health === "critical"}
                value={<span style={{ color: d.totals.health === "ok" ? undefined : h.color }}>{pct(d.totals.coverage, 0)}</span>}
                sub={<>{d.totals.covered}/{d.totals.eligible} leads &gt; {d.settings.coverageDays}d · <Badge variant={h.variant}>{h.label}</Badge></>}
                tip={`${d.totals.definition} Window: the last ${d.settings.windowDays} days. ${d.totals.unassigned} never reached a dealer and aren't counted.${d.totals.benchmarkNote ? ` ${d.totals.benchmarkNote}` : " Benchmarks uses the same definition."}`} />
              <Kpi icon={AlertTriangle} label="Overdue close-outs" tone="#e11d48" value={fmt(d.totals.overdue)} alert={d.totals.overdue > 0 && d.totals.health !== "ok"}
                sub={`${d.dealers.filter((x) => x.overdue > 0).length} dealers owe updates`} />
              <Kpi icon={Gauge} label="Learned this month" tone="var(--c5)" value={fmt(d.thisMonth.total)}
                sub={`${d.thisMonth.dealerLink} dealer link · ${d.thisMonth.webhook} DMS · ${d.thisMonth.csv} CSV · ${d.thisMonth.app} app`} />
              <Kpi icon={Clock} label="Freshness" tone="var(--c6)" value={d.totals.freshnessDays == null ? "—" : `${fmt(d.totals.freshnessDays, 0)} days`}
                sub="median enquiry → outcome recorded" tip="How long after the enquiry the outcome reaches us (last 90 days). Faster = the model learns from recent behaviour." />
            </div>

            {(d.totals.health === "warning" || d.totals.health === "critical") && (
              <div className={cn("flex flex-wrap items-center justify-between gap-3 rounded-xl border px-4 py-3 text-sm", d.totals.health === "critical" ? "border-rose-500/40 bg-rose-500/5" : "border-amber-500/40 bg-amber-500/5")}>
                <p className="flex items-center gap-2">
                  <AlertTriangle className={cn("size-4 shrink-0", d.totals.health === "critical" ? "text-rose-600" : "text-amber-600")} />
                  <span>Only <b>{pct(d.totals.coverage, 0)}</b> of mature leads have an outcome (target ≥ {pct(d.settings.warnBelow, 0)}). The scoring model and Brand Uplift learn from these — chase the dealers who owe the most.</span>
                </p>
                {canAct && <Button size="sm" onClick={() => setSub("dealers")}><Store />Send reminders</Button>}
              </div>
            )}

            <Tabs value={sub} onValueChange={setSub}>
              <TabsList>
                <TabsTrigger value="coverage"><Gauge />Coverage</TabsTrigger>
                <TabsTrigger value="dealers"><Store />Dealers &amp; links</TabsTrigger>
                <TabsTrigger value="connect"><PlugZap />DMS &amp; CSV</TabsTrigger>
                <TabsTrigger value="inbox"><Inbox />Inbox{d.inboxPending ? <Badge variant="warning" className="ml-0.5">{d.inboxPending}</Badge> : null}</TabsTrigger>
              </TabsList>

              <TabsContent value="coverage" className="flex flex-col gap-4">
                {/* One definition, stated where the number is read — Benchmarks uses the same one. */}
                <p className="text-xs text-muted-foreground">
                  <b className="text-foreground">How coverage is counted:</b> {d.totals.definition}
                  {d.totals.benchmarkNote ? ` ${d.totals.benchmarkNote}` : " The peer benchmark in Benchmarks uses the same definition."}
                </p>
                <LearningLoop d={d} />
                <div className="grid gap-4 xl:grid-cols-[1fr_380px]">
                  <Card>
                    <CardHeader>
                      <CardTitle>Coverage by enquiry week</CardTitle>
                      <CardDescription>Share of each week&apos;s dealer leads with a recorded outcome. Weeks younger than {d.settings.coverageDays} days are still maturing.</CardDescription>
                    </CardHeader>
                    <CardContent>
                      <Chart spec={{
                        type: "bar", unit: "%", height: 240, x: "label",
                        data: d.trend.map((w) => ({ label: `${dateShort(w.week)}${w.mature ? "" : " ·"}`, mature: w.mature ? Math.round((w.coverage ?? 0) * 1000) / 10 : null, maturing: w.mature ? null : Math.round((w.coverage ?? 0) * 1000) / 10 })),
                        series: [{ key: "mature", label: "Coverage", color: "var(--m-leads)" }, { key: "maturing", label: "Still maturing", color: "var(--c8)" }],
                      }} />
                    </CardContent>
                  </Card>
                  <Card>
                    <CardHeader>
                      <CardTitle>By region</CardTitle>
                      <CardDescription>Coverage of mature leads per dealer region.</CardDescription>
                    </CardHeader>
                    <CardContent>
                      {d.regions.length ? (
                        <BarList unit="%" max={100} color="var(--m-leads)" items={d.regions.map((r) => ({ label: r.region, value: Math.round((r.coverage ?? 0) * 100), sub: `${r.covered}/${r.eligible} · ${r.overdue} overdue` }))} />
                      ) : (
                        <EmptyState icon={Gauge} title="No mature leads yet" body={`Coverage starts counting once leads are ${d.settings.coverageDays} days old.`} />
                      )}
                    </CardContent>
                  </Card>
                </div>
                <OverdueList d={d} onOpenLead={onOpenLead} />
              </TabsContent>

              <TabsContent value="dealers" className="flex flex-col gap-4">
                <DealerLinks dealers={d.dealers} brand={brand} warnBelow={d.settings.warnBelow} criticalBelow={d.settings.criticalBelow} alertAt={d.settings.dealerOverdueAlert} canManage={canAct} onChanged={reload} />
                {d.reminders && <Reminders items={d.reminders} onCreateLink={() => toast.info("Create the dealer's close-out link in the table above first.")} />}
              </TabsContent>

              <TabsContent value="connect" className="flex flex-col gap-4">
                <CsvImport canImport={canAct} onImported={reload} />
                <WebhookCard />
                {role === "admin" && <OutcomeSettingsCard onSaved={reload} />}
              </TabsContent>

              <TabsContent value="inbox">
                <OutcomeInbox canAct={canAct} onChanged={reload} />
              </TabsContent>
            </Tabs>
          </div>
        );
      }}
    </Async>
  );
}

function Kpi({ icon: Icon, label, value, sub, tone, alert, tip }: {
  icon: React.ComponentType<{ className?: string; style?: React.CSSProperties }>; label: string; value: React.ReactNode; sub?: React.ReactNode; tone: string; alert?: boolean; tip?: string;
}) {
  const body = (
    <Card className={cn("h-full p-4", alert && "border-rose-500/40")}>
      <div className="flex items-center gap-2">
        <Icon className="size-4" style={{ color: tone }} />
        <p className="text-[12.5px] font-semibold text-muted-foreground">{label}</p>
      </div>
      <p className="mt-1.5 font-display text-2xl font-bold tabular tracking-tight">{value}</p>
      {sub && <div className="mt-0.5 text-xs text-muted-foreground">{sub}</div>}
    </Card>
  );
  return tip ? <Tip content={tip}><div>{body}</div></Tip> : body;
}

function OverdueList({ d, onOpenLead }: { d: CoverageData; onOpenLead?: (id: string) => void }) {
  const [all, setAll] = React.useState(false);
  const rows = all ? d.overdue : d.overdue.slice(0, 12);
  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2"><CalendarClock className="size-4 text-m-leads" />Overdue close-outs</CardTitle>
        <CardDescription>Leads older than {d.settings.coverageDays} days with no won/lost yet — oldest first. Open one to record the outcome, or send the dealer their link.</CardDescription>
      </CardHeader>
      <CardContent>
        {d.overdue.length === 0 ? (
          <EmptyState icon={Handshake} title="Nothing overdue" body="Every mature lead has an outcome. Keep dealer links active so it stays that way." />
        ) : (
          <>
            <ul className="flex flex-col divide-y">
              {rows.map((l) => (
                <li key={l.id}>
                  <button type="button" onClick={() => onOpenLead?.(l.id)} className="flex w-full items-center justify-between gap-3 py-2.5 text-left hover:bg-muted/40">
                    <div className="min-w-0">
                      <p className="truncate font-semibold">{l.name ?? "Unnamed lead"} <span className="font-normal text-muted-foreground">· {l.status.replace(/_/g, " ")}</span></p>
                      <p className="truncate text-xs text-muted-foreground">{[l.productInterest, l.city, l.dealerName].filter(Boolean).join(" · ")}</p>
                    </div>
                    <Badge variant={l.ageDays > d.settings.coverageDays * 2 ? "danger" : "warning"}>{l.ageDays}d</Badge>
                  </button>
                </li>
              ))}
            </ul>
            {d.overdue.length > 12 && (
              <Button variant="ghost" size="sm" className="mt-2" onClick={() => setAll(!all)}>{all ? "Show fewer" : `Show all ${d.overdue.length}`}</Button>
            )}
          </>
        )}
      </CardContent>
    </Card>
  );
}

type Settings = { coverageDays: number; windowDays: number; warnBelow: number; criticalBelow: number; dealerOverdueAlert: number; portalTtlDays: number };

function OutcomeSettingsCard({ onSaved }: { onSaved: () => void }) {
  const s = useApi<Settings>("/api/outcomes/settings");
  const [f, setF] = React.useState<Record<keyof Settings, string> | null>(null);
  const [saving, setSaving] = React.useState(false);
  const [err, setErr] = React.useState<ApiClientError | null>(null);
  const cur = f ?? (s.data ? {
    coverageDays: String(s.data.coverageDays), windowDays: String(s.data.windowDays), warnBelow: String(Math.round(s.data.warnBelow * 100)),
    criticalBelow: String(Math.round(s.data.criticalBelow * 100)), dealerOverdueAlert: String(s.data.dealerOverdueAlert), portalTtlDays: String(s.data.portalTtlDays),
  } : null);

  async function save(e: React.FormEvent) {
    e.preventDefault();
    if (!cur) return;
    setSaving(true);
    setErr(null);
    try {
      await api.put("/api/outcomes/settings", {
        coverageDays: Number(cur.coverageDays), windowDays: Number(cur.windowDays), warnBelow: Number(cur.warnBelow) / 100, criticalBelow: Number(cur.criticalBelow) / 100,
        dealerOverdueAlert: Number(cur.dealerOverdueAlert), portalTtlDays: Number(cur.portalTtlDays),
      });
      toast.success("Outcome settings saved");
      setF(null);
      s.reload();
      onSaved();
    } catch (e2) {
      setErr(e2 as ApiClientError);
    } finally {
      setSaving(false);
    }
  }
  const input = (k: keyof Settings, label: string, hint: string, suffix: string) => (
    <Field label={label} hint={hint} error={err?.fields?.[k]}>
      <div className="flex items-center gap-2">
        <Input type="number" inputMode="numeric" className="max-w-28" value={cur?.[k] ?? ""} onChange={(e) => setF({ ...cur!, [k]: e.target.value })} />
        <span className="text-sm text-muted-foreground">{suffix}</span>
      </div>
    </Field>
  );
  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2"><Settings2 className="size-4 text-m-leads" />Coverage settings</CardTitle>
        <CardDescription>When a lead should have an outcome, and when to raise an alert.</CardDescription>
      </CardHeader>
      <CardContent>
        <Async state={s} loading={<LoadingBlock rows={3} />}>
          {() => (
            <form onSubmit={save} className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
              {input("coverageDays", "Outcome due after", "A lead older than this counts toward coverage.", "days")}
              {input("windowDays", "Look back", "Older leads drop out of the metric.", "days")}
              {input("dealerOverdueAlert", "Alert per dealer at", "Overdue close-outs before a dealer alert.", "leads")}
              {input("warnBelow", "Warning below", "Nightly warning when coverage is under this.", "%")}
              {input("criticalBelow", "Critical below", "Critical alert under this.", "%")}
              {input("portalTtlDays", "Close-out links last", "New and rotated links expire after this.", "days")}
              {err && !err.fields && <p className="text-sm text-destructive sm:col-span-2 lg:col-span-3">{err.message}</p>}
              <div className="sm:col-span-2 lg:col-span-3"><Button type="submit" loading={saving} disabled={!f}>Save settings</Button></div>
            </form>
          )}
        </Async>
      </CardContent>
    </Card>
  );
}
