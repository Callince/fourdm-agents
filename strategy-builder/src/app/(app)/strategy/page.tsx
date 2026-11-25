"use client";
import * as React from "react";
import Link from "next/link";
import { toast } from "sonner";
import { CheckCircle2, CircleDashed, Clock, Coins, Download, FileSpreadsheet, FileText, ListChecks, MinusCircle, Presentation, Workflow, XCircle } from "lucide-react";
import { PageHeader } from "@/components/page-header";
import { Card, CardContent } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/table";
import { Async, EmptyState, ErrorState, LoadingBlock } from "@/components/ui/states";
import { Markdown } from "@/components/markdown";
import { Blocks } from "@/components/agents";
import { useApi } from "@/lib/api";
import { CampaignPicker, NoCampaign, useCampaign } from "@/lib/campaign";
import { cn } from "@/lib/utils";

type Doc = { key: string; label: string; group: string; in_scope: boolean; status: string; mode: string | null; model: string | null; finished_at: string | null; words: number; markdown: string | null; display: unknown; missing: string[] };
type Action = { id: string; discipline: string; discipline_label: string; brand: string; title: string; owner: string; when: string; kpi: string; target: string; priority: number };
type Data = { campaign: { id: string; brand: string; is_group: boolean; brands: { name: string }[] }; docs: Doc[]; actions: Action[]; totals: { cost_usd: number; ms: number; done: number }; reports: { key: string; label: string; what: string; ready: boolean }[] };

const GROUP_COLOR: Record<string, string> = { Understand: "var(--c6)", Intelligence: "var(--c3)", "Strategy builders": "var(--c1)", "Final strategy": "var(--c5)" };
const ICON = { docx: FileText, pptx: Presentation, xlsx: FileSpreadsheet } as const;
const mins = (ms: number) => (ms < 60000 ? `${Math.round(ms / 1000)}s` : `${Math.floor(ms / 60000)}m ${Math.round((ms % 60000) / 1000)}s`);

function Status({ s }: { s: string }) {
  if (s === "done") return <CheckCircle2 className="size-4 shrink-0 text-emerald-500" />;
  if (s === "error") return <XCircle className="size-4 shrink-0 text-destructive" />;
  if (s === "skipped") return <MinusCircle className="size-4 shrink-0 text-muted-foreground/60" />;
  if (s === "running" || s === "queued") return <Clock className="size-4 shrink-0 text-amber-500" />;
  return <CircleDashed className="size-4 shrink-0 text-muted-foreground/60" />;
}

