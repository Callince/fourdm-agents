"use client";
import * as React from "react";
import Link from "next/link";
import { AlertTriangle, ArrowRight, BarChart3, CheckCircle2, Download, FileCheck2, Gauge, KeyRound, Layers, PenLine, PlugZap, ShieldCheck, UserCheck, Workflow } from "lucide-react";
import { Card, CardContent } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { EmptyState, ErrorState, Skeleton } from "@/components/ui/states";
import type { ApiState } from "@/lib/api";
import type { CampaignLite } from "@/lib/campaign";
import { HUMAN_PASS, scoreColor } from "@/lib/content";
import { cn } from "@/lib/utils";

export type OverviewCampaign = CampaignLite & {
  kind_label: string; unit: string; building: boolean; agents_in_scope: number; agents_done: number; agents_failed: number; cost_usd: number | null;
  written: number; scored: number; passed: number; average_score: number | null; human_score: number | null; words: number;
};
export type Overview = {
  brand: { name: string; is_demo: boolean } | null;
  llm: { off?: boolean; openrouter: boolean; anthropic: boolean };
  connections: { ready: number; total: number };
  campaigns: OverviewCampaign[];
  agents_total?: number;
};

const score = (v: number | null) => (v == null ? "—" : String(Math.round(v)));
const plural = (n: number, unit: string) => `${n.toLocaleString("en-IN")} ${unit}${n === 1 ? "" : "s"}`;

function Stat({ icon: Icon, color, label, value, sub, valueColor, href }: { icon: React.ComponentType<{ className?: string; style?: React.CSSProperties }>; color: string; label: string; value: React.ReactNode; sub?: React.ReactNode; valueColor?: string; href?: string }) {
  const inner = (
    <Card className={cn("h-full", href && "transition hover:shadow-md")}>
      <CardContent className="flex items-start gap-3 p-4">
        <span className="grid size-10 shrink-0 place-items-center rounded-xl" style={{ background: `color-mix(in oklab, ${color} 15%, transparent)` }}><Icon className="size-5" style={{ color }} /></span>
        <div className="min-w-0">
          <p className="text-xs text-muted-foreground">{label}</p>
          <p className="truncate font-display text-lg font-bold tabular" style={valueColor ? { color: valueColor } : undefined}>{value}</p>
          {sub && <p className="text-[11px] text-muted-foreground">{sub}</p>}
        </div>
      </CardContent>
    </Card>
  );
  return href ? <Link href={href}>{inner}</Link> : inner;
}

