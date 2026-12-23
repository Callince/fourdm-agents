"use client";
import { ArrowDownRight, ArrowUpRight, BarChart3, Compass, Eye, Flame, History, Lightbulb, MousePointerClick, Share2, Sparkles, Users } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Ext, Facts, Gaps, Grid, Kpi, PointList, Section, arr, dec, host, int, num, rec, str, strs, type AgentViewProps } from "./bits";

const figure = (v: unknown) => (num(v) == null ? "—" : dec(v, Math.abs(num(v)!) >= 100 ? 0 : 2));

/** Past content: the brand's writing against its category, and what has already worked. */
export default function PastView({ output }: AgentViewProps) {
  const o = rec(output);
  const cmp = rec(o.compare), read = rec(o.read), depth = rec(cmp.depth), social = rec(o.social);
  const sites = arr(o.sites), deltas = arr(cmp.deltas), gsc = arr(o.gsc_pages), ga4 = arr(o.ga4_pages), top = arr(social.top);
  const sitesRead = sites.filter((s) => (num(s.pages) ?? 0) > 0).length;
  return (
    <div className="space-y-5">
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Kpi icon={Users} label="Competitor sites read" value={`${sitesRead} of ${sites.length}`} sub={sites.length ? `${int(sites.reduce((t, s) => t + (num(s.pages) ?? 0), 0))} pages in all` : "None named with a website"} color="var(--c6)" />
        <Kpi icon={BarChart3} label="Brand words / page" value={int(depth.brand_avg_words)} sub={num(depth.category_avg_words) != null ? `category average ${int(depth.category_avg_words)}` : "category not measured"} color="var(--c1)" />
        <Kpi icon={MousePointerClick} label="Pages with clicks" value={gsc.length ? int(gsc.length) : "—"} sub={gsc.length ? "Search Console, last 120 days" : "Search Console not connected"} color="var(--c5)" />
        <Kpi icon={Share2} label="Past posts read" value={num(social.posts) != null ? int(social.posts) : "—"} sub={arr(social.read).length ? arr(social.read).map((r) => `${str(r.platform)} @${str(r.handle)}`).join(" · ") : "No social profile read"} color="var(--c2)" />
      </div>

      {strs(cmp.takeaways).length > 0 && <Section title="What the measurements show" icon={Sparkles} color="var(--m-builder)" description="Written in code from the figures."><PointList items={strs(cmp.takeaways)} color="var(--m-builder)" /></Section>}

      <Section title="Brand against the category" icon={BarChart3} color="var(--c1)" description="Each measure for the brand's pages beside the median of the competitor sites read.">
        <Grid head={["Measure", "Brand", "Category", "", "Note"]} right={[1, 2]} wide={[4]} empty="The comparison could not be computed."
          rows={deltas.map((d) => [
            str(d.label) || str(d.metric), figure(d.brand), figure(d.category),
            str(d.direction) === "higher" ? <Badge key="b" variant="info"><ArrowUpRight /> higher</Badge> : str(d.direction) === "lower" ? <Badge key="b" variant="warning"><ArrowDownRight /> lower</Badge> : <Badge key="b" variant="muted">same</Badge>,
            <span key="n" className="text-xs text-muted-foreground">{str(d.note)}</span>,
          ])} />
      </Section>

      <Section title="Competitor sites read" icon={Compass} color="var(--c6)">
        <Grid head={["Site", "Pages", "Words", "Read by"]} right={[1, 2]} empty="No competitor site was read."
          rows={sites.map((s) => [<Ext key="l" href={s.url}>{str(s.label) || host(s.url)}</Ext>, int(s.pages), int(s.words), (num(s.pages) ?? 0) > 0 ? str(s.method) : <Badge key="b" variant="danger">not readable</Badge>])} />
      </Section>

      {Object.keys(read).length > 0 && (
        <>
          <div className="grid gap-5 lg:grid-cols-2">
            <Section title="What has worked" icon={Flame} color="var(--c4)"><PointList items={strs(read.what_worked)} color="var(--c4)" /></Section>
            <Section title="White space" icon={Lightbulb} color="var(--c5)" description="Topics or angles nobody in the set covers well."><PointList items={strs(read.white_space)} color="var(--c5)" /></Section>
            <Section title="Keep" icon={History} color="var(--c3)"><PointList items={strs(read.what_to_keep)} color="var(--c3)" /></Section>
            <Section title="Change" icon={History} color="var(--c7)"><PointList items={strs(read.what_to_change)} color="var(--c7)" /></Section>
          </div>
          <Section title="What the whole category does" icon={Users} color="var(--c8)" description="Habits every competitor shares, which new content should not copy."><PointList items={strs(read.category_habits)} color="var(--c8)" /></Section>
          <Section title="Depth, social and how human it reads" icon={Eye} color="var(--c1)">
            <Facts rows={[["Depth", read.depth_read], ["Social", read.social_read], ["Human grade", read.human_grade_read]]} />
          </Section>
        </>
      )}

      <div className="grid gap-5 lg:grid-cols-2">
        <Section title="Pages that earn search clicks" icon={MousePointerClick} color="var(--c5)" description="Search Console, last 120 days.">
          <Grid head={["Page", "Clicks", "Impressions", "Position"]} right={[1, 2, 3]} cap={8} empty="Search Console is not connected, or has no page data."
            rows={gsc.map((g) => [<span key="p" className="break-all">{host(g.page)}</span>, int(g.clicks), int(g.impressions), dec(g.position)])} />
        </Section>
        <Section title="Pages that hold readers" icon={Eye} color="var(--c3)" description="GA4, last 120 days.">
          <Grid head={["Page", "Views", "Sessions", "Seconds / session", "Key events"]} right={[1, 2, 3, 4]} cap={8} empty="GA4 is not connected, or has no page data."
            rows={ga4.map((g) => [<span key="p" className="break-all">{str(g.page_path)}</span>, int(g.views), int(g.sessions), dec(g.engagement_seconds, 0), int(g.key_events)])} />
        </Section>
      </div>

      {top.length > 0 && (
        <Section title="Best-performing past posts" icon={Share2} color="var(--c2)" description="Ranked by likes, comments and shares where the platform reports them.">
          <div className="grid gap-3 md:grid-cols-2">
            {top.map((p, i) => (
              <div key={i} className="min-w-0 rounded-xl border p-3.5">
                <div className="mb-2 flex flex-wrap items-center gap-1.5 text-xs">
                  <Badge variant="info">{str(p.platform) || "post"}</Badge>
                  {num(p.likes) != null && <Badge variant="muted">{int(p.likes)} likes</Badge>}
                  {num(p.comments) != null && <Badge variant="muted">{int(p.comments)} comments</Badge>}
                  {num(p.shares) != null && <Badge variant="muted">{int(p.shares)} shares</Badge>}
                  {str(p.date) && <span className="text-muted-foreground">{str(p.date).slice(0, 10)}</span>}
                </div>
                <p className="line-clamp-6 whitespace-pre-line break-words text-sm leading-relaxed">{str(p.text)}</p>
              </div>
            ))}
          </div>
        </Section>
      )}
      <Gaps gaps={o.gaps} />
    </div>
  );
}
