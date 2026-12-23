"use client";
import * as React from "react";
import Link from "next/link";
import { Activity, AlertTriangle, Filter, GitBranch, Layers, Loader2, MousePointerClick, RotateCcw, Sparkles, Target, Users, Users2, Workflow } from "lucide-react";
import { PageHeader } from "@/components/page-header";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Select } from "@/components/ui/form";
import { EmptyState, ErrorState, LoadingBlock } from "@/components/ui/states";
import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/table";
import { BarList } from "@/components/ui/charts";
import { useApi } from "@/lib/api";
import { CampaignPicker, NoCampaign, useCampaign } from "@/lib/campaign";
import { ago, cn } from "@/lib/utils";
import { DepthBanner, FunnelChart, Kpi, PathSankey, PLATFORM_LABEL, SegmentExplorer, TierBars, cnt, pctD, type FunnelData, type PathsData, type Segment, type Tiers } from "./parts";

type Finding = { code: string; severity: "info" | "good" | "watch" | "poor"; text: string };
type Audience = {
  campaign: { id: string; name: string; brand: string; currency: string; is_demo: boolean }; running: boolean; ran: boolean; finished_at?: string | null; mode?: string | null;
  gate?: { passed?: boolean; reason?: string; checks?: { check: string; passed: boolean; note?: string }[] } | null;
  depth?: "aggregate" | "user_level"; depth_note?: string;
  filters?: { platforms: string[]; campaigns: { entity_key: string; platform: string; campaign: string; audience_type: string }[]; audiences: string[] };
  tiers?: Tiers; funnel?: FunnelData; paths?: PathsData; segments?: Segment[];
  overlap?: { a: string; b: string; pct: number | null; rule: string | null; basis: string }[]; overlap_basis?: string; overlap_threshold_pct?: number;
  attribution?: { available: boolean; method?: string; note?: string; reason?: string; channels?: { channel: string; removal_effect: number | null; ga4_share: number | null }[] };
  lookalike?: { status: string; auc: number | null; converters: number | null; method?: string; note?: string; minimum_rule?: string; drivers?: { feature: string; direction: string; importance: number }[] };
  reading?: string; findings?: Finding[]; coverage?: { sources: string[]; gaps: string[] };
};

const SEV: Record<Finding["severity"], { variant: "info" | "success" | "warning" | "danger"; label: string }> = { info: { variant: "info", label: "note" }, good: { variant: "success", label: "good" }, watch: { variant: "warning", label: "watch" }, poor: { variant: "danger", label: "problem" } };

function Section({ icon: Icon, color, title, description, children, right }: { icon: React.ComponentType<{ className?: string; style?: React.CSSProperties }>; color: string; title: string; description?: React.ReactNode; children: React.ReactNode; right?: React.ReactNode }) {
  return (
    <Card>
      <CardHeader className="flex flex-col gap-2 sm:flex-row sm:items-start sm:justify-between">
        <div className="flex items-start gap-3">
          <span className="grid size-9 shrink-0 place-items-center rounded-xl" style={{ background: `color-mix(in oklab, ${color} 15%, transparent)` }}><Icon className="size-4.5" style={{ color }} /></span>
          <div><CardTitle className="font-display">{title}</CardTitle>{description && <CardDescription className="mt-0.5">{description}</CardDescription>}</div>
        </div>
        {right}
      </CardHeader>
      <CardContent>{children}</CardContent>
    </Card>
  );
}

export default function AudiencePage() {
  const ctx = useCampaign();
  // a fresh view per audit: filters and the loaded answer never carry over from another audit
  return <AudienceView key={ctx.campaignId ?? "none"} ctx={ctx} />;
}

