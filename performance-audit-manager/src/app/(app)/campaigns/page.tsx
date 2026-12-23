"use client";
import * as React from "react";
import Link from "next/link";
import { AlertTriangle, ArrowUpRight, CircleSlash, Filter, Gauge, Microscope, PiggyBank, Play, ShieldCheck, TrendingUp, Wrench } from "lucide-react";
import { useApi } from "@/lib/api";
import { CampaignPicker, NoCampaign, useCampaign } from "@/lib/campaign";
import { PageHeader } from "@/components/page-header";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Select } from "@/components/ui/form";
import { Async, EmptyState, LoadingBlock } from "@/components/ui/states";
import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/table";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Tip } from "@/components/ui/tooltip";
import { VERDICTS, type Verdict } from "@/lib/audit";
import { cn } from "@/lib/utils";
import { CampaignDrawer } from "./drawer";
import { ConfidenceChip, PlatformDot, ScoreBar, ScoreRing, StageTag, StatusChip, Tile, VerdictChip, platformLabel, scoreColor, STAGE_LABEL } from "./parts";

export type IndexView = {
  index_key: string; label: string; pillar: string | null; pillar_label: string | null; tells: string; level: string; entity_key: string; platform: string; value: number | null; unit: string; display: string;
  own: string; category: string; benchmark_note: string; score: number | null; status: string; ci: string | null; significant: boolean | null; basis: string; reason_na: string | null;
};
type CampaignRow = {
  entity_key: string; platform: string; campaign: string; funnel_stage: string; rank: number; verdict: string | null; verdict_rule: string; confidence: string | null; headroom: string | null; score: number | null;
  spend: number; results: number; cpa: number | null; cpa_change_pct: number | null; significant: boolean | null; metric: string | null; lever: string | null; could_save: number | null; flags: string[]; written: boolean; why: string; better: string;
  show: { spend: string; results: string; cpa: string; score: string; change: string; could_save: string };
};
type Data = {
  audit: { id: string; brand: string; currency: string; objective_type: string; window: { from: string | null; to: string | null }; is_demo: boolean };
  stages: Record<"features" | "indices" | "forensics", { status: string; finished_at: string | null; gate_passed: boolean | null; gate_reason: string }>;
  score: { value: number | null; display: string; objective_type: string; dropped: string[]; pillars: { pillar: string; label: string; score: number; weight: number; indices: string[] }[] } | null;
  indices: IndexView[]; recipes: IndexView[]; by_platform: IndexView[];
  benchmarks: { own?: { from: string; to: string; days_with_data: number }; category?: { available: boolean; brands: number; note: string; is_demo?: boolean } } | null;
  campaigns: CampaignRow[]; counts: Record<string, number>; could_save: { total: number; display: string }; platforms: string[]; stages_present: string[];
  strengths: { area: string; label: string; text: string }[]; weaknesses: { area: string; label: string; text: string }[];
  side_by_side: { note: string; platform_conversions?: { total: number; result?: string } | null; ga4_key_events?: { total: number } | null; crm_leads?: { total: number; qualified: number } | null } | null;
  anomalies: { date: string; platform: string; campaign: string; metric: string; z: number; note: string }[]; writeups: { cap?: number; written?: number } | null; gaps: string[];
};
const LEVER: Record<string, string> = { cpm: "CPM", ctr: "CTR", cvr: "Conversion rate" };
const ACCENT = "var(--m-funnel)";

