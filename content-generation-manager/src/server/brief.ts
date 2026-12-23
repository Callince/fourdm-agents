import "server-only";
import { z } from "zod";
import { tx, sys } from "./db";
import { getCampaign, type Campaign } from "./campaigns";
import { findOrCreateTenant } from "./tenants";
import { CONTENT_KINDS, kindOf, type ContentKind } from "@/lib/content";

const url = z.string().trim().max(500).refine((v) => !v || /^(https?:\/\/)?([a-z0-9-]+\.)+[a-z]{2,}(\/\S*)?$/i.test(v), "Enter a web address like brand.com");
const words = (max: number, each = 200) => z.array(z.string().trim().min(1).max(each)).max(max).default([]);
const KINDS = CONTENT_KINDS.map((k) => k.key) as [ContentKind, ...ContentKind[]];

export const BriefInput = z.object({
  id: z.string().uuid().optional(),
  name: z.string().trim().max(160).optional(),
  brand: z.string().trim().min(2, "Enter the brand name").max(120),
  category: z.string().trim().max(200).default(""),
  brand_url: url.default(""),
  geography: z.string().trim().max(600).default(""),
  languages: z.string().trim().max(200).default(""),
  competitors: z.array(z.object({ name: z.string().trim().max(160), url: z.string().trim().max(500).optional() })).max(12).default([]),
  objective: z.string().trim().max(8000).default(""),
  content_kind: z.enum(KINDS),
  outputs_count: z.number().int("Whole number").min(1, "At least 1 output").max(60, "At most 60 outputs in one run"),
  content_spec: z.object({
    topic: z.string().trim().max(2000).optional(),
    pages: words(20, 60).optional(),
    custom_pages: words(20, 120).optional(),
    platforms: words(10, 40).optional(),
    formats: words(12, 80).optional(),
    pillar: z.string().trim().max(300).optional(),
    meta_pages: words(60, 500).optional(),
    calendar_start: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional(),
    posts_per_week: z.number().int().min(1).max(21).nullable().optional(),
    audience: z.string().trim().max(1500).optional(),
    tone: z.string().trim().max(200).optional(),
    regional_voice: z.string().trim().max(200).optional(),
    english: z.string().trim().max(10).optional(),
    word_count: z.number().int().min(10, "At least 10 words").max(6000, "At most 6,000 words per output").nullable().optional(),
    call_to_action: z.string().trim().max(400).optional(),
    must_include: words(30, 400).optional(),
    must_avoid: words(60, 200).optional(),
    social_handles: words(10, 300).optional(),
    writer_mode: z.enum(["standard", "economy"]).optional(),
  }).default({}),
  keyword_seeds: z.array(z.object({ keyword: z.string().trim().min(1).max(160), volume: z.number().finite().nonnegative().nullable().optional(), type: z.enum(["primary", "secondary", "long_tail"]).nullable().optional() })).max(600).default([]),
  brand_terms: words(40),
  depth: z.enum(["standard", "deep"]).default("standard"),
});
export type BriefInput = z.infer<typeof BriefInput>;

const http = (u?: string | null) => (u ? (/^https?:\/\//i.test(u) ? u : `https://${u}`) : "");

function cleanCompetitors(list: BriefInput["competitors"]) {
  return list.map((c) => {
    const raw = c.name.trim();
    const looksUrl = /^(https?:\/\/)?([a-z0-9-]+\.)+[a-z]{2,}(\/\S*)?$/i.test(raw);
    const u = c.url?.trim() || (looksUrl ? raw : "");
    const name = looksUrl ? raw.replace(/^https?:\/\//i, "").replace(/^www\./, "").replace(/\/.*$/, "") : raw;
    return { name, ...(u ? { url: http(u) } : {}) };
  }).filter((c) => c.name);
}

const SET = `name=$2, brand=$3, category=$4, brand_url=$5, geography=$6, languages=$7, competitors=$8, objective=$9, content_kind=$10, outputs_count=$11, content_spec=$12,
  keyword_seeds=$13, seed_keywords=$14, brand_terms=$15, negative_terms=$16, depth=$17`;

/**
 * Save the content brief. First save creates (or reuses) the brand — a brand is a tenant — and the
 * campaign under it; later saves update the same campaign. Returns the brand to switch to.
 */
export async function saveBrief(agencyId: string, activeTenantId: string | null, input: BriefInput): Promise<{ tenantId: string; campaign: Campaign; createdBrand: boolean }> {
  const kind = kindOf(input.content_kind);
  const spec = { ...input.content_spec };
  if (!spec.word_count) spec.word_count = kind.defaultWords;
  if (input.content_kind === "website" && !(spec.pages?.length || spec.custom_pages?.length))
    throw new z.ZodError([{ code: "custom", path: ["content_spec", "pages"], message: "Pick at least one page, or add a custom page", input: spec.pages }]);
  if ((input.content_kind === "social" || input.content_kind === "calendar") && !spec.platforms?.length)
    throw new z.ZodError([{ code: "custom", path: ["content_spec", "platforms"], message: "Pick at least one platform", input: spec.platforms }]);
  if (input.content_kind === "linkedin") spec.platforms = ["linkedin"];
  const name = input.name?.trim() || `${input.brand} — ${kind.label} × ${input.outputs_count}`;
  const brandTerms = [...new Set([input.brand, ...input.brand_terms].map((s) => s.trim()).filter(Boolean))];
  const seen = new Set<string>();
  const seeds = input.keyword_seeds.filter((k) => { const key = k.keyword.toLowerCase(); if (seen.has(key)) return false; seen.add(key); return true; });
  const vals = [
    name, input.brand, input.category, http(input.brand_url), input.geography, input.languages, JSON.stringify(cleanCompetitors(input.competitors)), input.objective,
    input.content_kind, input.outputs_count, JSON.stringify(spec), JSON.stringify(seeds), JSON.stringify(seeds.map((k) => k.keyword).slice(0, 200)), JSON.stringify(brandTerms),
    JSON.stringify(spec.must_avoid ?? []), input.depth,
  ];
  if (input.id && activeTenantId) {
    const existing = await tx([activeTenantId], (q) => q.one<{ id: string }>(`select id from campaigns where id = $1`, [input.id]));
    if (existing) {
      await tx([activeTenantId], (q) => q.q(`update campaigns set ${SET}, updated_at=now() where id=$1`, [input.id, ...vals]));
      await sys(`update tenants set name = $2 where id = $1 and not is_demo and (select count(*) from campaigns where tenant_id = $1) = 1 and name <> $2`, [activeTenantId, input.brand]).catch(() => {});
      return { tenantId: activeTenantId, campaign: await getCampaign(activeTenantId, input.id), createdBrand: false };
    }
  }
  const t = await findOrCreateTenant(agencyId, input.brand, input.brand_url || null, input.category || undefined);
  const row = await tx([t.id], (q) => q.one<{ id: string }>(
    `insert into campaigns (tenant_id, name, brand, category, brand_url, geography, languages, competitors, objective, content_kind, outputs_count, content_spec, keyword_seeds, seed_keywords, brand_terms, negative_terms, depth)
     values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17) returning id`, [t.id, ...vals]));
  return { tenantId: t.id, campaign: await getCampaign(t.id, row!.id), createdBrand: t.created };
}
