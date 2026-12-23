"use client";
import * as React from "react";
import { CheckCircle2, CircleDollarSign, DatabaseZap, Library, Search, TriangleAlert, XCircle } from "lucide-react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/table";
import type { AgentViewProps } from "./index";

/** S3 view: what was procured per competitor, what the shared 7-day cache saved, and what could not be read. */
type Pull = { competitor: string; key: string; kind: string; items: number; cached: boolean; cost_usd: number | null; ok: boolean; note?: string; source?: string };
type Out = { pulls?: Pull[]; brand_footprint?: { meta_ads?: number; google_ads?: number; source?: string }; cache_hits?: number; partial?: boolean; canary?: { ok?: boolean; note?: string }; seo?: { domains?: number; source?: string }; serp?: { keywords?: number; date?: string | null };
  competitors?: { name: string; key: string }[]; cost_usd?: number | null; is_demo?: boolean; depth?: string; coverage?: { sources?: string[]; gaps?: string[] } };
const KIND: Record<string, string> = { meta_ads: "Meta ads", google_ads: "Google ads", ig_posts: "Instagram", youtube: "YouTube", fb_posts: "Facebook posts", fb_comments: "Comments", seo: "Search" };
const ORDER = ["meta_ads", "google_ads", "ig_posts", "youtube", "fb_posts", "fb_comments", "seo"];
const n = (v: number | null | undefined) => (v == null ? "—" : new Intl.NumberFormat("en-IN").format(v));

function Tile({ icon: Icon, color, label, value, sub }: { icon: React.ComponentType<{ className?: string }>; color: string; label: string; value: React.ReactNode; sub?: React.ReactNode }) {
  return (
    <Card className="glow-card" style={{ "--glow": color } as React.CSSProperties}>
      <CardContent className="flex items-start gap-3 p-4">
        <span className="grid size-10 shrink-0 place-items-center rounded-xl text-white shadow-sm" style={{ background: color }}><Icon className="size-5" /></span>
        <div className="min-w-0"><p className="text-[11px] font-bold uppercase tracking-wider text-muted-foreground">{label}</p><p className="font-display text-xl font-bold tabular">{value}</p>{sub && <p className="text-xs text-muted-foreground">{sub}</p>}</div>
      </CardContent>
    </Card>
  );
}

