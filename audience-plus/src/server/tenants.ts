import "server-only";
import crypto from "node:crypto";
import { sys, tx, type Q } from "./db";
import { defaultCategories, generateNotice, hashString } from "@/lib/taxonomy";

export function slugify(s: string) {
  return s.toLowerCase().normalize("NFKD").replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 40) || "brand";
}

export async function createTenant(agencyId: string, input: { name: string; domain?: string | null; industry?: string; storeDetected?: boolean }) {
  const id = crypto.randomUUID();
  let slug = slugify(input.name);
  if ((await sys(`select 1 from tenants where slug = $1`, [slug])).length) slug = `${slug}-${id.slice(0, 5)}`;
  const domain = input.domain ? normalizeDomain(input.domain) : null;
  await sys(
    `insert into tenants (id, agency_id, name, slug, domain, cname_host, public_key, webhook_secret, settings, setup_step)
     values ($1,$2,$3,$4,$5,$6,$7,$8,$9,2)`,
    [id, agencyId, input.name.trim(), slug, domain, domain ? `id.${domain}` : null, `pk_${crypto.randomBytes(12).toString("hex")}`,
      crypto.randomBytes(24).toString("hex"), JSON.stringify({ industry: input.industry ?? null, currency: "INR", timezone: "Asia/Kolkata", country: "IN" })],
  );
  const enabled = defaultCategories(!!input.storeDetected);
  const notice = generateNotice(input.name.trim(), enabled, []);
  await tx([id], async (q) => {
    await q.q(`insert into tenant_event_config (tenant_id, enabled_categories, notice_version, notice_hash, banner) values ($1,$2,1,$3,$4)`, [
      id, enabled, hashString(notice.text), JSON.stringify({ position: "bottom", accent: "#7c3aed" }),
    ]);
    await q.q(`insert into consent_notices (tenant_id, version, categories, notice, notice_hash) values ($1,1,$2,$3,$4)`, [id, enabled, JSON.stringify(notice), hashString(notice.text)]);
    for (const [cat, d] of [["event_raw", 395], ["session_rollup", 395], ["leads", 1095], ["identity", 1095], ["consent_records", 2555], ["research_jobs", 365]] as [string, number][]) {
      await q.q(`insert into retention_policies (tenant_id, data_category, days) values ($1,$2,$3) on conflict do nothing`, [id, cat, d]);
    }
  });
  return { id, slug };
}

/** Give a workspace the same default event config + first consent notice createTenant() gives a new one, if it has
 *  none (older or imported workspaces). Without it the Settings page crashes reading `enabled_categories`. */
export async function ensureEventConfig(q: Q, tenantId: string, tenantName: string) {
  if (await q.one(`select 1 from tenant_event_config where tenant_id = $1`, [tenantId])) return;
  const enabled = defaultCategories(false);
  const notice = generateNotice(tenantName.trim(), enabled, []);
  await q.q(`insert into tenant_event_config (tenant_id, enabled_categories, notice_version, notice_hash, banner) values ($1,$2,1,$3,$4) on conflict (tenant_id) do nothing`,
    [tenantId, enabled, hashString(notice.text), JSON.stringify({ position: "bottom", accent: "#7c3aed" })]);
  await q.q(`insert into consent_notices (tenant_id, version, categories, notice, notice_hash) select $1,1,$2,$3,$4
             where not exists (select 1 from consent_notices where tenant_id = $1)`, [tenantId, enabled, JSON.stringify(notice), hashString(notice.text)]);
}

export function normalizeDomain(d: string) {
  return d.trim().toLowerCase().replace(/^https?:\/\//, "").replace(/\/.*$/, "").replace(/^www\./, "");
}
