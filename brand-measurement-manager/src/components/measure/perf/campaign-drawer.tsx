"use client";
import * as React from "react";
import { ExternalLink, Globe, Megaphone, Users } from "lucide-react";
import { Chart } from "@/components/ui/charts";
import { Badge } from "@/components/ui/badge";
import { Async, EmptyState, LoadingBlock } from "@/components/ui/states";
import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/table";
import { useApi } from "@/lib/api";
import type { MeasureState } from "@/lib/period";
import { STAGES } from "@/lib/measure";
import { dayLabel, type CampaignDetail } from "./shared";
import { BasisBadge, DeltaChip, Drawer, GapNote, PlatformChip, Segmented, show } from "./ui";

const stageLabel = (k: string) => STAGES.find((s) => s.key === k)?.label ?? (k ? k : "Not classified");
type Series = "spend" | "impressions" | "clicks" | "conversions";

function Stat({ label, value, children }: { label: string; value: string; children?: React.ReactNode }) {
  return (
    <div className="min-w-0 rounded-xl border bg-card p-3">
      <p className="truncate text-[11px] font-medium text-muted-foreground">{label}</p>
      <p className="font-display text-lg font-bold leading-tight tabular">{value}</p>
      {children && <div className="mt-0.5">{children}</div>}
    </div>
  );
}
const H = ({ icon: Icon, children }: { icon: React.ComponentType<{ className?: string }>; children: React.ReactNode }) => (
  <h3 className="mb-2 flex items-center gap-2 font-display text-sm font-semibold"><Icon className="size-4 text-muted-foreground" />{children}</h3>
);

