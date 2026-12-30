"use client";
import * as React from "react";
import Link from "next/link";
import { toast } from "sonner";
import { ArrowRight, ClipboardList, Database, FlaskConical, LayoutDashboard, LineChart, Loader2, PlugZap, Search, Workflow } from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Async, EmptyState, ErrorState, LoadingBlock } from "@/components/ui/states";
import { Scorecard } from "@/components/measure/scorecard";
import { PageHeader } from "@/components/page-header";
import { api, useApi, type ApiClientError } from "@/lib/api";
import { OBJECTIVES } from "@/lib/audit";
import { fmtInt } from "@/lib/utils";
import { useIsClient, useShell } from "@/components/shell/app-shell";

type Coverage = { table: "ad_rows" | "ga4_rows" | "gsc_rows"; label: string; rows: number; from: string | null; to: string | null };
type Overview = {
  brand: { name: string; is_demo: boolean } | null;
  demo: { state: "running" | "error" | "ready" | "empty" | "none"; step: string | null; error: string | null; tenant_id: string | null; name: string | null; ad_rows: number | null; active: boolean; can_load: boolean };
  brief: { id: string; name: string; brand: string; objective_type: string; start_date: string | null; end_date: string | null; days: number | null; is_demo: boolean; building: boolean; updated_at: string } | null;
  stages: { done: number; total: number };
  data: Coverage[];
};

