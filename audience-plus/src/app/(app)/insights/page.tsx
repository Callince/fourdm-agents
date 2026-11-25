"use client";
import * as React from "react";
import { FlaskConical } from "lucide-react";
import { PageHeader } from "@/components/page-header";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { FindingsTab } from "./_c/findings";
import { SiteTab } from "./_c/site";
import { SearchTab } from "./_c/search";

/**
 * Insights — the numbers an agency can be held to.
 *
 * Findings are computed by the Python engine (engine/insights.py) from this brand's own leads,
 * dealers, ad spend, GA4 and Search Console, and each one is gated before it may be shown as a
 * finding. Site and Search are the raw first-party sources behind them, both pulled through
 * Windsor.ai with nothing installed on the client's website.
 */
export default function InsightsPage() {
  const [tab, setTab] = React.useState("findings");
  return (
    <div>
      <PageHeader
        title="Insights"
        description="Cost per qualified lead, which dealers really close, which channels bring quality, and where demand exists with no dealer — each one gated before it can be shown to a client."
        icon={FlaskConical}
        accent="var(--m-research)"
      />
      <Tabs value={tab} onValueChange={setTab}>
        <TabsList>
          <TabsTrigger value="findings">Findings</TabsTrigger>
          <TabsTrigger value="site">Site (GA4)</TabsTrigger>
          <TabsTrigger value="search">Search Console</TabsTrigger>
        </TabsList>
        <TabsContent value="findings"><FindingsTab /></TabsContent>
        <TabsContent value="site"><SiteTab /></TabsContent>
        <TabsContent value="search"><SearchTab /></TabsContent>
      </Tabs>
    </div>
  );
}
