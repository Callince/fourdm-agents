"use client";
import * as React from "react";
import Link from "next/link";
import { AlertTriangle, Coins } from "lucide-react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Async, EmptyState } from "@/components/ui/states";
import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/table";
import { useApi } from "@/lib/api";
import { ago, cn, compact, fmtInt } from "@/lib/utils";

type Row = { platform: string; campaign: string; accounts: string; spend: number; clicks: number; impressions: number; platformConversions: number; matched: boolean; sessions: number; leads: number; sales: number; costPerLead: number | null; costPerSale: number | null; clickToSession: number | null };
type Resp = { days: number; currency: string; lastPull: string | null; totals: { spend: number; clicks: number; platformConversions: number; leads: number; sales: number; costPerLead: number | null; costPerSale: number | null }; rows: Row[]; unmatched: number };

const RANGES = [7, 30, 90];

/** Platform spend (Windsor.ai) next to Audience+'s own consented outcomes — cost per REAL lead and sale. */
export function PaidPerformance() {
  const [days, setDays] = React.useState(30);
  const state = useApi<Resp>(`/api/ads/performance?days=${days}`);
  const money = (v: number | null | undefined, cur: string) => (v == null ? "—" : `${cur === "INR" ? "₹" : `${cur} `}${v >= 100000 ? compact(v) : fmtInt(v)}`);
  return (
    <Card>
      <CardHeader className="flex-row flex-wrap items-start justify-between gap-3">
        <div>
          <CardTitle className="flex items-center gap-2"><Coins className="size-4 text-m-campaigns" /> Paid performance</CardTitle>
          <CardDescription>Ad spend from Google Ads and Meta (via Windsor.ai), matched by campaign name to the leads and dealer-confirmed sales Audience+ recorded itself.</CardDescription>
        </div>
        <div className="flex items-center gap-1 rounded-xl bg-muted p-1" role="radiogroup" aria-label="Period">
          {RANGES.map((r) => (
            <button key={r} role="radio" aria-checked={days === r} onClick={() => setDays(r)} className={cn("rounded-lg px-3 py-1 text-sm font-semibold", days === r ? "bg-card shadow-sm" : "text-muted-foreground")}>{r}d</button>
          ))}
        </div>
      </CardHeader>
      <CardContent>
        <Async
          state={state}
          isEmpty={(d) => !d.rows.length}
          empty={
            <EmptyState
              icon={Coins}
              title="No ad spend pulled yet"
              body="Connect Windsor.ai, tick this brand's Google Ads and Meta accounts, and pull — spend then appears here next to real leads and sales."
              action={<Button asChild size="sm"><Link href="/settings?tab=ads">Set up in Ad accounts</Link></Button>}
            />
          }
        >
          {(d) => (
            <div className="flex flex-col gap-4">
              <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
                {[
                  ["Spend", money(d.totals.spend, d.currency)],
                  ["Platform conversions", fmtInt(d.totals.platformConversions)],
                  ["Real leads (on site)", fmtInt(d.totals.leads)],
                  ["Cost per real lead", money(d.totals.costPerLead, d.currency)],
                  ["Cost per sale", money(d.totals.costPerSale, d.currency)],
                ].map(([l, v]) => (
                  <div key={l} className="rounded-xl border p-3">
                    <p className="text-xs font-semibold text-muted-foreground">{l}</p>
                    <p className="mt-1 font-display text-xl font-bold tabular">{v}</p>
                  </div>
                ))}
              </div>
              {d.unmatched > 0 && (
                <p className="flex items-start gap-2 rounded-xl border border-amber-500/30 bg-amber-500/5 p-3 text-sm">
                  <AlertTriangle className="mt-0.5 size-4 shrink-0 text-amber-500" />
                  {d.unmatched} campaign{d.unmatched > 1 ? "s have" : " has"} spend but no on-site sessions or leads with a matching <code>utm_campaign</code>. Tag ad URLs with utm_campaign equal to the campaign name.
                </p>
              )}
              <Table>
                <THead>
                  <TR><TH>Campaign</TH><TH className="text-right">Spend</TH><TH className="text-right">Clicks</TH><TH className="text-right">Platform conv.</TH><TH className="text-right">Sessions</TH><TH className="text-right">Leads</TH><TH className="text-right">Sales</TH><TH className="text-right">Cost / lead</TH><TH className="text-right">Cost / sale</TH></TR>
                </THead>
                <TBody>
                  {d.rows.slice(0, 50).map((r) => (
                    <TR key={`${r.platform}|${r.campaign}`}>
                      <TD>
                        <p className="max-w-[260px] truncate font-semibold" title={r.campaign}>{r.campaign}</p>
                        <p className="text-xs text-muted-foreground">
                          <Badge variant="outline" className="mr-1">{r.platform === "google_ads" ? "Google" : "Meta"}</Badge>
                          {!r.matched && <span className="text-amber-600 dark:text-amber-400">no utm match</span>}
                        </p>
                      </TD>
                      <TD className="text-right tabular">{money(r.spend, d.currency)}</TD>
                      <TD className="text-right tabular">{fmtInt(r.clicks)}</TD>
                      <TD className="text-right tabular">{fmtInt(r.platformConversions)}</TD>
                      <TD className="text-right tabular">{fmtInt(r.sessions)}</TD>
                      <TD className="text-right tabular">{fmtInt(r.leads)}</TD>
                      <TD className="text-right tabular">{fmtInt(r.sales)}</TD>
                      <TD className="text-right tabular">{money(r.costPerLead, d.currency)}</TD>
                      <TD className="text-right tabular font-semibold">{money(r.costPerSale, d.currency)}</TD>
                    </TR>
                  ))}
                </TBody>
              </Table>
              {d.lastPull && <p className="text-xs text-muted-foreground">Spend last pulled {ago(d.lastPull)} · refreshes nightly.</p>}
            </div>
          )}
        </Async>
      </CardContent>
    </Card>
  );
}
