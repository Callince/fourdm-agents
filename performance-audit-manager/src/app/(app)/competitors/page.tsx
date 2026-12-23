"use client";
import * as React from "react";
import Link from "next/link";
import { toast } from "sonner";
import { ExternalLink, Eye, Loader2, Megaphone, PlayCircle, Ruler, Swords, Tag, TriangleAlert, Workflow } from "lucide-react";
import { PageHeader } from "@/components/page-header";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Async, EmptyState, ErrorState, LoadingBlock, Skeleton } from "@/components/ui/states";
import { api, useApi, type ApiClientError } from "@/lib/api";
import { CampaignPicker, NoCampaign, useCampaign } from "@/lib/campaign";
import { ago, cn } from "@/lib/utils";
import { ACCENT, AccuracyTable, ActivityTable, Notice, OffersHooks, ShareOfVoice, SpendRanges, ThemeMap, Tiles, TrafficRanges, type CellMap, type S8 } from "@/components/agents/competitors";

type GateCheck = { check: string; passed: boolean; value?: number | string | null; limit?: number | string | null; note?: string };
type Gate = { name?: string; passed?: boolean; hard?: boolean; reason?: string; checks?: GateCheck[] };
type Data = {
  campaign: { id: string; name: string; brand: string; category: string; is_demo: boolean; modelled_ok: boolean | null; depth: string; currency: string; competitors_named: number };
  running: boolean;
  competitors: { status: string; mode: string | null; finished_at: string | null; error: string | null; gate: Gate | null; output: S8 | null } | null;
  market: { status: string; finished_at: string | null; error: string | null; gate: Gate | null; output: { partial?: boolean; cache_hits?: number; pulls?: unknown[]; coverage?: { gaps?: string[] } } | null } | null;
  cells: CellMap;
};
type Ad = { id: number; competitor: string; competitor_key: string; platform: string; ad_id: string; first_seen: string | null; last_seen: string | null; active: boolean | null; format: string; placements: string[]; headline: string; body: string; cta: string; landing_url: string;
  theme: string | null; offer: string | null; hook: string | null; tone: string | null; tag_method: string | null; tag_confidence: number | null };
type Ads = { total: number; themes: Record<string, number>; ads: Ad[]; is_demo: boolean };

const fill = (text: string, cells: CellMap) => text.replace(/\{\{\s*([^{}]+?)\s*\}\}/g, (_, id: string) => cells[id.trim()]?.display ?? "—");

