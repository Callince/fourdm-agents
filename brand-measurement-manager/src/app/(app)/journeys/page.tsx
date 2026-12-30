"use client";
import * as React from "react";
import { Activity, Clock, FileStack, MousePointerClick, Repeat, Route, Target, Users } from "lucide-react";
import { PageHeader } from "@/components/page-header";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Heatmap } from "@/components/ui/charts";
import { Async, EmptyState, LoadingBlock } from "@/components/ui/states";
import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/table";
import { Tip } from "@/components/ui/tooltip";
import { useApi } from "@/lib/api";
import { NoCampaign } from "@/lib/campaign";
import { MeasureBar, useMeasure } from "@/lib/period";
import { fmt, num } from "@/lib/utils";
import { BasisBadge, DeltaChip, GapNote, Method, PlatformChip, Segmented } from "@/components/measure/perf/ui";
import { KpiTile } from "@/components/measure/card";
import { FlowSankey, RateCell, ShareBar, SigChip, SiteRead, numText, pctText, secsText, typeLabel } from "@/components/measure/site/ui";
import type { BehaviourResult, FlowResult, ProfileRow, SiteFunnelResult } from "@/components/measure/site/types";

const ACCENT = "var(--m-flow)";
const DAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
const HOURS = Array.from({ length: 24 }, (_, h) => String(h));
const selectCls = "h-8 max-w-[220px] cursor-pointer rounded-lg border bg-card px-2 text-xs font-medium";

function ProfileTable({ rows, first, label, extra }: { rows: ProfileRow[]; first: string; label?: (r: ProfileRow) => React.ReactNode; extra?: (r: ProfileRow) => React.ReactNode }) {
  return (
    <div className="overflow-x-auto">
      <Table>
        <THead><TR><TH>{first}</TH><TH className="text-right">Sessions</TH><TH>Share</TH><TH className="text-right">Engaged</TH><TH className="text-right">Key events / session</TH><TH className="text-right">Time</TH><TH className="text-right">Pages</TH></TR></THead>
        <TBody>
          {rows.map((r) => (
            <TR key={r.key}>
              <TD className="max-w-[280px] truncate font-medium">{label ? label(r) : r.label}{extra?.(r)}</TD>
              <TD className="text-right tabular">{numText(r.sessions)}</TD>
              <TD><ShareBar v={r.share} /></TD>
              <TD className="text-right"><span className="inline-flex items-center gap-2"><SigChip s={r.engaged_vs_site} /><RateCell r={r.engaged_rate} /></span></TD>
              <TD className="text-right"><span className="inline-flex items-center gap-2"><SigChip s={r.key_vs_site} /><RateCell r={r.key_event_rate} digits={2} /></span></TD>
              <TD className="text-right tabular">{secsText(r.engagement_time)}</TD>
              <TD className="text-right tabular">{r.pages_per_session == null ? "—" : fmt(r.pages_per_session, 2)}</TD>
            </TR>
          ))}
        </TBody>
      </Table>
    </div>
  );
}

