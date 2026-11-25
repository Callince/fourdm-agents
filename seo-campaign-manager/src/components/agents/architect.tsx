"use client";
import * as React from "react";
import Link from "next/link";
import { AlertTriangle, CalendarRange, Clock, Layers, ListChecks } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { BarList, Chart } from "@/components/ui/charts";
import { fmt } from "@/lib/utils";
import { Tile } from "./forecast";

type R = Record<string, unknown>;
const arr = (v: unknown): R[] => (Array.isArray(v) ? (v.filter((x) => x && typeof x === "object") as R[]) : []);
const o = (v: unknown): R => (v && typeof v === "object" && !Array.isArray(v) ? (v as R) : {});
const num = (v: unknown): number | null => (typeof v === "number" && isFinite(v) ? v : null);
const str = (v: unknown) => (typeof v === "string" ? v : "");
const mon = (m: string) => (/^\d{4}-\d{2}$/.test(m) ? new Date(m + "-01T00:00:00Z").toLocaleString("en", { month: "short", year: "2-digit", timeZone: "UTC" }) : m);

export default function View({ output, campaignId }: { output: Record<string, unknown>; campaignId: string }) {
  const cap = o(output.capacity), need = o(cap.would_need), tot = o(output.totals);
  const months = arr(output.months), ws = arr(output.workstreams), measurement = arr(output.measurement), phases = arr(output.phases);
  const extra = num(cap.extra_items) ?? 0;
  return (
    <div className="space-y-5">
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Tile icon={ListChecks} color="var(--m-plan)" label="Items in the plan" value={num(cap.fit_plan_items) ?? "—"} sub={`${fmt(num(tot.fit_hours), 1)} hours · from ${num(tot.agents) ?? 0} agent(s)`} />
        <Tile icon={CalendarRange} color="var(--c6)" label="Months" value={months.length || "—"} sub={months.length ? `${mon(str(months[0].month))} → ${mon(str(months[months.length - 1].month))}` : "no period"} />
        <Tile icon={Clock} color="var(--c1)" label="Capacity in the brief" value={`${num(cap.dev_hours_per_month) ?? "—"} h · ${num(cap.content_per_month) ?? "—"}`} sub="developer hours · content pieces a month" />
        <Tile icon={AlertTriangle} color={extra ? "var(--c7)" : "var(--c5)"} label="Beyond capacity" value={extra} sub={extra ? `fits with ~${num(need.dev_hours_per_month) ?? "?"} h and ${num(need.content_per_month) ?? "?"} pieces a month` : "everything fits"} />
      </div>
      <div className="grid gap-4 xl:grid-cols-5">
        <div className="rounded-2xl border bg-card p-4 xl:col-span-3">
          <div className="mb-2 flex flex-wrap items-center justify-between gap-2"><p className="font-semibold">Hours by month and owner</p><Badge variant="outline">sequenced and capacity-checked in code</Badge></div>
          <Chart spec={{ type: "stacked", height: 260, x: "label", data: months.map((m) => ({ label: mon(str(m.month)), ...o(m.by_owner) })),
            series: [{ key: "developer", label: "Developer", color: "var(--c6)" }, { key: "writer", label: "Writer", color: "var(--c1)" }, { key: "seo", label: "SEO", color: "var(--c5)" }, { key: "pr", label: "PR", color: "var(--c2)" }, { key: "designer", label: "Designer", color: "var(--c4)" }] }} />
          <div className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-3">
            {months.map((m) => { const dc = num(m.capacity_hours), cc = num(m.content_capacity); return (
              <div key={str(m.month)} className="rounded-xl border px-3 py-2 text-xs"><p className="font-semibold">{mon(str(m.month))}</p><p className="tabular text-muted-foreground">dev {fmt(num(m.dev_hours), 1)}{dc != null ? ` / ${dc}` : ""} h · content {num(m.content_items) ?? 0}{cc != null ? ` / ${cc}` : ""}</p></div>); })}
          </div>
        </div>
        <div className="space-y-4 xl:col-span-2">
          <div className="rounded-2xl border bg-card p-4"><p className="mb-3 flex items-center gap-2 font-semibold"><Layers className="size-4 text-primary" /> Workstreams (hours)</p>
            {ws.length ? <BarList items={ws.map((w) => ({ label: str(w.label) || str(w.workstream), value: num(w.effort_hours) ?? 0, sub: `${num(w.items) ?? 0} item(s)${num(w.extra_items) ? ` · +${num(w.extra_items)} beyond capacity` : ""}` }))} color="var(--m-plan)" /> : <p className="text-sm text-muted-foreground">No workstream has an item.</p>}</div>
          <div className="rounded-2xl border bg-card p-4"><p className="mb-2 font-semibold">Sequence</p>
            <ol className="space-y-1.5 text-sm">{phases.map((p, i) => <li key={i} className="flex items-center justify-between gap-2"><span className="flex items-center gap-2"><span className="grid size-5 place-items-center rounded-md bg-primary/10 text-[11px] font-bold text-primary">{i + 1}</span><span className="capitalize">{str(p.phase) === "unblock" ? "Fixes that unblock" : str(p.phase) === "quick win" ? "Quick wins" : str(p.phase) === "long lead" ? "Long-lead, started early" : "Build-out"}</span></span><span className="text-xs tabular text-muted-foreground">{num(p.items) ?? 0} · {fmt(num(p.effort_hours), 1)} h</span></li>)}</ol></div>
        </div>
      </div>
      {measurement.length > 0 && (
        <div className="overflow-x-auto rounded-2xl border bg-card">
          <table className="w-full min-w-[560px] text-sm"><thead><tr className="border-b text-left text-[11px] uppercase tracking-wider text-muted-foreground"><th className="px-4 py-2.5">Workstream</th><th className="px-3">Metric that proves it</th><th className="px-3">Shows by</th></tr></thead>
            <tbody>{measurement.map((m, i) => <tr key={i} className="border-b last:border-0"><td className="px-4 py-2.5 font-medium">{str(m.label) || str(m.workstream)}</td><td className="px-3 text-muted-foreground">{str(m.metric)}</td><td className="px-3 whitespace-nowrap">{mon(str(m.shows_by))} <span className="text-[11px] text-muted-foreground">(assumed lag)</span></td></tr>)}</tbody></table>
        </div>
      )}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border bg-muted/30 p-4 text-sm">
        <p className="max-w-2xl text-muted-foreground">The full month-wise plan, the change document for the people making the changes, and every download are on the work plan page. The app only recommends — nothing is changed on the site.</p>
        <Button asChild variant="brand"><Link href={`/plan?c=${campaignId}`}><ListChecks /> Open the work plan &amp; reports</Link></Button>
      </div>
    </div>
  );
}
