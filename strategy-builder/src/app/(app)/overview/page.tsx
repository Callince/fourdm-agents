"use client";
import * as React from "react";
import Link from "next/link";
import { ArrowRight, Building2, CheckCircle2, ClipboardList, Cpu, FileText, LayoutDashboard, Swords, Workflow } from "lucide-react";
import { PageHeader } from "@/components/page-header";
import { Card, CardContent } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { ErrorState, LoadingBlock } from "@/components/ui/states";
import { useApi } from "@/lib/api";
import { CampaignPicker, useCampaign } from "@/lib/campaign";

type Agent = { key: string; label: string; group: string; in_scope: boolean; status: string; cost_usd: number | null; ms: number | null };
type State = { building: boolean; agents: Agent[]; llm: { off: boolean; openrouter: boolean; anthropic: boolean }; tools: { apify: boolean; dataforseo: boolean }; algo: { platforms: number; pointers: number } | null };
const GROUPS = ["Understand", "Intelligence", "Strategy builders", "Final strategy"];
const COLOR: Record<string, string> = { Understand: "var(--c6)", Intelligence: "var(--c3)", "Strategy builders": "var(--c1)", "Final strategy": "var(--c5)" };

export default function OverviewPage() {
  const { campaign, campaignId, campaigns, loading, error, reload } = useCampaign();
  const state = useApi<State>(campaignId ? `/api/builder?c=${campaignId}` : null, { poll: 20000 });
  if (error) return <ErrorState error={error} onRetry={reload} />;
  if (loading) return <LoadingBlock rows={5} />;
  const d = state.data;
  const steps = [
    { n: 1, href: "/brief", icon: ClipboardList, color: "var(--m-brief)", title: "Strategy brief", body: "One brand or a group of up to five. Names are enough — websites, profiles and competitors are found and verified.", done: !!campaign },
    { n: 2, href: "/builder", icon: Workflow, color: "var(--m-builder)", title: "Strategy builder", body: "Sixteen agents research, audit, benchmark and write. Watch each one work, re-run any of them.", done: !!d?.agents.some((a) => a.status === "done") },
    { n: 3, href: "/strategy", icon: FileText, color: "var(--m-plan)", title: "Strategy & reports", body: "The consolidated strategy, every document, the action plan and the Word, PowerPoint and Excel files.", done: !!d?.agents.some((a) => a.key === "overall" && a.status === "done") },
  ];
  return (
    <div>
      <PageHeader icon={LayoutDashboard} accent="var(--m-overview)" title={campaign ? campaign.brand : "Strategy Builder"}
        description={campaign ? `${campaign.is_group ? `A group of ${campaign.brands.length} brands: ${campaign.brands.map((b) => b.name).join(", ")}` : campaign.category || "Brand strategy"}${campaign.geography ? ` · ${campaign.geography}` : ""}${campaign.start_date ? ` · ${campaign.start_date} to ${campaign.end_date}` : ""}` : "From a brief to a researched, written brand strategy."}
        actions={campaign ? <CampaignPicker campaigns={campaigns} campaign={campaign} /> : <Button asChild variant="brand"><Link href="/brief"><ClipboardList /> Start a strategy brief</Link></Button>} />
      <div className="grid gap-4 lg:grid-cols-3">
        {steps.map((s) => (
          <Link key={s.n} href={campaign && s.n > 1 ? `${s.href}?c=${campaign.id}` : s.href} className="group">
            <Card className="glow-card h-full transition hover:-translate-y-0.5" style={{ "--glow": s.color } as React.CSSProperties}><CardContent className="flex h-full flex-col gap-3 p-5">
              <div className="flex items-center gap-3">
                <span className="grid size-11 place-items-center rounded-2xl text-white shadow-lg" style={{ background: s.color }}><s.icon className="size-5" /></span>
                <p className="font-display text-lg font-bold"><span className="mr-1.5 text-muted-foreground tabular">{s.n}</span>{s.title}</p>
                {s.done && <CheckCircle2 className="ml-auto size-5 text-emerald-500" />}
              </div>
              <p className="flex-1 text-sm text-muted-foreground">{s.body}</p>
              <span className="inline-flex items-center gap-1 text-sm font-semibold" style={{ color: s.color }}>Open <ArrowRight className="size-4 transition group-hover:translate-x-0.5" /></span>
            </CardContent></Card>
          </Link>
        ))}
      </div>
      {campaign && d && (
        <div className="mt-5 grid gap-4 lg:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
          <Card><CardContent className="p-5">
            <div className="flex flex-wrap items-center gap-2"><h2 className="font-display text-base font-bold">The agent network</h2>{d.building && <Badge variant="info"><span className="pulse-dot size-1.5 rounded-full bg-current" /> Building now</Badge>}<span className="ml-auto text-sm text-muted-foreground tabular">{d.agents.filter((a) => a.status === "done").length} of {d.agents.filter((a) => a.in_scope).length} finished</span></div>
            <div className="mt-4 grid gap-4 sm:grid-cols-2">
              {GROUPS.map((g) => (
                <div key={g}>
                  <p className="text-[10px] font-bold uppercase tracking-wider" style={{ color: COLOR[g] }}>{g}</p>
                  <ul className="mt-1.5 space-y-1">
                    {d.agents.filter((a) => a.group === g).map((a) => (
                      <li key={a.key} className="flex items-center gap-2 text-sm">
                        <span className="size-2 shrink-0 rounded-full" style={{ background: a.status === "done" ? "var(--c5)" : a.status === "running" ? "var(--c6)" : a.status === "error" ? "var(--c7)" : "var(--muted-foreground)", opacity: a.status === "idle" || a.status === "skipped" ? 0.35 : 1 }} />
                        <span className={a.status === "skipped" ? "text-muted-foreground line-through" : ""}>{a.label}</span>
                        <span className="ml-auto text-[11px] text-muted-foreground">{a.status === "idle" ? "not run" : a.status}</span>
                      </li>
                    ))}
                  </ul>
                </div>
              ))}
            </div>
          </CardContent></Card>
          <Card><CardContent className="space-y-3 p-5 text-sm">
            <h2 className="font-display text-base font-bold">What this brief has to work with</h2>
            <p className="flex items-center gap-2"><Building2 className="size-4 text-[var(--c6)]" />{campaign.brands.length} brand{campaign.brands.length === 1 ? "" : "s"}{campaign.is_group ? " in one group" : ""}</p>
            <p className="flex items-center gap-2"><Swords className="size-4 text-[var(--c7)]" />{campaign.competitors.length} competitor{campaign.competitors.length === 1 ? "" : "s"} on the brief{campaign.find_competitors ? " — the rest are found and verified" : ""}</p>
            <p className="flex items-center gap-2"><Cpu className="size-4 text-[var(--m-keywords)]" />{d.algo ? `${d.algo.pointers.toLocaleString("en-IN")} algorithm pointers on ${d.algo.platforms} platforms` : "Algorithm knowledge loads on the first run"}</p>
            <div className="flex flex-wrap gap-1.5 pt-1">
              <Badge variant={d.llm.anthropic ? "success" : "warning"}>Anthropic {d.llm.anthropic ? "connected" : "no key"}</Badge>
              <Badge variant={d.llm.openrouter ? "success" : "warning"}>OpenRouter {d.llm.openrouter ? "connected" : "no key"}</Badge>
              <Badge variant={d.tools.apify ? "success" : "warning"}>Apify {d.tools.apify ? "connected" : "no token"}</Badge>
              <Badge variant={d.tools.dataforseo ? "success" : "muted"}>DataForSEO {d.tools.dataforseo ? "connected" : "optional"}</Badge>
            </div>
            <Button asChild variant="outline" size="sm"><Link href="/settings">Keys and models</Link></Button>
          </CardContent></Card>
        </div>
      )}
    </div>
  );
}
