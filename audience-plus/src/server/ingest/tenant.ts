import "server-only";
import { sys, tx } from "@/server/db";
import { CATEGORIES, EVENT_CATEGORY, generateNotice, purposesFor, type CustomRule, type Notice } from "@/lib/taxonomy";
import { parseExperienceSettings, type ExperienceSettings } from "@/lib/experience";

/**
 * Tenant + tracking-config resolution for the public collector. The tenant row is bootstrap data
 * (read with sys(), keyed by public_key or CNAME host); everything tenant-owned is read under RLS.
 * Both are cached briefly in memory — the collector is the hottest path in the product.
 */

export type IngestTenant = {
  id: string;
  name: string;
  slug: string;
  publicKey: string;
  domain: string | null;
  cnameHost: string | null;
  cnameStatus: string;
  webhookSecret: string;
  allowedOrigins: string[];
  leadForms: string[];
  isDemo: boolean;
  /** Experience analytics settings (tenants.settings.experience); on/off is the "experience" category */
  experience: ExperienceSettings;
};

export type IngestConfig = {
  enabled: string[];
  /** event_type → category for every event the tenant has switched on */
  events: Record<string, string>;
  rules: CustomRule[];
  banner: { position: string; accent: string; contact: string | null; floatingLink: boolean };
  noticeVersion: number;
  notice: Notice;
};

type TenantRow = {
  id: string; name: string; slug: string; public_key: string; domain: string | null; cname_host: string | null;
  cname_status: string; webhook_secret: string; settings: Record<string, unknown> | null; is_demo: boolean;
};

const TTL_TENANT = 30_000;
const TTL_CONFIG = 15_000;
const g = globalThis as unknown as {
  __apIngestTenants?: Map<string, { at: number; t: IngestTenant | null }>;
  __apIngestConfigs?: Map<string, { at: number; c: IngestConfig }>;
};
const tenants = (g.__apIngestTenants ??= new Map());
const configs = (g.__apIngestConfigs ??= new Map());

function toTenant(r: TenantRow): IngestTenant {
  const ingest = ((r.settings ?? {}) as { ingest?: { allowed_origins?: unknown; lead_forms?: unknown } }).ingest ?? {};
  const list = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : []);
  return {
    id: r.id,
    name: r.name,
    slug: r.slug,
    publicKey: r.public_key,
    domain: r.domain ? r.domain.toLowerCase() : null,
    cnameHost: r.cname_host ? r.cname_host.toLowerCase() : null,
    cnameStatus: r.cname_status,
    webhookSecret: r.webhook_secret,
    allowedOrigins: list(ingest.allowed_origins).map((o) => o.replace(/\/$/, "")),
    leadForms: list(ingest.lead_forms),
    isDemo: r.is_demo,
    experience: parseExperienceSettings((r.settings as { experience?: unknown } | null)?.experience),
  };
}

const COLS = `id, name, slug, public_key, domain, cname_host, cname_status, webhook_secret, settings, is_demo`;
const KEY_RE = /^pk_[a-z0-9]{8,64}$/i;

async function cached(k: string, load: () => Promise<TenantRow | null>): Promise<IngestTenant | null> {
  const hit = tenants.get(k);
  if (hit && Date.now() - hit.at < TTL_TENANT) return hit.t;
  const row = await load();
  const t = row ? toTenant(row) : null;
  tenants.set(k, { at: Date.now(), t });
  return t;
}

export function tenantByKey(key: string) {
  if (!KEY_RE.test(key)) return Promise.resolve(null);
  return cached(`k:${key}`, async () => (await sys<TenantRow>(`select ${COLS} from tenants where public_key = $1`, [key]))[0] ?? null);
}

export function tenantByHost(host: string) {
  const h = host.toLowerCase().replace(/:\d+$/, "");
  if (!h) return Promise.resolve(null);
  return cached(`h:${h}`, async () => (await sys<TenantRow>(`select ${COLS} from tenants where lower(cname_host) = $1`, [h]))[0] ?? null);
}

export function tenantBySlug(slug: string) {
  if (!/^[a-z0-9-]{1,80}$/.test(slug)) return Promise.resolve(null);
  return cached(`s:${slug}`, async () => (await sys<TenantRow>(`select ${COLS} from tenants where slug = $1`, [slug]))[0] ?? null);
}

export type Resolution = { tenant: IngestTenant } | { error: "unknown_key" | "host_mismatch" };