export default function CampaignsPage() {
  const { campaign, campaigns, campaignId, loading, withC } = useCampaign();
  const state = useApi<Data>(campaignId ? withC("/api/forensics") : null);
  const [open, setOpen] = React.useState<string | null>(null);
  return (
    <div>
      <PageHeader title="Campaign forensics" icon={Microscope} accent={ACCENT}
        description="Which campaigns earned their budget, why each one performed as it did, and what would have made it better — every index read against the brand's own six months and the category."
        actions={<CampaignPicker campaigns={campaigns} campaign={campaign} />} />
      {loading ? <LoadingBlock rows={6} /> : !campaign ? <NoCampaign what="campaign forensics" /> : (
        <Async state={state} loading={<LoadingBlock rows={8} />}>
          {(d) => !d.score && !d.campaigns.length ? (
            <EmptyState icon={Microscope} title="The measurement stages have not run for this audit"
              body="Forensics reads the canonical layer (S4), the indices (S5) and the verdicts (S6). Run the audit and this page fills in."
              action={<Button asChild variant="brand"><Link href={withC("/builder")}><Play /> Run the audit</Link></Button>} />
          ) : (
            <>
              <Hero d={d} />
              <Tabs defaultValue="campaigns" className="mt-6">
                <TabsList>
                  <TabsTrigger value="campaigns">Campaigns <span className="ml-1.5 text-muted-foreground">{d.campaigns.length}</span></TabsTrigger>
                  <TabsTrigger value="indices">Indices <span className="ml-1.5 text-muted-foreground">{d.indices.length}</span></TabsTrigger>
                  <TabsTrigger value="account">Account</TabsTrigger>
                </TabsList>
                <TabsContent value="campaigns"><CampaignList d={d} onOpen={setOpen} /></TabsContent>
                <TabsContent value="indices"><IndexTable d={d} /></TabsContent>
                <TabsContent value="account"><Account d={d} /></TabsContent>
              </Tabs>
              <CampaignDrawer entityKey={open} onClose={() => setOpen(null)} withC={withC} />
            </>
          )}
        </Async>
      )}
    </div>
  );
}

function Hero({ d }: { d: Data }) {
  const s = d.score;
  const notJudged = d.stages.forensics.status !== "done" && d.stages.forensics.status !== "gate_failed";
  return (
    <div className="grid gap-4 lg:grid-cols-[minmax(0,1.35fr)_minmax(0,1fr)]">
      <Card className="glow-card overflow-hidden">
        <CardContent className="flex flex-col gap-5 p-5 sm:flex-row sm:items-center">
          <div className="flex flex-col items-center gap-2">
            <ScoreRing value={s?.value ?? null} />
            <Badge variant="brand"><Gauge /> Performance Audit Score</Badge>
          </div>
          <div className="min-w-0 flex-1">
            <p className="text-sm text-muted-foreground">
              Weighted for a <span className="font-semibold text-foreground">{d.audit.objective_type.replace("_", " ")}</span> objective.{" "}
              {s?.dropped.length ? <>No data for {s.dropped.join(", ")} — left out and the rest re-weighted.</> : s ? "Every pillar had data." : "S5 has not produced a score yet."}
            </p>
            <div className="mt-3 space-y-2">
              {(s?.pillars ?? []).map((p) => (
                <div key={p.pillar} className="grid grid-cols-[minmax(0,9.5rem)_1fr_auto] items-center gap-2 text-xs">
                  <span className="truncate font-medium">{p.label}</span>
                  <div className="h-2 overflow-hidden rounded-full bg-muted"><div className="h-full rounded-full transition-all duration-500" style={{ width: `${Math.max(2, p.score)}%`, background: scoreColor(p.score) }} /></div>
                  <span className="flex w-[4.5rem] justify-end gap-1.5 tabular"><span className="font-semibold">{Math.round(p.score)}</span><span className="text-muted-foreground">· {Math.round(p.weight * 100)}%</span></span>
                </div>
              ))}
            </div>
          </div>
        </CardContent>
      </Card>
      <div className="grid grid-cols-2 gap-3">
        <Tile label="Scale" value={notJudged ? "—" : d.counts.scale ?? 0} sub="efficient, give more budget" icon={TrendingUp} color={VERDICTS.scale.color} />
        <Tile label="Fix" value={notJudged ? "—" : d.counts.fix ?? 0} sub="keep, repair the lever" icon={Wrench} color={VERDICTS.fix.color} />
        <Tile label="Stop" value={notJudged ? "—" : d.counts.stop ?? 0} sub="costs more than it returns" icon={CircleSlash} color={VERDICTS.stop.color} />
        <Tile label="Could have saved" value={d.could_save.display} sub="costliest lever, per campaign" icon={PiggyBank} color="var(--c5)" />
      </div>
      {notJudged && d.campaigns.length > 0 && (
        <div className="flex items-start gap-2 rounded-xl border border-amber-500/30 bg-amber-500/5 px-3 py-2 text-sm lg:col-span-2">
          <AlertTriangle className="mt-0.5 size-4 shrink-0 text-amber-600" />
          <p>Verdicts appear when S6 (Campaign forensics) has run. Until then the campaigns are ranked by their S5 score.</p>
        </div>
      )}
    </div>
  );
}

