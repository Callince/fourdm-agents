"use client";
import * as React from "react";
import { Clapperboard, Compass, Globe, Image as ImageIcon, ImageOff, Newspaper, Search, Video } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Chart, Donut } from "@/components/ui/charts";
import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/table";
import { cn } from "@/lib/utils";
import { ActionsCard, BasisBadge, CoverageCard, Empty, Kpi, NarrativeCard, Scroll, Section, arr, monthLabel, n, num, rec, s, share, strs } from "./algorithms";

const SURF: Record<string, { label: string; icon: typeof Globe; color: string }> = {
  web: { label: "Web", icon: Globe, color: "var(--c6)" }, image: { label: "Image", icon: ImageIcon, color: "var(--c2)" }, video: { label: "Video", icon: Video, color: "var(--c7)" },
  news: { label: "News", icon: Newspaper, color: "var(--c4)" }, discover: { label: "Discover", icon: Compass, color: "var(--c1)" },
};
function TopList({ rows, label }: { rows: Record<string, unknown>[]; label: string }) {
  if (!rows.length) return null;
  return (
    <div className="min-w-0"><p className="mb-1.5 text-xs font-bold uppercase tracking-wider text-muted-foreground">{label}</p>
      <ul className="space-y-1 text-[13px]">{rows.slice(0, 6).map((r, i) => <li key={i} className="flex items-center gap-3"><span className="min-w-0 flex-1 truncate">{s(r.item).replace(/^https?:\/\/[^/]+/, "") || "/"}</span><span className="shrink-0 tabular font-semibold">{num(r.clicks)}</span><span className="w-14 shrink-0 text-right text-xs tabular text-muted-foreground">{share(r.ctr, 1)}</span></li>)}</ul>
    </div>
  );
}