function AudienceView({ ctx }: { ctx: ReturnType<typeof useCampaign> }) {
  const { campaign, campaigns, campaignId, loading } = ctx;
  const [platform, setPlatform] = React.useState("");
  const [entity, setEntity] = React.useState("");
  const [audience, setAudience] = React.useState("");
  const qs = new URLSearchParams();
  if (campaignId) qs.set("c", campaignId);
  if (entity) qs.set("entity_key", entity);
  else {
    if (platform) qs.set("platform", platform);
    if (audience) qs.set("audience", audience);
  }
  // useApi keeps the last answer while a filter change loads, so the page does not flash empty
  const state = useApi<Audience>(campaignId ? `/api/audience?${qs.toString()}` : null);
  const d = state.data;

  const header = (
    <PageHeader title="Audience & funnel" icon={Users} accent="var(--m-live)"
      description="How serious the traffic was, where the funnel lost it, and which audiences to build next — per campaign, from GA4 and the ad accounts."
      actions={<CampaignPicker campaigns={campaigns} campaign={campaign} />} />
  );
  if (loading) return <>{header}<LoadingBlock rows={6} /></>;
  if (!campaign) return <>{header}<NoCampaign what="the audience and funnel view" /></>;
  if (state.error && !d) return <>{header}<ErrorState error={state.error} onRetry={state.reload} /></>;
  if (!d) return <>{header}<div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">{[0, 1, 2, 3].map((i) => <Card key={i}><CardContent className="p-4"><LoadingBlock rows={2} /></CardContent></Card>)}</div><Card className="mt-4"><CardContent className="p-5"><LoadingBlock rows={7} /></CardContent></Card></>;
  if (!d.ran)
    return (
      <>{header}
        <EmptyState icon={Workflow} title={d.running ? "The audit is running" : "The audience and funnel stage has not run yet"}
          body={d.running ? "This page fills in when stage S7 · Audience & funnel finishes." : "Run the audit: stage S7 reads GA4 and the ad accounts, derives the intent tiers, builds the funnel and writes the segments."}
          action={<Button asChild variant="brand"><Link href={`/builder?c=${d.campaign.id}`}>{d.running ? <Loader2 className="animate-spin" /> : <Workflow />} {d.running ? "Watch the run" : "Run the audit"}</Link></Button>} />
      </>
    );

  const t = d.tiers ?? {}, f = d.funnel, o = t.overall;
  const filtered = !!(platform || entity || audience);
  const sel = entity ? d.filters?.campaigns.find((c) => c.entity_key === entity)?.campaign : [platform && (PLATFORM_LABEL[platform] ?? platform), audience && `${audience} audiences`].filter(Boolean).join(" · ");
  const rows = t.by_campaign ?? [];
  const worst = f?.stages?.find((s) => s.stage === f.worst_stage);
  const interestShare = o && o.bounced != null ? (o.evaluating ?? 0) + (o.high_intent ?? 0) : null;
  const rules = (d.overlap ?? []).filter((x) => x.rule);
  const flags = (d.gate?.checks ?? []).filter((c) => !c.passed);
  const exportBase = `/api/audience/segments/export?c=${d.campaign.id}`;

  return (
    <>
      {header}
      <div className={cn("space-y-5", state.loading && "opacity-70 transition-opacity")}>
        <DepthBanner depth={d.depth} note={d.depth_note} />

        <div className="flex flex-col gap-3 rounded-2xl border bg-card p-3 sm:flex-row sm:flex-wrap sm:items-center">
          <span className="flex items-center gap-2 text-sm font-semibold"><Filter className="size-4 text-muted-foreground" /> Filter</span>
          <div className="grid flex-1 gap-2 sm:grid-cols-3">
            <Select aria-label="Platform" value={platform} disabled={!!entity} onChange={(e) => setPlatform(e.target.value)}>
              <option value="">All platforms</option>
              {(d.filters?.platforms ?? []).map((p) => <option key={p} value={p}>{PLATFORM_LABEL[p] ?? p}</option>)}
            </Select>
            <Select aria-label="Campaign" value={entity} onChange={(e) => setEntity(e.target.value)}>
              <option value="">All campaigns</option>
              {(d.filters?.campaigns ?? []).filter((c) => !platform || c.platform === platform).map((c) => <option key={c.entity_key} value={c.entity_key}>{c.campaign}</option>)}
            </Select>
            <Select aria-label="Audience type" value={audience} disabled={!!entity} onChange={(e) => setAudience(e.target.value)}>
              <option value="">All audiences</option>
              {(d.filters?.audiences ?? []).map((a) => <option key={a} value={a}>{a}</option>)}
            </Select>
          </div>
          {filtered && <Button size="sm" variant="ghost" onClick={() => { setPlatform(""); setEntity(""); setAudience(""); }}><RotateCcw /> Clear</Button>}
          <span className="text-[11px] text-muted-foreground sm:ml-auto">{d.finished_at ? `Computed ${ago(d.finished_at)}` : ""}{d.mode === "rules" ? " · reading written from the computed numbers" : ""}</span>
        </div>

        <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
          <Kpi icon={MousePointerClick} color="var(--c1)" label="Paid sessions in GA4 (all campaigns)" value={cnt(o?.sessions)} sub={t.unit === "users" ? `tiers count ${cnt(o?.users)} users` : "matched to campaigns by the audit"} />
          <Kpi icon={AlertTriangle} color="var(--c7)" label="Bounced (all campaigns)" value={pctD(o?.bounced)} sub="not an engaged session" badge={d.depth === "aggregate" ? <Badge variant="warning">derived</Badge> : undefined} />
          <Kpi icon={Sparkles} color="var(--c5)" label="Evaluating or high intent (all campaigns)" value={pctD(interestShare)} sub="the audience worth retargeting" badge={d.depth === "aggregate" ? <Badge variant="warning">derived</Badge> : undefined} />
          <Kpi icon={Target} color="var(--c6)" label={`Funnel leak index${filtered && sel ? ` — ${sel}` : ""}`} value={f?.leak_index != null ? pctD(f.leak_index / 100) : "—"} sub={worst ? `worst stage: ${worst.label.toLowerCase()}` : f?.worst_basis ?? "no history to compare with"} />
        </div>

        {(d.findings?.length ?? 0) > 0 && (
          <Section icon={Sparkles} color="var(--m-overview)" title="What it says" description={d.reading}>
            <ul className="space-y-2">
              {d.findings!.filter((x) => x.code !== "DEPTH").map((x, i) => <li key={i} className="flex items-start gap-2.5 text-sm"><Badge variant={SEV[x.severity]?.variant ?? "info"} className="mt-0.5 shrink-0">{SEV[x.severity]?.label ?? "note"}</Badge><span>{x.text}</span></li>)}
            </ul>
          </Section>
        )}

        <Section icon={Layers} color="var(--c2)" title="How serious the traffic was" description={<>Intent tier mix per campaign — cheap clicks against bought interest. {t.basis ? <b>{t.basis[0].toUpperCase() + t.basis.slice(1)}.</b> : null} Shares of {t.unit ?? "sessions"}.</>}>
          <TierBars rows={rows} overall={o} unit={t.unit} currency={d.campaign.currency} />
          {(t.unmatched_campaigns?.length ?? 0) > 0 && <p className="mt-3 rounded-xl border border-dashed p-3 text-xs text-muted-foreground"><b className="text-foreground">No GA4 sessions matched:</b> {t.unmatched_campaigns!.map((u) => u.campaign).join("; ")}. These campaigns spent money but their traffic is untagged or its UTM campaign does not match, so they have no tier mix.</p>}
          <details className="mt-4 rounded-xl bg-muted/50 p-3 text-xs">
            <summary className="cursor-pointer font-semibold">How the tiers were set, and the cut-offs used</summary>
            <p className="mt-2 leading-relaxed text-muted-foreground">{t.method}</p>
            {Object.keys(t.cutoffs ?? {}).length > 0 && (
              <div className="mt-3 overflow-x-auto">
                <Table><THead><TR><TH>Signal (this brand&apos;s own distribution)</TH><TH className="text-right">Lower quartile</TH><TH className="text-right">Median</TH><TH className="text-right">Upper quartile</TH><TH className="text-right">Observations</TH></TR></THead>
                  <TBody>{Object.entries(t.cutoffs!).map(([k, c]) => {
                    const fm = (v: number | null | undefined) => (v == null ? "—" : k === "return_rate" ? pctD(v) : new Intl.NumberFormat("en-IN", { maximumFractionDigits: Math.abs(v) < 10 ? 2 : 1 }).format(v));
                    return <TR key={k}><TD>{c.label ?? k}</TD><TD className="text-right tabular">{fm(c.q25)}</TD><TD className="text-right tabular">{fm(c.q50)}</TD><TD className="text-right tabular">{fm(c.q75)}</TD><TD className="text-right tabular">{cnt(c.n)}</TD></TR>;
                  })}</TBody></Table>
              </div>
            )}
            {t.ids_note && <p className="mt-2 text-muted-foreground">{t.ids_note}</p>}
          </details>
        </Section>

        <div className="grid gap-5 xl:grid-cols-2">
          <Section icon={Target} color="var(--c6)" title="Where the funnel lost it" description={<>Each stage as a share of the one before, against the brand&apos;s own history and the category median.{filtered && sel ? <> Showing <b>{sel}</b>.</> : null}</>}>
            <FunnelChart funnel={f} />
            {f?.note ? <p className="mt-2 text-xs text-muted-foreground">{f.note}</p> : null}
          </Section>
          <Section icon={GitBranch} color="var(--c3)" title="Paths" description="Where sessions went, page to page, and where they converted.">
            <PathSankey paths={d.paths} />
          </Section>
        </div>

        <Section icon={Users2} color="var(--c5)" title="Segments to build next" description={<>Definition, size, recency, destination and use in the next campaign. Overlap is {d.depth === "user_level" ? "observed" : "estimated"}; any pair above {d.overlap_threshold_pct ?? 10}% carries an exclusion rule{rules.length ? ` — ${rules.length} set` : ""}.</>}>
          <SegmentExplorer segments={d.segments ?? []} depth={d.depth} exportBase={exportBase} />
          {d.overlap_basis && <p className="mt-3 text-[11px] text-muted-foreground">Overlap check: {d.overlap_basis}. The segment list is the same for every filter.</p>}
        </Section>

        <div className="grid gap-5 xl:grid-cols-2">
          <Section icon={Activity} color="var(--c4)" title="Attribution" description="Markov-chain removal effect, beside GA4's own channel shares." right={<Badge variant="warning">modelled</Badge>}>
            {d.attribution?.available && d.attribution.channels?.length ? (
              <>
                <div className="overflow-x-auto"><Table><THead><TR><TH>Channel</TH><TH className="text-right">Removal effect</TH><TH className="text-right">GA4 share of key events</TH></TR></THead>
                  <TBody>{d.attribution.channels.map((c) => <TR key={c.channel}><TD className="font-medium">{c.channel}</TD><TD className="text-right tabular">{pctD(c.removal_effect)}</TD><TD className="text-right tabular">{pctD(c.ga4_share)}</TD></TR>)}</TBody></Table></div>
                <p className="mt-2 text-[11px] text-muted-foreground">{d.attribution.method}. {d.attribution.note}</p>
              </>
            ) : <EmptyState icon={Activity} title={`Not available — ${d.attribution?.reason ?? "needs the GA4 BigQuery export"}`} body={d.attribution?.note} />}
          </Section>
          <Section icon={Sparkles} color="var(--c1)" title="Conversion drivers" description="What marks out the users who convert." right={<Badge variant="warning">modelled</Badge>}>
            {d.lookalike?.status === "ready" && d.lookalike.drivers?.length ? (
              <>
                <p className="mb-3 text-sm">Hold-out AUC <b className="tabular">{d.lookalike.auc?.toFixed(2)}</b> on <b className="tabular">{cnt(d.lookalike.converters)}</b> converting users.</p>
                <BarList color="var(--c1)" items={d.lookalike.drivers.filter((x) => x.importance > 0).slice(0, 8).map((x) => ({ label: x.feature.replace(/_/g, " "), value: Math.round(x.importance * 1000) / 1000, sub: x.direction }))} />
                <p className="mt-2 text-[11px] text-muted-foreground">Bars: drop in AUC when the feature is shuffled. {d.lookalike.method}. {d.lookalike.note}</p>
              </>
            ) : <EmptyState icon={Sparkles} title={d.lookalike?.status === "below_minimum" ? `Below the minimum — ${cnt(d.lookalike.converters)} converting users, about 1,000 needed` : "Not available — needs the GA4 BigQuery export"} body={d.lookalike?.note} />}
          </Section>
        </div>

        {((d.coverage?.gaps?.length ?? 0) > 0 || flags.length > 0) && (
          <Section icon={AlertTriangle} color="var(--c6)" title="What this cannot tell us" description="Missing data is named, never filled.">
            <ul className="list-disc space-y-1.5 pl-5 text-sm text-muted-foreground">{(d.coverage?.gaps ?? []).map((g, i) => <li key={i}>{g}</li>)}</ul>
            {(d.coverage?.sources?.length ?? 0) > 0 && <p className="mt-3 text-[11px] text-muted-foreground"><b>Read:</b> {d.coverage!.sources.join(" · ")}</p>}
          </Section>
        )}
      </div>
    </>
  );
}
