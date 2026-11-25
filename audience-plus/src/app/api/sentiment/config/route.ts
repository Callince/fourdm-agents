import { tenantRoute, body } from "@/server/http";
import { tx } from "@/server/db";
import { audit } from "@/server/audit";
import { ConfigSchema, saveConfig } from "@/server/sentiment/store";
import { configPayload } from "@/server/sentiment/jobs";

export const GET = tenantRoute(async ({ auth }) => configPayload(auth.tenantId));

export const PUT = tenantRoute(
  async ({ auth, req }) => {
    const input = await body(req, ConfigSchema);
    const clean = {
      ...input,
      brandTerms: [...new Set(input.brandTerms)],
      competitorTerms: [...new Set(input.competitorTerms)],
      excludeTerms: [...new Set(input.excludeTerms)],
    };
    await tx([auth.tenantId], async (q) => {
      await saveConfig(q, auth.tenantId, clean);
      await audit(q, auth, auth.tenantId, "sentiment.config", "tenants.settings.sentiment", { brandTerms: clean.brandTerms, sources: clean.sources });
    });
    return configPayload(auth.tenantId);
  },
  { min: "admin" },
);