export default function StrategyPage() {
  const { campaign, campaignId, campaigns, loading, error, reload } = useCampaign();
  const state = useApi<Data>(campaignId ? `/api/strategy?c=${campaignId}` : null);
  const [sel, setSel] = React.useState<string | null>(null);
  const [busy, setBusy] = React.useState<string | null>(null);
  const [disc, setDisc] = React.useState("all");
  const [brand, setBrand] = React.useState("all");

  async function download(key: string) {
    if (!campaignId) return;
    setBusy(key);
    try {
      const res = await fetch(`/api/strategy/export?c=${campaignId}&kind=${encodeURIComponent(key)}`, { credentials: "same-origin" });
      if (!res.ok) {
        const j = await res.json().catch(() => null);
        throw new Error(j?.error?.message ? `${j.error.message}${j.error.hint ? ` — ${j.error.hint}` : ""}` : `The file could not be made (HTTP ${res.status})`);
      }
      const name = decodeURIComponent((res.headers.get("content-disposition") ?? "").match(/filename\*=UTF-8''([^;]+)/)?.[1] ?? key);
      const url = URL.createObjectURL(await res.blob());
      const a = document.createElement("a");
      a.href = url;
      a.download = name;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 5000);
      toast.success(`${name} downloaded`);
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy(null);
    }
  }

  if (error) return <ErrorState error={error} onRetry={reload} />;
  if (loading) return <LoadingBlock rows={6} />;
  if (!campaign) return <><PageHeader icon={FileText} accent="var(--m-plan)" title="Strategy & reports" /><NoCampaign what="the strategy" /></>;

  return (
    <div>
      <PageHeader icon={FileText} accent="var(--m-plan)" title="Strategy & reports"
        description="The finished work: the overall strategy first, every strategy builder's document, the research behind them, the combined action plan, and the downloads. Step 3 of 3."
        actions={<><CampaignPicker campaigns={campaigns} campaign={campaign} /><Button asChild variant="outline"><Link href={`/builder?c=${campaign.id}`}><Workflow /> Open the builder</Link></Button></>} />
      <Async state={state}>{(d) => {
        const written = d.docs.filter((x) => x.status === "done" && x.markdown);
        if (!written.length) return <EmptyState icon={FileText} title="Nothing has been written yet" body="Run the strategy builder — the documents appear here as each agent finishes." action={<Button asChild variant="brand"><Link href={`/builder?c=${campaign.id}`}><Workflow /> Open the builder</Link></Button>} />;
        const order = [...d.docs.filter((x) => x.group === "Final strategy"), ...d.docs.filter((x) => x.group === "Strategy builders"), ...d.docs.filter((x) => x.group !== "Final strategy" && x.group !== "Strategy builders")];
        const active = order.find((x) => x.key === sel && x.markdown) ?? order.find((x) => x.markdown)!;
        const brands = [...new Set(d.actions.map((a) => a.brand).filter(Boolean))];
        const discs = [...new Set(d.actions.map((a) => a.discipline_label))];
        const acts = d.actions.filter((a) => (disc === "all" || a.discipline_label === disc) && (brand === "all" || a.brand === brand));
        const overall = d.docs.find((x) => x.key === "overall");
        return (
          <div className="space-y-5">
            <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
              {[
                { icon: FileText, color: "var(--m-plan)", label: "Documents written", value: `${written.length} of ${d.docs.filter((x) => x.in_scope).length}`, sub: overall?.status === "done" && overall.mode === "llm" ? "overall strategy ready" : "overall strategy not written yet" },
                { icon: ListChecks, color: "var(--c1)", label: "Actions", value: String(d.actions.length), sub: `${d.actions.filter((a) => a.priority === 1).length} priority 1` },
                { icon: Clock, color: "var(--c3)", label: "Build time", value: d.totals.ms ? mins(d.totals.ms) : "—", sub: "sum of agent runtimes" },
                { icon: Coins, color: "var(--c4)", label: "Model cost", value: d.totals.cost_usd ? `$${d.totals.cost_usd.toFixed(2)}` : "—", sub: "as reported by the providers" },
              ].map((k) => (
                <Card key={k.label}><CardContent className="flex items-center gap-3 p-4">
                  <span className="grid size-10 shrink-0 place-items-center rounded-xl" style={{ background: `color-mix(in oklab, ${k.color} 15%, transparent)` }}><k.icon className="size-5" style={{ color: k.color }} /></span>
                  <div className="min-w-0"><p className="text-xs text-muted-foreground">{k.label}</p><p className="font-display text-lg font-bold tabular">{k.value}</p><p className="truncate text-[11px] text-muted-foreground">{k.sub}</p></div>
                </CardContent></Card>
              ))}
            </div>

            <Card><CardContent className="p-5">
              <h2 className="font-display text-base font-bold">Downloads</h2>
              <p className="mt-0.5 text-xs text-muted-foreground">Made on request from what is stored — nothing is rewritten for a file.</p>
              <div className="mt-3 grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
                {d.reports.map((r) => {
                  const I = ICON[r.key.split(".").pop() as keyof typeof ICON] ?? FileText;
                  return (
                    <div key={r.key} className="flex flex-col gap-2 rounded-xl border p-3">
                      <p className="flex items-center gap-2 text-sm font-semibold"><I className="size-4 text-[var(--m-plan)]" />{r.label}</p>
                      <p className="flex-1 text-xs text-muted-foreground">{r.what}</p>
                      <Button variant="outline" size="sm" disabled={!r.ready} loading={busy === r.key} onClick={() => download(r.key)}><Download /> {r.ready ? "Download" : "Not ready yet"}</Button>
                    </div>
                  );
                })}
              </div>
            </CardContent></Card>

            <Tabs defaultValue="docs">
              <TabsList>
                <TabsTrigger value="docs"><FileText /> Documents</TabsTrigger>
                <TabsTrigger value="actions"><ListChecks /> Action plan · {d.actions.length}</TabsTrigger>
              </TabsList>
              <TabsContent value="docs">
                <div className="grid gap-5 lg:grid-cols-[280px_minmax(0,1fr)]">
                  <nav aria-label="Documents" className="flex gap-2 overflow-x-auto pb-1 lg:sticky lg:top-6 lg:max-h-[calc(100vh-3rem)] lg:flex-col lg:gap-1 lg:self-start lg:overflow-y-auto lg:overflow-x-visible lg:pb-0 scrollbar-thin">
                    {order.map((x, i) => {
                      const on = x.key === active.key, c = GROUP_COLOR[x.group] ?? "var(--c1)";
                      const head = i === 0 || order[i - 1].group !== x.group;
                      return (
                        <React.Fragment key={x.key}>
                          {head && <p className="hidden px-1 pt-2 text-[10px] font-bold uppercase tracking-wider lg:block" style={{ color: c }}>{x.group}</p>}
                          <button disabled={!x.markdown} onClick={() => setSel(x.key)} aria-current={on}
                            className={cn("flex min-w-[190px] items-center gap-2 rounded-xl border bg-card px-3 py-2 text-left transition lg:min-w-0", on ? "shadow-md" : "hover:bg-muted/60", !x.markdown && "opacity-50")}
                            style={on ? { borderColor: c, boxShadow: `0 0 0 1px ${c}` } : undefined}>
                            <span className="min-w-0 flex-1"><span className="block truncate text-[13px] font-semibold">{x.label}</span><span className="block truncate text-[11px] text-muted-foreground">{x.markdown ? `${x.words.toLocaleString("en-IN")} words` : x.status === "skipped" ? "not selected" : x.status === "error" ? "failed" : "not written"}</span></span>
                            <Status s={x.status} />
                          </button>
                        </React.Fragment>
                      );
                    })}
                  </nav>
                  <div className="min-w-0 space-y-4">
                    <div className="flex flex-wrap items-center gap-2">
                      <h2 className="font-display text-xl font-bold">{active.label}</h2>
                      <Badge variant={active.mode === "llm" ? "success" : "warning"}>{active.mode === "llm" ? "Written by the model on computed data" : "Computed data only"}</Badge>
                      {active.model && <Badge variant="muted">{active.model}</Badge>}
                      {active.missing?.length > 0 && <Badge variant="warning">{active.missing.length} section(s) missing</Badge>}
                    </div>
                    <Tabs defaultValue="doc" key={active.key}>
                      <TabsList><TabsTrigger value="doc">Document</TabsTrigger><TabsTrigger value="findings">Findings</TabsTrigger></TabsList>
                      <TabsContent value="doc"><Card><CardContent className="p-6 sm:p-8"><Markdown>{active.markdown ?? ""}</Markdown></CardContent></Card></TabsContent>
                      <TabsContent value="findings"><Blocks blocks={active.display} /></TabsContent>
                    </Tabs>
                  </div>
                </div>
              </TabsContent>
              <TabsContent value="actions">
                {!d.actions.length ? <EmptyState icon={ListChecks} title="No actions yet" body="Each strategy builder ends with an action plan; they are collected here." /> : (
                  <Card><CardContent className="p-5">
                    <div className="mb-3 flex flex-wrap items-center gap-2">
                      <select value={disc} onChange={(e) => setDisc(e.target.value)} className="h-9 rounded-xl border bg-card px-3 text-sm" aria-label="Discipline"><option value="all">All disciplines</option>{discs.map((x) => <option key={x}>{x}</option>)}</select>
                      {brands.length > 1 && <select value={brand} onChange={(e) => setBrand(e.target.value)} className="h-9 rounded-xl border bg-card px-3 text-sm" aria-label="Brand"><option value="all">All brands</option>{brands.map((x) => <option key={x}>{x}</option>)}</select>}
                      <span className="ml-auto text-sm text-muted-foreground tabular">{acts.length} action{acts.length === 1 ? "" : "s"}</span>
                    </div>
                    <div className="max-h-[640px] overflow-auto rounded-xl border scrollbar-thin">
                      <Table>
                        <THead><TR>{["#", "Discipline", "Brand", "Action", "Owner", "When", "KPI", "Target", "P"].map((h) => <TH key={h}>{h}</TH>)}</TR></THead>
                        <TBody>{acts.map((a, i) => (
                          <TR key={`${a.id}-${i}`}>
                            <TD className="tabular text-xs text-muted-foreground">{a.id}</TD><TD className="whitespace-nowrap text-[13px]">{a.discipline_label}</TD><TD className="text-[13px]">{a.brand || "—"}</TD>
                            <TD className="min-w-[280px] text-[13px] font-medium">{a.title}</TD><TD className="text-[13px]">{a.owner || "—"}</TD><TD className="whitespace-nowrap text-[13px]">{a.when || "—"}</TD>
                            <TD className="text-[13px]">{a.kpi || "—"}</TD><TD className="text-[13px]">{a.target || "—"}</TD>
                            <TD><Badge variant={a.priority === 1 ? "danger" : a.priority === 2 ? "warning" : "muted"}>{a.priority}</Badge></TD>
                          </TR>
                        ))}</TBody>
                      </Table>
                    </div>
                  </CardContent></Card>
                )}
              </TabsContent>
            </Tabs>
          </div>
        );
      }}</Async>
    </div>
  );
}