function CampaignList({ d, onOpen }: { d: Data; onOpen: (key: string) => void }) {
  const [platform, setPlatform] = React.useState(""), [stage, setStage] = React.useState(""), [verdict, setVerdict] = React.useState("");
  const rows = d.campaigns.filter((k) => (!platform || k.platform === platform) && (!stage || k.funnel_stage === stage) && (!verdict || k.verdict === verdict));
  const filtered = !!(platform || stage || verdict);
  return (
    <Card>
      <CardHeader className="gap-3 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <CardTitle>Campaigns, ranked by the objective-weighted score</CardTitle>
          <CardDescription>Open a campaign for its cost waterfall, index values, fatigue curve and the written finding.</CardDescription>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Filter className="hidden size-4 text-muted-foreground sm:block" />
          <div className="w-[9.5rem]"><Select aria-label="Platform" value={platform} onChange={(e) => setPlatform(e.target.value)} className="h-9"><option value="">All platforms</option>{d.platforms.map((p) => <option key={p} value={p}>{platformLabel(p)}</option>)}</Select></div>
          <div className="w-[9.5rem]"><Select aria-label="Funnel stage" value={stage} onChange={(e) => setStage(e.target.value)} className="h-9"><option value="">All stages</option>{d.stages_present.map((s) => <option key={s} value={s}>{STAGE_LABEL[s] ?? s}</option>)}</Select></div>
          <div className="w-[9.5rem]"><Select aria-label="Verdict" value={verdict} onChange={(e) => setVerdict(e.target.value)} className="h-9"><option value="">All verdicts</option>{(Object.keys(VERDICTS) as Verdict[]).map((v) => <option key={v} value={v}>{VERDICTS[v].label}</option>)}</Select></div>
        </div>
      </CardHeader>
      <CardContent className="p-0 sm:p-0">
        {!rows.length ? (
          <EmptyState className="m-4" icon={Filter} title={filtered ? "No campaign matches these filters" : "No campaigns with delivery in the window"} body={filtered ? "Clear a filter to see the rest." : undefined}
            action={filtered ? <Button variant="outline" size="sm" onClick={() => { setPlatform(""); setStage(""); setVerdict(""); }}>Clear filters</Button> : undefined} />
        ) : (
          <>
            <div className="hidden overflow-x-auto md:block">
              <Table>
                <THead><TR><TH className="w-8">#</TH><TH>Campaign</TH><TH>Verdict</TH><TH>Confidence</TH><TH>Score</TH><TH className="text-right">Spend</TH><TH className="text-right">Results</TH><TH className="text-right">Cost / result</TH><TH className="text-right">Change</TH><TH>Lever</TH><TH className="text-right">Could have saved</TH></TR></THead>
                <TBody>
                  {rows.map((k) => (
                    <TR key={k.entity_key} className="cursor-pointer" onClick={() => onOpen(k.entity_key)} tabIndex={0} onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); onOpen(k.entity_key); } }}>
                      <TD className="text-muted-foreground tabular">{k.rank}</TD>
                      <TD className="max-w-[20rem]"><p className="truncate font-semibold" title={k.campaign}>{k.campaign}</p><div className="mt-0.5 flex items-center gap-2"><PlatformDot platform={k.platform} /><StageTag stage={k.funnel_stage} /></div></TD>
                      <TD><VerdictChip verdict={k.verdict} /></TD>
                      <TD><ConfidenceChip confidence={k.confidence} /></TD>
                      <TD><ScoreBar score={k.score} /></TD>
                      <TD className="text-right tabular">{k.show.spend}</TD>
                      <TD className="text-right tabular">{k.show.results}</TD>
                      <TD className="text-right tabular">{k.show.cpa}</TD>
                      <TD className="text-right tabular"><Change k={k} /></TD>
                      <TD>{k.lever ? <Badge variant="outline">{LEVER[k.lever] ?? k.lever}</Badge> : <span className="text-muted-foreground">—</span>}</TD>
                      <TD className="text-right font-semibold tabular">{k.show.could_save}</TD>
                    </TR>
                  ))}
                </TBody>
              </Table>
            </div>
            <ul className="divide-y md:hidden">
              {rows.map((k) => (
                <li key={k.entity_key}>
                  <button className="flex w-full flex-col gap-2 px-4 py-3 text-left hover:bg-muted/50" onClick={() => onOpen(k.entity_key)}>
                    <div className="flex items-start justify-between gap-2"><p className="min-w-0 break-words text-sm font-semibold">{k.rank}. {k.campaign}</p><ArrowUpRight className="size-4 shrink-0 text-muted-foreground" /></div>
                    <div className="flex flex-wrap items-center gap-2"><VerdictChip verdict={k.verdict} /><PlatformDot platform={k.platform} /><StageTag stage={k.funnel_stage} /></div>
                    <div className="grid grid-cols-3 gap-2 text-xs"><Stat label="Spend" value={k.show.spend} /><Stat label="Cost / result" value={k.show.cpa} /><Stat label="Score" value={k.show.score} /></div>
                  </button>
                </li>
              ))}
            </ul>
          </>
        )}
      </CardContent>
    </Card>
  );
}
const Stat = ({ label, value }: { label: string; value: React.ReactNode }) => (<div><p className="text-muted-foreground">{label}</p><p className="font-semibold tabular">{value}</p></div>);
function Change({ k }: { k: CampaignRow }) {
  if (k.cpa_change_pct == null) return <span className="text-muted-foreground">—</span>;
  if (k.significant === false) return <Tip content="The interval includes zero: not significant"><span className="text-muted-foreground">{k.show.change} <span className="text-[10px]">n.s.</span></span></Tip>;
  return <span className={cn("font-semibold", k.cpa_change_pct > 0 ? "text-rose-600 dark:text-rose-400" : "text-emerald-600 dark:text-emerald-400")}>{k.cpa_change_pct > 0 ? "+" : ""}{k.show.change}</span>;
}

