"use client";
import * as React from "react";
import Link from "next/link";
import { ChevronDown, Download, Info, Trophy } from "lucide-react";
import { PageHeader } from "@/components/page-header";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Async, EmptyState, LoadingBlock } from "@/components/ui/states";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { useApi } from "@/lib/api";
import { NoCampaign } from "@/lib/campaign";
import { MeasureBar, useMeasure, type MeasureState } from "@/lib/period";
import { SEO_BLOCKS, type SeoAchievements } from "@/components/measure/seo/types";
import { ACCENT, span } from "@/components/measure/seo/ui";
import { AchievementsTab } from "@/components/measure/seo/achievements";
import { RankingsTab } from "@/components/measure/seo/rankings";
import { BrandImpactTab } from "@/components/measure/seo/brand-impact";
import { WorkTab } from "@/components/measure/seo/work";
import { KeywordsTab } from "@/components/measure/seo/keywords";
import { AiTab } from "@/components/measure/seo/ai-tab";

const BLOCK_LABEL: Record<(typeof SEO_BLOCKS)[number], string> = {
  visibility: "Visibility", rankings: "Rankings", pages: "Pages that won", traffic_value: "Business outcome and media value", authority: "Authority", ai: "AI answers",
  brand_impact: "Brand impact", attribution: "Work shipped", milestones: "Milestones",
  keyword_status: "Keywords won, retained and lost", narratives: "Winning narratives", scores: "SEO scores",
};

export default function SeoPage() {
  const m = useMeasure();
  const state = useApi<SeoAchievements>(m.withP("/api/measure/seo"));
  const exportUrl = m.withP("/api/measure/seo/export");
  const header = (
    <PageHeader icon={Trophy} accent={ACCENT} title="SEO achievements"
      description="What organic search achieved in the period, compared with before, how sure the numbers are, and what it did for the brand."
      actions={<div className="flex flex-wrap items-center gap-2"><MeasureBar m={m} />{exportUrl && <Button asChild variant="outline"><a href={exportUrl}><Download className="size-4" /> Export</a></Button>}</div>} />
  );
  if (!m.loading && !m.campaign) return <>{header}<NoCampaign what="SEO achievements" /></>;
  return (
    <div>
      {header}
      <Async state={state} loading={<LoadingBlock rows={10} />}>{(a) => <Body a={a} m={m} reload={state.reload} />}</Async>
    </div>
  );
}

function Body({ a, m, reload }: { a: SeoAchievements; m: MeasureState; reload: () => void }) {
  const [tab, setTab] = React.useState("achievements");
  const nothing = !a.visibility.available && !a.traffic_value.available && !a.rankings.available;
  return (
    <Tabs value={tab} onValueChange={setTab}>
      <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
        <TabsList className="max-w-full overflow-x-auto">
          <TabsTrigger value="achievements">Achievements</TabsTrigger>
          <TabsTrigger value="ai">AI answers</TabsTrigger>
          <TabsTrigger value="rankings">Rankings</TabsTrigger>
          <TabsTrigger value="brand">Brand impact</TabsTrigger>
          <TabsTrigger value="work">Work &amp; milestones</TabsTrigger>
          <TabsTrigger value="keywords">Keywords</TabsTrigger>
        </TabsList>
        {a.is_demo && <Badge variant="warning">Demo brand · synthetic data</Badge>}
      </div>
      <TabsContent value="achievements">
        {nothing ? (
          <EmptyState icon={Trophy} title="Nothing to report for this period yet" body={a.gaps[0] ?? `No organic search data is stored for ${span(a.period)}.`}
            action={<div className="flex flex-wrap justify-center gap-2"><Button asChild variant="outline"><Link href={m.href("/connect")}>Connect accounts</Link></Button><Button variant="outline" onClick={() => setTab("keywords")}>Open Keywords</Button></div>} />
        ) : <AchievementsTab a={a} m={m} onOpenAi={() => setTab("ai")} />}
      </TabsContent>
      <TabsContent value="ai"><AiTab a={a} m={m} onChanged={reload} /></TabsContent>
      <TabsContent value="rankings"><RankingsTab a={a} /></TabsContent>
      <TabsContent value="brand"><BrandImpactTab a={a} /></TabsContent>
      <TabsContent value="work"><WorkTab a={a} m={m} onChanged={reload} /></TabsContent>
      <TabsContent value="keywords"><KeywordsTab m={m} onChanged={reload} /></TabsContent>
      <HowMeasured a={a} />
    </Tabs>
  );
}

/** "How this is measured": the grain rule, each block's method, and everything that could not be measured. */
function HowMeasured({ a }: { a: SeoAchievements }) {
  return (
    <details className="group mt-5 rounded-2xl border bg-card">
      <summary className="flex cursor-pointer list-none items-center gap-2 p-4 text-sm font-semibold [&::-webkit-details-marker]:hidden">
        <Info className="size-4 text-muted-foreground" /> How this is measured
        {a.gaps.length > 0 && <Badge variant="warning">{a.gaps.length} not measured</Badge>}
        <ChevronDown className="ml-auto size-4 text-muted-foreground transition-transform group-open:rotate-180" />
      </summary>
      <div className="space-y-4 border-t p-4 text-sm leading-relaxed text-muted-foreground">
        <p>{a.grain_note}</p>
        <p>Period {span(a.period)}. {a.compare ? `Comparison period ${span(a.compare)}.` : "No comparison period."} {a.baseline ? `Pre-campaign baseline ${span(a.baseline)}: the window of the same length that ends the day before the brief starts.` : "No baseline: the brief has no start date."}</p>
        <dl className="space-y-3">{SEO_BLOCKS.map((k) => (
          <div key={k}><dt className="font-semibold text-foreground">{BLOCK_LABEL[k]}</dt><dd>{a[k].method}</dd></div>
        ))}</dl>
        {a.gaps.length > 0 && (
          <div>
            <p className="mb-1 font-semibold text-foreground">What could not be measured</p>
            <ul className="list-disc space-y-1 pl-5">{a.gaps.map((g) => <li key={g}>{g}</li>)}</ul>
          </div>
        )}
        <p>Stored data: Search Console {a.coverage.gsc_from ? `${a.coverage.gsc_from} to ${a.coverage.gsc_to}` : "none"}; GA4 {a.coverage.ga4_from ? `${a.coverage.ga4_from} to ${a.coverage.ga4_to}` : "none"}; latest position reading {a.coverage.rank_to ?? "none"}.</p>
      </div>
    </details>
  );
}