/** Agent 17 — Image, video, Discover and news. Search Console figures are first-party; volumes on video keywords are third-party estimates. */
export default function View({ output: o }: { output: Record<string, unknown>; campaignId: string }) {
  const surfaces = arr(o.surfaces), monthly = arr(o.monthly);
  const img = rec(o.image), vid = rec(o.video), disc = rec(o.discover), news = rec(o.news), top = rec(o.top);
  const [tab, setTab] = React.useState("image");
  const has = o.has_gsc === true;
  const nonWeb = surfaces.filter((x) => x.surface !== "web" && x.present === true);
  const tops = rec(top[tab]);
  return (
    <div className="space-y-4">
      <div className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-5">
        {(surfaces.length ? surfaces : Object.keys(SURF).map((k) => ({ surface: k }) as Record<string, unknown>)).map((x) => {
          const m = SURF[s(x.surface)] ?? { label: s(x.surface), icon: Search, color: "var(--c8)" };
          return <Kpi key={s(x.surface)} icon={m.icon} label={`${m.label} clicks`} color={m.color} value={!has ? "—" : x.present === true ? num(x.clicks) : "none"} sub={!has ? "Search Console not connected" : x.present === true ? `${share(x.share, 1)} of clicks · CTR ${share(x.ctr, 1)}${n(x.trend_pct) != null ? ` · ${n(x.trend_pct)! > 0 ? "+" : ""}${share(x.trend_pct)} (3 months)` : ""}` : "nothing recorded in the stored period"} />;
        })}
      </div>
      <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">{has ? <BasisBadge basis="observed" /> : <Badge variant="muted">Search Console not connected</Badge>}<span>Search Console counts each surface separately. Competitors&apos; traffic on these surfaces is not available from any connected source.</span></div>
      <NarrativeCard o={o} color="var(--c2)" />
      {has && (
        <div className="grid gap-4 lg:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
          <Section title="Clicks beyond web search, by month" description="Image, video, news and Discover." icon={Compass} color="var(--c1)">
            {nonWeb.length ? <Chart spec={{ type: "stacked", data: monthly.map((m) => ({ ...m, month: monthLabel(m.month) })), x: "month", series: nonWeb.map((x) => ({ key: s(x.surface), label: SURF[s(x.surface)]?.label ?? s(x.surface), color: SURF[s(x.surface)]?.color })), unit: "count", height: 240 }} /> : <Empty>No clicks are recorded from image, video, news or Discover in the stored period.</Empty>}
          </Section>
          <Section title="Top items" icon={Search} color="var(--c6)" right={<select value={tab} onChange={(e) => setTab(e.target.value)} className="rounded-lg border bg-card px-2 py-1 text-xs font-semibold">{["image", "video", "discover", "news"].map((k) => <option key={k} value={k}>{SURF[k].label}</option>)}</select>}>
            {arr(tops.query).length || arr(tops.page).length ? <div className="space-y-4"><TopList rows={arr(tops.query)} label="Queries · clicks · CTR" /><TopList rows={arr(tops.page)} label="Pages · clicks · CTR" /></div> : <Empty>Nothing recorded for {SURF[tab].label.toLowerCase()} in the last 180 days.</Empty>}
          </Section>
        </div>
      )}
      <div className="grid gap-4 lg:grid-cols-2">
        <Section title="Image SEO" description="From the site crawl: alt text and formats." icon={ImageIcon} color="var(--c2)" right={img.measured === true ? <BasisBadge basis="observed" /> : undefined}>
          {img.measured === true ? (
            <div className="space-y-4">
              <div className="grid grid-cols-3 gap-2 text-center">
                <div className="rounded-xl bg-muted/60 p-3"><p className="font-display text-xl font-bold tabular">{num(img.images)}</p><p className="text-[11px] text-muted-foreground">images on {num(img.pages_with_images)} pages</p></div>
                <div className={cn("rounded-xl p-3", (n(img.missing_alt_share) ?? 0) > 0.2 ? "bg-rose-500/10" : "bg-emerald-500/10")}><p className="font-display text-xl font-bold tabular">{share(img.missing_alt_share)}</p><p className="text-[11px] text-muted-foreground">{num(img.missing_alt)} without alt text</p></div>
                <div className={cn("rounded-xl p-3", (n(img.modern_format_share) ?? 0) < 0.6 ? "bg-amber-500/10" : "bg-emerald-500/10")}><p className="font-display text-xl font-bold tabular">{share(img.modern_format_share)}</p><p className="text-[11px] text-muted-foreground">WebP / AVIF (of {num(img.samples)} sampled)</p></div>
              </div>
              {arr(img.formats).length > 0 && <Donut data={arr(img.formats).map((f) => ({ label: s(f.format), value: n(f.images) ?? 0 }))} height={140} />}
              {arr(img.worst_pages).length > 0 && <div><p className="mb-1.5 flex items-center gap-1.5 text-xs font-bold uppercase tracking-wider text-muted-foreground"><ImageOff className="size-3.5" />Pages with the most images lacking alt text</p><ul className="space-y-1 text-[13px]">{arr(img.worst_pages).slice(0, 8).map((p) => <li key={s(p.url)} className="flex items-center gap-3"><span className="min-w-0 flex-1 truncate">{s(p.url).replace(/^https?:\/\/[^/]+/, "") || "/"}</span><span className="shrink-0 tabular"><b>{num(p.missing_alt)}</b> of {num(p.images)}</span></li>)}</ul></div>}
              <p className="text-xs text-muted-foreground">{s(img.note)}</p>
            </div>
          ) : <Empty>{s(img.note) || "Not measured — the site crawl has not run."}</Empty>}
        </Section>
        <Section title="Video" description={s(vid.note)} icon={Clapperboard} color="var(--c7)" right={vid.measured === true && arr(vid.list).length ? <BasisBadge basis="estimated" /> : undefined}>
          {vid.measured === true ? (
            <>
              <div className="mb-3 flex flex-wrap gap-2 text-xs"><Badge variant="outline">{num(vid.keywords_with_video)} of {num(vid.keywords_checked)} target keywords show video results</Badge><Badge variant={(n(vid.brand_present) ?? 0) > 0 ? "success" : "danger"}>Brand video on {num(vid.brand_present)}</Badge><Badge variant={(n(vid.video_schema_pages) ?? 0) > 0 ? "success" : "warning"}>{n(vid.video_schema_pages) == null ? "VideoObject markup not checked" : `${num(vid.video_schema_pages)} page(s) with VideoObject markup`}</Badge></div>
              {arr(vid.list).length ? (
                <Scroll className="max-h-80 overflow-y-auto"><Table>
                  <THead><TR><TH>Keyword</TH><TH className="text-right">Volume (est.)</TH><TH className="text-right">Videos</TH><TH>Top video from</TH><TH>Brand</TH></TR></THead>
                  <TBody>{arr(vid.list).map((v) => <TR key={s(v.keyword)}><TD className="font-medium">{s(v.keyword)}</TD><TD className="text-right tabular">{num(v.volume)}</TD><TD className="text-right tabular">{num(v.videos)}</TD><TD className="text-muted-foreground">{s(v.top_video_domain) || "—"}</TD><TD>{v.brand_has_video === true ? <Badge variant="success">Has video</Badge> : <Badge variant="danger">None</Badge>}</TD></TR>)}</TBody>
                </Table></Scroll>
              ) : <Empty>None of the keywords checked shows video results.</Empty>}
            </>
          ) : <Empty>Not measured — no results pages are stored for the target keywords.</Empty>}
        </Section>
      </div>
      <div className="grid gap-4 lg:grid-cols-2">
        {([["Discover", disc, Compass, "var(--c1)"], ["News", news, Newspaper, "var(--c4)"]] as const).map(([label, d, Icon, color]) => (
          <Section key={label} title={label} icon={Icon} color={color} description={d.measured !== true ? "Not measured — Search Console is not connected." : d.present === true ? `${num(d.clicks)} clicks from ${num(d.impressions)} impressions in the stored period.` : `No ${label} traffic is recorded in the stored period.`}>
            <ul className="space-y-1.5 text-[13px] text-muted-foreground">{strs(d.eligibility).map((x, i) => <li key={i} className="flex gap-2"><span className="mt-1.5 size-1.5 shrink-0 rounded-full" style={{ background: color }} />{x}</li>)}</ul>
            {arr(d.top_pages).length > 0 && <div className="mt-3"><TopList rows={arr(d.top_pages)} label="Top pages · clicks · CTR" /></div>}
          </Section>
        ))}
      </div>
      <ActionsCard o={o} />
      <CoverageCard o={o} />
    </div>
  );
}