export default function CompetitorsPage() {
  const { campaign, campaignId, campaigns, loading, withC } = useCampaign();
  const state = useApi<Data>(campaignId ? withC("/api/competitors") : null);
  const running = !!state.data?.running || state.data?.competitors?.status === "running" || state.data?.competitors?.status === "queued";
  const { reload } = state;
  // While the audit runs, look again every few seconds; a finished audit is never polled.
  React.useEffect(() => { if (!running) return; const t = setInterval(reload, 4000); return () => clearInterval(t); }, [running, reload]);
  const [busy, setBusy] = React.useState<"allow" | "run" | null>(null);

  const rerun = async () => {
    if (!campaignId) return;
    setBusy("run");
    try {
      await api.post("/api/builder", { campaignId, only: "competitors" });
      toast.success("Running the competitor stage again", { description: "This page updates when it finishes. Run the report again afterwards so it carries the new figures." });
      state.reload();
    } catch (e) {
      toast.error((e as ApiClientError).message, { description: (e as ApiClientError).hint });
    } finally { setBusy(null); }
  };
  const allow = async () => {
    setBusy("allow");
    try {
      await api.post(withC("/api/competitors/modelled"), { allow: true });
      toast.success("Modelled figures may now be shown", { description: "Run the competitor stage again to see the ranges." });
      state.reload();
    } catch (e) {
      toast.error((e as ApiClientError).message, { description: (e as ApiClientError).hint });
    } finally { setBusy(null); }
  };

  return (
    <div>
      <PageHeader title="Competitors" icon={Swords} accent={ACCENT}
        description="Who ran what, how heavily, on which themes and offers — observed exactly from the public ad libraries. Spend is modelled, shown only as a range, and carries its measured accuracy."
        actions={<><CampaignPicker campaigns={campaigns} campaign={campaign} />{state.data?.competitors?.output && <Button variant="outline" onClick={rerun} loading={busy === "run"} disabled={running}><PlayCircle /> Run this stage again</Button>}</>} />
      {loading ? <LoadingBlock rows={5} /> : !campaignId ? <NoCampaign what="the competitor view" /> : (
        <Async state={state} loading={<div className="space-y-4"><div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">{[0, 1, 2, 3].map((i) => <Skeleton key={i} className="h-24" />)}</div><Skeleton className="h-64" /></div>}>
          {(d) => {
            const o = d.competitors?.output ?? null;
            const s8 = d.competitors;
            return (
              <div className="space-y-4">
                {running && (
                  <div className="flex items-center gap-3 rounded-2xl border border-sky-500/30 bg-sky-500/5 p-4 text-sm"><Loader2 className="size-5 shrink-0 animate-spin text-sky-600 dark:text-sky-400" /><p>The audit is running. This page updates when the competitor stage finishes.</p></div>
                )}
                {s8?.status === "error" && <ErrorState error={`The competitor stage failed: ${s8.error ?? "unknown error"}`} onRetry={rerun} />}
                {d.market?.output?.partial && (
                  <div className="flex items-start gap-3 rounded-2xl border border-amber-500/40 bg-amber-500/5 p-4 text-sm">
                    <TriangleAlert className="mt-0.5 size-5 shrink-0 text-amber-600 dark:text-amber-400" />
                    <div><p className="font-semibold">The competitor data is partial.</p><p className="text-muted-foreground">{d.market.gate?.reason || (d.market.output.coverage?.gaps ?? [])[0] || "A pull did not finish."}</p></div>
                  </div>
                )}
                {!o ? (
                  <EmptyState icon={Swords} title={d.campaign.competitors_named ? "The competitor stage has not run yet" : "No competitors are named in the brief"}
                    body={d.campaign.competitors_named
                      ? "Competitor ads, themes, share of voice and spend ranges appear here once the audit has run its market (S3) and competitor (S8) stages. Nothing is shown until there is something real to show."
                      : "Add three to five competitors to the audit brief, then run the audit. Share of voice and the competitor pillar need them."}
                    action={<Button asChild variant="brand"><Link href={d.campaign.competitors_named ? withC("/builder") : withC("/brief")}><Workflow /> {d.campaign.competitors_named ? "Open the audit run" : "Open the brief"}</Link></Button>} />
                ) : (
                  <>
                    <Tiles o={o} />
                    <Notice o={o} />
                    {d.campaign.modelled_ok !== true && o.model?.status !== "not_calibrated" && (
                      <Card className="border-amber-500/40">
                        <CardContent className="flex flex-col gap-3 p-4 sm:flex-row sm:items-center">
                          <div className="min-w-0 flex-1 text-sm"><p className="font-semibold">May this audit show modelled competitor figures?</p>
                            <p className="text-muted-foreground">Spend ranges, traffic ranges and the spend rank come from public data and a model — never from the competitors&apos; accounts. They are always shown as ranges, labelled modelled, with their measured accuracy.</p></div>
                          <Button variant="brand" onClick={allow} loading={busy === "allow"}><Eye /> Allow modelled figures</Button>
                        </CardContent>
                      </Card>
                    )}
                    <Tabs defaultValue="overview">
                      <TabsList>
                        <TabsTrigger value="overview"><Swords /> Overview</TabsTrigger>
                        <TabsTrigger value="ads"><Megaphone /> Who ran what</TabsTrigger>
                        <TabsTrigger value="themes"><Tag /> Themes &amp; offers</TabsTrigger>
                        <TabsTrigger value="accuracy"><Ruler /> Accuracy</TabsTrigger>
                      </TabsList>
                      <TabsContent value="overview" className="space-y-4">
                        {o.reading && <Card><CardContent className="p-5 text-sm leading-relaxed">{fill(o.reading, d.cells)}</CardContent></Card>}
                        <ShareOfVoice o={o} />
                        <div className="grid gap-4 xl:grid-cols-2"><SpendRanges o={o} cells={d.cells} /><TrafficRanges o={o} cells={d.cells} /></div>
                      </TabsContent>
                      <TabsContent value="ads" className="space-y-4">
                        <ActivityTable o={o} />
                        <AdExplorer o={o} withC={withC} />
                      </TabsContent>
                      <TabsContent value="themes" className="space-y-4">
                        <ThemeMap o={o} />
                        <OffersHooks o={o} />
                      </TabsContent>
                      <TabsContent value="accuracy" className="space-y-4">
                        <AccuracyTable o={o} />
                        <GateCard gate={s8?.gate ?? null} />
                        <Card>
                          <CardHeader><CardTitle>What this rests on</CardTitle><CardDescription>{s8?.finished_at ? `Stage finished ${ago(s8.finished_at)}` : ""}{s8?.mode ? ` · written ${s8.mode === "llm" ? "with a model step" : "from the computed numbers, without a model"}` : ""}</CardDescription></CardHeader>
                          <CardContent className="grid gap-4 text-sm md:grid-cols-2">
                            <div><p className="text-[11px] font-bold uppercase tracking-wider text-muted-foreground">Read</p>
                              {(o.coverage?.sources ?? []).length ? <ul className="mt-1 list-disc space-y-1 pl-5">{(o.coverage?.sources ?? []).map((s, i) => <li key={i}>{s}</li>)}</ul> : <p className="mt-1 text-muted-foreground">Nothing was read.</p>}</div>
                            <div><p className="text-[11px] font-bold uppercase tracking-wider text-muted-foreground">Could not be read</p>
                              {(o.coverage?.gaps ?? []).length ? <ul className="mt-1 list-disc space-y-1 pl-5">{(o.coverage?.gaps ?? []).map((s, i) => <li key={i}>{s}</li>)}</ul> : <p className="mt-1 text-muted-foreground">No gaps were recorded.</p>}</div>
                          </CardContent>
                        </Card>
                      </TabsContent>
                    </Tabs>
                  </>
                )}
              </div>
            );
          }}
        </Async>
      )}
    </div>
  );
}

function GateCard({ gate }: { gate: Gate | null }) {
  if (!gate?.checks?.length) return null;
  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex flex-wrap items-center gap-2">The stage&apos;s gate <Badge variant={gate.passed ? "success" : "warning"}>{gate.passed ? "passed" : "flagged — travels into the report"}</Badge></CardTitle>
        {gate.reason && <CardDescription>{gate.reason}</CardDescription>}
      </CardHeader>
      <CardContent>
        <ul className="divide-y text-sm">
          {gate.checks.map((k) => (
            <li key={k.check} className="flex flex-wrap items-center gap-x-3 gap-y-1 py-2">
              <span className={cn("size-2 shrink-0 rounded-full", k.passed ? "bg-emerald-500" : "bg-amber-500")} />
              <span className="min-w-0 flex-1">{k.check}{k.note && <span className="block text-xs text-muted-foreground">{k.note}</span>}</span>
              {k.value != null && <span className="tabular text-muted-foreground">{String(k.value)}{k.limit != null ? ` / ${k.limit}` : ""}</span>}
            </li>
          ))}
        </ul>
      </CardContent>
    </Card>
  );
}

