import { z } from "zod";
import { CAL_KINDS } from "./types";
import { isValidDate } from "./dates";

const date = z.string().trim().refine(isValidDate, "Use a real date as YYYY-MM-DD");
const region = z.string().trim().min(1).max(80);

export const EventInput = z
  .object({
    key: z.string().trim().toLowerCase().regex(/^[a-z0-9][a-z0-9-]{1,79}$/, "Lowercase letters, digits and dashes only").optional(),
    name: z.string().trim().min(2).max(120),
    start: date,
    end: date,
    regions: z.array(region).min(1, "Pick at least one region (or ALL)").max(40),
    kind: z.enum(CAL_KINDS),
    purchase: z.boolean().default(false),
    verified: z.boolean().default(true),
    enabled: z.boolean().default(true),
    note: z.string().trim().max(300).nullish(),
  })
  .refine((e) => e.end >= e.start, { message: "End date must be on or after the start date", path: ["end"] });
export type EventInputT = z.infer<typeof EventInput>;

export const EventPatch = z
  .object({
    name: z.string().trim().min(2).max(120).optional(),
    start: date.optional(),
    end: date.optional(),
    regions: z.array(region).min(1).max(40).optional(),
    kind: z.enum(CAL_KINDS).optional(),
    purchase: z.boolean().optional(),
    verified: z.boolean().optional(),
    enabled: z.boolean().optional(),
    note: z.string().trim().max(300).nullish(),
  })
  .refine((p) => Object.keys(p).length > 0, "Nothing to change");
export type EventPatchT = z.infer<typeof EventPatch>;

export const BulkPatch = z.object({ ids: z.array(z.string().uuid()).min(1).max(500), enabled: z.boolean() });

export const ImportInput = z.discriminatedUnion("source", [
  z.object({ source: z.literal("calendarific"), year: z.number().int().min(2020).max(2035) }),
  z.object({ source: z.literal("csv"), csv: z.string().min(1).max(500_000) }),
]);

export const ResetInput = z.object({ mode: z.enum(["restore", "missing"]).default("restore") }).default({ mode: "restore" });
