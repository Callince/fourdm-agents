import { z } from "zod";
import type { Rule, RuleGroup } from "./rules";

/** Zod shapes for segment + sync APIs. Field/op validity is checked by compileRules (clear messages). */
export const RuleZ: z.ZodType<Rule> = z.object({
  field: z.string().min(1).max(100),
  op: z.enum(["=", "!=", ">", ">=", "<", "<=", "in", "not_in", "contains", "is_true", "is_false"]),
  value: z.unknown().optional(),
}) as z.ZodType<Rule>;

export const RuleGroupZ: z.ZodType<RuleGroup> = z.lazy(() =>
  z.object({
    combinator: z.enum(["and", "or"]),
    rules: z.array(z.union([RuleGroupZ, RuleZ])).max(100),
  }),
) as z.ZodType<RuleGroup>;

export const ScheduleZ = z.enum(["manual", "hourly", "nightly"]);
export const PlatformZ = z.enum(["google_ads", "meta", "linkedin"]);

export const PreviewZ = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("rule"), definition: RuleGroupZ }),
  z.object({ kind: z.literal("cluster"), k: z.number().int().min(2).max(12).optional() }),
]);

export const SaveZ = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("rule"),
    name: z.string().trim().min(1, "Give the segment a name").max(120),
    description: z.string().max(1000).optional(),
    definition: RuleGroupZ,
    refresh_schedule: ScheduleZ.default("nightly"),
  }),
  z.object({
    kind: z.literal("cluster"),
    runId: z.string().max(64).optional(),
    k: z.number().int().min(2).max(12).optional(),
    clusters: z.array(z.number().int().min(0).max(11)).min(1, "Pick at least one cluster").max(12),
    names: z.record(z.string(), z.string().max(120)).optional(),
    refresh_schedule: ScheduleZ.default("nightly"),
  }),
]);

export const PatchSegmentZ = z.object({
  name: z.string().trim().min(1).max(120).optional(),
  description: z.string().max(1000).optional(),
  refresh_schedule: ScheduleZ.optional(),
  status: z.enum(["active", "paused"]).optional(),
  definition: RuleGroupZ.optional(),
});

export const CreateSyncZ = z.object({
  segmentId: z.string().uuid(),
  platform: PlatformZ,
  schedule: ScheduleZ.default("nightly"),
  dryRun: z.boolean().optional(),
});

export const PatchSyncZ = z.object({ schedule: ScheduleZ.optional(), paused: z.boolean().optional() });
