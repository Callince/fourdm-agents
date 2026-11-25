import "server-only";
import crypto from "node:crypto";
import { z } from "zod";
import { tx, sys } from "./db";
import { getCampaign, type Campaign, type Competitor } from "./campaigns";
import { findOrCreateTenant } from "./tenants";
import { ALL_DISCIPLINES, DISCIPLINES, MAX_BRANDS, SOCIAL_PLATFORMS, TIERS, type BrandEntry, type DisciplineKey, type SocialKey, type Tier } from "@/lib/strategy";

const URL_RE = /^(https?:\/\/)?([a-z0-9-]+\.)+[a-z]{2,}(\/\S*)?$/i;
const url = z.string().trim().max(500).refine((v) => !v || URL_RE.test(v), "Enter a web address like brand.com");
const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Pick a date").nullable().optional();
const DISC_KEYS = DISCIPLINES.map((s) => s.key) as [DisciplineKey, ...DisciplineKey[]];
const TIER_KEYS = TIERS.map((t) => t.key) as [Tier, ...Tier[]];
const SOCIAL_KEYS = SOCIAL_PLATFORMS.map((s) => s.key);

const Brand = z.object({
  id: z.string().trim().max(60).optional(),
  name: z.string().trim().min(2, "Enter the brand name").max(120),
  url: url.default(""),
  category: z.string().trim().max(200).default(""),
  products: z.string().trim().max(1200).default(""),
  socials: z.record(z.string(), z.string().trim().max(300)).default({}),
  marketplaces: z.array(z.string().trim().max(500)).max(12).default([]),
  notes: z.string().trim().max(2000).default(""),
});

export const BriefInput = z.object({
  id: z.string().uuid().optional(),
  name: z.string().trim().max(160).optional(),
  is_group: z.boolean().default(false),
  /** Group / company name — required for a group brief; for one brand it is the brand's own name. */
  group_name: z.string().trim().max(120).default(""),
  brands: z.array(Brand).min(1, "Add at least one brand").max(MAX_BRANDS, `A group brief takes up to ${MAX_BRANDS} brands`),
  category: z.string().trim().max(200).default(""),
  geography: z.string().trim().max(600).default(""),
  languages: z.string().trim().max(200).default(""),
  competitors: z.array(z.object({ name: z.string().trim().max(160), url: z.string().trim().max(500).optional(), tier: z.enum(TIER_KEYS).default("national"), for_brand: z.string().trim().max(120).optional() })).max(60).default([]),
  find_competitors: z.boolean().default(true),
  objective: z.string().trim().max(6000).default(""),
  audience: z.string().trim().max(3000).default(""),
  positioning: z.string().trim().max(3000).default(""),
  challenges: z.string().trim().max(3000).default(""),
  budget_text: z.string().trim().max(600).default(""),
  start_date: date,
  end_date: date,
  disciplines: z.array(z.enum(DISC_KEYS)).max(DISC_KEYS.length).default([]),
  depth: z.enum(["standard", "deep"]).default("standard"),
});
export type BriefInput = z.infer<typeof BriefInput>;

