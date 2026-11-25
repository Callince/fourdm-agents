"use client";
import * as React from "react";
import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { ClipboardList, ChevronDown, Check, Plus } from "lucide-react";
import { useApi } from "./api";
import { EmptyState } from "@/components/ui/states";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import type { BrandEntry, Tier } from "@/lib/strategy";
import { Dropdown, DropdownContent, DropdownItem, DropdownLabel, DropdownSeparator, DropdownTrigger } from "@/components/ui/dropdown";

export type CampaignLite = {
  id: string; name: string; brand: string; is_group: boolean; brands: BrandEntry[]; category: string; brand_url: string; geography: string; languages: string;
  competitors: { name: string; url?: string; tier: Tier; basis: "listed" | "found"; for_brand?: string; url_basis?: "found" | "not_found"; url_confidence?: string | null; url_why?: string; why?: string }[];
  objective: string; audience: string; positioning: string; challenges: string; budget_text: string; start_date: string | null; end_date: string | null; disciplines: string[]; find_competitors: boolean;
  depth: "standard" | "deep"; dfs_budget_usd: number; status: string; is_demo: boolean; created_at: string;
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
    <EmptyState icon={ClipboardList} title="Start with a strategy brief" body={`Fill in the brief first — ${what} works on a brief.`}
      action={<Button asChild variant="brand"><Link href="/brief"><Plus /> New strategy brief</Link></Button>} />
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
        <DropdownLabel>Briefs for this client</DropdownLabel>
        {campaigns.map((c) => (
          <DropdownItem key={c.id} onSelect={() => router.push(`${path}?c=${c.id}`)}>
            <span className="flex-1 truncate">{c.name}</span>
            <span className="text-[11px] text-muted-foreground">{c.status}</span>
            {c.id === campaign.id && <Check className="text-primary" />}
          </DropdownItem>
        ))}
        <DropdownSeparator />
        <DropdownItem onSelect={() => router.push("/brief?new=1")}><Plus /> New strategy brief</DropdownItem>
      </DropdownContent>
    </Dropdown>
  );
}
