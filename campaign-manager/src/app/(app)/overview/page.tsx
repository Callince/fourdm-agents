"use client";
import * as React from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ArrowRight, BrainCircuit, CheckCircle2, ClipboardList, Filter, LayoutDashboard, Loader2, PlugZap, Plus, Sparkles, Table2, Workflow } from "lucide-react";
import { Card, CardContent } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Async } from "@/components/ui/states";
import { Progress } from "@/components/ui/progress";
import { useShell } from "@/components/shell/app-shell";
import { useApi } from "@/lib/api";
import { ago, cn, compact, money, pct } from "@/lib/utils";

type Overview = {
  brand: { id: string; name: string; is_demo: boolean } | null; llm: { off: boolean; openrouter: boolean; anthropic: boolean }; demo: { state: string; step: string } | null;
  data: { ads: number; spend: number | null; ga4: number; gsc: number; model_status: string | null; model_acc: number | null; scored: number; snap: string | null };
  connections: { ready: number; total: number };
  campaigns: { id: string; name: string; status: string; start_date: string | null; end_date: string | null; budget: { total: number; currency: string }; mediums: number; objective: string; is_demo: boolean; building: boolean; agents_done: number; agents_failed: number; cost_usd: number | null; plan_items: number; plan_total: number | null; plan_leads: number | null; plan_cpl: number | null; sales_conversion_pct: number | null; plan_sales: number | null; plan_cpa: number | null }[];
};

