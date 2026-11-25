import { invalidateIngestCache } from "@/server/ingest/tenant";
import { z } from "zod";
import { tenantRoute, body } from "@/server/http";
import { tx } from "@/server/db";
import { audit } from "@/server/audit";
import { republishNotice } from "@/server/settings";
import { CATEGORIES } from "@/lib/taxonomy";

const Rule = z.object({
  id: z.string().min(1).max(40),
  name: z.string().trim().min(2, "Give the rule a name").max(60),
  selector: z.string().trim().max(200).optional(),
  urlPattern: z.string().trim().max(200).optional(),
  trigger: z.enum(["click", "view", "hover", "form"]),
  description: z.string().trim().max(160).optional(),
}).refine((r) => r.selector || r.urlPattern, { message: "A rule needs a CSS selector or a URL pattern" });

const Input = z.object({
  enabled: z.array(z.enum(CATEGORIES.map((c) => c.key) as [string, ...string[]])).max(CATEGORIES.length),
  customRules: z.array(Rule).max(50),
});

export const PUT = tenantRoute(async ({ req, auth }) => {
  const input = await body(req, Input);
  return tx([auth.tenantId], async (q) => {
    await q.q(`update tenant_event_config set enabled_categories = $2, custom_rules = $3, updated_at = now() where tenant_id = $1`, [auth.tenantId, input.enabled, JSON.stringify(input.customRules)]);
    await q.q(`update tenants set settings = settings || '{"events_reviewed": true}'::jsonb where id = $1`, [auth.tenantId]);
    const r = await republishNotice(q, auth.tenantId);
    await audit(q, auth, auth.tenantId, "settings.events", "taxonomy", { enabled: input.enabled, customRules: input.customRules.length, noticeVersion: r.version });
    invalidateIngestCache(auth.tenantId);
    return { ok: true, noticeVersion: r.version, noticeChanged: r.changed };
  });
}, { min: "admin" });