export default function View({ output }: AgentViewProps) {
  const o = (output ?? {}) as Out;
  const pulls = Array.isArray(o.pulls) ? o.pulls : [];
  if (!pulls.length && !o.brand_footprint) return null;
  const brandKeys = new Set((o.competitors ?? []).map((c) => c.key));
  const comp = pulls.filter((p) => !brandKeys.size || brandKeys.has(p.key));
  const kinds = ORDER.filter((k) => comp.some((p) => p.kind === k));
  const names = [...new Map(comp.map((p) => [p.key, p.competitor])).entries()];
  const failed = comp.filter((p) => !p.ok).length, cached = comp.filter((p) => p.cached).length;
  const ads = comp.filter((p) => p.ok && (p.kind === "meta_ads" || p.kind === "google_ads")).reduce((s, p) => s + p.items, 0);
  return (
    <div className="space-y-4">
      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <Tile icon={Library} color="var(--c1)" label="Competitor ads read" value={n(ads)} sub={`${names.length} competitor(s) · ${o.depth ?? "standard"} depth`} />
        <Tile icon={DatabaseZap} color="var(--c5)" label="From the shared cache" value={`${cached} of ${comp.length}`} sub="A competitor pulled for any brand in the last 7 days costs nothing" />
        <Tile icon={CircleDollarSign} color="var(--c4)" label="Paid in this stage" value={o.is_demo ? "$0" : o.cost_usd != null ? `$${o.cost_usd.toFixed(3)}` : "—"} sub={o.is_demo ? "Demo brand — no provider is called" : "What the services reported charging"} />
        <Tile icon={Search} color="var(--c3)" label="Search presence" value={`${n(o.seo?.domains)} domains`} sub={`${n(o.serp?.keywords)} keywords with positions${o.serp?.date ? ` · ${o.serp.date}` : ""}`} />
      </div>
      {o.partial && (
        <div className="flex items-start gap-3 rounded-2xl border border-amber-500/40 bg-amber-500/5 p-4 text-sm">
          <TriangleAlert className="mt-0.5 size-5 shrink-0 text-amber-600 dark:text-amber-400" />
          <div><p className="font-semibold">The competitor picture is partial — {failed} pull(s) failed. The run goes on.</p>
            {(o.coverage?.gaps ?? []).length > 0 && <ul className="mt-1 list-disc space-y-0.5 pl-5 text-muted-foreground">{(o.coverage?.gaps ?? []).slice(0, 6).map((g, i) => <li key={i}>{g}</li>)}</ul>}</div>
        </div>
      )}
      {names.length > 0 && (
        <Card>
          <CardHeader><CardTitle>What was procured, per competitor</CardTitle><CardDescription>Items read per source. “cached” = already fresh in the shared store, so nothing was pulled or paid again.</CardDescription></CardHeader>
          <CardContent className="overflow-x-auto px-2 sm:px-5">
            <Table>
              <THead><TR><TH>Competitor</TH>{kinds.map((k) => <TH key={k} className="text-right">{KIND[k] ?? k}</TH>)}</TR></THead>
              <TBody>
                {names.map(([key, name]) => (
                  <TR key={key}>
                    <TD className="whitespace-nowrap font-semibold">{name}</TD>
                    {kinds.map((k) => {
                      const p = comp.find((x) => x.key === key && x.kind === k);
                      return (
                        <TD key={k} className="whitespace-nowrap text-right tabular" title={p?.note}>
                          {!p ? <span className="text-muted-foreground">—</span> : !p.ok ? <span className="inline-flex items-center gap-1 text-rose-600 dark:text-rose-400"><XCircle className="size-3.5" /> failed</span>
                            : <span className="inline-flex items-center gap-1.5">{n(p.items)}{p.cached ? <Badge variant="success">cached</Badge> : <CheckCircle2 className="size-3.5 text-emerald-500" />}</span>}
                        </TD>
                      );
                    })}
                  </TR>
                ))}
              </TBody>
            </Table>
          </CardContent>
        </Card>
      )}
      <div className="grid gap-4 lg:grid-cols-2">
        <Card>
          <CardHeader><CardTitle>The brand&apos;s own public footprint</CardTitle><CardDescription>Read exactly as a competitor&apos;s is, so share of voice compares like with like.</CardDescription></CardHeader>
          <CardContent className="flex flex-wrap gap-6 text-sm">
            <div><p className="font-display text-2xl font-bold tabular">{n(o.brand_footprint?.meta_ads)}</p><p className="text-muted-foreground">Meta ads</p></div>
            <div><p className="font-display text-2xl font-bold tabular">{n(o.brand_footprint?.google_ads)}</p><p className="text-muted-foreground">Google ads</p></div>
            <p className="basis-full text-xs text-muted-foreground">Source: {o.brand_footprint?.source || "not pulled"}</p>
          </CardContent>
        </Card>
        <Card>
          <CardHeader><CardTitle>How it was procured</CardTitle></CardHeader>
          <CardContent className="space-y-2 text-sm">
            <ul className="list-disc space-y-1 pl-5">{(o.coverage?.sources ?? []).map((s, i) => <li key={i}>{s}</li>)}</ul>
            {!(o.coverage?.sources ?? []).length && <p className="text-muted-foreground">Nothing could be read from any source in this run.</p>}
            {o.canary?.note && <p className="flex items-start gap-2 text-xs text-muted-foreground"><Badge variant={o.canary.ok ? "success" : "danger"}>canary {o.canary.ok ? "ok" : "failed"}</Badge><span>{o.canary.note}</span></p>}
          </CardContent>
        </Card>
      </div>
    </div>
  );
}
