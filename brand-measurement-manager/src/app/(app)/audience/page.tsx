"use client";
import * as React from "react";
import { Compass, Flame, MapPin, Search, Sparkles, UserRound, UsersRound } from "lucide-react";
import { PageHeader } from "@/components/page-header";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Async, EmptyState, LoadingBlock } from "@/components/ui/states";
import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/table";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Tip } from "@/components/ui/tooltip";
import { useApi } from "@/lib/api";
import { NoCampaign } from "@/lib/campaign";
import { MeasureBar, useMeasure } from "@/lib/period";
import { cn, fmt } from "@/lib/utils";
import { BasisBadge, GapNote, Method, Segmented } from "@/components/measure/perf/ui";
import { IndexBar, RateCell, ShareBar, SiteRead, numText, pctText, secsText, typeLabel } from "@/components/measure/site/ui";
import type { AffinityMatrix, AffinityRow, DimTable, IntentResult, InterestsResult, ReachTable, TierMix, WhoResult } from "@/components/measure/site/types";
import { INTENT_LABEL, TIER_LABEL } from "@/components/measure/site/types";

const ACCENT = "var(--m-aiq)";
const TIERS = ["high_intent", "evaluating", "browsing", "bounced"] as const;
const TIER_COLOR: Record<string, string> = { high_intent: "var(--m-aiq)", evaluating: "var(--c2)", browsing: "var(--c3)", bounced: "var(--muted-foreground)" };
const cap = (s: string) => (s ? s[0].toUpperCase() + s.slice(1) : s);
const change = (v: number | null | undefined) => (v == null ? <span className="text-muted-foreground">—</span> : <span className={cn("tabular", v > 0.0005 ? "text-emerald-600 dark:text-emerald-400" : v < -0.0005 ? "text-rose-600 dark:text-rose-400" : "text-muted-foreground")}>{v > 0 ? "+" : ""}{(v * 100).toFixed(Math.abs(v) < 0.1 ? 1 : 0)}%</span>);

function DimCard({ t, title, description, first, limit = 10, label = cap }: { t: DimTable | undefined; title: string; description: string; first: string; limit?: number; label?: (v: string) => string }) {
  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex flex-wrap items-center gap-2">{title}
          {t?.available && t.coverage != null && t.coverage < 0.98 && t.share_of === "dimension" && (
            <Tip content={<span className="block max-w-xs">GA4 reports this for {pctText(t.coverage)} of sessions; the rest fall under its privacy thresholds or carry no value. Shares are of the identified part.</span>}><span><Badge variant="warning">{pctText(t.coverage)} of sessions identified</Badge></span></Tip>
          )}
        </CardTitle>
        <CardDescription>{description}</CardDescription>
      </CardHeader>
      <CardContent className="overflow-x-auto">
        {!t?.available ? <p className="text-sm text-muted-foreground">Not reported for this period.</p> : (
          <Table>
            <THead><TR><TH>{first}</TH><TH>Share</TH><TH className="text-right">Engaged</TH><TH>Engagement index</TH><TH>Key-event index</TH></TR></THead>
            <TBody>
              {t.rows.slice(0, limit).map((r) => (
                <TR key={r.val}>
                  <TD className="max-w-[220px] truncate font-medium">{label(r.val)}<span className="ml-2 text-xs font-normal text-muted-foreground tabular">{numText(r.sessions)}</span></TD>
                  <TD><ShareBar v={r.share} color={ACCENT} /></TD>
                  <TD className="text-right"><RateCell r={r.engaged_rate} /></TD>
                  <TD><IndexBar i={r.engaged_index} color="var(--c2)" /></TD>
                  <TD><IndexBar i={r.key_index} /></TD>
                </TR>
              ))}
            </TBody>
          </Table>
        )}
      </CardContent>
    </Card>
  );
}

