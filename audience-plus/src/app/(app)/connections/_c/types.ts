import type { Board, Card, ConnectInput } from "@/server/connect/readiness";
import type { ConnKey, RouteKey } from "@/server/connect/catalog";
import type { IdentifyResult } from "@/server/connect/identify";
import type { Handoff } from "@/server/connect/handoff";
import type { MetaInspect } from "@/server/connect/meta";
import type { RetestResult } from "@/server/connect/state";

export type StatusResp = Board & {
  brand: { id: string; name: string; website: string | null };
  /** The brand's ad-source config (no secrets) — the same shape Settings → Ad accounts uses. */
  ads: ConnectInput["ads"];
  canSave: boolean;
};

export type RetestResp = StatusResp & { results: RetestResult[] };

export type WindsorAccounts = { configured: false } | { configured: true; google_ads: WAcc; facebook: WAcc };
export type WAcc = { connected: boolean; error?: string; connectUrl?: string | null; accounts: { id: string; name: string; spend90d: number }[] };

export type { Card, ConnKey, RouteKey, IdentifyResult, Handoff, MetaInspect, RetestResult };