function FlowCard({ m, onRead }: { m: ReturnType<typeof useMeasure>; onRead: number }) {
  const [by, setBy] = React.useState<"page" | "type">("page");
  const [channel, setChannel] = React.useState("");
  const [campaign, setCampaign] = React.useState("");
  const qs = `${channel ? `&channel=${encodeURIComponent(channel)}` : ""}${campaign ? `&campaign=${encodeURIComponent(campaign)}` : ""}`;
  const base = m.campaign ? m.withP("/api/measure/site/flow") : null;
  const st = useApi<FlowResult>(base ? `${base}${qs}${onRead ? `&fresh=1&r=${onRead}` : ""}` : null);
  const d = st.data;
  const view = d ? (by === "type" && d.type ? d.type : d.page) : null;
  const name = (p: string) => (by === "type" && d?.type ? typeLabel(p) : p);
  return (
    <>
      <Card>
        <CardHeader>
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <CardTitle className="flex flex-wrap items-center gap-2">How visitors move through the site
                {d?.page && (d.exact
                  ? <Badge variant="success">exact paths</Badge>
                  : <Tip content={<span className="block max-w-xs">Built from GA4 aggregates (landing pages, page views, exits), not from session paths. Entries and exits are sound; single links are estimates. Link GA4 to BigQuery for exact paths.</span>}><span><Badge variant="warning">reconstructed</Badge></span></Tip>)}
                {d?.prorated && <BasisBadge basis="estimated" note="Some stored flow rows cover a longer span than this period and were scaled by the days they share with it." />}
              </CardTitle>
              <CardDescription>Entry page on the left, each next page to the right, every way out collected in Exit. The six busiest pages per step; the rest are “Other pages”.</CardDescription>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <Segmented label="Show the flow by" value={by} onChange={setBy} options={[{ key: "page", label: "By page" }, { key: "type", label: "By page type" }]} />
              <select aria-label="Channel" className={selectCls} value={channel} onChange={(e) => { setChannel(e.target.value); setCampaign(""); }}>
                <option value="">All channels</option>
                {(d?.filters.channels ?? (channel ? [channel] : [])).map((c) => <option key={c} value={c}>{c}</option>)}
              </select>
              <select aria-label="Paid campaign" className={selectCls} value={campaign} onChange={(e) => { setCampaign(e.target.value); setChannel(""); }}>
                <option value="">All campaigns</option>
                {(d?.filters.campaigns ?? []).map((c) => <option key={c.campaign} value={c.campaign}>{c.campaign}</option>)}
              </select>
            </div>
          </div>
        </CardHeader>
        <CardContent>
          <Async state={st} loading={<LoadingBlock rows={6} />}>
            {(f) => !view ? (
              <EmptyState icon={Route} title="No flow for this selection" body={f.gaps[0] ?? "No page-to-page steps are stored for this period."} />
            ) : (
              <div className="space-y-4">
                {by === "type" && !f.typed_pages && <GapNote gaps={["The site has not been read yet, so pages cannot be grouped by type. Use “Read the site” below."]} />}
                <FlowSankey view={view} byType={by === "type" && !!f.type} />
                <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
                  {view.steps.slice(0, 3).map((s) => (
                    <div key={s.depth} className="rounded-xl border p-3">
                      <p className="text-xs text-muted-foreground">Leave after page {s.depth}</p>
                      <p className="font-display text-xl font-bold"><RateCell r={s.exit_rate} /></p>
                      <p className="text-xs text-muted-foreground tabular">{numText(s.exits)} of {numText(s.sessions)} that reached it</p>
                    </div>
                  ))}
                  <div className="rounded-xl border p-3">
                    <p className="text-xs text-muted-foreground">Steps back to a page already seen</p>
                    <p className="font-display text-xl font-bold tabular">{pctText(view.loops.share)}</p>
                    <p className="text-xs text-muted-foreground">loops: a sign of people comparing, or of people lost</p>
                  </div>
                </div>
                {f.compare && f.compare.entries.before != null && (
                  <p className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted-foreground">
                    <span>Against the comparison period:</span>
                    <span className="inline-flex items-center gap-1">entries <DeltaChip d={f.compare.entries} /></span>
                    <span className="inline-flex items-center gap-1">leave from the entry page <DeltaChip d={f.compare.entry_exit_rate} good="down" /></span>
                    <span className="inline-flex items-center gap-1">key-event sessions <DeltaChip d={f.compare.conversions} /></span>
                  </p>
                )}
              </div>
            )}
          </Async>
        </CardContent>
      </Card>

      {view && d && (
        <div className="grid gap-6 xl:grid-cols-2">
          <Card>
            <CardHeader><CardTitle>Where journeys start</CardTitle><CardDescription>Entry pages: how many leave at once, where the rest go next, and how often the visit ends in a key event.</CardDescription></CardHeader>
            <CardContent className="overflow-x-auto">
              <Table>
                <THead><TR><TH>Entry {by === "type" ? "page type" : "page"}</TH><TH>Share</TH><TH className="text-right">Leave at once</TH><TH>Most go next to</TH><TH className="text-right">Key event</TH></TR></THead>
                <TBody>
                  {view.entries.slice(0, 12).map((e) => (
                    <TR key={e.page}>
                      <TD className="max-w-[220px] truncate font-medium">{name(e.page)}<span className="ml-2 text-xs font-normal text-muted-foreground tabular">{numText(e.sessions)}</span></TD>
                      <TD><ShareBar v={e.share} /></TD>
                      <TD className="text-right"><span className="inline-flex items-center gap-2"><SigChip s={e.exit_vs_site} good="below" /><RateCell r={e.exit_rate} /></span></TD>
                      <TD className="max-w-[180px] truncate text-sm">{e.top_next ? <>{name(e.top_next)} <span className="text-xs text-muted-foreground tabular">{pctText(e.top_next_share)}</span></> : <span className="text-muted-foreground">—</span>}</TD>
                      <TD className="text-right"><span className="inline-flex items-center gap-2"><SigChip s={e.key_vs_site} /><RateCell r={e.key_rate} digits={2} /></span></TD>
                    </TR>
                  ))}
                </TBody>
              </Table>
            </CardContent>
          </Card>
          <div className="space-y-6">
            <Card>
              <CardHeader><CardTitle>Where journeys end</CardTitle><CardDescription>Exit pages: the share of all exits, and how many of the sessions that pass through leave there.</CardDescription></CardHeader>
              <CardContent className="overflow-x-auto">
                <Table>
                  <THead><TR><TH>Exit {by === "type" ? "page type" : "page"}</TH><TH>Share of exits</TH><TH className="text-right">Leave from here</TH></TR></THead>
                  <TBody>
                    {view.exits.slice(0, 8).map((x) => (
                      <TR key={x.page}><TD className="max-w-[240px] truncate font-medium">{name(x.page)}</TD><TD><ShareBar v={x.share} color="var(--muted-foreground)" /></TD><TD className="text-right"><RateCell r={x.exit_rate} /></TD></TR>
                    ))}
                  </TBody>
                </Table>
              </CardContent>
            </Card>
            <Card>
              <CardHeader><CardTitle className="flex items-center gap-2">What precedes a key event {!d.exact && <BasisBadge basis="estimated" note="Routes come from the reconstructed flow." />}</CardTitle><CardDescription>The routes that most often end in a lead, a call or a WhatsApp click.</CardDescription></CardHeader>
              <CardContent>
                {view.before_key_event.length === 0 ? <p className="text-sm text-muted-foreground">No route with a key event in this selection.</p> : (
                  <ol className="space-y-2">
                    {view.before_key_event.slice(0, 6).map((r, i) => (
                      <li key={i} className="flex items-center gap-3 text-sm">
                        <span className="w-12 shrink-0 text-right font-semibold tabular">{pctText(r.share)}</span>
                        <span className="flex min-w-0 flex-wrap items-center gap-1">{r.path.map((p, j) => <React.Fragment key={j}>{j > 0 && <span className="text-muted-foreground">→</span>}<span className="max-w-[160px] truncate rounded-md bg-muted px-1.5 py-0.5 text-xs">{name(p)}</span></React.Fragment>)}</span>
                        <span className="ml-auto shrink-0 text-xs text-muted-foreground tabular">{numText(r.conversions)}</span>
                      </li>
                    ))}
                  </ol>
                )}
              </CardContent>
            </Card>
          </div>
        </div>
      )}
      {d && <Method method={d.method} gaps={d.gaps} />}
    </>
  );
}