/** Where the selected brief stands, and the next step of the flow. */
export function StatusStrip({ state, campaignId, withC }: { state: ApiState<Overview>; campaignId: string; withC: (url: string) => string }) {
  if (state.loading && !state.data)
    return <div className="mb-6 grid gap-4 sm:grid-cols-2 xl:grid-cols-4" aria-busy="true" aria-label="Loading the status of this brief">{Array.from({ length: 8 }).map((_, i) => <Skeleton key={i} className="h-[76px] rounded-2xl" />)}</div>;
  if (state.error && !state.data) return <ErrorState className="mb-6" error={state.error} onRetry={state.reload} />;
  const o = state.data;
  if (!o) return null;
  const c = o.campaigns.find((x) => x.id === campaignId);
  if (!c) return <EmptyState className="mb-6" title="No status for this brief yet" body="The brief is saved, but its status could not be found for the current brand. Reload to try again." />;
  const noKey = !o.llm.openrouter && !o.llm.anthropic;
  const steps = [
    { href: "/connect", icon: PlugZap, color: "var(--m-connect)", title: "Connect accounts", body: "Search Console, GA4 and the brand's social profiles. Optional, but recommended.", done: o.connections.ready > 0, optional: true, state: o.connections.ready > 0 ? `${o.connections.ready} ready` : "Optional — nothing connected" },
    { href: "/builder", icon: Workflow, color: "var(--m-builder)", title: "Content builder", body: "The agents study the brief and write the outputs.", done: c.agents_done > 0, optional: false, state: c.building ? "Building now" : `${c.agents_done} of ${c.agents_in_scope} agents done` },
    { href: "/score", icon: Gauge, color: "var(--c4)", title: "Content score", body: "Every output scored, with its human score.", done: c.scored > 0, optional: false, state: c.scored ? `${c.scored} scored` : "Nothing scored yet" },
    { href: "/downloads", icon: Download, color: "var(--m-plan)", title: "Downloads", body: "Take the written outputs away as files.", done: c.written > 0, optional: false, state: c.written ? `${plural(c.written, "output")} written` : "Nothing written yet" },
    { href: "/reports", icon: BarChart3, color: "var(--m-funnel)", title: "Reports", body: "What was written and how it scored.", done: c.scored > 0, optional: false, state: c.scored ? "Scores to report on" : "Waiting for scored outputs" },
  ];
  const next = steps.find((s) => !s.done && !s.optional);
  return (
    <div className="mb-6 space-y-5 animate-fade-up">
      {noKey && (
        <div role="alert" className="flex items-start gap-3 rounded-2xl border border-amber-500/40 bg-amber-500/10 p-4">
          <AlertTriangle className="mt-0.5 size-5 shrink-0 text-amber-600 dark:text-amber-300" />
          <p className="text-sm font-semibold">No model key saved — content cannot be written. Add one in <Link href="/settings" className="text-primary underline">Settings → Keys</Link>.</p>
        </div>
      )}
      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <Stat icon={PenLine} color="var(--m-overview)" label="Kind of content" value={c.kind_label} sub={`${plural(c.outputs_count, c.unit)} wanted`} />
        <Stat icon={Workflow} color="var(--m-builder)" label="Agents done" value={`${c.agents_done} of ${c.agents_in_scope}`} sub={c.building ? "Building now" : c.agents_failed ? `${c.agents_failed} failed` : "in scope for this kind of content"} />
        <Stat icon={Layers} color="var(--m-plan)" label="Outputs written" value={`${c.written} of ${c.outputs_count}`} sub={c.words ? `${c.words.toLocaleString("en-IN")} words in all` : "Written by the content builder"} />
        <Stat icon={ShieldCheck} color="var(--c5)" label="Passed the final gate" value={c.scored ? `${c.passed} of ${c.scored}` : "—"} sub={c.scored ? `${c.scored} of ${c.written} scored` : "Nothing scored yet"} />
        <Stat icon={FileCheck2} color="var(--c4)" label="Average content score" value={score(c.average_score)} valueColor={scoreColor(c.average_score)} sub="Out of 100, across scored outputs" />
        <Stat icon={UserCheck} color="var(--c6)" label="Human score" value={score(c.human_score)} valueColor={scoreColor(c.human_score)} sub={`Average · pass mark ${HUMAN_PASS}`} />
        <Stat icon={KeyRound} color="var(--m-settings)" label="Model keys" href="/settings"
          value={<span className="flex flex-wrap gap-1.5 pt-0.5"><Badge variant={o.llm.openrouter ? "success" : "muted"}>OpenRouter {o.llm.openrouter ? "saved" : "not set"}</Badge><Badge variant={o.llm.anthropic ? "success" : "muted"}>Anthropic {o.llm.anthropic ? "saved" : "not set"}</Badge></span>}
          sub={o.llm.off ? "Model calls are switched off on this server" : noKey ? "Add a key in Settings → Keys" : undefined} />
        <Stat icon={PlugZap} color="var(--m-connect)" label="Connections" href={withC("/connect")} value={o.connections.total ? `${o.connections.ready} of ${o.connections.total} ready` : "None yet"} sub={o.connections.total ? "Open Connect accounts" : "Optional: Search Console, GA4, social"} />
      </div>

      <section aria-labelledby="next-steps">
        <h2 id="next-steps" className="mb-3 font-display text-lg font-bold">What to do next</h2>
        <ol className="grid gap-3 sm:grid-cols-2 xl:grid-cols-5">
          <li className="sr-only">Content brief: saved</li>
          {steps.map((s, i) => (
            <li key={s.href}>
              <Link href={withC(s.href)} className="group block h-full" aria-current={s === next ? "step" : undefined}>
                <Card className={cn("glow-card h-full transition hover:-translate-y-0.5 hover:shadow-lg", s === next && "ring-2 ring-offset-2 ring-offset-background")} style={{ "--glow": s.color, "--tw-ring-color": s.color } as React.CSSProperties}>
                  <CardContent className="flex h-full flex-col gap-2.5 p-4">
                    <div className="flex items-center justify-between">
                      <span className="grid size-9 place-items-center rounded-xl text-white shadow-md" style={{ background: s.color }}><s.icon className="size-[18px]" /></span>
                      {s.done ? <CheckCircle2 className="size-5 text-emerald-500" aria-label="Done" /> : <span className="font-display text-2xl font-bold text-muted-foreground/30">{i + 2}</span>}
                    </div>
                    <div>
                      <p className="flex flex-wrap items-center gap-1.5 font-display font-bold">{s.title}{s.optional && !s.done && <Badge variant="muted">Optional</Badge>}{s === next && <Badge variant="brand">Next</Badge>}</p>
                      <p className="mt-0.5 text-xs text-muted-foreground">{s.body}</p>
                    </div>
                    <p className="mt-auto flex items-center justify-between gap-2 text-xs font-semibold" style={{ color: s.color }}>{s.state}<ArrowRight className="size-4 shrink-0 transition group-hover:translate-x-1" /></p>
                  </CardContent>
                </Card>
              </Link>
            </li>
          ))}
        </ol>
      </section>
    </div>
  );
}
