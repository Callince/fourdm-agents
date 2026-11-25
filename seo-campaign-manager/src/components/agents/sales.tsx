"use client";
import * as React from "react";
import { BadgeCheck, BookOpen, Coins, FileSpreadsheet, Filter, Handshake, MapPin, MousePointerClick, Scale, ShoppingCart, Smartphone, Sparkles, Target, Users } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { BarList, Chart } from "@/components/ui/charts";
import { EmptyState } from "@/components/ui/states";
import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/table";
import { compact, fmt, fmtInt, money, pct } from "@/lib/utils";
import { BasisBadge, Gaps, Kpi, Num, NumH, PointList, Scroll, Section, arr, isRec, n, rec, s, strs, type Rec } from "./past";

/** SEO to Sales: the SEO to Conversion table, quadrants, splits and the limits of the join. */
export default function View({ output }: { output: Rec; campaignId: string }) {
  const o = rec(output);
  const table = arr(o.table), byCluster = arr(o.by_cluster), byIntent = arr(o.by_intent), byDevice = arr(o.by_device), byLoc = arr(o.by_location);
  const quad = rec(o.quadrants), hi = arr(quad.high_traffic_low_cvr), lo = arr(quad.low_traffic_high_cvr), t = rec(o.totals), assisted = rec(o.assisted);
  const sheet = isRec(o.sheet) ? o.sheet : null;
  const basis = s(o.value_basis) || "none", cur = s(o.currency) || "INR";
  const [open, setOpen] = React.useState<number | null>(null);
  const cash = (v: unknown, short = false) => money(n(v), cur, short);
  if (!table.length) {
    return (
      <div className="space-y-4">
        <EmptyState icon={ShoppingCart} title="The SEO to Conversion table is empty" body="No GA4 Organic Search sessions are stored for this brand. Connect GA4 and Search Console, mark the enquiry or purchase as a key event, and run this agent again. Nothing is estimated in its place." />
        {sheet && <Section title="The sales sheet" icon={FileSpreadsheet} color="var(--c6)" description={`${s(sheet.filename)} · ${fmtInt(n(sheet.rows))} rows`}><PointList items={strs(sheet.notes)} color="var(--c6)" empty="Read, but there is nothing to join it to." /></Section>}
        <Section title="Limits that will apply" icon={Scale} color="var(--c4)"><PointList items={strs(o.limits)} color="var(--c4)" empty="—" /></Section>
        <Gaps output={o} />
      </div>
    );
  }
  const quadCard = (r: Rec, color: string, i: number) => (
    <div key={i} className="rounded-xl border p-3" style={{ borderLeft: `3px solid ${color}` }}>
      <div className="flex items-center justify-between gap-2"><p className="min-w-0 truncate font-mono text-xs font-semibold" title={s(r.landing_page)}>{s(r.landing_page)}</p><span className="shrink-0 text-xs tabular">{fmtInt(n(r.sessions))} sessions · <span className="font-semibold">{pct(n(r.cvr), 2)}</span></span></div>
      <p className="mt-0.5 truncate text-[11px] text-muted-foreground">{s(r.cluster) || "no cluster mapped"}{s(r.intent) ? ` · ${s(r.intent)}` : ""}{n(r.exit_rate) != null ? ` · ${pct(n(r.exit_rate), 0)} leave on landing` : ""}</p>
      <p className="mt-1.5 text-xs leading-relaxed">{s(r.action)}</p>
    </div>
  );

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center gap-2 text-xs">
        <Badge variant="outline">{s(rec(o.window).from)} → {s(rec(o.window).to)}</Badge>
        <Badge variant="success">Leads: observed (GA4)</Badge>
        <Badge variant={basis === "observed" ? "success" : basis === "assumed" ? "warning" : "muted"}>Sales and revenue: {basis === "none" ? "not available" : basis}</Badge>
        <Badge variant={o.paths_source === "bigquery" ? "success" : o.paths_source === "reconstructed" ? "warning" : "muted"}>Paths: {s(o.paths_source) || "none"}</Badge>
        <Badge variant={sheet ? (sheet.joinable ? "success" : "warning") : "muted"}>{sheet ? `Sales sheet: ${sheet.joinable ? "joined" : "not joinable"}` : "No sales sheet"}</Badge>
        <Badge variant={o.narrative_mode === "llm" ? "brand" : "muted"}>{o.narrative_mode === "llm" ? "Model reasoning" : "Computed reasoning"}</Badge>
      </div>

      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Kpi icon={Users} label="Organic sessions" value={compact(n(t.sessions))} sub={n(t.clicks) != null ? `${compact(n(t.clicks))} Search Console clicks` : "GA4"} color="var(--c3)" />
        <Kpi icon={Target} label="Key events" value={fmtInt(n(t.key_events))} sub={`Conversion rate ${pct(n(t.cvr), 2)}`} color="var(--c5)" />
        <Kpi icon={Handshake} label="Sales" value={n(t.sales) != null ? fmt(n(t.sales), 1) : "—"} sub={<span className="inline-flex items-center gap-1.5"><BasisBadge basis={basis} />from {fmtInt(n(t.leads))} leads</span>} color="var(--c1)" />
        <Kpi icon={Coins} label="Revenue" value={cash(t.revenue, true)} sub={n(t.value_per_session) != null ? `${cash(t.value_per_session)} per session` : "Not available"} color="var(--c4)" />
      </div>

      <p className="rounded-xl border border-dashed p-3 text-xs leading-relaxed text-muted-foreground"><span className="font-semibold text-foreground">How value is counted. </span>{s(o.value_method)} Leads are {s(o.lead_basis)}.</p>

      {s(o.summary) && <Section title="How organic traffic converts" icon={Sparkles} color="var(--m-builder)"><p className="text-sm leading-relaxed">{s(o.summary)}</p></Section>}

      <div className="grid gap-5 lg:grid-cols-2">
        <Section title="Conversion rate by cluster" icon={Filter} color="var(--c5)" description="Sessions and key events of the landing pages each query cluster leads to.">
          <Chart spec={{ type: "hbar", data: byCluster.filter((c) => n(c.cvr) != null).slice(0, 10).map((c) => ({ cluster: s(c.cluster).slice(0, 22), cvr: (n(c.cvr) ?? 0) * 100 })), x: "cluster", series: [{ key: "cvr", label: "Conversion rate", color: "var(--c5)" }], unit: "%", height: Math.max(180, Math.min(10, byCluster.length) * 30 + 30) }} />
        </Section>
        <Section title="Sessions by cluster" icon={MousePointerClick} color="var(--c3)" description="Where the organic traffic lands.">
          <BarList items={byCluster.slice(0, 10).map((c) => ({ label: s(c.cluster), value: n(c.sessions) ?? 0, sub: `${fmtInt(n(c.key_events))} key events${basis !== "none" ? ` · ${cash(c.value_per_session)}/session` : ""}` }))} color="var(--c3)" />
        </Section>
      </div>

      <Section title="SEO to Conversion table" icon={ShoppingCart} color="var(--m-builder)" description={`${fmtInt(n(o.table_rows_total))} organic landing pages. Click a row for the reasoning and the action. The join is at landing-page and date-window level.`}>
        <Scroll className="max-h-[34rem]">
          <Table>
            <THead><TR><TH>Cluster · landing page</TH><TH className="hidden md:table-cell">Keyword group</TH><NumH>Clicks</NumH><NumH>Sessions</NumH><NumH>Engaged</NumH><NumH>Key events</NumH><NumH>Conv.</NumH><NumH>Leads</NumH><NumH>Sales</NumH><NumH>Revenue</NumH><NumH>Value / session</NumH></TR></THead>
            <TBody>{table.map((r, i) => (
              <React.Fragment key={i}>
                <TR className="cursor-pointer" onClick={() => setOpen(open === i ? null : i)}>
                  <TD className="max-w-[14rem]"><p className="truncate font-mono text-xs font-semibold" title={s(r.landing_page)}>{s(r.landing_page)}</p><p className="truncate text-[11px] text-muted-foreground">{s(r.cluster) || "no cluster mapped"}{s(r.intent) ? ` · ${s(r.intent)}` : ""}</p></TD>
                  <TD className="hidden max-w-[13rem] truncate text-xs text-muted-foreground md:table-cell" title={strs(r.keyword_group).join(", ")}>{strs(r.keyword_group).join(", ") || "—"}</TD>
                  <Num>{fmtInt(n(r.clicks))}</Num><Num>{fmtInt(n(r.sessions))}</Num><Num>{fmtInt(n(r.engaged_sessions))}</Num><Num>{fmtInt(n(r.key_events))}</Num><Num>{pct(n(r.cvr), 2)}</Num><Num>{fmtInt(n(r.leads))}</Num>
                  <Num>{n(r.sheet_sales) != null ? fmtInt(n(r.sheet_sales)) : n(r.sales) != null ? fmt(n(r.sales), 1) : "—"}</Num><Num>{n(r.sheet_revenue) != null ? cash(r.sheet_revenue, true) : cash(r.revenue, true)}</Num><Num>{cash(r.value_per_session)}</Num>
                </TR>
                {open === i && (
                  <TR className="bg-muted/40 hover:bg-muted/40"><TD colSpan={11} className="whitespace-normal">
                    <div className="grid gap-3 py-1 text-xs leading-relaxed md:grid-cols-2">
                      <div><p className="mb-1 font-semibold">Reasoning <span className="font-normal text-muted-foreground">· {s(r.reasoning_basis)}</span></p><p className="text-muted-foreground">{s(r.reasoning)}</p></div>
                      <div><p className="mb-1 font-semibold">Action</p><p className="text-muted-foreground">{s(r.action)}</p>{n(r.sheet_leads) != null && <p className="mt-2"><Badge variant="success">Sales sheet (observed)</Badge> {fmtInt(n(r.sheet_leads))} leads · {fmtInt(n(r.sheet_sales))} sales · {cash(r.sheet_revenue)}</p>}</div>
                    </div>
                  </TD></TR>
                )}
              </React.Fragment>
            ))}</TBody>
          </Table>
        </Scroll>
      </Section>

      <div className="grid gap-5 lg:grid-cols-2">
        <Section title="High traffic, low conversion" icon={BookOpen} color="var(--c7)" description={`${s(rec(quad.rules).high_traffic)}; ${s(rec(quad.rules).low_cvr)}.`}>
          <div className="space-y-2">{hi.length ? hi.map((r, i) => quadCard(r, "var(--c7)", i)) : <p className="text-sm text-muted-foreground">No landing page falls in this quadrant.</p>}</div>
        </Section>
        <Section title="Low traffic, high conversion" icon={BadgeCheck} color="var(--c5)" description={`${s(rec(quad.rules).low_traffic)}; ${s(rec(quad.rules).high_cvr)}.`}>
          <div className="space-y-2">{lo.length ? lo.map((r, i) => quadCard(r, "var(--c5)", i)) : <p className="text-sm text-muted-foreground">No landing page falls in this quadrant.</p>}</div>
        </Section>
      </div>

      <div className="grid gap-5 lg:grid-cols-3">
        <Section title="By intent" icon={Filter} color="var(--c6)">
          <div className="space-y-2">{byIntent.map((r, i) => <div key={i} className="flex items-center justify-between gap-3 rounded-lg border px-3 py-2 text-sm"><span className="font-medium capitalize">{s(r.intent)}</span><span className="text-xs tabular text-muted-foreground">{pct(n(r.share_of_sessions), 0)} of sessions · <span className="font-semibold text-foreground">{pct(n(r.cvr), 2)}</span></span></div>)}</div>
        </Section>
        <Section title="By device" icon={Smartphone} color="var(--c4)">
          <div className="space-y-2">{byDevice.map((r, i) => <div key={i} className="rounded-lg border px-3 py-2 text-sm"><div className="flex items-center justify-between"><span className="font-medium capitalize">{s(r.device)}</span><span className="font-semibold tabular">{pct(n(r.cvr), 2)}</span></div><p className="mt-0.5 text-xs text-muted-foreground tabular">{pct(n(r.share_of_sessions), 0)} of sessions · {pct(n(r.share_of_key_events), 0)} of key events{basis !== "none" ? ` · ${cash(r.revenue, true)}` : ""}</p></div>)}</div>
        </Section>
        <Section title="By location" icon={MapPin} color="var(--c3)">
          {byLoc.length ? <BarList items={byLoc.slice(0, 8).map((r) => ({ label: s(r.location), value: n(r.sessions) ?? 0, sub: `${pct(n(r.cvr), 2)} conv.` }))} color="var(--c3)" /> : <p className="text-sm text-muted-foreground">No city data is stored.</p>}
        </Section>
      </div>

      <div className="grid gap-5 lg:grid-cols-2">
        <Section title="Clusters that sell" icon={BadgeCheck} color="var(--c5)" description="Where more SEO effort is justified."><PointList items={strs(o.sell)} color="var(--c5)" empty="No cluster converts above the site's rate on enough sessions." /></Section>
        <Section title="Traffic that only reads" icon={BookOpen} color="var(--c7)"><PointList items={strs(o.read_only)} color="var(--c7)" empty="No cluster falls well below the site's rate." /></Section>
      </div>

      <div className="grid gap-5 lg:grid-cols-2">
        <Section title="Assisted conversions and the sales sheet" icon={FileSpreadsheet} color="var(--c6)">
          <p className="text-sm leading-relaxed">{assisted.available ? `${fmtInt(n(assisted.organic_first_touch_closed_elsewhere))} rows in the sales sheet began with organic search and closed through another channel.` : s(assisted.reason)}</p>
          {sheet ? (
            <div className="mt-3 rounded-xl border p-3 text-xs">
              <p className="font-semibold">{s(sheet.filename)} · {fmtInt(n(sheet.rows))} rows</p>
              <p className="mt-1 text-muted-foreground">Columns used: {Object.entries(rec(sheet.columns_used)).map(([k, v]) => `${k} = “${s(v)}”`).join(", ") || "none recognised"}</p>
              {sheet.joinable ? <p className="mt-1 text-muted-foreground">{fmtInt(n(sheet.joined_rows))} rows joined to landing pages ({pct(n(sheet.join_rate), 0)}) · {fmtInt(n(rec(sheet.totals).leads))} leads · {fmtInt(n(rec(sheet.totals).sales))} sales · {cash(rec(sheet.totals).revenue)}</p> : <p className="mt-1 text-amber-600 dark:text-amber-400">It could not be joined to landing pages.</p>}
            </div>
          ) : <p className="mt-3 text-xs text-muted-foreground">No sales or enquiry sheet was uploaded with the brief.</p>}
        </Section>
        <Section title="Limits of this analysis" icon={Scale} color="var(--c4)"><PointList items={strs(o.limits)} color="var(--c4)" empty="—" /></Section>
      </div>
      <Gaps output={o} />
    </div>
  );
}
