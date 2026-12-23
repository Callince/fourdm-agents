"use client";
import * as React from "react";
import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { ClipboardList, ChevronDown, Check, Plus } from "lucide-react";
import { useApi } from "./api";
import { EmptyState } from "@/components/ui/states";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Dropdown, DropdownContent, DropdownItem, DropdownLabel, DropdownSeparator, DropdownTrigger } from "@/components/ui/dropdown";

export type CampaignLite = {
  id: string; name: string; brand: string; category: string; brand_url: string; site_scope: "domain" | "subdomain" | "folder"; priority_pages: string[];
  start_date: string | null; end_date: string | null; audit_start?: string | null; audit_end?: string | null; geography: string; languages: string; competitors: { name: string; url?: string; url_basis?: "found" | "not_found"; url_confidence?: string | null; url_why?: string }[];
  objective: string; targets: { organic_sessions?: number | null; non_brand_clicks?: number | null; leads?: number | null; sales?: number | null; revenue?: number | null; sov_pct?: number | null; named_keywords?: string[] };
  business_value: { currency?: string; aov?: number | null; lead_value?: number | null; lead_to_sale_pct?: number | null };
  platform: { cms?: string; who_can_change?: string; content_per_month?: number | null; dev_hours_per_month?: number | null };
  seed_keywords: string[]; brand_terms: string[]; negative_terms: string[]; scope: string[]; scope_suggestions?: unknown; depth: "standard" | "deep"; tracked_keywords: number;
  content_kind: import("./content").ContentKind; content_spec: import("./content").ContentSpec; outputs_count: number; keyword_seeds: import("./content").KeywordSeed[];
  status: string; is_demo: boolean; created_at: string;
};

/** The campaign every page works on: ?c=<id>, else the brand's newest. */
export function useCampaign() {
  const sp = useSearchParams();
  const c = sp.get("c");
  const state = useApi<{ campaigns: CampaignLite[] }>("/api/campaigns");
  const campaigns = state.data?.campaigns ?? [];
  const campaign = campaigns.find((x) => x.id === c) ?? campaigns[0] ?? null;
  const campaignId = campaign?.id ?? null;
  const withC = React.useCallback((url: string) => (campaignId ? `${url}${url.includes("?") ? "&" : "?"}c=${campaignId}` : url), [campaignId]);
  return { campaign, campaignId, campaigns, loading: state.loading && !state.data, error: state.error, reload: state.reload, withC };
}

export function NoCampaign({ what = "this page" }: { what?: string }) {
  return (
    <EmptyState icon={ClipboardList} title="Start with a content brief" body={`Fill in the brief on the Overview page first. ${what[0].toUpperCase()}${what.slice(1)} works on a brief.`}
      action={<Button asChild variant="brand"><Link href="/overview?new=1"><Plus /> New content brief</Link></Button>} />
  );
}

/** Campaign switcher for page headers. */
export function CampaignPicker({ campaigns, campaign }: { campaigns: CampaignLite[]; campaign: CampaignLite | null }) {
  const router = useRouter();
  const path = usePathname();
  if (!campaign) return null;
  return (
    <Dropdown>
      <DropdownTrigger asChild>
        <button className="flex max-w-[260px] items-center gap-2 rounded-xl border bg-card px-3 py-2 text-left text-sm font-semibold hover:bg-muted">
          <span className="truncate">{campaign.name}</span>
          {campaign.is_demo && <Badge variant="muted">Demo</Badge>}
          <ChevronDown className="size-4 shrink-0 text-muted-foreground" />
        </button>
      </DropdownTrigger>
      <DropdownContent className="w-80">
        <DropdownLabel>Content briefs for this brand</DropdownLabel>
        {campaigns.map((c) => (
          <DropdownItem key={c.id} onSelect={() => router.push(`${path}?c=${c.id}`)}>
            <span className="flex-1 truncate">{c.name}</span>
            <span className="text-[11px] text-muted-foreground">{c.status}</span>
            {c.id === campaign.id && <Check className="text-primary" />}
          </DropdownItem>
        ))}
        <DropdownSeparator />
        <DropdownItem onSelect={() => router.push("/overview?new=1")}><Plus /> New content brief</DropdownItem>
      </DropdownContent>
    </Dropdown>
  );
}