const day = (iso: string | null) => (iso ? new Date(iso + "T00:00:00Z").toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" }) : "not set");
const objectiveLabel = (k: string) => OBJECTIVES.find((o) => o.key === k)?.label ?? k;
const ICON = { ad_rows: LineChart, ga4_rows: Database, gsc_rows: Search } as const;
const READS = { ad_rows: ["/performance", "Campaigns & spend"], ga4_rows: ["/journeys", "Website movement"], gsc_rows: ["/seo", "SEO achievements"] } as const;
const COLOR = { ad_rows: "var(--c1)", ga4_rows: "var(--c2)", gsc_rows: "var(--c5)" } as const;

function DemoCard({ o, onLoad, onOpen, busy }: { o: Overview; onLoad: () => void; onOpen: () => void; busy: boolean }) {
  const d = o.demo;
  if (d.active && d.state === "ready") return null;
  if (d.state === "running")
    return <div className="flex items-center gap-3 rounded-2xl border bg-secondary/60 p-4 text-sm" aria-live="polite"><Loader2 className="size-5 shrink-0 animate-spin text-primary" /><p><b>Loading the demo brand</b>{d.step ? ` — ${d.step}` : ""}. Synthetic data is being written; this takes a minute or two.</p></div>;
  if (d.state === "error")
    return <ErrorState compact error={`The demo brand could not be loaded: ${d.error}`} onRetry={d.can_load ? onLoad : undefined} />;
  if (d.state === "ready")
    return (
      <div className="flex flex-wrap items-center gap-3 rounded-2xl border bg-card p-4 text-sm">
        <FlaskConical className="size-5 shrink-0 text-[var(--c4)]" />
        <p className="min-w-0 flex-1"><b>The demo brand{d.name ? `, ${d.name},` : ""} is loaded</b> — <span className="tabular">{fmtInt(d.ad_rows)}</span> synthetic ad rows.</p>
        <Button variant="outline" size="sm" onClick={onOpen} loading={busy}>Open the demo brand <ArrowRight /></Button>
      </div>
    );
  // "none" (no demo brand yet) or "empty" (the brand exists but holds no data)
  return (
    <div className="flex flex-wrap items-center gap-3 rounded-2xl border border-dashed bg-card p-4 text-sm">
      <span className="grid size-10 shrink-0 place-items-center rounded-xl" style={{ background: "color-mix(in oklab, var(--c4) 15%, transparent)" }}><FlaskConical className="size-5 text-[var(--c4)]" /></span>
      <div className="min-w-0 flex-1">
        <p className="font-semibold">{d.state === "empty" ? "The demo brand exists but holds no data" : "Try the app with the demo brand"}</p>
        <p className="text-xs text-muted-foreground">Voltra Motors is a synthetic electric-scooter brand with twelve ad campaigns, GA4, Search Console, organic social and a lead sheet. It is always labelled as demo data and never calls a paid service.{!d.can_load ? " Only an agency admin can load it." : ""}</p>
      </div>
      <Button variant="outline" onClick={onLoad} loading={busy} disabled={!d.can_load}><FlaskConical /> Load the demo brand</Button>
    </div>
  );
}

export default function OverviewPage() {
  const [poll, setPoll] = React.useState(0);
  const state = useApi<Overview>("/api/overview", { poll: poll || undefined });
  const [busy, setBusy] = React.useState(false);
  const client = useIsClient(), shell = useShell();
  React.useEffect(() => setPoll(state.data?.demo?.state === "running" || state.data?.brief?.building ? 3000 : 0), [state.data]);

  async function loadDemo() {
    setBusy(true);
    try {
      await api.post("/api/overview/demo");
      toast.success("Loading the demo brand", { description: "This takes a minute or two. The page follows the progress." });
      setPoll(3000);
      state.reload();
    } catch (e) {
      toast.error((e as ApiClientError).message, { description: (e as ApiClientError).hint });
    } finally {
      setBusy(false);
    }
  }
  async function openDemo() {
    const id = state.data?.demo.tenant_id;
    if (!id) return;
    setBusy(true);
    try {
      await api.post("/api/me/tenant", { tenantId: id });
      window.location.assign("/overview");
    } catch (e) {
      toast.error((e as ApiClientError).message, { description: (e as ApiClientError).hint });
      setBusy(false);
    }
  }

  return (
    <>
      <PageHeader title="Overview" icon={LayoutDashboard} accent="var(--m-overview)" description="One place for the brand: campaigns and spend, funnel fill, website audience, brand connect and SEO achievements for the period you choose." />
      <Async state={state} loading={<LoadingBlock rows={6} />}>{(o) => {
        const b = o.brief;
        const q = b ? `?c=${b.id}` : "";
        const links = [
          { href: `/brief${q}`, icon: ClipboardList, color: "var(--m-brief)", title: "1 · Measurement brief", body: "The brand, the measurement window, the objective, the KPIs promised, brand terms, platforms and competitors." },
          { href: `/connect${q}`, icon: PlugZap, color: "var(--m-connect)", title: "2 · Connect accounts", body: "Meta Ads, Google Ads, GA4, Search Console, organic social and the CRM." },
          { href: `/builder${q}`, icon: Workflow, color: "var(--m-builder)", title: "3 · Refresh data", body: `Brief, ingest and features — ${o.stages.done} of ${o.stages.total} stages finished for this brief.` },
        ];
        return (
          <div className="space-y-6">
            {/* The demo prompt is for trying the app: not on a real brand's overview once one exists, never for a client. */}
            {!client && (o.brand?.is_demo || !shell.tenants.some((t) => !t.isDemo)) && <DemoCard o={o} onLoad={loadDemo} onOpen={openDemo} busy={busy} />}

            {b && o.stages.done > 0 && <Scorecard />}

            <Card>
              <CardHeader>
                <CardTitle className="flex flex-wrap items-center gap-2">Active brief {o.brand?.is_demo && <Badge variant="info">demo brand</Badge>}{b?.building && <Badge variant="info">data refresh running</Badge>}</CardTitle>
                <CardDescription>{o.brand ? o.brand.name : "No brand in this workspace yet."}</CardDescription>
              </CardHeader>
              <CardContent>
                {b ? (
                  <dl className="grid gap-4 sm:grid-cols-3">
                    <div><dt className="text-xs text-muted-foreground">Brand</dt><dd className="font-display text-lg font-semibold">{b.brand}</dd><dd className="text-xs text-muted-foreground">{b.name}</dd></div>
                    <div><dt className="text-xs text-muted-foreground">Measurement window</dt><dd className="font-display text-lg font-semibold tabular">{day(b.start_date)} → {day(b.end_date)}</dd><dd className="text-xs text-muted-foreground tabular">{b.days != null && b.days > 0 ? `${b.days} days` : "no window set"}</dd></div>
                    <div><dt className="text-xs text-muted-foreground">Objective</dt><dd className="font-display text-lg font-semibold">{objectiveLabel(b.objective_type)}</dd></div>
                  </dl>
                ) : (
                  <EmptyState icon={ClipboardList} title="No measurement brief yet" body="Write the brief first: every page works on a brief."
                    action={client ? undefined : <Button asChild variant="brand"><Link href="/brief">Write the brief <ArrowRight /></Link></Button>} />
                )}
              </CardContent>
            </Card>

            <section>
              <h2 className="mb-3 font-display text-base font-semibold">Data coverage</h2>
              {o.brand ? (
                <div className="grid gap-3 sm:grid-cols-3">
                  {o.data.map((d) => {
                    const Icon = ICON[d.table];
                    return (
                      <Card key={d.table} className="group relative transition hover:shadow-md">
                        <CardContent className="p-5">
                          <div className="flex items-center gap-2.5">
                            <span className="grid size-9 shrink-0 place-items-center rounded-xl" style={{ background: `color-mix(in oklab, ${COLOR[d.table]} 15%, transparent)` }}><Icon className="size-[18px]" style={{ color: COLOR[d.table] }} /></span>
                            <p className="min-w-0 flex-1 text-sm font-semibold">{d.rows > 0 ? <Link href={`${READS[d.table][0]}${q}`} title={`Open ${READS[d.table][1]}`} className="after:absolute after:inset-0 after:rounded-2xl after:content-['']">{d.label}</Link> : d.label}</p>
                            {d.rows > 0 && <ArrowRight aria-hidden className="size-4 text-muted-foreground transition group-hover:translate-x-0.5" />}
                          </div>
                          <p className="mt-3 font-display text-2xl font-bold tabular">{fmtInt(d.rows)} <span className="text-sm font-medium text-muted-foreground">rows</span></p>
                          <p className="mt-1 text-xs text-muted-foreground tabular">{d.rows > 0 ? `${day(d.from)} → ${day(d.to)}` : "Nothing stored yet"}</p>
                        </CardContent>
                      </Card>
                    );
                  })}
                </div>
              ) : (
                <EmptyState icon={Database} title="No data yet" body="Data appears here once a brand has connected accounts and a pull has run." />
              )}
            </section>

            {/* The set-up steps open staff pages; a client has none of them. */}
            {!client && <section className="grid gap-3 md:grid-cols-3">
              {links.map((s) => (
                <Link key={s.href} href={s.href} className="group rounded-2xl border bg-card p-5 transition hover:bg-muted/50">
                  <span className="grid size-10 place-items-center rounded-xl" style={{ background: `color-mix(in oklab, ${s.color} 15%, transparent)` }}><s.icon className="size-5" style={{ color: s.color }} /></span>
                  <p className="mt-3 flex items-center gap-1.5 font-display text-base font-semibold">{s.title} <ArrowRight className="size-4 opacity-0 transition group-hover:opacity-100" /></p>
                  <p className="mt-1 text-sm text-muted-foreground">{s.body}</p>
                </Link>
              ))}
            </section>}
          </div>
        );
      }}</Async>
    </>
  );
}
