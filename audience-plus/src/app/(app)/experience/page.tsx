"use client";
import * as React from "react";
import { MousePointerClick, Info } from "lucide-react";
import { PageHeader } from "@/components/page-header";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { LoadingBlock } from "@/components/ui/states";
import Link from "next/link";
import { useApi } from "@/lib/api";
import { ACCENT, DEFAULT_FILTERS, FiltersBar, type Filters, type Me } from "./_c/shared";
import { OverviewTab } from "./_c/overview";
import { HeatmapsTab } from "./_c/heatmaps";
import { FrictionTab } from "./_c/friction";
import { AttentionTab } from "./_c/attention";
import { JourneysTab } from "./_c/journeys";
import { StudiesTab } from "./_c/studies";
import { ReplaysTab } from "./_c/replays";
import { PropensityTab } from "./_c/propensity";
import { ArchetypesTab } from "./_c/archetypes";
import { PatternsTab } from "./_c/patterns";
import { SettingsTab } from "./_c/settings";

/**
 * Experience — Audience+ v2 behaviour layer: heatmaps, friction, attention, journeys, recordings and
 * first-party studies by traffic cohort (SEO, paid, direct). Method: "Audience+ v2 — Behaviour
 * Intelligence Method & Science Spec". All numbers are computed server-side; cells under the
 * 385-session gate are withheld.
 *
 * FROZEN AS OF v2. This layer is feature-complete and is not being extended: Microsoft Clarity gives
 * heatmaps and recordings away for free, so building more of our own spends months on the part where
 * Audience+ cannot win. What it must do instead is degrade honestly — every tab here needs our tag on
 * the brand's site, and when that tag is absent the page says so and points at the aggregate view
 * (Insights -> Site), which arrives through Windsor with nothing installed. Do not add features here;
 * add them where the first-party data actually is.
 */
export default function ExperiencePage() {
  const me = useApi<Me>("/api/me");
  const [tab, setTab] = React.useState("overview");
  const [filters, setFilters] = React.useState<Filters>(DEFAULT_FILTERS);
  const [focusPath, setFocusPath] = React.useState<string | null>(null);
  const [rev, setRev] = React.useState(0);
  const openPage = (p: string) => { setFocusPath(p); setTab("heatmaps"); };
  const showFilters = !["studies", "settings", "archetypes"].includes(tab);
  // A claim in Patterns links to the view holding its sessions.
  const openLink = (l: { tab: string; path?: string }) => { if (l.path) setFocusPath(l.path); setTab(l.tab); };

  // Everything on this page is built from our own tag's events. When none have arrived, say it once
  // and plainly — a dozen empty tabs otherwise read as a broken product rather than a missing tag.
  const fp = useApi<{ tagPresent: boolean; counts: Record<string, number> }>("/api/firstparty/status");
  const noTag = fp.data && !fp.data.tagPresent;
  const siteRows = fp.data?.counts?.site_rows ?? 0;

  return (
    <div>
      <PageHeader
        title="Experience"
        description="How visitors from SEO, paid and direct actually use the site — where they click, skim, get stuck and drop — scored against dealer-confirmed leads."
        icon={MousePointerClick}
        accent={ACCENT}
        actions={showFilters ? <FiltersBar value={filters} onChange={setFilters} /> : undefined}
      />
      {noTag && (
        <p className="mb-5 flex items-start gap-2 rounded-xl border bg-muted/40 p-3 text-sm">
          <Info className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
          <span>
            <b>Nothing on this page can fill in yet.</b> Every view here — heatmaps, recordings, friction, journeys —
            is built from the Audience+ tag running on the brand&apos;s own pages, and no event has arrived.
            {siteRows > 0
              ? <> The aggregate picture is already available without a tag: see <Link href="/insights" className="underline">Insights → Site</Link>, which reads the brand&apos;s GA4 and Search Console through Windsor.</>
              : <> The aggregate picture needs no tag at all — connect the brand&apos;s GA4 property under <Link href="/connections" className="underline">Connections</Link> and it fills in from data they already have.</>}
          </span>
        </p>
      )}
      {!me.data ? <LoadingBlock rows={4} /> : (
        <Tabs value={tab} onValueChange={setTab}>
          <TabsList>
            <TabsTrigger value="overview">Overview</TabsTrigger>
            <TabsTrigger value="heatmaps">Heatmaps</TabsTrigger>
            <TabsTrigger value="friction">Friction</TabsTrigger>
            <TabsTrigger value="attention">Attention</TabsTrigger>
            <TabsTrigger value="journeys">Journeys</TabsTrigger>
            <TabsTrigger value="propensity">Propensity</TabsTrigger>
            <TabsTrigger value="archetypes">Archetypes</TabsTrigger>
            <TabsTrigger value="patterns">Patterns</TabsTrigger>
            <TabsTrigger value="studies">Studies</TabsTrigger>
            <TabsTrigger value="recordings">Recordings</TabsTrigger>
            <TabsTrigger value="settings">Settings</TabsTrigger>
          </TabsList>
          <div key={rev}>
            <TabsContent value="overview"><OverviewTab filters={filters} onOpenPage={openPage} /></TabsContent>
            <TabsContent value="heatmaps"><HeatmapsTab key={focusPath ?? "-"} filters={filters} me={me.data} initialPath={focusPath} /></TabsContent>
            <TabsContent value="friction"><FrictionTab filters={filters} onOpenPage={openPage} /></TabsContent>
            <TabsContent value="attention"><AttentionTab key={focusPath ?? "-"} filters={filters} initialPath={focusPath} /></TabsContent>
            <TabsContent value="journeys"><JourneysTab filters={filters} /></TabsContent>
            <TabsContent value="propensity"><PropensityTab filters={filters} me={me.data} /></TabsContent>
            <TabsContent value="archetypes"><ArchetypesTab me={me.data} /></TabsContent>
            <TabsContent value="patterns"><PatternsTab filters={filters} me={me.data} onOpen={openLink} /></TabsContent>
            <TabsContent value="studies"><StudiesTab me={me.data} /></TabsContent>
            <TabsContent value="recordings"><ReplaysTab filters={filters} me={me.data} /></TabsContent>
            <TabsContent value="settings"><SettingsTab me={me.data} onSaved={() => setRev((r) => r + 1)} /></TabsContent>
          </div>
        </Tabs>
      )}
    </div>
  );
}
