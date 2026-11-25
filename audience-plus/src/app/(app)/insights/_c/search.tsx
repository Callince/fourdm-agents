"use client";
import { Search } from "lucide-react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Async, EmptyState } from "@/components/ui/states";
import { Badge } from "@/components/ui/badge";
import { Chart } from "@/components/ui/charts";
import { Table, THead, TBody, TR, TH, TD } from "@/components/ui/table";
import { useApi } from "@/lib/api";
import { ago, compact, fmt, fmtInt, pct } from "@/lib/utils";

type Split = { val: string; clicks: number; impressions: number; pos: number | null };
type Resp = {
  days: number;
  totals: { clicks: number; impressions: number; ctr: number | null; position: number | null };
  brandSplit: Split[];
  trend: { date: string; clicks: number; impressions: number }[];
  brandTrend: { date: string; val: string; clicks: number; impressions: number }[];
  topQueries: { query: string; branded: boolean | null; clicks: number; impressions: number; position: number | null }[];
  sites: { site: string; clicks: number }[];
  lastPull: string | null; hasData: boolean;
  brandShareOfCovered: number | null;
  queryCoverage: { clicksCovered: number; clicksTotal: number; share: number | null; note: string };
};

function Stat({ label, value, sub }: { label: string; value: string; sub?: string }) {
  return (
    <div className="rounded-xl border p-3">
      <p className="text-xs text-muted-foreground">{label}</p>
      <p className="font-display text-2xl tabular">{value}</p>
      {sub && <p className="text-xs text-muted-foreground">{sub}</p>}
    </div>
  );
}

export function SearchTab() {
  const s = useApi<Resp>("/api/firstparty/search?days=90");
  return (
    <Async state={s} isEmpty={(d) => !d.hasData}
      empty={<EmptyState icon={Search} title="No Search Console data yet"
        body="Pick a Search Console property under Connections and pull. It comes through Windsor.ai from the property the brand already verified." />}>
      {(d) => {
        const brand = d.brandSplit.find((b) => b.val === "branded");
        const nonBrand = d.brandSplit.find((b) => b.val === "nonbranded");
        // Pivot the brand trend into one row per date for the chart.
        const byDate = new Map<string, { date: string; branded: number; nonbranded: number }>();
        for (const r of d.brandTrend) {
          const row = byDate.get(r.date) ?? { date: r.date, branded: 0, nonbranded: 0 };
          if (r.val === "branded") row.branded += r.clicks; else row.nonbranded += r.clicks;
          byDate.set(r.date, row);
        }
        const trend = [...byDate.values()].sort((a, b) => a.date.localeCompare(b.date));
        return (
          <div className="space-y-4">
            <p className="text-sm text-muted-foreground">
              What the market searches for, from the brand&apos;s own Search Console. Last 90 days
              {d.lastPull && <> · pulled {ago(d.lastPull)}</>}.
            </p>

            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
              <Stat label="Clicks" value={compact(d.totals.clicks)} />
              <Stat label="Impressions" value={compact(d.totals.impressions)} />
              <Stat label="CTR" value={pct(d.totals.ctr, 2)} />
              <Stat label="Average position" value={d.totals.position === null ? "—" : fmt(d.totals.position, 1)} />
            </div>

            <Card>
              <CardHeader>
                <CardTitle className="flex flex-wrap items-center gap-2">
                  Brand pull vs market interest
                  {d.brandShareOfCovered !== null && <Badge variant="info">{pct(d.brandShareOfCovered, 0)} brand</Badge>}
                </CardTitle>
                <CardDescription>
                  Brand searches are demand the brand already owns. Non-brand searches are demand it can still win.
                  Reported together they hide which of the two is moving.
                </CardDescription>
              </CardHeader>
              <CardContent className="space-y-3">
                <div className="grid gap-3 sm:grid-cols-2">
                  <div className="rounded-xl border p-3">
                    <p className="text-xs text-muted-foreground">Brand searches</p>
                    <p className="font-display text-2xl tabular">{compact(brand?.clicks ?? 0)}</p>
                    <p className="text-xs text-muted-foreground">
                      {fmtInt(brand?.impressions ?? 0)} impressions · average position {brand?.pos === null || brand?.pos === undefined ? "—" : fmt(brand.pos, 1)}
                    </p>
                  </div>
                  <div className="rounded-xl border p-3">
                    <p className="text-xs text-muted-foreground">Non-brand searches</p>
                    <p className="font-display text-2xl tabular">{compact(nonBrand?.clicks ?? 0)}</p>
                    <p className="text-xs text-muted-foreground">
                      {fmtInt(nonBrand?.impressions ?? 0)} impressions · average position {nonBrand?.pos === null || nonBrand?.pos === undefined ? "—" : fmt(nonBrand.pos, 1)}
                    </p>
                  </div>
                </div>
                {trend.length > 0 && (
                  <Chart spec={{ type: "area", data: trend, x: "date",
                    series: [{ key: "branded", label: "Brand clicks" }, { key: "nonbranded", label: "Non-brand clicks" }],
                    unit: "count", height: 240 }} />
                )}
                <p className="text-xs text-muted-foreground">
                  {d.queryCoverage.note} Measured on {pct(d.queryCoverage.share, 0)} of clicks
                  ({fmtInt(d.queryCoverage.clicksCovered)} of {fmtInt(d.queryCoverage.clicksTotal)}), so these shares are
                  shares of what Google reports, not of all traffic.
                </p>
              </CardContent>
            </Card>

            <Card>
              <CardHeader><CardTitle>Top queries</CardTitle><CardDescription>Brand classification is ours, not Google&apos;s</CardDescription></CardHeader>
              <CardContent>
                <div className="max-h-96 overflow-auto scrollbar-thin rounded-xl border">
                  <Table>
                    <THead><TR><TH>Query</TH><TH>Type</TH><TH className="text-right">Clicks</TH><TH className="text-right">Impressions</TH><TH className="text-right">Position</TH></TR></THead>
                    <TBody>
                      {d.topQueries.slice(0, 60).map((q) => (
                        <TR key={q.query}>
                          <TD className="max-w-72 truncate">{q.query}</TD>
                          <TD>{q.branded === null ? <Badge variant="muted">?</Badge> : q.branded ? <Badge variant="default">Brand</Badge> : <Badge variant="outline">Market</Badge>}</TD>
                          <TD className="text-right tabular">{fmtInt(q.clicks)}</TD>
                          <TD className="text-right tabular">{fmtInt(q.impressions)}</TD>
                          <TD className="text-right tabular">{q.position === null ? "—" : fmt(q.position, 1)}</TD>
                        </TR>
                      ))}
                    </TBody>
                  </Table>
                </div>
              </CardContent>
            </Card>
          </div>
        );
      }}
    </Async>
  );
}
