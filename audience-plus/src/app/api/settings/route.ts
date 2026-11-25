import { tenantRoute } from "@/server/http";
import { tx } from "@/server/db";
import { CNAME_TARGET, setupState } from "@/server/settings";
import { ensureEventConfig } from "@/server/tenants";
import { generateNotice, type CustomRule } from "@/lib/taxonomy";

export const GET = tenantRoute(async ({ auth }) => {
  const data = await tx([auth.tenantId], async (q) => {
    const tenant = await q.one<{ name: string; slug: string; domain: string | null; cname_host: string | null; cname_status: string; cname_detail: string | null; cname_checked_at: string | null; public_key: string; webhook_secret: string; settings: Record<string, unknown>; is_demo: boolean }>(
      `select name, slug, domain, cname_host, cname_status, cname_detail, cname_checked_at, public_key, webhook_secret, settings, is_demo from tenants where id = $1`, [auth.tenantId]);
    if (tenant) await ensureEventConfig(q, auth.tenantId, tenant.name); // older/imported workspaces may have none
    const cfg = await q.one<{ enabled_categories: string[]; custom_rules: CustomRule[]; banner: Record<string, string>; notice_overrides: Record<string, string>; notice_version: number; updated_at: string }>(
      `select enabled_categories, custom_rules, banner, notice_overrides, notice_version, updated_at from tenant_event_config where tenant_id = $1`, [auth.tenantId]);
    const versions = await q.q(`select version, categories, created_at from consent_notices where tenant_id = $1 order by version desc limit 20`, [auth.tenantId]);
    return { tenant, cfg, versions };
  });
  const t = data.tenant!;
  const notice = generateNotice(t.name, data.cfg!.enabled_categories, data.cfg!.custom_rules, { ...data.cfg!.notice_overrides, contact: data.cfg!.banner?.contact });
  return {
    tenant: { ...t, webhook_secret: auth.tenantRole === "admin" ? t.webhook_secret : "••••••" },
    cnameTarget: CNAME_TARGET,
    events: data.cfg,
    notice,
    versions: data.versions,
    setup: await setupState(auth.tenantId),
    role: auth.tenantRole,
  };
});
