import "server-only";
import { tx } from "@/server/db";
import type { Assessment, AssessmentMeta, AssessmentParams, AssessmentResult } from "./types";
import { contentAffinity, engagementDepth, funnelPath } from "./catalog/engagement";
import { searchIntent, seoBehavior } from "./catalog/search";
import { customCohort, rfm, timeDevice } from "./catalog/audience";
import { geoActionDensity, geoQuality } from "./catalog/geo";
import { considerationSet, formFriction } from "./catalog/product";
import { channelQuality, leadSeriousness, postConversion } from "./catalog/leads";
import { brandUplift } from "./catalog/uplift";
import { festivalTiming } from "./catalog/festival";
import { sentimentDemand } from "./catalog/sentiment";
import { searchToSale } from "./catalog/s2s";

/** The first-party assessments, in catalog order (the flagship Search-to-Sale Index first). */
export const ASSESSMENTS: Assessment[] = [
  searchToSale,
  engagementDepth,
  funnelPath,
  contentAffinity,
  searchIntent,
  seoBehavior,
  rfm,
  timeDevice,
  geoQuality,
  geoActionDensity,
  considerationSet,
  formFriction,
  leadSeriousness,
  channelQuality,
  postConversion,
  brandUplift,
  festivalTiming,
  customCohort,
  sentimentDemand,
];

export const BY_KEY = new Map(ASSESSMENTS.map((a) => [a.key, a]));

export function catalog(): AssessmentMeta[] {
  return ASSESSMENTS.map(({ key, name, question, category, method, needsMarket, task }) => ({ key, name, question, category, method, needsMarket: !!needsMarket, task }));
}

/** Rollup facts only (one tx, no network). */
export async function computeInternal(tenantId: string, key: string, params: AssessmentParams): Promise<AssessmentResult> {
  const a = BY_KEY.get(key);
  if (!a) throw new Error(`Unknown assessment "${key}"`);
  return tx([tenantId], (q) => a.compute(q, tenantId, params));
}

/** Market enrichment, outside any transaction. Never throws for missing data — gaps become caveats. */
export async function enrich(tenantId: string, key: string, params: AssessmentParams, base: AssessmentResult): Promise<AssessmentResult> {
  const a = BY_KEY.get(key);
  if (!a?.enrich) return base;
  try {
    return await a.enrich(tenantId, params, base);
  } catch (e) {
    return { ...base, caveats: [...base.caveats, `Market data step failed: ${(e as Error).message}`] };
  }
}

/** Strip internal state before anything leaves the server. */
export function publicResult(r: AssessmentResult) {
  const { state: _state, ...rest } = r;
  void _state;
  return rest;
}
