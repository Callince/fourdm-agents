"use client";
import { Ban, CalendarClock, Cpu, FileText, Ruler, Search, Share2 } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Chips, Gaps, Grid, PointList, Section, StatusBadge, SourceLink, arr, isRec, rec, str, strs, type AgentViewProps, type Rec } from "./bits";

const directiveRow = (d: Rec) => [str(d.directive), <span key="w" className="text-xs text-muted-foreground">{str(d.why)}</span>, <StatusBadge key="s" status={d.status} />, <SourceLink key="l" source={d.source} />];

/** Algorithm intelligence: what search engines and platforms reward, as directives. */
export default function AlgorithmsView({ output }: AgentViewProps) {
  const o = rec(output);
  const content = arr(o.content_directives), seo = arr(o.seo_directives), plat = arr(o.platform_directives), changes = arr(o.recent_changes);
  const limits = Object.entries(rec(o.platform_limits)).filter(([, v]) => isRec(v) && Object.keys(v).length > 0) as [string, Rec][];
  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center gap-2 text-xs">
        {str(o.baseline_as_of) && <Badge variant="muted">Search baseline dated {str(o.baseline_as_of)}</Badge>}
        {strs(o.platforms).length > 0 && str(o.platform_as_of) && <Badge variant="muted">Platform references dated {str(o.platform_as_of)}</Badge>}
        <Badge variant={arr(o.updates).length ? "success" : "muted"}>{arr(o.updates).length} dated update{arr(o.updates).length === 1 ? "" : "s"} read from the engines&apos; feeds</Badge>
        {arr(o.live_pages).length > 0 && <Badge variant="success">{arr(o.live_pages).length} platform page{arr(o.live_pages).length === 1 ? "" : "s"} read live</Badge>}
      </div>

      {str(o.summary) && <Section title="What matters most right now" icon={Cpu} color="var(--m-builder)"><p className="text-sm leading-relaxed">{str(o.summary)}</p></Section>}

      <Section title="For the content" icon={FileText} color="var(--c1)" description="Confirmed means the source states it. Inferred means it follows from the source but is not stated.">
        <Grid head={["Directive", "Why", "Status", "Source"]} wide={[0, 1]} rows={content.map(directiveRow)} empty="No content directive was produced." />
      </Section>
      {seo.length > 0 && <Section title="For SEO" icon={Search} color="var(--c6)"><Grid head={["Directive", "Why", "Status", "Source"]} wide={[0, 1]} rows={seo.map(directiveRow)} /></Section>}
      {plat.length > 0 && (
        <Section title="By platform" icon={Share2} color="var(--c2)">
          <Grid head={["Platform", "Directive", "Why", "Status", "Source"]} wide={[1, 2]} cap={14}
            rows={plat.map((d) => [<Badge key="p" variant="info">{str(d.platform) || "—"}</Badge>, ...directiveRow(d)])} />
        </Section>
      )}

      <div className="grid gap-5 lg:grid-cols-2">
        {changes.length > 0 && (
          <Section title="Recent changes" icon={CalendarClock} color="var(--c4)">
            <Grid head={["Date", "What changed", "So what"]} wide={[1, 2]} rows={changes.map((c) => [<span key="d" className="whitespace-nowrap tabular">{str(c.date).slice(0, 10)}</span>, str(c.what), <span key="s" className="text-xs text-muted-foreground">{str(c.so_what)}</span>])} />
          </Section>
        )}
        {strs(o.avoid).length > 0 && <Section title="Avoid" icon={Ban} color="var(--c7)" description="What the engines or platforms demote that a writer might do by habit."><PointList items={strs(o.avoid)} color="var(--c7)" /></Section>}
      </div>

      {limits.length > 0 && (
        <Section title="Platform limits" icon={Ruler} color="var(--c3)" description="From the bundled platform references.">
          <div className="grid gap-3 md:grid-cols-2">
            {limits.map(([p, l]) => (
              <div key={p} className="rounded-xl border p-3.5">
                <p className="mb-2 text-sm font-semibold capitalize">{p}</p>
                <Chips cap={12} items={Object.entries(l).map(([k, v]) => `${k.replace(/_/g, " ")}: ${str(v)}`)} />
              </div>
            ))}
          </div>
        </Section>
      )}
      <Gaps gaps={o.gaps} />
    </div>
  );
}
