import { invalidateIngestCache } from "@/server/ingest/tenant";
import { z } from "zod";
import { tenantRoute, body, conflict } from "@/server/http";
import { tx } from "@/server/db";
import { audit } from "@/server/audit";
import { normalizeDomain } from "@/server/tenants";
import { republishNotice } from "@/server/settings";

const Input = z.object({
  name: z.string().trim().min(2).max(80).optional(),
  domain: z.string().trim().max(120).regex(/^(https?:\/\/)?([a-z0-9-]+\.)+[a-z]{2,}(\/.*)?$/i, "Enter a domain like brand.com").optional(),
  industry: z.string().trim().max(80).optional(),
  timezone: z.string().trim().max(60).optional(),
  currency: z.string().trim().length(3).optional(),
});

export const PATCH = tenantRoute(async ({ req, auth }) => {
  const input = await body(req, Input);
  return tx([auth.tenantId], async (q) => {
    const cur = await q.one<{ domain: string | null; is_demo: boolean }>(`select domain, is_demo from tenants where id = $1`, [auth.tenantId]);
    if (cur?.is_demo && input.domain) throw conflict("The demo brand's domain can't be changed", "Add a real brand for your own domain.");
    const domain = input.domain ? normalizeDomain(input.domain) : undefined;
    const changedDomain = domain !== undefined && domain !== cur?.domain;
    await q.q(
      `update tenants set name = coalesce($2, name), domain = coalesce($3, domain),
         cname_host = case when $4 then 'id.' || $3 else cname_host end,
         cname_status = case when $4 then 'pending' else cname_status end,
         cname_detail = case when $4 then null else cname_detail end,
         settings = settings || $5::jsonb where id = $1`,
      [auth.tenantId, input.name ?? null, domain ?? null, changedDomain, JSON.stringify(Object.fromEntries(Object.entries({ industry: input.industry, timezone: input.timezone, currency: input.currency }).filter(([, v]) => v !== undefined)))],
    );
    if (input.name) await republishNotice(q, auth.tenantId);
    await audit(q, auth, auth.tenantId, "settings.brand", "tenant", { ...input });
    invalidateIngestCache(auth.tenantId);
    return { ok: true, domainChanged: changedDomain };
  });
}, { min: "admin" });