/** The campaign side panel: trend, ad sets, creatives with their copy, who it reached, what its visitors did. */
export function CampaignDrawer({ m, sel, onClose }: { m: MeasureState; sel: { platform: string; campaign: string } | null; onClose: () => void }) {
  const url = sel ? m.withP(`/api/measure/perf/campaign?platform=${encodeURIComponent(sel.platform)}&campaign=${encodeURIComponent(sel.campaign)}`) : null;
  const state = useApi<CampaignDetail>(url);
  const [series, setSeries] = React.useState<Series>("spend");
  const stale = !!sel && !!state.data && (state.data.campaign !== sel.campaign || state.data.platform !== sel.platform);
  return (
    <Drawer open={!!sel} onOpenChange={(o) => !o && onClose()} title={sel?.campaign ?? "Campaign"}
      description={sel && <><PlatformChip platform={sel.platform} />{state.data && !stale && state.data.attributes && <>
        <Badge variant="outline">{stageLabel(state.data.attributes.funnel_stage)}</Badge>
        {state.data.attributes.campaign_type && <Badge variant="outline">{state.data.attributes.campaign_type.replace(/_/g, " ")}</Badge>}
        {state.data.attributes.objective && <Badge variant="outline">{state.data.attributes.objective}</Badge>}
        {state.data.attributes.geo && <Badge variant="outline">{state.data.attributes.geo}</Badge>}
      </>}</>}>
      {stale ? <LoadingBlock rows={8} /> : (
        <Async state={state} loading={<LoadingBlock rows={8} />}>{(d) => {
          const cur = d.currency, t = d.total;
          if (!d.found || (t.spend === 0 && t.impressions === 0)) return <><EmptyState title="No delivery in this period" body="This campaign has no stored delivery for the dates chosen." /><GapNote gaps={d.gaps} /></>;
          const money = cur === "INR" ? "₹" : "";
          return (
            <>
              <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                <Stat label="Spend" value={show(t.spend, "money", cur, true)}><DeltaChip d={d.delta.spend} good="none" /></Stat>
                <Stat label="Impressions" value={show(t.impressions, "int", cur, true)}><DeltaChip d={d.delta.impressions} /></Stat>
                <Stat label="CTR" value={show(t.ctr, "pct")}><DeltaChip d={d.delta.ctr} /></Stat>
                <Stat label="CPM" value={show(t.cpm, "money", cur)}><DeltaChip d={d.delta.cpm} good="down" /></Stat>
                <Stat label="Clicks" value={show(t.clicks, "int")}><DeltaChip d={d.delta.clicks} /></Stat>
                <Stat label="Conversions" value={show(t.conversions, "int")}><DeltaChip d={d.delta.conversions} /></Stat>
                <Stat label="Cost per conversion" value={show(t.cpa, "money", cur)}><DeltaChip d={d.delta.cpa} good="down" /></Stat>
                <Stat label="Reach" value={show(d.reach.measured.now, "int", cur, true)}><BasisBadge basis={d.reach.measured.basis} note={d.reach.measured.note} /></Stat>
              </div>

              <section>
                <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
                  <H icon={Megaphone}>Day by day</H>
                  <Segmented label="Series" value={series} onChange={setSeries} options={[{ key: "spend", label: "Spend" }, { key: "impressions", label: "Impressions" }, { key: "clicks", label: "Clicks" }, { key: "conversions", label: "Conversions" }]} />
                </div>
                <Chart spec={{ type: "area", data: d.daily.map((x) => ({ label: dayLabel(x.date, false), value: x[series] })), series: [{ key: "value", label: series[0].toUpperCase() + series.slice(1), color: "var(--m-builder)" }], unit: series === "spend" ? (money as "₹" | "") : "", height: 180 }} />
                {d.attributes?.first_date && <p className="mt-1 text-xs text-muted-foreground">First seen {dayLabel(d.attributes.first_date)} · last seen {d.attributes.last_date ? dayLabel(d.attributes.last_date) : "—"} · {t.days} days live in this period</p>}
              </section>

              <section>
                <H icon={Users}>Who it was aimed at</H>
                <p className="text-sm text-muted-foreground">{d.audience_line || "The platform exposes no audience description for this campaign."}</p>
                {d.mediums.length > 0 && <p className="mt-1 text-sm text-muted-foreground">Ran on {d.mediums.map((x) => `${x.label} (${show(ratioOf(x.spend, d.mediums), "pct")})`).join(", ")}.</p>}
              </section>

              {d.adsets.length > 0 && (
                <section>
                  <H icon={Users}>Ad sets / ad groups ({d.adsets.length})</H>
                  <div className="rounded-xl border">
                    <Table>
                      <THead><TR><TH>Ad set</TH><TH className="text-right">Spend</TH><TH className="text-right">CTR</TH><TH className="text-right">Conv.</TH><TH className="text-right">Cost / conv.</TH></TR></THead>
                      <TBody>{d.adsets.map((a) => (
                        <TR key={a.key}>
                          <TD><p className="max-w-56 truncate font-medium" title={a.label}>{a.label}</p>{a.audience && <p className="max-w-56 truncate text-[11px] text-muted-foreground" title={a.audience}>{a.audience}</p>}</TD>
                          <TD className="text-right tabular">{show(a.spend, "money", cur, true)}</TD><TD className="text-right tabular">{show(a.ctr, "pct")}</TD>
                          <TD className="text-right tabular">{show(a.conversions, "int")}</TD><TD className="text-right tabular">{show(a.cpa, "money", cur)}</TD>
                        </TR>))}</TBody>
                    </Table>
                  </div>
                </section>
              )}

              {d.ads.length > 0 && (
                <section>
                  <H icon={Megaphone}>Creatives and what they say ({d.ads.length})</H>
                  <ul className="space-y-2">
                    {d.ads.map((a) => (
                      <li key={a.key} className="flex gap-3 rounded-xl border bg-card p-3">
                        {a.creative_url && (
                          // eslint-disable-next-line @next/next/no-img-element
                          <img src={a.creative_url} alt="" loading="lazy" referrerPolicy="no-referrer" className="size-14 shrink-0 rounded-lg border object-cover" onError={(e) => { e.currentTarget.style.display = "none"; }} />
                        )}
                        <div className="min-w-0 flex-1">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <p className="min-w-0 truncate text-sm font-semibold" title={a.ad}>{a.ad || "(no ad name)"}</p>
                            {a.format && <Badge variant="muted">{a.format}</Badge>}
                            {a.theme_label && <Badge variant="info">{a.theme_label}</Badge>}
                          </div>
                          {a.narrative ? <p className="mt-0.5 text-sm text-muted-foreground">“{a.narrative}”</p> : <p className="mt-0.5 text-sm text-muted-foreground">The platform exposes no copy for this ad.</p>}
                          <p className="mt-1 flex flex-wrap gap-x-3 gap-y-0.5 text-xs tabular text-muted-foreground">
                            <span>{show(a.spend, "money", cur, true)} spent</span><span>CTR {show(a.ctr, "pct")}</span><span>{show(a.conversions, "int")} conv.</span><span>{show(a.cpa, "money", cur)} each</span>
                            {a.adset && <span className="max-w-full truncate">in {a.adset}</span>}
                          </p>
                        </div>
                      </li>
                    ))}
                  </ul>
                </section>
              )}

              <section>
                <H icon={Globe}>What its visitors did on the site (GA4)</H>
                {d.ga4.matched ? (
                  <>
                    <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                      <Stat label="Sessions" value={show(d.ga4.sessions, "int")} /><Stat label="Engaged sessions" value={show(d.ga4.engaged_rate, "pct")} />
                      <Stat label="Key events" value={show(d.ga4.key_events, "int")} /><Stat label="Engaged time / session" value={d.ga4.avg_engagement_seconds == null ? "—" : `${Math.round(d.ga4.avg_engagement_seconds)}s`} />
                    </div>
                    <p className="mt-1.5 text-xs text-muted-foreground">Matched to GA4 campaign {d.ga4.ga4_campaigns.map((g) => `“${g.name}” (${g.match})`).join(", ")}.</p>
                    {d.ga4.landing_pages.length > 0 && (
                      <div className="mt-2 rounded-xl border">
                        <Table>
                          <THead><TR><TH>Landing page</TH><TH className="text-right">Sessions</TH><TH className="text-right">Engaged</TH><TH className="text-right">Key events</TH><TH className="text-right">Rate</TH></TR></THead>
                          <TBody>{d.ga4.landing_pages.map((p) => (
                            <TR key={p.landing_page}><TD className="max-w-52 truncate font-mono text-xs" title={p.landing_page}>{p.landing_page}</TD><TD className="text-right tabular">{show(p.sessions, "int")}</TD>
                              <TD className="text-right tabular">{show(p.engaged_rate, "pct")}</TD><TD className="text-right tabular">{show(p.key_events, "int")}</TD><TD className="text-right tabular">{show(p.key_event_rate, "pct")}</TD></TR>))}</TBody>
                        </Table>
                      </div>
                    )}
                  </>
                ) : <p className="text-sm text-muted-foreground">No GA4 sessions could be tied to this campaign in the period.</p>}
              </section>

              {d.reach.rows.length > 0 && (
                <section>
                  <H icon={Users}>Reach as the platform reported it</H>
                  <p className="mb-2 text-xs text-muted-foreground">Reach cannot be added across periods: each row stands on its own.</p>
                  <div className="max-h-64 overflow-y-auto rounded-xl border scrollbar-thin">
                    <Table>
                      <THead><TR><TH>Period</TH><TH>Level</TH><TH className="text-right">Reach</TH><TH className="text-right">Frequency</TH></TR></THead>
                      <TBody>{d.reach.rows.map((r, i) => (
                        <TR key={i}><TD className="whitespace-nowrap tabular">{dayLabel(r.period_start, false)} – {dayLabel(r.period_end)}</TD><TD className="max-w-40 truncate text-xs text-muted-foreground">{r.level === "adset" ? r.adset : "Campaign"}</TD>
                          <TD className="text-right tabular">{show(r.reach, "int")}</TD><TD className="text-right tabular">{r.frequency == null ? "—" : r.frequency.toFixed(2)}</TD></TR>))}</TBody>
                    </Table>
                  </div>
                </section>
              )}
              <GapNote gaps={d.gaps} />
              {d.ads.some((a) => a.landing_url) && <p className="flex items-center gap-1 text-xs text-muted-foreground"><ExternalLink className="size-3" />Ads link to {[...new Set(d.ads.map((a) => a.landing_url).filter(Boolean))].slice(0, 3).join(", ")}</p>}
            </>
          );
        }}</Async>
      )}
    </Drawer>
  );
}
const ratioOf = (v: number, all: { spend: number }[]) => { const t = all.reduce((s, x) => s + x.spend, 0); return t > 0 ? v / t : null; };
