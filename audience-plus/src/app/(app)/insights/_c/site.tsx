"use client";
import { Globe, TriangleAlert } from "lucide-react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Async, EmptyState } from "@/components/ui/states";
import { Badge } from "@/components/ui/badge";
import { BarList, Chart } from "@/components/ui/charts";
import { Table, THead, TBody, TR, TH, TD } from "@/components/ui/table";
import { useApi } from "@/lib/api";
import { ago, compact, fmt, fmtInt, pct } from "@/lib/utils";

type Dim = { val: string; sessions: number; engaged: number; conversions: number; convRate: number | null; share: number | null };
type Totals = {
  sessions: number; engagedSessions: number; users: number; newUsers: number; views: number; conversions: number;
  engagementRate: number | null; avgDurationS: number | null; conversionRate: number | null; viewsPerSession: number | null; newUserShare: number | null;
};
type Resp = {
  days: number; totals: Totals; summedTotals: Totals; totalsBasis: "primary-property" | "all-properties";
  channels: Dim[]; devices: Dim[]; regions: Dim[]; pages: Dim[];
  trend: { date: string; sessions: number; engaged: number; conversions: number }[];
  properties: { account_id: string; account_name: string; sessions: number }[];
  lastPull: string | null; hasData: boolean;
  duplication: { pairs: { aName: string; bName: string; diffCorrelation: number; ratio: number; ratioCv: number }[]; primary: { account_name: string } | null; message: string } | null;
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

export function SiteTab() {
  const s = useApi<Resp>("/api/firstparty/site?days=90");
  return (
    <Async state={s} isEmpty={(d) => !d.hasData}
      empty={<EmptyState icon={Globe} title="No GA4 data yet"
        body="Pick a GA4 property under Connections and pull. Nothing needs to be added to the client's website — the data comes through Windsor.ai from the property they already have." />}>
      {(d) => (
        <div className="space-y-4">
          <p className="text-sm text-muted-foreground">
            The brand&apos;s own site, measured through their existing GA4 property — no tag of ours on their pages.
            Last 90 days{d.lastPull && <> · pulled {ago(d.lastPull)}</>}.
          </p>

          {d.duplication && (
            <Card className="border-amber-500/40">
              <CardHeader>
                <CardTitle className="flex items-center gap-2"><TriangleAlert className="size-4 text-amber-600" /> Several properties measure the same site</CardTitle>
                <CardDescription>{d.duplication.message}</CardDescription>
              </CardHeader>
              <CardContent>
                <Table>
                  <THead><TR><TH>Property</TH><TH>Property</TH><TH className="text-right">Change correlation</TH><TH className="text-right">Ratio</TH><TH className="text-right">Ratio variation</TH></TR></THead>
                  <TBody>
                    {d.duplication.pairs.map((p, i) => (
                      <TR key={i}>
                        <TD className="truncate">{p.aName}</TD>
                        <TD className="truncate">{p.bName}</TD>
                        <TD className="text-right tabular">{p.diffCorrelation.toFixed(3)}</TD>
                        <TD className="text-right tabular">{p.ratio.toFixed(2)}x</TD>
                        <TD className="text-right tabular">{pct(p.ratioCv)}</TD>
                      </TR>
                    ))}
                  </TBody>
                </Table>
                <p className="mt-2 text-xs text-muted-foreground">
                  Totals below use {d.duplication.primary?.account_name ?? "the largest property"} alone
                  ({fmtInt(d.totals.sessions)} sessions). Summing every selected property would report {fmtInt(d.summedTotals.sessions)}.
                </p>
              </CardContent>
            </Card>
          )}

          <div className="grid gap-3 sm:grid-cols-3 lg:grid-cols-6">
            <Stat label="Sessions" value={compact(d.totals.sessions)} sub={d.totalsBasis === "primary-property" ? "primary property" : `${d.properties.length} property(ies)`} />
            <Stat label="Users" value={compact(d.totals.users)} sub={d.totals.newUserShare !== null ? `${pct(d.totals.newUserShare, 0)} new` : undefined} />
            <Stat label="Engaged" value={pct(d.totals.engagementRate)} sub="engagement rate" />
            <Stat label="Session length" value={d.totals.avgDurationS === null ? "—" : `${fmt(d.totals.avgDurationS, 0)}s`} sub="average" />
            <Stat label="Pages / session" value={fmt(d.totals.viewsPerSession, 1)} />
            <Stat label="Key events" value={d.totals.conversions > 0 ? compact(d.totals.conversions) : "none"} sub={d.totals.conversions > 0 ? pct(d.totals.conversionRate, 2) + " of sessions" : "not configured in GA4"} />
          </div>

          {d.totals.conversions === 0 && (
            <p className="rounded-xl border border-amber-500/30 bg-amber-500/5 p-3 text-sm">
              <b>GA4 records no key events for this property.</b> Engagement, landing pages and geography all work, but
              conversion cannot be measured anywhere until someone marks the enquiry or dealer-locator event as a key
              event in GA4 Admin. That single change switches on the landing-page analysis.
            </p>
          )}

          <Chart spec={{ type: "area", title: "Sessions and engaged sessions", data: d.trend, x: "date",
            series: [{ key: "sessions", label: "Sessions" }, { key: "engaged", label: "Engaged" }], unit: "count", height: 260 }} />

          <div className="grid gap-4 lg:grid-cols-2">
            <Card>
              <CardHeader><CardTitle>Where the traffic comes from</CardTitle><CardDescription>GA4 default channel grouping</CardDescription></CardHeader>
              <CardContent><BarList unit="count" items={d.channels.slice(0, 8).map((c) => ({ label: c.val, value: c.sessions, sub: c.share !== null ? pct(c.share, 0) : undefined }))} /></CardContent>
            </Card>
            <Card>
              <CardHeader><CardTitle>Devices</CardTitle><CardDescription>Which screen the brand is actually judged on</CardDescription></CardHeader>
              <CardContent><BarList unit="count" color="var(--c3)" items={d.devices.slice(0, 5).map((c) => ({ label: c.val, value: c.sessions, sub: c.share !== null ? pct(c.share, 0) : undefined }))} /></CardContent>
            </Card>
            <Card>
              <CardHeader>
                <CardTitle className="flex items-center gap-2">Demand by state <Badge variant="muted">top 15</Badge></CardTitle>
                <CardDescription>Compared against dealer coverage in the Findings tab</CardDescription>
              </CardHeader>
              <CardContent><BarList unit="count" color="var(--c2)" items={d.regions.slice(0, 15).map((c) => ({ label: c.val, value: c.sessions }))} /></CardContent>
            </Card>
            <Card>
              <CardHeader><CardTitle>Landing pages</CardTitle><CardDescription>Where visits begin</CardDescription></CardHeader>
              <CardContent>
                <div className="max-h-80 overflow-auto scrollbar-thin rounded-xl border">
                  <Table>
                    <THead><TR><TH>Page</TH><TH className="text-right">Sessions</TH><TH className="text-right">Engaged</TH></TR></THead>
                    <TBody>
                      {d.pages.slice(0, 30).map((p) => (
                        <TR key={p.val}>
                          <TD className="max-w-72 truncate font-mono text-xs">{p.val}</TD>
                          <TD className="text-right tabular">{fmtInt(p.sessions)}</TD>
                          <TD className="text-right tabular">{p.sessions ? pct(p.engaged / p.sessions, 0) : "—"}</TD>
                        </TR>
                      ))}
                    </TBody>
                  </Table>
                </div>
              </CardContent>
            </Card>
          </div>
        </div>
      )}
    </Async>
  );
}
