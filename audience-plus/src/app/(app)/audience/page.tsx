"use client";
import * as React from "react";
import { Layers, RefreshCw, SlidersHorizontal, Users, Wand2 } from "lucide-react";
import { PageHeader } from "@/components/page-header";
import { Button } from "@/components/ui/button";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Async, LoadingBlock } from "@/components/ui/states";
import { useApi } from "@/lib/api";
import { Glance, type Overview } from "./_components/glance";
import { BuilderTab } from "./_components/builder-tab";
import { DiscoverTab } from "./_components/discover-tab";
import { SavedTab } from "./_components/saved-tab";
import type { FieldDef, SegmentItem } from "./_components/types";

export default function AudiencePage() {
  const overview = useApi<Overview>("/api/audience/overview");
  const fields = useApi<{ fields: FieldDef[] }>("/api/audience/fields");
  const segments = useApi<{ items: SegmentItem[] }>("/api/segments");
  const [tab, setTab] = React.useState("build");

  const saved = () => {
    segments.reload();
    setTab("saved");
  };

  return (
    <div>
      <PageHeader
        title="Audience"
        description="Who your visitors are, the segments that matter, and what to do about them. Numbers come from the rollups; the narrative sits next to them."
        icon={Users}
        accent="var(--m-audience)"
        actions={
          <Button
            variant="outline"
            size="sm"
            onClick={() => {
              overview.reload();
              fields.reload();
              segments.reload();
            }}
          >
            <RefreshCw /> Refresh
          </Button>
        }
      />

      <section className="mb-8">
        <h2 className="mb-3 font-display text-lg font-semibold">Audience at a glance</h2>
        <Glance state={overview} />
      </section>

      <section>
        <Tabs value={tab} onValueChange={setTab}>
          <div className="mb-1 flex flex-wrap items-center justify-between gap-3">
            <h2 className="font-display text-lg font-semibold">Audience Explorer</h2>
            <TabsList>
              <TabsTrigger value="build">
                <SlidersHorizontal /> Build with rules
              </TabsTrigger>
              <TabsTrigger value="discover">
                <Wand2 /> Discover clusters
              </TabsTrigger>
              <TabsTrigger value="saved">
                <Layers /> Saved segments{segments.data ? ` (${segments.data.items.length})` : ""}
              </TabsTrigger>
            </TabsList>
          </div>
          <TabsContent value="build" forceMount className="data-[state=inactive]:hidden">
            <Async state={fields} loading={<LoadingBlock rows={5} />}>
              {(f) => <BuilderTab fields={f.fields} onSaved={saved} />}
            </Async>
          </TabsContent>
          <TabsContent value="discover" forceMount className="data-[state=inactive]:hidden">
            <DiscoverTab onSaved={saved} />
          </TabsContent>
          <TabsContent value="saved">
            <SavedTab state={segments} onGoBuild={() => setTab("build")} />
          </TabsContent>
        </Tabs>
      </section>
    </div>
  );
}