function ReachCard({ t, what }: { t: ReachTable | undefined; what: string }) {
  if (!t || !t.rows.length) return null;
  const max = Math.max(0.01, ...t.rows.flatMap((r) => [r.ad_share ?? 0, r.engaged_share ?? 0]));
  return (
    <Card>
      <CardHeader><CardTitle>Reached against visited — {what}</CardTitle><CardDescription>Who the ads were shown to ({t.platforms.join(", ")}) against who engaged on the site. A wide gap means reach is going where engagement is not.</CardDescription></CardHeader>
      <CardContent className="space-y-3">
        {t.rows.map((r) => (
          <div key={r.val} className="grid grid-cols-[64px_1fr_auto] items-center gap-3">
            <span className="text-sm font-medium">{cap(r.val)}</span>
            <div className="space-y-1">
              <div className="flex items-center gap-2"><span className="h-2 rounded-full" style={{ width: `${((r.ad_share ?? 0) / max) * 100}%`, minWidth: 2, background: "var(--muted-foreground)" }} /><span className="text-xs text-muted-foreground tabular">{pctText(r.ad_share)} of ad impressions</span></div>
              <div className="flex items-center gap-2"><span className="h-2 rounded-full" style={{ width: `${((r.engaged_share ?? 0) / max) * 100}%`, minWidth: 2, background: ACCENT }} /><span className="text-xs tabular">{pctText(r.engaged_share)} of engaged visits</span></div>
            </div>
            {r.verdict === "over" ? <Badge variant="danger">over-reached</Badge> : r.verdict === "under" ? <Badge variant="success">under-reached</Badge> : r.verdict === "thin" ? <Badge variant="muted">too few</Badge> : <Badge variant="muted">in line</Badge>}
          </div>
        ))}
        <p className="text-xs text-muted-foreground">Ad platforms and GA4 each infer age and gender their own way, and GA4 identifies only part of the audience: read this as a direction, not an exact match.</p>
      </CardContent>
    </Card>
  );
}

function Demographics({ url }: { url: string | null }) {
  const st = useApi<WhoResult>(url);
  const [geo, setGeo] = React.useState<"city" | "region" | "country">("city");
  const [tech, setTech] = React.useState<"device" | "os" | "browser">("device");
  return (
    <Async state={st} loading={<LoadingBlock rows={6} />}>
      {(w) => {
        const noSignals = !w.dims.age.available && !w.dims.gender.available;
        const any = Object.values(w.dims).some((d) => d.available);
        if (!any) return <EmptyState icon={UsersRound} title="No audience breakdown for this period" body={w.gaps[0] ?? "GA4 has no demographic data stored for these dates."} />;
        return (
          <div className="space-y-6">
            {noSignals && <EmptyState icon={UserRound} title="GA4 reports no age or gender" body="Google signals is off for this property, or too few signed-in users were seen to pass GA4's thresholds. Turn it on in GA4 Admin → Data collection; data starts from that day and is never backfilled. Geography, language and device below do not depend on it." />}
            {!noSignals && (
              <div className="grid gap-6 xl:grid-cols-2">
                <DimCard t={w.dims.age} title="Age" first="Age band" description="Share of identified sessions, and how each band engages and converts against the site average (100)." label={(v) => v} />
                <DimCard t={w.dims.gender} title="Gender" first="Gender" description="As GA4 infers it from signed-in users." />
              </div>
            )}
            {(w.reached_vs_visited.age || w.reached_vs_visited.gender) && (
              <div className="grid gap-6 xl:grid-cols-2"><ReachCard t={w.reached_vs_visited.age} what="age" /><ReachCard t={w.reached_vs_visited.gender} what="gender" /></div>
            )}
            <div className="grid gap-6 xl:grid-cols-2">
              <div className="space-y-2">
                <Segmented label="Geography level" value={geo} onChange={setGeo} options={[{ key: "city", label: "City" }, { key: "region", label: "Region" }, { key: "country", label: "Country" }]} />
                <DimCard t={w.dims[geo]} title="Where they are" first={cap(geo)} description="Places by share of sessions, with their index against the site." label={(v) => v} />
              </div>
              <div className="space-y-2">
                <Segmented label="Technology" value={tech} onChange={setTech} options={[{ key: "device", label: "Device" }, { key: "os", label: "Operating system" }, { key: "browser", label: "Browser" }]} />
                <DimCard t={w.dims[tech]} title="What they use" first={tech === "os" ? "Operating system" : cap(tech)} description="A low index on one device or browser often points at a page that works badly there." label={(v) => v} />
              </div>
            </div>
            <DimCard t={w.dims.language} title="Language" first="Browser language" description="The language the visitor's browser is set to." limit={8} label={(v) => v} />
            <Method method={w.method} gaps={w.gaps} />
          </div>
        );
      }}
    </Async>
  );
}

