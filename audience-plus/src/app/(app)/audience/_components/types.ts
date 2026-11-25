import type { Op, FieldType } from "@/server/segments/rules";

export type { Op, FieldType };

export type Dist = { label: string; value: number; share: number; overallShare: number; lift: number | null };
export type Profile = {
  total: number;
  size: number;
  share: number;
  consented: number;
  excludedNoConsent: number;
  consentRate: number;
  conversionRate: number;
  overallConversionRate: number;
  avgEngagement: number;
  overallEngagement: number;
  avgSessions: number;
  overallSessions: number;
  avgPageViews: number;
  overallPageViews: number;
  avgRecencyDays: number;
  overallRecencyDays: number;
  avgHighIntent: number;
  overallHighIntent: number;
  funnel: Dist[];
  rfm: Dist[];
  regions: Dist[];
  cities: Dist[];
  devices: Dist[];
  sources: Dist[];
  affinities: Dist[];
  computedAt: string;
};
export type Deviation = { key: string; label: string; group: string; z: number; value: number; overall: number; unit?: string; text: string };
export type Naming = { name: string; description: string; who: string; suggested_actions: string[] };
export type NamingMeta = { named_by: "llm" | "rules"; provider?: string; model?: string; costUsd?: number | null; ms?: number; note?: string; error?: string };
export type Member = { visitor: string; engagement: number | null; funnel_stage: string | null; region: string | null; city: string | null; device: string | null; sessions: number | null; last_seen: string | null; consent: boolean };

export type RulePreview = { kind: "rule"; ruleText: string; profile: Profile; summary: string; sample: Member[]; ms: number };
export type ClusterCard = { index: number; size: number; share: number; consented: number; excludedNoConsent: number; conversionRate: number; avgEngagement: number; deviations: Deviation[]; profile: Profile; naming: Naming };
export type Discovery = {
  kind: "cluster";
  runId: string;
  k: number;
  auto: boolean;
  silhouette: number;
  scores: { k: number; silhouette: number; inertia: number }[];
  n: number;
  ms: number;
  fitMs: number;
  sample: { fit: number; silhouette: number };
  features: { key: string; label: string; group: string }[];
  naming: NamingMeta;
  clusters: ClusterCard[];
};

export type FieldDef = {
  key: string;
  label: string;
  type: FieldType;
  group: string;
  unit?: string;
  help?: string;
  dynamicKey?: boolean;
  values?: { value: string; count: number | null }[];
};

export type Destination = { id: string; platform: "google_ads" | "meta" | "linkedin"; status: string; last_sync_at: string | null; match_rate: number | null; last_error: string | null; uploaded?: number };
export type SegmentItem = {
  id: string;
  name: string;
  description: string | null;
  kind: "rule" | "cluster";
  size: number;
  consented_size: number;
  refresh_schedule: string;
  status: string;
  named_by: string | null;
  last_refreshed_at: string | null;
  created_at: string;
  suggested_actions: string[];
  rule_text: string | null;
  conversion_rate: number | null;
  avg_engagement: number | null;
  destinations: Destination[];
};
export type SegmentDetail = Omit<SegmentItem, "rule_text" | "conversion_rate" | "avg_engagement"> & {
  definition: unknown;
  profile: Profile & { deviations?: Deviation[]; who?: string; naming?: NamingMeta; ruleText?: string; summary?: string };
};

export const PLATFORM_LABEL: Record<string, string> = { google_ads: "Google Ads", meta: "Meta", linkedin: "LinkedIn" };
export const STAGE_LABEL: Record<string, string> = { aware: "Aware", engaged: "Engaged", considering: "Considering", intent: "Intent", converted: "Converted" };