export default function JourneysPage() {
  const m = useMeasure();
  const [read, setRead] = React.useState(0);
  const suffix = read ? `&fresh=1&r=${read}` : "";   // a new site read changes page types: recompute, do not serve the cache
  const url = (path: string) => { const u = m.campaign ? m.withP(path) : null; return u ? u + suffix : null; };
  const beh = useApi<BehaviourResult>(url("/api/measure/site/behaviour"));
  const fun = useApi<SiteFunnelResult>(url("/api/measure/site/funnel"));
  const [cut, setCut] = React.useState<"channel" | "device" | "type" | "nr" | "landing">("channel");
  const onDone = React.useCallback(() => setRead((n) => n + 1), []);

  return (
    <div>
      <PageHeader title="Website movement" description="How visitors enter, move through and leave the brand's site — and what they do on the way." accent={ACCENT} icon={Route} actions={<MeasureBar m={m} />} />
      {!m.loading && !m.campaign ? <NoCampaign what="website movement" /> : (
        <div className="space-y-6">
          <Async state={beh} loading={<LoadingBlock rows={2} />}>
            {(b) => b.totals.sessions.now == null ? (
              <EmptyState icon={Activity} title="No website data for this period" body={b.gaps[0]} />
            ) : (
              <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
                <KpiTile opens={{ m, k: "site.sessions" }} label="Sessions" value={b.totals.sessions.now == null ? null : numText(b.totals.sessions.now)} was={numText(b.totals.sessions.before)} delta={b.totals.sessions} icon={Activity} color={ACCENT} />
                {/* GA4's daily users added up: a ceiling on the people, said so in the figure */}
                <KpiTile opens={{ m, k: "site.users" }} label="Users" value={b.totals.users.now == null ? null : num(Math.round(b.totals.users.now), "int", { short: true, bound: "ceiling" })} was={numText(b.totals.users.before)} delta={b.totals.users} icon={Users} color={ACCENT} basis="estimated" note={b.users_note} />
                <KpiTile opens={{ m, k: "site.engaged" }} label="Engaged sessions" value={b.totals.engaged_rate.now == null ? null : pctText(b.totals.engaged_rate.now)} was={pctText(b.totals.engaged_rate.before)} delta={b.totals.engaged_rate} icon={MousePointerClick} color={ACCENT} />
                <KpiTile opens={{ m, k: "site.engagement_time" }} label="Engagement time per session" value={b.totals.engagement_time.now == null ? null : secsText(b.totals.engagement_time.now)} was={secsText(b.totals.engagement_time.before)} delta={b.totals.engagement_time} icon={Clock} color={ACCENT} />
                <KpiTile opens={{ m, k: "site.pps" }} label="Pages per session" value={b.totals.pages_per_session.now == null ? null : fmt(b.totals.pages_per_session.now, 2)} was={fmt(b.totals.pages_per_session.before, 2)} delta={b.totals.pages_per_session} icon={FileStack} color={ACCENT} />
                <KpiTile opens={{ m, k: "site.key" }} label="Key events per session" value={b.totals.key_event_rate.now == null ? null : pctText(b.totals.key_event_rate.now, 2)} was={pctText(b.totals.key_event_rate.before, 2)} delta={b.totals.key_event_rate} icon={Target} color={ACCENT}
                  sub={b.returning_share.now != null ? <span className="inline-flex items-center gap-1"><Repeat className="size-3" />{pctText(b.returning_share.now)} returning</span> : undefined} />
              </div>
            )}
          </Async>

          {m.campaign && <FlowCard m={m} onRead={read} />}

          <Async state={fun} loading={<LoadingBlock rows={4} />}>
            {(f) => f.steps.length === 0 ? null : (
              <Card>
                <CardHeader><CardTitle>Site funnel</CardTitle><CardDescription>Of every session: how many engaged, reached a product or pricing page, started a key action, and completed one.</CardDescription></CardHeader>
                <CardContent className="space-y-2">
                  {f.steps.map((s, i) => (
                    <div key={s.key} className="grid grid-cols-[minmax(0,200px)_1fr_auto] items-center gap-3">
                      <div className="min-w-0"><p className="flex items-center gap-1.5 truncate text-sm font-medium">{s.label}<BasisBadge basis={s.basis} note={s.note} /></p>{i > 0 && s.drop != null && <p className="text-xs text-muted-foreground tabular">−{pctText(s.drop)} from the step before</p>}</div>
                      <Tip content={<span className="block max-w-xs">{s.note}{s.high != null && s.low != null && s.high > s.low ? ` Between ${numText(s.low)} and ${numText(s.high)}.` : ""}</span>}>
                        <div className="relative h-7 cursor-help overflow-hidden rounded-lg bg-muted">
                          {s.high != null && s.of_sessions != null && s.now != null && s.now > 0 && s.high > s.now && <div className="absolute inset-y-0 left-0 opacity-30" style={{ width: `${Math.min(1, (s.of_sessions * s.high) / s.now) * 100}%`, background: `repeating-linear-gradient(135deg, ${ACCENT} 0 4px, transparent 4px 7px)` }} />}
                          <div className="absolute inset-y-0 left-0 rounded-lg" style={{ width: `${Math.max(0.004, s.of_sessions ?? 0) * 100}%`, background: ACCENT, opacity: 1 - i * 0.12 }} />
                          <span className="absolute inset-y-0 left-2 flex items-center text-xs font-semibold tabular mix-blend-difference text-white">{s.basis === "estimated" ? "≥\u00a0" : ""}{numText(s.now)} · {pctText(s.of_sessions, (s.of_sessions ?? 1) < 0.1 ? 2 : 0)}</span>
                        </div>
                      </Tip>
                      <DeltaChip d={{ now: s.now, before: s.before, change: s.change }} compactText />
                    </div>
                  ))}
                  <p className="pt-2 text-xs text-muted-foreground">{f.method}</p>
                  <GapNote gaps={f.gaps} />
                </CardContent>
              </Card>
            )}
          </Async>

          <Async state={beh} loading={null}>
            {(b) => b.totals.sessions.now == null ? null : (
              <>
                <Card>
                  <CardHeader>
                    <div className="flex flex-wrap items-start justify-between gap-3">
                      <div><CardTitle>How visitors behave</CardTitle><CardDescription>Each group against the rest of the site. A rate is quoted only from {b.min_sessions} sessions up; ▲ and ▼ appear only when the difference is significant.</CardDescription></div>
                      <Segmented label="Break down by" value={cut} onChange={setCut} options={[{ key: "channel", label: "Channel" }, { key: "device", label: "Device" }, { key: "type", label: "Landing-page type" }, { key: "landing", label: "Landing page" }, { key: "nr", label: "New vs returning" }]} />
                    </div>
                  </CardHeader>
                  <CardContent>
                    {cut === "channel" && <ProfileTable rows={b.by_channel} first="Channel" />}
                    {cut === "device" && <ProfileTable rows={b.by_device} first="Device" />}
                    {cut === "type" && (b.by_landing_type.length ? <ProfileTable rows={b.by_landing_type} first="Landing-page type" label={(r) => typeLabel(r.key)} /> : <p className="text-sm text-muted-foreground">Read the site first — page types come from the site read below.</p>)}
                    {cut === "landing" && <ProfileTable rows={b.landings.slice(0, 20)} first="Landing page" extra={(r) => r.page_type ? <Badge variant="muted" className="ml-2">{typeLabel(r.page_type)}</Badge> : null} />}
                    {cut === "nr" && (b.by_new_returning.length ? <ProfileTable rows={b.by_new_returning} first="Visitor" /> : <p className="text-sm text-muted-foreground">GA4&apos;s new / returning breakdown is not stored for this period.</p>)}
                  </CardContent>
                </Card>

                <Card>
                  <CardHeader><CardTitle>When visitors come</CardTitle><CardDescription>Sessions by hour of day and day of week, in the property&apos;s time zone.</CardDescription></CardHeader>
                  <CardContent>
                    {b.heatmap.available
                      ? <Heatmap data={b.heatmap.cells} rows={DAYS} cols={HOURS} rowKey="row" colKey="col" valueKey="value" unit="count" />
                      : <EmptyState icon={Clock} title="No hourly data" body={b.heatmap.note || "GA4 rows for this period carry no hour, so the hour-by-weekday view cannot be drawn. It is not shown as zeros."} />}
                  </CardContent>
                </Card>
                <Method method={b.method} gaps={b.gaps} />
              </>
            )}
          </Async>

          <Async state={fun} loading={null}>
            {(f) => f.paid.groups.length === 0 ? null : (
              <Card>
                <CardHeader><CardTitle>Paid against organic</CardTitle><CardDescription>Do the visitors the campaigns pay for behave like the ones who come by themselves? Each paid campaign is compared with {f.paid.baseline ? f.paid.baseline.toLowerCase() : "the organic baseline"}.</CardDescription></CardHeader>
                <CardContent className="space-y-5">
                  <ProfileTable rows={f.paid.groups} first="Traffic" />
                  {f.paid.contrasts.length > 0 && (
                    <div className="flex flex-wrap gap-3">
                      {f.paid.contrasts.map((c) => (
                        <div key={c.against} className="rounded-xl border p-3 text-sm">
                          <p className="text-xs text-muted-foreground">Paid against {c.label.toLowerCase()}</p>
                          <p className="mt-1 flex items-center gap-2">Engaged rate <span className="font-semibold tabular">{c.engaged_rate.delta == null ? "—" : `${c.engaged_rate.delta > 0 ? "+" : ""}${(c.engaged_rate.delta * 100).toFixed(1)} pts`}</span>{c.engaged_rate.verdict !== "thin" && <Badge variant={c.engaged_rate.significant ? (c.engaged_rate.verdict === "above" ? "success" : "danger") : "muted"}>{c.engaged_rate.significant ? "significant" : "not significant"}</Badge>}</p>
                          <p className="mt-1 flex items-center gap-2">Key events <span className="font-semibold tabular">{c.key_event_rate.delta == null ? "—" : `${c.key_event_rate.delta > 0 ? "+" : ""}${(c.key_event_rate.delta * 100).toFixed(2)} pts`}</span>{c.key_event_rate.verdict !== "thin" && <Badge variant={c.key_event_rate.significant ? (c.key_event_rate.verdict === "above" ? "success" : "danger") : "muted"}>{c.key_event_rate.significant ? "significant" : "not significant"}</Badge>}</p>
                        </div>
                      ))}
                    </div>
                  )}
                  {f.paid.campaigns.length > 0 && (
                    <div className="overflow-x-auto">
                      <Table>
                        <THead><TR><TH>Platform campaign</TH><TH className="text-right">Sessions</TH><TH className="text-right">Engaged</TH><TH className="text-right">Key events / session</TH><TH className="text-right">Time</TH><TH className="text-right">Pages</TH></TR></THead>
                        <TBody>
                          {f.paid.campaigns.slice(0, 30).map((c) => (
                            <TR key={`${c.platform}|${c.campaign}`}>
                              <TD className="max-w-[340px]"><span className="flex items-center gap-2"><PlatformChip platform={c.platform} /><span className="truncate font-medium">{c.campaign}</span>{c.match && c.match !== "exact" && <Tip content={`Matched to GA4 by: ${c.match}`}><span><Badge variant="muted">{c.match}</Badge></span></Tip>}</span></TD>
                              <TD className="text-right tabular">{numText(c.sessions)}</TD>
                              <TD className="text-right"><span className="inline-flex items-center gap-2"><SigChip s={c.engaged_vs_base ?? c.engaged_vs_site} /><RateCell r={c.engaged_rate} /></span></TD>
                              <TD className="text-right"><span className="inline-flex items-center gap-2"><SigChip s={c.key_vs_base ?? c.key_vs_site} /><RateCell r={c.key_event_rate} digits={2} /></span></TD>
                              <TD className="text-right tabular">{secsText(c.engagement_time)}</TD>
                              <TD className="text-right tabular">{c.pages_per_session == null ? "—" : fmt(c.pages_per_session, 2)}</TD>
                            </TR>
                          ))}
                        </TBody>
                      </Table>
                    </div>
                  )}
                  <p className="text-xs text-muted-foreground">{f.paid.method}</p>
                  <GapNote gaps={f.paid.gaps} />
                </CardContent>
              </Card>
            )}
          </Async>

          {m.campaign && <SiteRead url={m.withP("/api/measure/site/crawl")} onDone={onDone} />}
        </div>
      )}
    </div>
  );
}