function IndexTable({ d }: { d: Data }) {
  const [scope, setScope] = React.useState("");
  const rows = scope ? d.by_platform.filter((r) => r.entity_key === scope) : d.indices;
  const b = d.benchmarks;
  return (
    <Card>
      <CardHeader className="gap-3 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <CardTitle>The measurement indices</CardTitle>
          <CardDescription>
            Own benchmark: {b?.own ? `the six months before the window (${b.own.from} to ${b.own.to})` : "not available"}. Category: {b?.category?.note ?? "not available"}
            {b?.category?.is_demo && <Badge variant="warning" className="ml-2">demo data</Badge>}
          </CardDescription>
        </div>
        <div className="w-[11rem]"><Select aria-label="Scope" value={scope} onChange={(e) => setScope(e.target.value)} className="h-9"><option value="">Whole account</option>{d.platforms.map((p) => <option key={p} value={p}>{platformLabel(p)}</option>)}</Select></div>
      </CardHeader>
      <CardContent className="p-0 sm:p-0">
        {!rows.length ? <EmptyState className="m-4" icon={Gauge} title="No index values at this level" body="S5 (Measurement indices) writes them when it runs." /> : (
          <div className="overflow-x-auto">
            <Table>
              <THead><TR><TH>Index</TH><TH className="text-right">Value</TH><TH className="text-right">Own 6 months</TH><TH className="text-right">Category</TH><TH>Score</TH><TH>Status</TH><TH className="min-w-[14rem]">What it tells you</TH></TR></THead>
              <TBody>
                {rows.map((r) => (
                  <TR key={r.index_key + r.entity_key}>
                    <TD className="min-w-[11rem]"><p className="font-semibold">{r.label}</p>{r.pillar_label && <p className="text-[11px] text-muted-foreground">{r.pillar_label}</p>}</TD>
                    <TD className="text-right">
                      {r.reason_na ? <span className="text-muted-foreground">—</span> : <span className="font-semibold tabular">{r.display}</span>}
                      {r.ci && <p className="whitespace-nowrap text-[11px] text-muted-foreground tabular">{r.ci}{r.significant === false ? " · n.s." : ""}</p>}
                      {r.basis !== "observed" && !r.reason_na && <Badge variant="info" className="mt-0.5">{r.basis}</Badge>}
                    </TD>
                    <TD className="whitespace-nowrap text-right text-muted-foreground tabular">{r.own}</TD>
                    <TD className="whitespace-nowrap text-right text-muted-foreground tabular">{r.category}</TD>
                    <TD><ScoreBar score={r.score} /></TD>
                    <TD><StatusChip status={r.status} reason={r.reason_na} /></TD>
                    <TD className="text-xs text-muted-foreground">{r.reason_na ? <span className="text-foreground/80">{r.reason_na}</span> : <>{r.tells}{r.benchmark_note ? <span className="block text-[11px] opacity-80">{r.benchmark_note}</span> : null}</>}</TD>
                  </TR>
                ))}
              </TBody>
            </Table>
          </div>
        )}
      </CardContent>
    </Card>
  );
}

