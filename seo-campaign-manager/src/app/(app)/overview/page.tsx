"use client";
import * as React from "react";
import Link from "next/link";
import { Activity, ArrowRight, Bell, CheckCircle2, ClipboardList, KeyRound, LayoutDashboard, ListChecks, Loader2, PlugZap, Plus, Sparkles, Workflow } from "lucide-react";
import { Card, CardContent } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Async } from "@/components/ui/states";
import { Progress } from "@/components/ui/progress";
import { useApi } from "@/lib/api";
import { ago, cn, compact } from "@/lib/utils";

type Overview = {
  brand: { name: string; is_demo: boolean } | null; llm: { off: boolean; openrouter: boolean; anthropic: boolean }; demo: { state: string; step: string } | null; agents_total?: number;
  data: { ga4: number; gsc: number; crawl: number; tracked: number; snap: string | null; alerts: number };
  connections: { ready: number; total: number };
  campaigns: { id: string; name: string; status: string; start_date: string | null; end_date: string | null; scope: number; competitors: number; objective: string; is_demo: boolean; building: boolean; agents_done: number; agents_failed: number; agents_skipped: number; cost_usd: number | null; plan_items: number; plan_done: number; tracked: number }[];
};

export default function OverviewPage() {
  const [poll, setPoll] = React.useState(0);
  const state = useApi<Overview>("/api/overview", { poll: poll || undefined });
  React.useEffect(() => setPoll(state.data?.demo?.state === "running" || state.data?.campaigns.some((c) => c.building) ? 3000 : 0), [state.data]);
  return (
    <Async state={state}>{(o) => {
      const c = o.campaigns[0];
      const total = o.agents_total ?? 22;
      const steps = [
        { n: 1, href: c ? `/brief?c=${c.id}` : "/brief", icon: ClipboardList, color: "var(--m-brief)", title: "Campaign brief", body: "Brand, site, period, geography, competitors, objective, capacity, documents and SEO scope.", done: !!c, state: c ? `${c.scope} scope items · ${c.competitors} competitors` : "Not started" },
        { n: 2, href: c ? `/connect?c=${c.id}` : "/connect", icon: PlugZap, color: "var(--m-connect)", title: "Connect accounts", body: "Search Console and GA4 through Windsor.ai, plus DataForSEO, Ahrefs and Apify for organic data.", done: o.connections.ready > 0 || !!o.brand?.is_demo, state: o.brand?.is_demo ? "Demo data loaded" : `${o.connections.ready} ready` },
        { n: 3, href: c ? `/builder?c=${c.id}` : "/builder", icon: Workflow, color: "var(--m-builder)", title: "Campaign builder", body: "Twenty-two agents study everything and build the SEO campaign and work plan.", done: !!c && c.plan_items > 0, state: c ? (c.building ? "Building now" : `${c.agents_done} of ${total - c.agents_skipped} agents done`) : "Waiting for a brief" },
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
                <p className="mt-2 text-white/85">{c ? c.objective || "No objective written yet." : "Brief the campaign, connect Search Console, GA4 and the organic data tools, and twenty-two agents build the SEO campaign — then track it live while it runs."}</p>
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

          <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
            {[
              { href: "/plan", icon: ListChecks, color: "var(--m-plan)", label: "Work plan & change document", value: c?.plan_items ? `${c.plan_items} line items` : "Not built", sub: c?.plan_items ? `${c.plan_done} done · recommend-only, for your team to carry out` : "Built by the campaign architect" },
              { href: "/keywords", icon: KeyRound, color: "var(--m-keywords)", label: "Keyword board", value: o.data.tracked ? `${o.data.tracked.toLocaleString("en-IN")} keywords tracked` : "No keywords yet", sub: "Winning · Lost · Retention · AI — 30 and 60 days" },
              { href: "/live", icon: Activity, color: "var(--m-live)", label: "Live dashboard", value: o.data.snap ? `Updated ${ago(o.data.snap)}` : "No snapshot yet", sub: `${compact(o.data.gsc)} Search Console rows · ${compact(o.data.ga4)} GA4 rows` },
              { href: "/live", icon: Bell, color: "var(--c7)", label: "Open alerts", value: o.data.alerts ? `${o.data.alerts} to look at` : "None", sub: `${compact(o.data.crawl)} site pages crawled` },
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
                      <div className="min-w-0"><p className="truncate font-display font-bold">{x.name}</p><p className="text-xs text-muted-foreground">{x.start_date ?? "?"} → {x.end_date ?? "?"} · {x.scope} scope items · {x.tracked.toLocaleString("en-IN")} keywords tracked</p></div>
                      <div className="flex gap-1.5">{x.is_demo && <Badge variant="muted">Demo</Badge>}<Badge variant={x.status === "built" || x.status === "live" ? "success" : x.building ? "info" : "outline"}>{x.building ? "building" : x.status}</Badge></div>
                    </div>
                    <div><div className="mb-1 flex justify-between text-xs text-muted-foreground"><span>Builder</span><span className="tabular">{x.agents_done}/{total - x.agents_skipped} agents{x.agents_failed ? ` · ${x.agents_failed} failed` : ""}{x.cost_usd ? ` · $${x.cost_usd.toFixed(2)}` : ""}</span></div><Progress value={(x.agents_done / Math.max(1, total - x.agents_skipped)) * 100} color="var(--m-builder)" /></div>
                    <div className="flex flex-wrap gap-2">
                      <Button asChild size="sm" variant="outline"><Link href={`/brief?c=${x.id}`}>Brief</Link></Button>
                      <Button asChild size="sm" variant="outline"><Link href={`/builder?c=${x.id}`}>Builder</Link></Button>
                      <Button asChild size="sm" variant={x.plan_items ? "default" : "outline"} disabled={!x.plan_items}><Link href={`/plan?c=${x.id}`}>Work plan</Link></Button>
                      <Button asChild size="sm" variant="outline"><Link href={`/keywords?c=${x.id}`}>Keywords</Link></Button>
                      <Button asChild size="sm" variant="outline"><Link href={`/live?c=${x.id}`}>Live</Link></Button>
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