export default function OverviewPage() {
  const [poll, setPoll] = React.useState(0);
  const state = useApi<Overview>("/api/overview", { poll: poll || undefined });
  React.useEffect(() => setPoll(state.data?.demo?.state === "running" || state.data?.campaigns.some((c) => c.building) ? 3000 : 0), [state.data]);
  // The sidebar's brand list loads once. When this page sees a different brand (e.g. the demo brand
  // finished loading in the background), refresh the sidebar — once per brand, so it can never loop.
  const shell = useShell();
  const router = useRouter();
  const synced = React.useRef<string | null | undefined>(undefined);
  const brandId = state.data ? state.data.brand?.id ?? null : undefined;
  React.useEffect(() => {
    if (brandId === undefined || brandId === shell.tenantId || synced.current === brandId) return;
    synced.current = brandId;
    router.refresh();
  }, [brandId, shell.tenantId, router]);
  return (
    <Async state={state}>{(o) => {
      const c = o.campaigns[0];
      const steps = [
        { n: 1, href: c ? `/brief?c=${c.id}` : "/brief", icon: ClipboardList, color: "var(--m-brief)", title: "Campaign brief", body: "Brand, period, geography, competitors, budget, objective, documents and mediums.", done: !!c, state: c ? `${c.mediums} mediums · ${money(c.budget?.total, c.budget?.currency, true)}` : "Not started" },
        { n: 2, href: c ? `/connect?c=${c.id}` : "/connect", icon: PlugZap, color: "var(--m-connect)", title: "Connect accounts", body: "Meta, Meta Ads, Search Console and GA4 — through Windsor.ai, directly, or by sign-in.", done: o.connections.ready > 0 || !!o.brand?.is_demo, state: o.brand?.is_demo ? "Demo data loaded" : `${o.connections.ready} ready` },
        { n: 3, href: c ? `/builder?c=${c.id}` : "/builder", icon: Workflow, color: "var(--m-builder)", title: "Campaign builder", body: "Nine agents study everything and build the media plan.", done: !!c && c.plan_items > 0, state: c ? (c.building ? "Building now" : `${c.agents_done} of 9 agents done`) : "Waiting for a brief" },
      ];
      const next = steps.find((s) => !s.done) ?? steps[2];
      return (
        <div className="space-y-6">
          <section className="hero-gradient relative overflow-hidden rounded-3xl p-6 text-white shadow-xl shadow-violet-500/20 sm:p-9 animate-fade-up">
            <div className="pointer-events-none absolute -right-16 -top-24 size-80 rounded-full bg-white/15 blur-3xl" />
            <div className="pointer-events-none absolute -bottom-24 left-1/3 size-72 rounded-full bg-amber-300/25 blur-3xl" />
            <div className="relative flex flex-col gap-6 lg:flex-row lg:items-end lg:justify-between">
              <div className="max-w-2xl">
                <p className="flex items-center gap-2 text-xs font-bold uppercase tracking-[0.18em] text-white/75"><LayoutDashboard className="size-4" /> {o.brand?.name ?? "Workspace"}{o.brand?.is_demo ? " · demo brand" : ""}</p>
                <h1 className="mt-2 font-display text-3xl font-bold leading-tight sm:text-[40px]">{c ? c.name : "Plan a performance campaign, end to end"}</h1>
                <p className="mt-2 text-white/85">{c ? c.objective || "No objective written yet." : "Brief the campaign, connect the brand's accounts, and nine agents build the paid-media plan — with a live first-party funnel while it runs."}</p>
              </div>
              <div className="flex shrink-0 flex-wrap gap-2">
                <Button asChild size="lg" className="bg-white text-violet-700 shadow-lg hover:bg-white/90"><Link href={next.href}>{next.done ? "Open the builder" : `Step ${next.n}: ${next.title}`} <ArrowRight /></Link></Button>
                <Button asChild size="lg" variant="outline" className="border-white/40 bg-white/10 text-white hover:bg-white/20"><Link href="/brief?new=1"><Plus /> New brief</Link></Button>
              </div>
            </div>
          </section>

          {o.demo?.state === "running" && <div className="flex items-center gap-3 rounded-2xl border bg-secondary/60 p-4 text-sm"><Loader2 className="size-5 animate-spin text-primary" /><p><b>Loading the demo brand</b> — {o.demo.step}. Synthetic data, flowing through the real pipeline.</p></div>}

          <div className="grid gap-4 lg:grid-cols-3">
            {steps.map((s) => (
              <Link key={s.n} href={s.href} className="group">
                <Card className={cn("glow-card h-full transition hover:-translate-y-0.5 hover:shadow-lg", s === next && !s.done && "ring-2 ring-offset-2 ring-offset-background")} style={{ "--glow": s.color, "--tw-ring-color": s.color } as React.CSSProperties}>
                  <CardContent className="flex h-full flex-col gap-3 p-5">
                    <div className="flex items-center justify-between">
                      <span className="grid size-11 place-items-center rounded-2xl text-white shadow-md" style={{ background: s.color }}><s.icon className="size-5" /></span>
                      {s.done ? <CheckCircle2 className="size-6 text-emerald-500" /> : <span className="font-display text-3xl font-bold text-muted-foreground/30">{s.n}</span>}
                    </div>
                    <div><p className="font-display text-lg font-bold">{s.title}</p><p className="mt-0.5 text-sm text-muted-foreground">{s.body}</p></div>
                    <p className="mt-auto flex items-center justify-between text-xs font-semibold" style={{ color: s.color }}>{s.state}<ArrowRight className="size-4 transition group-hover:translate-x-1" /></p>
                  </CardContent>
                </Card>
              </Link>
            ))}
          </div>

          {c && c.plan_items > 0 && (
            <div className="grid gap-4 sm:grid-cols-2">
              {[
                { label: "Overall plan CPL", value: c.plan_cpl ? money(c.plan_cpl, c.budget?.currency) : "—", sub: c.plan_cpl ? `${money(c.plan_total, c.budget?.currency, true)} planned ÷ ${Math.round(c.plan_leads ?? 0).toLocaleString("en-IN")} projected leads` : "No cost-per-lead benchmark in the plan yet", color: "var(--c2)", cta: null as string | null },
                { label: "Overall plan CPA", value: c.plan_cpa ? money(c.plan_cpa, c.budget?.currency) : "—", sub: c.plan_cpa ? `${Math.round(c.plan_sales ?? 0).toLocaleString("en-IN")} projected sales at ${c.sales_conversion_pct}% of leads converting` : "Needs the final sales conversion % of leads", color: "var(--c4)", cta: c.plan_cpa ? null : "Enter the sales conversion %" },
              ].map((k) => (
                <Link key={k.label} href={`/plan?c=${c.id}`}><Card className="glow-card h-full transition hover:shadow-md" style={{ "--glow": k.color, borderLeft: `5px solid ${k.color}` } as React.CSSProperties}><CardContent className="p-5">
                  <p className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">{k.label}</p>
                  <p className="font-display text-3xl font-bold tabular">{k.value}</p>
                  <p className="text-xs text-muted-foreground">{k.sub}</p>
                  {k.cta && <p className="mt-2 inline-flex items-center gap-1 text-xs font-semibold text-primary">{k.cta} <ArrowRight className="size-3.5" /></p>}
                </CardContent></Card></Link>
              ))}
            </div>
          )}

          <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
            {[
              { href: "/plan", icon: Table2, color: "var(--m-plan)", label: "Media plan", value: c?.plan_items ? `${c.plan_items} line items` : "Not built", sub: c?.plan_total ? `${money(c.plan_total, c.budget?.currency, true)} planned` : "Built by the campaign architect" },
              { href: "/funnel", icon: Filter, color: "var(--m-funnel)", label: "Live funnel", value: o.data.snap ? `Updated ${ago(o.data.snap)}` : "No snapshot yet", sub: `${compact(o.data.ga4)} GA4 rows · ${compact(o.data.gsc)} search rows` },
              { href: "/leads", icon: BrainCircuit, color: "var(--m-leads)", label: "Lead classification", value: o.data.model_acc != null ? `${pct(o.data.model_acc)} held-out accuracy` : "No model yet", sub: o.data.model_status ? `Model ${o.data.model_status.replace("_", " ")} · ${compact(o.data.scored)} leads scored` : "Upload the leads sheet to train one" },
              { href: "/connect", icon: PlugZap, color: "var(--m-connect)", label: "Past campaign data", value: o.data.ads ? `${compact(o.data.ads)} ad rows` : "Nothing pulled yet", sub: o.data.spend ? `${money(o.data.spend, c?.budget?.currency, true)} historic spend` : "Connect accounts to pull history" },
            ].map((k) => (
              <Link key={k.label} href={k.href}><Card className="h-full transition hover:shadow-md"><CardContent className="flex items-start gap-3 p-4">
                <span className="grid size-10 shrink-0 place-items-center rounded-xl" style={{ background: `color-mix(in oklab, ${k.color} 15%, transparent)` }}><k.icon className="size-5" style={{ color: k.color }} /></span>
                <div className="min-w-0"><p className="text-xs text-muted-foreground">{k.label}</p><p className="truncate font-display font-bold">{k.value}</p><p className="truncate text-[11px] text-muted-foreground">{k.sub}</p></div>
              </CardContent></Card></Link>
            ))}
          </div>

          {o.campaigns.length > 0 && (
            <section>
              <h2 className="mb-3 font-display text-lg font-bold">Campaigns for this brand</h2>
              <div className="grid gap-3 lg:grid-cols-2">
                {o.campaigns.map((x) => (
                  <Card key={x.id}><CardContent className="space-y-3 p-5">
                    <div className="flex flex-wrap items-start justify-between gap-2">
                      <div className="min-w-0"><p className="truncate font-display font-bold">{x.name}</p><p className="text-xs text-muted-foreground">{x.start_date ?? "?"} → {x.end_date ?? "?"} · {money(x.budget?.total, x.budget?.currency, true)} · {x.mediums} mediums</p></div>
                      <div className="flex gap-1.5">{x.is_demo && <Badge variant="muted">Demo</Badge>}<Badge variant={x.status === "built" ? "success" : x.building ? "info" : "outline"}>{x.building ? "building" : x.status}</Badge></div>
                    </div>
                    <div><div className="mb-1 flex justify-between text-xs text-muted-foreground"><span>Builder</span><span className="tabular">{x.agents_done}/9 agents{x.agents_failed ? ` · ${x.agents_failed} failed` : ""}{x.cost_usd ? ` · $${x.cost_usd.toFixed(2)}` : ""}</span></div><Progress value={(x.agents_done / 9) * 100} color="var(--m-builder)" /></div>
                    <div className="flex flex-wrap gap-2">
                      <Button asChild size="sm" variant="outline"><Link href={`/brief?c=${x.id}`}>Brief</Link></Button>
                      <Button asChild size="sm" variant="outline"><Link href={`/builder?c=${x.id}`}>Builder</Link></Button>
                      <Button asChild size="sm" variant={x.plan_items ? "default" : "outline"} disabled={!x.plan_items}><Link href={`/plan?c=${x.id}`}>Media plan</Link></Button>
                      <Button asChild size="sm" variant="outline"><Link href={`/funnel?c=${x.id}`}>Funnel</Link></Button>
                    </div>
                  </CardContent></Card>
                ))}
              </div>
            </section>
          )}
          {!o.llm.openrouter && !o.llm.anthropic && <p className="flex items-center gap-2 text-xs text-muted-foreground"><Sparkles className="size-4" /> No model key yet — add one in <Link href="/settings" className="font-semibold text-primary underline">Settings</Link> so the agents can write their analysis, not just compute it.</p>}
        </div>
      );
    }}</Async>
  );
}