/** The stored public ads of one brand: the copy, the format, how long it has run and how it was tagged. */
function AdExplorer({ o, withC }: { o: S8; withC: (u: string) => string }) {
  const brands = [...(o.brand ? [o.brand] : []), ...(o.competitors ?? [])];
  const [key, setKey] = React.useState<string>(o.competitors?.[0]?.key ?? o.brand?.key ?? "");
  const [platform, setPlatform] = React.useState<"" | "meta" | "google">("");
  const [theme, setTheme] = React.useState("");
  const q = new URLSearchParams({ ...(key ? { key } : {}), ...(platform ? { platform } : {}), ...(theme ? { theme } : {}) });
  const state = useApi<Ads>(key ? withC(`/api/competitors/ads?${q}`) : null);
  const label = (t: string) => o.theme_labels?.[t] ?? t.replace(/_/g, " ");
  const chip = (on: boolean) => cn("rounded-full border px-3 py-1 text-xs font-semibold transition cursor-pointer", on ? "border-transparent bg-foreground text-background" : "text-muted-foreground hover:bg-muted");
  return (
    <Card>
      <CardHeader>
        <CardTitle>The ads themselves</CardTitle>
        <CardDescription>Public creatives from the ad libraries, newest active first. The theme, offer and hook come from the tagging ladder; the badge says which rung placed it.</CardDescription>
        <div className="flex flex-wrap gap-1.5 pt-2">{brands.map((b) => <button key={b.key} className={chip(b.key === key)} onClick={() => { setKey(b.key); setTheme(""); }}>{b.name}</button>)}</div>
        <div className="flex flex-wrap items-center gap-1.5">
          {(["", "meta", "google"] as const).map((p) => <button key={p || "all"} className={chip(p === platform)} onClick={() => setPlatform(p)}>{p === "" ? "Both libraries" : p === "meta" ? "Meta" : "Google"}</button>)}
          {Object.keys(state.data?.themes ?? {}).length > 0 && (
            <select value={theme} onChange={(e) => setTheme(e.target.value)} className="ml-auto max-w-full rounded-xl border bg-card px-3 py-1.5 text-xs font-semibold" aria-label="Filter by theme">
              <option value="">All themes</option>
              {Object.entries(state.data?.themes ?? {}).sort((a, b) => b[1] - a[1]).map(([t, n]) => <option key={t} value={t}>{label(t)} ({n})</option>)}
            </select>
          )}
        </div>
      </CardHeader>
      <CardContent>
        <Async state={state} loading={<div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">{[0, 1, 2].map((i) => <Skeleton key={i} className="h-40" />)}</div>}
          isEmpty={(d) => !d.ads.length} empty={<EmptyState icon={Megaphone} title="No ads stored for this selection" body="Either none are running, or the library search did not match this brand's page name. The market stage's document says which." />}>
          {(d) => (
            <>
              <p className="mb-3 text-xs text-muted-foreground">Showing {d.ads.length} of {d.total} stored ad(s){d.is_demo ? " · demo brand: these creatives are synthetic" : ""}.</p>
              <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
                {d.ads.map((a) => (
                  <div key={a.id} className="flex flex-col gap-2 rounded-xl border p-3.5">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <Badge variant={a.platform === "meta" ? "info" : "warning"}>{a.platform === "meta" ? "Meta" : "Google"}</Badge>
                      {a.format && <Badge variant="outline">{a.format}</Badge>}
                      <Badge variant={a.active ? "success" : "muted"}>{a.active ? "active" : "ended"}</Badge>
                      <span className="ml-auto text-[11px] text-muted-foreground tabular">{a.first_seen ?? "?"} → {a.active ? "now" : a.last_seen ?? "?"}</span>
                    </div>
                    <p className="font-semibold leading-snug">{a.headline || <span className="text-muted-foreground">No headline</span>}</p>
                    <p className="line-clamp-4 text-sm text-muted-foreground">{a.body || "No copy stored."}</p>
                    <div className="mt-auto flex flex-wrap items-center gap-1.5 pt-1">
                      {a.theme && <Badge variant="brand">{label(a.theme)}</Badge>}
                      {a.offer && <Badge variant="warning">{a.offer}</Badge>}
                      {a.hook && <Badge>{a.hook.replace(/_/g, " ")}</Badge>}
                      {a.tag_method && <span className="text-[11px] text-muted-foreground" title="Which rung of the tagging ladder placed this creative, and how sure it was">tagged by {a.tag_method}{a.tag_confidence != null ? ` · ${Math.round(a.tag_confidence * 100)}%` : ""}</span>}
                      {a.landing_url && <a href={a.landing_url} target="_blank" rel="noreferrer" className="ml-auto inline-flex items-center gap-1 text-[11px] text-primary hover:underline">landing page <ExternalLink className="size-3" /></a>}
                    </div>
                  </div>
                ))}
              </div>
            </>
          )}
        </Async>
      </CardContent>
    </Card>
  );
}
