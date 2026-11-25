import "server-only";
import crypto from "node:crypto";
import { sys, sysOne } from "./db";

export function slugify(s: string) {
  return s.toLowerCase().normalize("NFKD").replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 40) || "brand";
}

export function normalizeDomain(d: string) {
  return d.trim().toLowerCase().replace(/^https?:\/\//, "").replace(/\/.*$/, "").replace(/^www\./, "");
}

/** A brand is a tenant. Each brand has its own connections, credentials, campaigns and data. */
export async function createTenant(agencyId: string, input: { name: string; domain?: string | null; industry?: string; isDemo?: boolean }) {
  const id = crypto.randomUUID();
  let slug = slugify(input.name);
  if ((await sys(`select 1 from tenants where slug = $1`, [slug])).length) slug = `${slug}-${id.slice(0, 5)}`;
  await sys(`insert into tenants (id, agency_id, name, slug, domain, settings, setup_step, is_demo) values ($1,$2,$3,$4,$5,$6,1,$7)`, [
    id, agencyId, input.name.trim(), slug, input.domain ? normalizeDomain(input.domain) : null,
    JSON.stringify({ industry: input.industry ?? null, currency: "INR", timezone: "Asia/Kolkata", country: "IN" }), !!input.isDemo,
  ]);
  return { id, slug };
}

/** Brief form: reuse the agency's brand of the same name, or create it. */
export async function findOrCreateTenant(agencyId: string, name: string, domain?: string | null, industry?: string) {
  const hit = await sysOne<{ id: string; slug: string }>(`select id, slug from tenants where agency_id = $1 and lower(name) = lower($2) and not is_demo`, [agencyId, name.trim()]);
  if (hit) return { ...hit, created: false };
  return { ...(await createTenant(agencyId, { name, domain, industry })), created: true };
}

export async function allTenantIds() {
  return (await sys<{ id: string }>(`select id from tenants`)).map((r) => r.id);
}

/**
 * The workspace's own key holder: a hidden client that exists so keys and model choices can be saved before the
 * first brief is written. Keys are looked up workspace-wide, so what is saved here serves every client.
 */
export async function workspaceTenant(agencyId: string): Promise<string> {
  const hit = await sysOne<{ id: string }>(`select id from tenants where agency_id = $1 and settings->>'workspace' = 'true' limit 1`, [agencyId]);
  if (hit) return hit.id;
  const id = crypto.randomUUID();
  await sys(`insert into tenants (id, agency_id, name, slug, settings, setup_step, is_demo) values ($1,$2,'Workspace',$3,$4,1,false)`, [id, agencyId, `workspace-${id.slice(0, 8)}`, JSON.stringify({ workspace: true })]);
  return id;
}
