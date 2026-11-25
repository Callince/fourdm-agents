"use client";
import * as React from "react";
import Link from "next/link";
import { Users } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { BarList, Chart, Donut, Funnel, Sparkline } from "@/components/ui/charts";
import { Async, EmptyState, Skeleton } from "@/components/ui/states";
import type { ApiState } from "@/lib/api";
import { fmt, fmtInt, pct } from "@/lib/utils";
import { STAGE_LABEL } from "./types";

export type Overview = {
  totals: { visitors: number; consented: number; converted: number; avg_engagement: number; active_30d: number; with_lead: number };
  funnel: { label: string; value: number }[];
  rfm: { label: string; value: number; avg_engagement: number; conversion: number }[];
  affinities: { label: string; value: number; views: number }[];
  regions: { label: string; value: number }[];
  cities: { label: string; value: number }[];
  devices: { label: string; value: number }[];
  sources: { label: string; value: number }[];
  trend: { label: string; sessions: number; visitors: number }[];
};

export function Glance({ state }: { state: ApiState<Overview> }) {
  return (
    <Async
      state={state}
      loading={
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          {[0, 1, 2, 3].map((i) => (
            <Skeleton key={i} className="h-28 rounded-2xl" />
          ))}
        </div>
      }
      isEmpty={(d) => !d.totals.visitors}
      empty={
        <EmptyState
          icon={Users}
          title="No visitor profiles yet"
          body="Audience profiles are built by the rollup engine from tagged traffic. Install the tag (Settings → Setup) and profiles appear after the next hourly rollup."
          action={
            <Button asChild variant="outline">
              <Link href="/settings?tab=setup">Open setup</Link>
            </Button>
          }
        />
      }
    >
      {(d) => {
        const t = d.totals;
        const tiles = [
          { label: "Visitor profiles", value: fmtInt(t.visitors), sub: `${fmtInt(t.active_30d)} active in 30 days`, spark: d.trend.map((x) => x.visitors) },
          { label: "Marketing-consented", value: pct(t.visitors ? t.consented / t.visitors : 0), sub: `${fmtInt(t.consented)} can be activated` },
          { label: "Converted", value: fmtInt(t.converted), sub: `${pct(t.visitors ? t.converted / t.visitors : 0)} of profiles · ${fmtInt(t.with_lead)} leads` },
          { label: "Avg engagement", value: fmt(t.avg_engagement, 1), sub: "0–100 composite score" },
        ];
        return (
          <div className="space-y-4">
            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
              {tiles.map((x, i) => (
                <Card key={x.label} className="relative overflow-hidden p-4 animate-fade-up" style={{ animationDelay: `${i * 40}ms` }}>
                  <div className="absolute inset-x-0 top-0 h-1" style={{ background: i === 0 ? "var(--m-audience)" : `var(--c${i + 1})` }} />
                  <p className="text-[13px] font-semibold text-muted-foreground">{x.label}</p>
                  <p className="mt-1 font-display text-2xl font-bold tabular">{x.value}</p>
                  {x.spark && x.spark.length > 1 ? <Sparkline data={x.spark} color="var(--m-audience)" height={28} /> : null}
                  <p className="mt-1 truncate text-xs text-muted-foreground">{x.sub}</p>
                </Card>
              ))}
            </div>
            <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-4">
              <Card>
                <CardHeader>
                  <CardTitle>Funnel stage</CardTitle>
                  <CardDescription>Where each visitor is today</CardDescription>
                </CardHeader>
                <CardContent>
                  <Funnel steps={d.funnel.map((f) => ({ label: STAGE_LABEL[f.label] ?? f.label, value: f.value }))} />
                </CardContent>
              </Card>
              <Card>
                <CardHeader>
                  <CardTitle>RFM segments</CardTitle>
                  <CardDescription>Recency × frequency × engagement quintiles</CardDescription>
                </CardHeader>
                <CardContent>
                  <BarList color="var(--m-audience)" items={d.rfm.map((r) => ({ label: r.label, value: r.value, sub: `${pct(r.conversion, 0)} conv` }))} />
                </CardContent>
              </Card>
              <Card>
                <CardHeader>
                  <CardTitle>Content affinity</CardTitle>
                  <CardDescription>Visitors who viewed each topic / product</CardDescription>
                </CardHeader>
                <CardContent>
                  {d.affinities.length ? <BarList color="var(--c2)" items={d.affinities.slice(0, 8).map((a) => ({ label: a.label, value: a.value }))} /> : <p className="text-sm text-muted-foreground">No content views yet</p>}
                </CardContent>
              </Card>
              <Card>
                <CardHeader>
                  <CardTitle>Geography & device</CardTitle>
                  <CardDescription>Latest region and primary device</CardDescription>
                </CardHeader>
                <CardContent className="space-y-4">
                  <Chart spec={{ type: "hbar", height: 170, x: "label", data: d.regions.slice(0, 6), series: [{ key: "value", label: "Visitors", color: "var(--m-audience)" }] }} />
                  <Donut height={110} data={d.devices} />
                </CardContent>
              </Card>
            </div>
          </div>
        );
      }}
    </Async>
  );
}
