import { z } from "zod";
import type { AssessmentParams } from "@/server/assessments/types";

const date = z.string().trim().max(40).refine((s) => !Number.isNaN(Date.parse(s)), "Not a valid date");
const regions = z.array(z.string().trim().min(1).max(80)).max(30);

export const ParamsSchema = z
  .object({
    from: date.optional(),
    to: date.optional(),
    days: z.number().int().min(1).max(400).optional(),
    compare: z.boolean().optional(),
    compareFrom: date.optional(),
    compareTo: date.optional(),
    cohort: z.object({ rules: z.unknown().optional(), segmentId: z.string().uuid().optional(), label: z.string().trim().max(120).optional() }).optional(),
    focus: z.object({ city: z.string().trim().max(80).optional(), region: z.string().trim().max(80).optional() }).optional(),
    design: z
      .object({
        campaign: z.string().trim().max(120).optional(),
        exposed: regions.optional(),
        holdout: regions.optional(),
        testFrom: date.optional(),
        testTo: date.optional(),
        preFrom: date.optional(),
        preTo: date.optional(),
      })
      .optional(),
  })
  .default({});

export type ParamsInput = z.infer<typeof ParamsSchema>;

/** Normalise UI params ({days, compare} or explicit dates) to the assessment contract. */
export function resolveParams(p: ParamsInput): AssessmentParams {
  const now = Date.now();
  const to = p.to ? new Date(p.to) : new Date(now + 60_000);
  const from = p.from ? new Date(p.from) : new Date(to.getTime() - (p.days ?? 30) * 864e5);
  if (from >= to) throw new Error("The start date must be before the end date");
  if (to.getTime() - from.getTime() > 400 * 864e5) throw new Error("Pick a range of 400 days or less");
  const len = to.getTime() - from.getTime();
  const compare = p.compareFrom && p.compareTo ? { compareFrom: new Date(p.compareFrom).toISOString(), compareTo: new Date(p.compareTo).toISOString() }
    : p.compare ? { compareFrom: new Date(from.getTime() - len).toISOString(), compareTo: from.toISOString() } : {};
  const design = p.design ? Object.fromEntries(Object.entries(p.design).filter(([, v]) => (Array.isArray(v) ? v.length : v))) : undefined;
  return {
    from: from.toISOString(),
    to: to.toISOString(),
    ...compare,
    ...(p.cohort ? { cohort: p.cohort } : {}),
    ...(p.focus && (p.focus.city || p.focus.region) ? { focus: p.focus } : {}),
    ...(design && Object.keys(design).length ? { design } : {}),
  };
}

export const OverrideSchema = z.object({ provider: z.enum(["openrouter", "anthropic"]), model: z.string().trim().min(3).max(120) });

export const FactSchema = z.object({
  id: z.string().regex(/^F\d{1,3}$/),
  label: z.string().trim().min(1).max(200),
  value: z.union([z.number().finite(), z.string().max(200)]),
  unit: z.string().max(12).optional(),
  source: z.string().max(80).regex(/^(event_rollup:[\w-]+|session_rollup|visitor_features|deal_outcomes|leads|ad_performance|search_visibility|calendar|brand_mentions:[\w-]+|dataforseo:[\w/-]+|ahrefs:[\w/-]+)$/, "Unknown fact source"),
});