const http = (u?: string | null) => (u ? (/^https?:\/\//i.test(u) ? u : `https://${u}`) : "");
const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 40) || "brand";

/** A social field may hold a URL, "@handle" or a bare handle — store a full profile URL. */
export function socialUrl(platform: SocialKey, raw: string): string {
  const v = raw.trim();
  if (!v) return "";
  if (/^https?:\/\//i.test(v)) return v;
  if (/^[a-z0-9.-]+\.[a-z]{2,}\//i.test(v)) return `https://${v}`;
  const h = v.replace(/^@/, "").replace(/\s+/g, "");
  if (!h) return "";
  const base: Record<SocialKey, string> = {
    instagram: `https://www.instagram.com/${h}/`, facebook: `https://www.facebook.com/${h}`, youtube: `https://www.youtube.com/@${h}`, linkedin: `https://www.linkedin.com/company/${h}/`,
    x: `https://x.com/${h}`, tiktok: `https://www.tiktok.com/@${h}`, pinterest: `https://www.pinterest.com/${h}/`, threads: `https://www.threads.net/@${h}`,
  };
  return base[platform];
}

function cleanBrands(list: BriefInput["brands"], previous: BrandEntry[]): BrandEntry[] {
  const before = new Map(previous.map((p) => [p.name.trim().toLowerCase(), p]));
  const seen = new Set<string>();
  const out: BrandEntry[] = [];
  for (const b of list) {
    const key = b.name.trim().toLowerCase();
    if (!key || seen.has(key)) continue;
    seen.add(key);
    const prev = before.get(key);
    const socials: BrandEntry["socials"] = {};
    for (const k of SOCIAL_KEYS) {
      const u = socialUrl(k, b.socials?.[k] ?? "");
      if (u) socials[k] = u;
    }
    const typed = http(b.url);
    // A website found earlier for this name stays with it when the brief is saved again (unless the user typed one).
    const keep = !typed && prev?.url && prev.url_basis === "found";
    out.push({
      id: prev?.id ?? b.id ?? `${slug(b.name)}-${crypto.randomBytes(3).toString("hex")}`, name: b.name.trim(), url: keep ? prev!.url : typed, category: b.category, products: b.products,
      socials, marketplaces: b.marketplaces.map((m) => m.trim()).filter(Boolean).map(http), notes: b.notes,
      ...(keep ? { url_basis: "found" as const, url_why: prev!.url_why } : {}),
    });
  }
  return out;
}

/** Competitors may be typed as a name or a URL — keep both forms usable. */
function cleanCompetitors(list: BriefInput["competitors"], previous: Competitor[] = []): Competitor[] {
  const before = new Map(previous.filter((p) => p.url && p.url_basis === "found").map((p) => [p.name.trim().toLowerCase(), p]));
  const seen = new Set<string>();
  const out: Competitor[] = [];
  for (const c of list) {
    const raw = c.name.trim();
    if (!raw) continue;
    const looksUrl = URL_RE.test(raw);
    const u = c.url?.trim() || (looksUrl ? raw : "");
    const name = looksUrl ? raw.replace(/^https?:\/\//i, "").replace(/^www\./, "").replace(/\/.*$/, "") : raw;
    const key = `${name.toLowerCase()}|${(c.for_brand ?? "").toLowerCase()}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const kept = !u ? before.get(name.toLowerCase()) : undefined;
    out.push({ name, tier: c.tier, basis: "listed", ...(c.for_brand ? { for_brand: c.for_brand } : {}), ...(kept ? { url: kept.url, url_basis: "found" as const, url_confidence: kept.url_confidence ?? null, url_why: kept.url_why ?? "" } : u ? { url: http(u) } : {}) });
  }
  return out;
}

const SET = `name=$2, brand=$3, is_group=$4, brands=$5, category=$6, brand_url=$7, geography=$8, languages=$9, competitors=$10, objective=$11, audience=$12, positioning=$13, challenges=$14,
  budget_text=$15, start_date=$16, end_date=$17, disciplines=$18, find_competitors=$19, depth=$20`;

/**
 * Save the brief. First save creates (or reuses) the client — a client is a tenant: one brand, or one group of
 * brands — and the brief under it; later saves update the same brief. Returns the client to switch to.
 */
export async function saveBrief(agencyId: string, activeTenantId: string | null, input: BriefInput): Promise<{ tenantId: string; campaign: Campaign; createdBrand: boolean }> {
  if (input.start_date && input.end_date && input.end_date < input.start_date) throw new z.ZodError([{ code: "custom", path: ["end_date"], message: "End date is before the start date", input: input.end_date }]);
  const isGroup = input.is_group && input.brands.length > 1;
  if (input.is_group && !input.group_name.trim()) throw new z.ZodError([{ code: "custom", path: ["group_name"], message: "Enter the group / company name", input: "" }]);
  const client = (input.is_group ? input.group_name.trim() : input.brands[0].name.trim());
  const prev = input.id && activeTenantId ? await tx([activeTenantId], (q) => q.one<{ competitors: Competitor[]; brands: BrandEntry[] }>(`select competitors, brands from campaigns where id = $1`, [input.id])) : null;
  const brands = cleanBrands(isGroup || input.is_group ? input.brands : input.brands.slice(0, 1), prev?.brands ?? []);
  // Competitors the agent found earlier stay on the brief; the user's own list replaces only the "listed" ones.
  const found = (prev?.competitors ?? []).filter((c) => c.basis === "found");
  const listed = cleanCompetitors(input.competitors, prev?.competitors ?? []);
  const listedNames = new Set(listed.map((c) => c.name.toLowerCase()));
  const competitors = [...listed, ...(input.find_competitors ? found.filter((c) => !listedNames.has(c.name.toLowerCase())) : [])];
  const start = input.start_date ?? new Date().toISOString().slice(0, 10);
  const end = input.end_date ?? new Date(Date.UTC(+start.slice(0, 4) + 1, +start.slice(5, 7) - 1, +start.slice(8, 10) - 1)).toISOString().slice(0, 10);
  const name = input.name?.trim() || `${client} — strategy ${new Date(start).toLocaleString("en", { month: "short", year: "numeric", timeZone: "UTC" })}`;
  const category = input.category || brands[0]?.category || "";
  const vals = [
    name, client, input.is_group, JSON.stringify(brands), category, brands[0]?.url ?? "", input.geography, input.languages, JSON.stringify(competitors), input.objective, input.audience,
    input.positioning, input.challenges, input.budget_text, start, end, JSON.stringify(input.disciplines.length ? input.disciplines : ALL_DISCIPLINES), input.find_competitors, input.depth,
  ];
  if (input.id && activeTenantId) {
    const existing = await tx([activeTenantId], (q) => q.one<{ id: string }>(`select id from campaigns where id = $1`, [input.id]));
    if (existing) {
      await tx([activeTenantId], (q) => q.q(`update campaigns set ${SET}, updated_at=now() where id=$1`, [input.id, ...vals]));
      await sys(`update tenants set name = $2 where id = $1 and not is_demo and (select count(*) from campaigns where tenant_id = $1) = 1 and name <> $2`, [activeTenantId, client]).catch(() => {});
      return { tenantId: activeTenantId, campaign: await getCampaign(activeTenantId, input.id), createdBrand: false };
    }
  }
  const t = await findOrCreateTenant(agencyId, client, brands[0]?.url || null, category || undefined);
  const row = await tx([t.id], (q) => q.one<{ id: string }>(
    `insert into campaigns (tenant_id, name, brand, is_group, brands, category, brand_url, geography, languages, competitors, objective, audience, positioning, challenges, budget_text, start_date, end_date, disciplines, find_competitors, depth)
     values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20) returning id`, [t.id, ...vals]));
  return { tenantId: t.id, campaign: await getCampaign(t.id, row!.id), createdBrand: t.created };
}
