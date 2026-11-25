import { invalidateIngestCache } from "@/server/ingest/tenant";
import { z } from "zod";
import { tenantRoute, body } from "@/server/http";
import { tx } from "@/server/db";
import { audit } from "@/server/audit";
import { republishNotice } from "@/server/settings";

const Input = z.object({
  banner: z.object({
    position: z.enum(["bottom", "center", "bottom-left"]).default("bottom"),
    accent: z.string().regex(/^#[0-9a-f]{6}$/i, "Use a hex colour like #7c3aed").default("#7c3aed"),
    contact: z.string().trim().max(120).optional().or(z.literal("")),
  }),
  overrides: z.object({ intro: z.string().trim().max(800).optional(), rights: z.string().trim().max(800).optional() }),
});

export const PUT = tenantRoute(async ({ req, auth }) => {
  const input = await body(req, Input);
  return tx([auth.tenantId], async (q) => {
    await q.q(`update tenant_event_config set banner = $2, notice_overrides = $3, updated_at = now() where tenant_id = $1`, [auth.tenantId, JSON.stringify(input.banner), JSON.stringify(input.overrides)]);
    await q.q(`update tenants set settings = settings || '{"consent_reviewed": true}'::jsonb where id = $1`, [auth.tenantId]);
    const r = await republishNotice(q, auth.tenantId);
    await audit(q, auth, auth.tenantId, "settings.consent", "banner", { noticeVersion: r.version });
    invalidateIngestCache(auth.tenantId);
    return { ok: true, noticeVersion: r.version, noticeChanged: r.changed };
  });
}, { min: "admin" });
