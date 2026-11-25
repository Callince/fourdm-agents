"use client";
import * as React from "react";
import Link from "next/link";
import { Bell, Clock, Filter, Radio, Trophy } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Funnel } from "@/components/ui/charts";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { KW_STATUS, WINDOWS } from "@/lib/seo";
import { compact, fmtInt, signedPct } from "@/lib/utils";
import { Tile } from "./forecast";

type R = Record<string, unknown>;
const arr = (v: unknown): R[] => (Array.isArray(v) ? (v.filter((x) => x && typeof x === "object") as R[]) : []);
const o = (v: unknown): R => (v && typeof v === "object" && !Array.isArray(v) ? (v as R) : {});
const num = (v: unknown): number | null => (typeof v === "number" && isFinite(v) ? v : null);
const str = (v: unknown) => (typeof v === "string" ? v : "");
const SEV: Record<string, "danger" | "warning" | "info"> = { critical: "danger", warning: "warning", info: "info" };

export default function View({ output, campaignId }: { output: Record<string, unknown>; campaignId: string }) {
  const funnel = arr(output.funnel), alerts = arr(output.alerts), schedule = arr(output.schedule), sb = o(output.status_board), fr = o(output.freshness), ranks = o(output.ranks);
  const stage = (s: string) => funnel.find((x) => x.stage === s);
  return (
    <div className="space-y-5">
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Tile icon={Radio} color={output.live === true ? "var(--c5)" : "var(--m-live)"} label="Status" value={output.live === true ? "Live" : "Built, not live"} sub={output.live === true ? "the paid daily position check is on" : "the paid position check starts at Go live"} />
        <Tile icon={Filter} color="var(--c1)" label="Clicks · 28 days" value={compact(num(stage("clicks")?.value))} sub={`${signedPct(num(stage("clicks")?.vs_baseline))} vs previous 28`} />
        <Tile icon={Trophy} color="var(--c5)" label="Tracked in top 3" value={fmtInt(num(o(ranks.buckets).top3))} sub={`of ${fmtInt(num(ranks.tracked))} tracked keywords`} />
        <Tile icon={Bell} color="var(--c7)" label="Open alerts" value={alerts.length} sub={`${alerts.filter((a) => a.severity === "critical").length} critical`} />
      </div>
      <div className="grid gap-4 xl:grid-cols-2">
        <div className="rounded-2xl border bg-card p-4">
          <p className="mb-3 font-semibold">Organic funnel — first reading</p>
          {funnel.some((s) => num(s.value) != null) ? <Funnel steps={funnel.filter((s) => num(s.value) != null).map((s) => ({ label: str(s.label) || str(s.stage), value: num(s.value) as number }))} relative="previous" /> : <p className="rounded-xl border border-dashed p-4 text-sm text-muted-foreground">No Search Console or GA4 organic rows are stored, so the funnel is empty.</p>}
          <p className="mt-3 flex items-start gap-2 rounded-xl bg-amber-500/10 p-3 text-xs text-amber-800 dark:text-amber-200"><Clock className="mt-0.5 size-3.5 shrink-0" />{str(fr.lag_note) || "Search Console data arrives two to three days late."}{str(fr.gsc_to) ? ` Newest day on record: ${str(fr.gsc_to)}.` : ""}</p>
        </div>
        <div className="rounded-2xl border bg-card p-4">
          <p className="mb-3 font-semibold">Keyword status board</p>
          <Tabs defaultValue="30">
            <TabsList>{WINDOWS.map((w) => <TabsTrigger key={w} value={String(w)}>{w} days</TabsTrigger>)}</TabsList>
            {WINDOWS.map((w) => { const b = o(sb[String(w)]); return (
              <TabsContent key={w} value={String(w)}>
                {num(b.tracked) ? (
                  <><div className="grid grid-cols-2 gap-2 sm:grid-cols-4">{(Object.keys(KW_STATUS) as (keyof typeof KW_STATUS)[]).map((k) => (
                    <div key={k} className="rounded-xl border p-3" style={{ borderLeft: `4px solid ${KW_STATUS[k].color}` }}><p className="text-[11px] font-semibold text-muted-foreground">{KW_STATUS[k].label.replace("Keyword ", "")}</p><p className="font-display text-2xl font-bold tabular" style={{ color: KW_STATUS[k].color }}>{fmtInt(num(b[k]))}</p></div>))}</div>
                    <p className="mt-2 text-xs text-muted-foreground tabular">{str(b.from)} → {str(b.to)} against {str(b.prev_from)} → {str(b.prev_to)} · {fmtInt(num(b.tracked))} keywords on the board</p></>
                ) : <p className="rounded-xl border border-dashed p-4 text-sm text-muted-foreground">No positions are stored for the tracked keywords, so the {w}-day board is empty.</p>}
              </TabsContent>); })}
          </Tabs>
        </div>
      </div>
      <div className="rounded-2xl border bg-card p-4">
        <p className="mb-3 flex items-center gap-2 font-semibold"><Bell className="size-4 text-rose-500" /> Alerts at this reading <Badge variant="muted">{alerts.length}</Badge></p>
        {alerts.length ? <ul className="space-y-2">{alerts.slice(0, 8).map((a, i) => (
          <li key={i} className="rounded-xl border p-3 text-sm"><p className="flex flex-wrap items-center gap-1.5"><Badge variant={SEV[str(a.severity)] ?? "info"}>{str(a.severity)}</Badge><span className="font-semibold">{str(a.title)}</span></p>
            <div className="mt-2 grid gap-2 text-[13px] md:grid-cols-2"><p><span className="text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">Likely reason · </span>{str(a.reason) || "—"}</p><p><span className="text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">Action · </span>{str(a.action) || "—"}</p></div></li>))}</ul>
          : <p className="text-sm text-muted-foreground">No alert is open at this first reading.</p>}
      </div>
      {schedule.length > 0 && (
        <div className="overflow-x-auto rounded-2xl border bg-card">
          <table className="w-full min-w-[620px] text-sm"><thead><tr className="border-b text-left text-[11px] uppercase tracking-wider text-muted-foreground"><th className="px-4 py-2.5">Source</th><th className="px-3">Refreshed</th><th className="px-3">Delay</th><th className="px-3">Runs</th></tr></thead>
            <tbody>{schedule.map((s, i) => <tr key={i} className="border-b last:border-0"><td className="px-4 py-2 font-medium">{str(s.source)}</td><td className="px-3 whitespace-nowrap">{str(s.every)}</td><td className="px-3 text-muted-foreground">{str(s.lag)}</td><td className="px-3">{s.paid === true ? <Badge variant="warning">paid part only when live</Badge> : <Badge variant="success">always</Badge>}</td></tr>)}</tbody></table>
        </div>
      )}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border bg-muted/30 p-4 text-sm">
        <p className="max-w-2xl text-muted-foreground">This is the reading taken when the builder ran. The live dashboard keeps reading on schedule and is where you put the campaign live.</p>
        <Button asChild variant="brand"><Link href={`/live?c=${campaignId}`}><Radio /> Open the live dashboard</Link></Button>
      </div>
    </div>
  );
}