function Account({ d }: { d: Data }) {
  const s = d.side_by_side;
  const n = (v: number | null | undefined) => (v == null ? "—" : new Intl.NumberFormat("en-IN").format(Math.round(v)));
  return (
    <div className="grid gap-4 lg:grid-cols-2">
      <Card>
        <CardHeader><CardTitle className="flex items-center gap-2"><ShieldCheck className="size-4 text-emerald-600" /> Strengths</CardTitle></CardHeader>
        <CardContent>{d.strengths.length ? <ul className="space-y-2.5">{d.strengths.map((f, i) => <li key={i} className="flex gap-2 text-sm"><span className="mt-1.5 size-1.5 shrink-0 rounded-full bg-emerald-500" /><span>{f.text} <span className="text-xs text-muted-foreground">· {f.area}</span></span></li>)}</ul> : <p className="text-sm text-muted-foreground">No account-level index is in the good band{d.stages.forensics.status === "done" ? "." : " yet — S6 has not run."}</p>}</CardContent>
      </Card>
      <Card>
        <CardHeader><CardTitle className="flex items-center gap-2"><AlertTriangle className="size-4 text-rose-600" /> Weaknesses</CardTitle></CardHeader>
        <CardContent>{d.weaknesses.length ? <ul className="space-y-2.5">{d.weaknesses.map((f, i) => <li key={i} className="flex gap-2 text-sm"><span className="mt-1.5 size-1.5 shrink-0 rounded-full bg-rose-500" /><span>{f.text} <span className="text-xs text-muted-foreground">· {f.area}</span></span></li>)}</ul> : <p className="text-sm text-muted-foreground">No account-level index is in the poor band{d.stages.forensics.status === "done" ? "." : " yet — S6 has not run."}</p>}</CardContent>
      </Card>
      <Card className="lg:col-span-2">
        <CardHeader><CardTitle>Platform, GA4 and CRM side by side</CardTitle><CardDescription>Three counts of the same outcome. The CRM is the source of truth where it exists; they are never added together.</CardDescription></CardHeader>
        <CardContent>
          {!s ? <p className="text-sm text-muted-foreground">S6 has not run yet.</p> : (
            <>
              <div className="grid gap-3 sm:grid-cols-3">
                <SideTile label={`Platforms report${s.platform_conversions?.result ? ` (${s.platform_conversions.result})` : ""}`} value={n(s.platform_conversions?.total)} color="var(--c6)" />
                <SideTile label="GA4 key events (paid)" value={s.ga4_key_events ? n(s.ga4_key_events.total) : "Not connected"} color="var(--c4)" muted={!s.ga4_key_events} />
                <SideTile label="CRM / lead sheet" value={s.crm_leads ? n(s.crm_leads.total) : "Not connected"} sub={s.crm_leads ? `${n(s.crm_leads.qualified)} qualified` : undefined} color="var(--c5)" muted={!s.crm_leads} />
              </div>
              <p className="mt-3 text-sm text-muted-foreground">{s.note}</p>
            </>
          )}
        </CardContent>
      </Card>
      <Card className="lg:col-span-2">
        <CardHeader><CardTitle>Days that do not fit the pattern</CardTitle><CardDescription>A robust z-score on what is left of each daily series after its trend and weekday pattern are taken out. Needs four weeks of daily data.</CardDescription></CardHeader>
        <CardContent className="p-0 sm:p-0">
          {!d.anomalies.length ? <p className="px-5 pb-5 text-sm text-muted-foreground">No day stands out from its campaign&apos;s own pattern.</p> : (
            <div className="overflow-x-auto">
              <Table>
                <THead><TR><TH>Date</TH><TH>Campaign</TH><TH>Metric</TH><TH className="text-right">Robust z</TH><TH>What</TH></TR></THead>
                <TBody>{d.anomalies.map((a, i) => <TR key={i}><TD className="whitespace-nowrap tabular">{a.date}</TD><TD className="max-w-[18rem] truncate" title={a.campaign}>{a.campaign}</TD><TD className="uppercase">{a.metric}</TD><TD className={cn("text-right font-semibold tabular", a.z > 0 ? "text-rose-600 dark:text-rose-400" : "text-sky-600 dark:text-sky-400")}>{a.z.toFixed(1)}</TD><TD className="text-sm text-muted-foreground">{a.note}</TD></TR>)}</TBody>
              </Table>
            </div>
          )}
        </CardContent>
      </Card>
      {d.gaps.length > 0 && (
        <Card className="lg:col-span-2">
          <CardHeader><CardTitle>What this cannot tell us</CardTitle></CardHeader>
          <CardContent><ul className="space-y-1.5 text-sm text-muted-foreground">{d.gaps.map((g, i) => <li key={i} className="flex gap-2"><span className="mt-2 size-1 shrink-0 rounded-full bg-muted-foreground/60" />{g}</li>)}</ul></CardContent>
        </Card>
      )}
    </div>
  );
}
function SideTile({ label, value, sub, color, muted }: { label: string; value: string; sub?: string; color: string; muted?: boolean }) {
  return (
    <div className="rounded-xl border p-3" style={{ borderLeft: `3px solid ${color}` }}>
      <p className="text-xs text-muted-foreground">{label}</p>
      <p className={cn("font-display text-xl font-bold tabular", muted && "text-base font-semibold text-muted-foreground")}>{value}</p>
      {sub && <p className="text-xs text-muted-foreground">{sub}</p>}
    </div>
  );
}