function AffinityTable({ rows, first, label }: { rows: AffinityRow[]; first: string; label: (k: string) => string }) {
  return (
    <Table>
      <THead><TR><TH>{first}</TH><TH>Share of views</TH><TH>Share of engaged time</TH><TH className="text-right">Seconds per view</TH><TH className="text-right">Change in share</TH></TR></THead>
      <TBody>
        {rows.map((r) => (
          <TR key={r.key}>
            <TD className="max-w-[240px] truncate font-medium">{label(r.key)}<span className="ml-2 text-xs font-normal text-muted-foreground">{r.pages} {r.pages === 1 ? "page" : "pages"}</span></TD>
            <TD><ShareBar v={r.view_share} color={ACCENT} /></TD>
            <TD><ShareBar v={r.time_share} color="var(--c2)" /></TD>
            <TD className="text-right tabular">{r.seconds_per_view == null ? "—" : fmt(r.seconds_per_view, 0)}</TD>
            <TD className="text-right tabular">{r.share_change_pts == null ? <span className="text-muted-foreground">—</span> : `${r.share_change_pts > 0 ? "+" : ""}${(r.share_change_pts * 100).toFixed(1)} pts`}</TD>
          </TR>
        ))}
      </TBody>
    </Table>
  );
}

function Matrix({ mx, label }: { mx: AffinityMatrix; label: (k: string) => string }) {
  if (!mx.cells.length) return null;
  const cell = (c: string, k: string) => mx.cells.find((x) => x.channel === c && x.key === k);
  return (
    <div className="overflow-x-auto">
      <table className="w-full border-separate border-spacing-1 text-xs">
        <thead><tr><th className="text-left font-medium text-muted-foreground">Channel</th>{mx.keys.map((k) => <th key={k} className="max-w-[90px] truncate px-1 font-medium text-muted-foreground">{label(k)}</th>)}</tr></thead>
        <tbody>
          {mx.channels.map((c) => (
            <tr key={c}>
              <td className="whitespace-nowrap pr-2 font-medium">{c}</td>
              {mx.keys.map((k) => {
                const x = cell(c, k), i = x?.index ?? null;
                const a = i == null ? 0 : Math.min(0.6, Math.abs(i - 100) / 150);
                return (
                  <td key={k} className="rounded-md px-1 py-1.5 text-center tabular" style={{ background: i == null ? "var(--muted)" : `color-mix(in oklab, ${i >= 100 ? ACCENT : "var(--c3)"} ${Math.round(a * 100)}%, transparent)` }}
                    title={x ? `${c} · ${label(k)}: ${pctText(x.share)} of this channel's page views; index ${i == null ? "—" : Math.round(i)} against all channels` : undefined}>
                    {i == null ? "—" : Math.round(i)}
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
      <p className="mt-2 text-xs text-muted-foreground">Index of each channel&apos;s share of page views against all channels (100 = the same share as the site).</p>
    </div>
  );
}

function Interests({ url, crawlUrl }: { url: string | null; crawlUrl: string | null }) {
  const [read, setRead] = React.useState(0);
  const st = useApi<InterestsResult>(url ? `${url}${read ? `&fresh=1&r=${read}` : ""}` : null);
  const [by, setBy] = React.useState<"topic" | "type" | "intent">("topic");
  const [sort, setSort] = React.useState<"share" | "index">("index");
  const onDone = React.useCallback(() => setRead((n) => n + 1), []);
  return (
    <div className="space-y-6">
      <Async state={st} loading={<LoadingBlock rows={6} />}>
        {(d) => {
          const rows = d.interests.available ? [...d.interests.rows].sort((a, b) => (sort === "index" ? (b.key_index.value ?? -1) - (a.key_index.value ?? -1) : b.sessions - a.sessions)) : [];
          const af = d.affinity;
          return (
            <>
              <Card>
                <CardHeader>
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div><CardTitle>Interest categories</CardTitle><CardDescription>GA4&apos;s interest categories. A visitor sits in several, so shares are of all site sessions and do not add up to 100%.</CardDescription></div>
                    {d.interests.available && <Segmented label="Rank by" value={sort} onChange={setSort} options={[{ key: "index", label: "By key-event index" }, { key: "share", label: "By share" }]} />}
                  </div>
                </CardHeader>
                <CardContent className="overflow-x-auto">
                  {!d.interests.available ? (
                    <EmptyState icon={Sparkles} title="GA4 reports no interests" body="Interest categories need Google signals. Turn it on in GA4 Admin → Data collection; data starts from that day. Content affinity below is measured from the site itself and does not depend on it." />
                  ) : (
                    <Table>
                      <THead><TR><TH>Interest</TH><TH>Share of sessions</TH><TH className="text-right">Engaged</TH><TH>Engagement index</TH><TH>Key-event index</TH></TR></THead>
                      <TBody>
                        {rows.slice(0, 16).map((r) => {
                          const parts = r.val.split("/");
                          return (
                            <TR key={r.val}>
                              <TD className="max-w-[320px]"><p className="truncate font-medium">{parts[parts.length - 1]}</p>{parts.length > 1 && <p className="truncate text-xs text-muted-foreground">{parts.slice(0, -1).join(" › ")}</p>}</TD>
                              <TD><ShareBar v={r.share} color={ACCENT} /></TD>
                              <TD className="text-right"><RateCell r={r.engaged_rate} /></TD>
                              <TD><IndexBar i={r.engaged_index} color="var(--c2)" /></TD>
                              <TD><IndexBar i={r.key_index} /></TD>
                            </TR>
                          );
                        })}
                      </TBody>
                    </Table>
                  )}
                </CardContent>
              </Card>

              <Card>
                <CardHeader>
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div>
                      <CardTitle className="flex items-center gap-2">Content affinity {af.available && af.typed_view_share != null && af.typed_view_share < 0.98 && <Badge variant="warning">{pctText(af.typed_view_share)} of views on pages that were read</Badge>}</CardTitle>
                      <CardDescription>What visitors spend their views and their engaged time on, from the brand&apos;s own pages grouped by topic, type and the intent each page serves.</CardDescription>
                    </div>
                    {af.available && <Segmented label="Group pages by" value={by} onChange={setBy} options={[{ key: "topic", label: "Topic" }, { key: "type", label: "Page type" }, { key: "intent", label: "Intent" }]} />}
                  </div>
                </CardHeader>
                <CardContent className="space-y-5 overflow-x-auto">
                  {!af.available ? (
                    <EmptyState icon={Compass} title="The site has not been read" body="Content affinity needs to know what each page is about. Read the site below; it takes a minute or two." />
                  ) : (
                    <>
                      {by === "topic" && <AffinityTable rows={af.by_topic} first="Topic" label={(k) => k} />}
                      {by === "type" && <AffinityTable rows={af.by_type} first="Page type" label={typeLabel} />}
                      {by === "intent" && <AffinityTable rows={af.by_intent} first="Intent the page serves" label={(k) => INTENT_LABEL[k] ?? k} />}
                      <div>
                        <p className="mb-2 text-sm font-semibold">Affinity by channel</p>
                        {by === "topic" ? <Matrix mx={af.channel_topic} label={(k) => k} /> : <Matrix mx={af.channel_type} label={typeLabel} />}
                      </div>
                    </>
                  )}
                </CardContent>
              </Card>
              <Method method={d.method} gaps={d.gaps} />
            </>
          );
        }}
      </Async>
      <SiteRead url={crawlUrl} onDone={onDone} accent={ACCENT} />
    </div>
  );
}

function TierBar({ mix, label }: { mix: TierMix; label: string }) {
  return (
    <div className="grid grid-cols-[minmax(0,150px)_1fr] items-center gap-3">
      <span className="truncate text-sm font-medium">{label}<span className="ml-2 text-xs font-normal text-muted-foreground tabular">{numText(mix.sessions)}</span></span>
      <div className="flex h-6 overflow-hidden rounded-lg bg-muted">
        {TIERS.map((k) => (mix[k] ?? 0) > 0 && (
          <Tip key={k} content={`${TIER_LABEL[k]}: ${pctText(mix[k])}`}>
            <div className="flex cursor-help items-center justify-center overflow-hidden text-[10px] font-semibold text-white" style={{ width: `${(mix[k] ?? 0) * 100}%`, background: TIER_COLOR[k] }}>{(mix[k] ?? 0) >= 0.08 ? pctText(mix[k]) : ""}</div>
          </Tip>
        ))}
      </div>
    </div>
  );
}

function Intent({ url }: { url: string | null }) {
  const st = useApi<IntentResult>(url);
  const [geo, setGeo] = React.useState<"city" | "region" | "country">("city");
  const [open, setOpen] = React.useState<string | null>(null);
  return (
    <Async state={st} loading={<LoadingBlock rows={6} />}>
      {(d) => {
        const t = d.tiers, s = d.search;
        if (!t.available && !s.available && !d.actions.length) return <EmptyState icon={Flame} title="No intent data for this period" body={d.gaps[0] ?? "Neither GA4 sessions nor Search Console queries are stored for these dates."} />;
        return (
          <div className="space-y-6">
            <Card>
              <CardHeader>
                <CardTitle className="flex items-center gap-2">Intent tiers <BasisBadge basis="estimated" note="Bounced and high intent are counted; the split between browsing and evaluating is modelled from engagement depth." /></CardTitle>
                <CardDescription>Every session placed in one of four tiers, from “did not engage” to “engaged and completed a key event”.</CardDescription>
              </CardHeader>
              <CardContent className="space-y-4">
                {!t.available || !t.now ? <p className="text-sm text-muted-foreground">No GA4 sessions are stored for this period.</p> : (
                  <>
                    <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
                      {TIERS.map((k) => {
                        const now = t.now![k], before = t.before?.[k] ?? null;
                        return (
                          <div key={k} className="rounded-xl border p-3">
                            <p className="flex items-center gap-1.5 text-xs text-muted-foreground"><span className="size-2 rounded-full" style={{ background: TIER_COLOR[k] }} />{TIER_LABEL[k]}</p>
                            <p className="font-display text-2xl font-bold tabular">{pctText(now, (now ?? 1) < 0.1 ? 2 : 0)}</p>
                            <p className="text-xs text-muted-foreground tabular">{now != null && before != null ? `${now - before > 0 ? "+" : ""}${((now - before) * 100).toFixed(1)} pts against ${pctText(before, before < 0.1 ? 2 : 0)}` : "no comparison"}</p>
                          </div>
                        );
                      })}
                    </div>
                    <div className="space-y-2">
                      <TierBar mix={t.now} label="All sessions" />
                      {t.by_channel.filter((c) => c.quoted !== false).slice(0, 8).map((c) => <TierBar key={c.channel} mix={c} label={c.channel ?? ""} />)}
                    </div>
                    <p className="text-xs text-muted-foreground">{t.method}{t.signals_missing.length > 0 ? ` Not available as signals: ${t.signals_missing.join(", ")}.` : ""}</p>
                  </>
                )}
              </CardContent>
            </Card>

            <div className="grid gap-6 xl:grid-cols-2">
              <Card>
                <CardHeader><CardTitle>High-intent actions</CardTitle><CardDescription>Key events and the events that show someone getting ready to act: forms, calls, WhatsApp, dealer look-ups, price views.</CardDescription></CardHeader>
                <CardContent className="overflow-x-auto">
                  {d.actions.length === 0 ? <p className="text-sm text-muted-foreground">No key events or high-intent events are stored for this period.</p> : (
                    <Table>
                      <THead><TR><TH>Event</TH><TH className="text-right">Count</TH><TH className="text-right">Change</TH><TH>Mostly on</TH><TH>Mostly from</TH></TR></THead>
                      <TBody>
                        {d.actions.slice(0, 12).map((a) => (
                          <TR key={a.event}>
                            <TD><span className="flex items-center gap-2"><span className="font-medium">{a.event}</span><Badge variant={a.is_key_event ? "brand" : "muted"}>{a.is_key_event ? "key event" : a.kind_label.toLowerCase()}</Badge></span></TD>
                            <TD className="text-right tabular">{numText(a.count)}</TD>
                            <TD className="text-right">{change(a.change)}</TD>
                            <TD className="max-w-[160px] truncate text-sm">{a.top_page ?? "—"}</TD>
                            <TD className="max-w-[160px] truncate text-sm">{a.top_channel ? <>{a.top_channel} <span className="text-xs text-muted-foreground tabular">{pctText(a.top_channel_share)}</span></> : "—"}</TD>
                          </TR>
                        ))}
                      </TBody>
                    </Table>
                  )}
                </CardContent>
              </Card>

              <Card>
                <CardHeader><CardTitle className="flex items-center gap-2"><Search className="size-4" style={{ color: ACCENT }} />Search intent</CardTitle><CardDescription>What people were looking for when Google showed them the site. Each Search Console query is sorted by rule; hover a label to see the rule, open a row for its queries.</CardDescription></CardHeader>
                <CardContent className="overflow-x-auto">
                  {!s.available ? <EmptyState icon={Search} title="No Search Console queries" body="Connect Search Console for this site and refresh the data. Queries Google withholds for privacy are never included." /> : (
                    <Table>
                      <THead><TR><TH>Intent</TH><TH>Share of clicks</TH><TH className="text-right">Clicks</TH><TH className="text-right">Change</TH><TH className="text-right">CTR</TH><TH className="text-right">Position</TH></TR></THead>
                      <TBody>
                        {s.intents.map((x) => (
                          <React.Fragment key={x.key}>
                            <TR className="cursor-pointer" onClick={() => setOpen(open === x.key ? null : x.key)} aria-expanded={open === x.key}>
                              <TD><Tip content={<span className="block max-w-xs">{x.rule}</span>}><span className="cursor-help font-medium underline decoration-dotted underline-offset-4">{x.label}</span></Tip><span className="ml-2 text-xs text-muted-foreground">{x.queries} queries</span></TD>
                              <TD><ShareBar v={x.click_share} color={ACCENT} /></TD>
                              <TD className="text-right tabular">{numText(x.clicks)}</TD>
                              <TD className="text-right">{change(x.clicks_change)}</TD>
                              <TD className="text-right tabular">{pctText(x.ctr, 1)}</TD>
                              <TD className="text-right tabular">{x.position == null ? "—" : fmt(x.position, 1)}</TD>
                            </TR>
                            {open === x.key && x.top.length > 0 && (
                              <TR><TD colSpan={6} className="bg-muted/40">
                                <ul className="grid gap-x-6 gap-y-1 text-xs sm:grid-cols-2">{x.top.slice(0, 10).map((q) => <li key={q.query} className="flex justify-between gap-3"><span className="truncate">{q.query}</span><span className="shrink-0 text-muted-foreground tabular">{numText(q.clicks)} clicks · pos {q.position == null ? "—" : fmt(q.position, 1)}</span></li>)}</ul>
                              </TD></TR>
                            )}
                          </React.Fragment>
                        ))}
                      </TBody>
                    </Table>
                  )}
                </CardContent>
              </Card>
            </div>

            <Card>
              <CardHeader>
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div><CardTitle className="flex items-center gap-2"><MapPin className="size-4" style={{ color: ACCENT }} />Intent by geography</CardTitle><CardDescription>Where visitors are most likely to take a key action, as an index against the site (100).</CardDescription></div>
                  <Segmented label="Geography level" value={geo} onChange={setGeo} options={[{ key: "city", label: "City" }, { key: "region", label: "Region" }, { key: "country", label: "Country" }]} />
                </div>
              </CardHeader>
              <CardContent className="overflow-x-auto">
                {!d.geo[geo].available ? <p className="text-sm text-muted-foreground">No {geo} breakdown is stored for this period.</p> : (
                  <Table>
                    <THead><TR><TH>{cap(geo)}</TH><TH>Share of sessions</TH><TH className="text-right">Key events / session</TH><TH>Key-event index</TH><TH className="text-right">Time</TH></TR></THead>
                    <TBody>
                      {[...d.geo[geo].rows].sort((a, b) => (b.key_index.value ?? -1) - (a.key_index.value ?? -1)).slice(0, 12).map((r) => (
                        <TR key={r.val}><TD className="font-medium">{r.val}</TD><TD><ShareBar v={r.share} color={ACCENT} /></TD><TD className="text-right"><RateCell r={r.key_event_rate} digits={2} /></TD><TD><IndexBar i={r.key_index} /></TD><TD className="text-right tabular">{secsText(r.engagement_time)}</TD></TR>
                      ))}
                    </TBody>
                  </Table>
                )}
              </CardContent>
            </Card>
            <GapNote gaps={[]} />
            <Method method={d.method} gaps={d.gaps} />
          </div>
        );
      }}
    </Async>
  );
}

export default function AudiencePage() {
  const m = useMeasure();
  const [tab, setTab] = React.useState("demographics");
  const url = (p: string) => (m.campaign ? m.withP(p) : null);
  return (
    <div>
      <PageHeader title="Who the audience is" description="The people on the brand's site: who they are, what they care about and how ready they are to act." accent={ACCENT} icon={UsersRound} actions={<MeasureBar m={m} />} />
      {!m.loading && !m.campaign ? <NoCampaign what="the audience" /> : (
        <Tabs value={tab} onValueChange={setTab}>
          <TabsList>
            <TabsTrigger value="demographics">Demographics</TabsTrigger>
            <TabsTrigger value="interests">Interests</TabsTrigger>
            <TabsTrigger value="intent">Intent</TabsTrigger>
          </TabsList>
          <TabsContent value="demographics" className="mt-6">{tab === "demographics" && <Demographics url={url("/api/measure/site/who")} />}</TabsContent>
          <TabsContent value="interests" className="mt-6">{tab === "interests" && <Interests url={url("/api/measure/site/interests")} crawlUrl={url("/api/measure/site/crawl")} />}</TabsContent>
          <TabsContent value="intent" className="mt-6">{tab === "intent" && <Intent url={url("/api/measure/site/intent")} />}</TabsContent>
        </Tabs>
      )}
    </div>
  );
}
