import { invalidateIngestCache } from "@/server/ingest/tenant";
import { tenantRoute, bad } from "@/server/http";
import { tx } from "@/server/db";
import { verifyCname } from "@/server/settings";
import { audit } from "@/server/audit";

export const POST = tenantRoute(async ({ auth }) => {
  const t = await tx([auth.tenantId], (q) => q.one<{ cname_host: string | null; is_demo: boolean }>(`select cname_host, is_demo from tenants where id = $1`, [auth.tenantId]));
  if (!t?.cname_host) throw bad("Set the brand's website domain first", "Settings → Brand & domain.");
  if (t.is_demo) return { status: "verified", detail: "Demo brand — DNS check not required" };
  const r = await verifyCname(t.cname_host); // network — outside any transaction
  await tx([auth.tenantId], async (q) => {
    await q.q(`update tenants set cname_status = $2, cname_detail = $3, cname_checked_at = now(),
                 settings = case when $2 = 'verified' then settings - 'test_mode' else settings end where id = $1`, [auth.tenantId, r.status, r.detail]);
    await audit(q, auth, auth.tenantId, "settings.domain_verify", t.cname_host!, r);
  });
  invalidateIngestCache(auth.tenantId);
  return r;
}, { min: "admin" });
