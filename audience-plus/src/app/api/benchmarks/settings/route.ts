import { z } from "zod";
import { tenantRoute, body, bad } from "@/server/http";
import { CATEGORY_KEYS } from "@/server/benchmarks/catalog";
import { BenchmarkSettingsError, setBenchmarkSettings } from "@/server/benchmarks/service";

const Input = z.object({
  optIn: z.boolean(),
  category: z.enum(CATEGORY_KEYS).nullish(),
});

/**
 * Admin only. Opting in computes this brand's first contribution straight away; opting out stops
 * future contributions and deletes every past contribution row. Both are audit-logged.
 */
export const PUT = tenantRoute(
  async ({ auth, req }) => {
    const input = await body(req, Input);
    const r = await setBenchmarkSettings(auth.tenantId, auth, { optIn: input.optIn, category: input.category ?? null }).catch((e) => {
      if (e instanceof BenchmarkSettingsError) throw bad(e.message, "Benchmarks compare you only with brands in the same category.", { category: "Required to opt in" });
      throw e;
    });
    return {
      settings: r.settings,
      action: r.action,
      contributedRows: r.contribution && "rows" in r.contribution ? (r.contribution.rows ?? 0) : 0,
      deletedRows: r.deleted,
    };
  },
  { min: "admin" },
);