/**
 * Resolve the tenant for a collector request. The key in the path wins; "-" (or no key) means
 * "use the Host header", which is how the brand's CNAME (id.brand.com) is served. A key that
 * disagrees with a CNAME host is refused — otherwise one brand's collector could set cookies
 * on another brand's domain.
 */
export async function resolveTenant(key: string | null | undefined, host: string): Promise<Resolution> {
  const byHost = await tenantByHost(host);
  if (!key || key === "-") return byHost ? { tenant: byHost } : { error: "unknown_key" };
  const byKey = await tenantByKey(key);
  if (!byKey) return { error: "unknown_key" };
  if (byHost && byHost.id !== byKey.id) return { error: "host_mismatch" };
  return { tenant: byKey };
}

export async function loadConfig(t: IngestTenant): Promise<IngestConfig> {
  const hit = configs.get(t.id);
  if (hit && Date.now() - hit.at < TTL_CONFIG) return hit.c;
  const row = await tx([t.id], (q) =>
    q.one<{ enabled_categories: string[]; custom_rules: unknown; banner: Record<string, unknown>; notice_overrides: Record<string, unknown>; notice_version: number }>(
      `select enabled_categories, custom_rules, banner, notice_overrides, notice_version from tenant_event_config where tenant_id = $1`,
      [t.id],
    ),
  );
  const enabled = (row?.enabled_categories ?? []).filter((k) => CATEGORIES.some((c) => c.key === k));
  const rules = (Array.isArray(row?.custom_rules) ? (row!.custom_rules as CustomRule[]) : []).filter(
    (r) => r && typeof r.id === "string" && typeof r.name === "string" && ["click", "view", "hover", "form"].includes(r.trigger),
  );
  const banner = row?.banner ?? {};
  const overrides = (row?.notice_overrides ?? {}) as { intro?: string; rights?: string; contact?: string };
  const contact = (typeof banner.contact === "string" && banner.contact) || overrides.contact || null;
  const events: Record<string, string> = {};
  for (const c of CATEGORIES) if (enabled.includes(c.key)) for (const e of c.events) events[e.type] = c.key;
  if (rules.length) events.custom = "custom";
  const c: IngestConfig = {
    enabled,
    events,
    rules,
    banner: {
      position: banner.position === "top" ? "top" : "bottom",
      accent: typeof banner.accent === "string" && /^#[0-9a-f]{3,8}$/i.test(banner.accent) ? banner.accent : "#7c3aed",
      contact,
      floatingLink: banner.floating_link !== false,
    },
    noticeVersion: row?.notice_version ?? 0,
    notice: generateNotice(t.name, enabled, rules, { ...overrides, contact: contact ?? undefined }),
  };
  configs.set(t.id, { at: Date.now(), c });
  return c;
}

/** Settings calls this after changing tracking config / domain so the collector picks it up at once. */
export function invalidateIngestCache(tenantId?: string) {
  if (!tenantId) {
    tenants.clear();
    configs.clear();
    return;
  }
  configs.delete(tenantId);
  for (const [k, v] of tenants) if (v.t?.id === tenantId) tenants.delete(k);
}

/** The public JSON the SDK loads (GET /c/[key]/config). Contains nothing secret. */
export function publicConfig(t: IngestTenant, c: IngestConfig, base: string) {
  return {
    v: 1,
    key: t.publicKey,
    brand: t.name,
    notice_version: c.noticeVersion,
    categories: c.enabled,
    events: c.events,
    /** every taxonomy type, so the SDK can tell "switched off" from "custom" */
    all_types: Object.keys(EVENT_CATEGORY),
    rules: c.rules.map((r) => ({ id: r.id, name: r.name, selector: r.selector ?? null, urlPattern: r.urlPattern ?? null, trigger: r.trigger })),
    lead_forms: t.leadForms,
    banner: c.banner,
    purposes: purposesFor(c.enabled).map((p) => ({ key: p.key, name: p.name })),
    notice: c.notice,
    endpoints: {
      events: `${base}/c/${t.publicKey}/e`,
      consent: `${base}/c/${t.publicKey}/consent`,
    },
    /** Experience analytics: the SDK captures nothing here unless `on` and the visitor granted it. */
    experience: c.enabled.includes("experience")
      ? { on: true, replay: t.experience.replaySample, anon: t.experience.anonTier }
      : { on: false, replay: 0, anon: false },
  };
}
