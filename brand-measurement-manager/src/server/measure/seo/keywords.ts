import "server-only";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { tx } from "@/server/db";
import { bad, unprocessable } from "@/server/http";
import { runPy } from "@/server/py";
import type { Campaign } from "@/server/campaigns";
import { brandPattern, demoFilter } from "./index";
import { backfillGscRanks } from "./track";
import { addWork, type WorkInput } from "./worklog";
import type { TrackedKeyword } from "@/components/measure/seo/types";

/**
 * The tracked keywords of a brief (`seo_keywords`): add, remove, take from Search Console, import a sheet.
 * Keywords are stored lower-case with single spaces, so they join to Search Console queries exactly.
 * After every change the weekly Search Console average positions are rewritten for the tracked set.
 */
export type KeywordInput = { keyword: string; cluster?: string | null; kw_type?: string | null; target_url?: string | null; target_position?: number | null; volume?: number | null; cpc?: number | null; difficulty?: number | null };
export const normKeyword = (k: string) => String(k ?? "").toLowerCase().replace(/\s+/g, " ").trim();
const MAX_TRACKED = 2000;

export async function listKeywords(tenantId: string, campaignId: string): Promise<TrackedKeyword[]> {
  return tx([tenantId], (q) => q.q<TrackedKeyword>(
    `select k.id::int id, k.keyword, k.cluster, k.kw_type, k.target_url, k.target_position, k.volume, k.cpc, k.difficulty, k.origin, h.position, to_char(h.date,'YYYY-MM-DD') position_date, h.source position_source
       from seo_keywords k
       left join lateral (select position, date, source from seo_rank_history h where h.campaign_id = k.campaign_id and h.keyword = k.keyword
                          order by date desc, array_position(array['dataforseo','import','demo','gsc'], source) limit 1) h on true
      where k.campaign_id = $1 order by k.cluster, k.keyword`, [campaignId]));
}

/** Upsert keywords. A value already stored is kept when the new row leaves it empty. Returns how many are new. */
export async function addKeywords(tenantId: string, c: Pick<Campaign, "id" | "is_demo" | "brand_terms">, items: KeywordInput[], origin: "manual" | "gsc" | "import" = "manual", opts: { backfill?: boolean } = {}): Promise<{ added: number; updated: number; total: number }> {
  const brand = new RegExp(brandPattern(c).replace(/\\m/g, "\\b").replace(/\\M/g, "\\b"));
  const seen = new Set<string>();
  const rows = items.map((i) => ({ ...i, keyword: normKeyword(i.keyword) })).filter((i) => i.keyword && i.keyword.length <= 200 && !seen.has(i.keyword) && seen.add(i.keyword)).map((i) => ({
    keyword: i.keyword, cluster: String(i.cluster ?? "").trim().slice(0, 120), kw_type: String(i.kw_type ?? "").trim().toLowerCase().slice(0, 40) || (brand.test(i.keyword) ? "brand" : "non_brand"),
    target_url: String(i.target_url ?? "").trim().slice(0, 600), target_position: i.target_position ?? null, volume: i.volume ?? null, cpc: i.cpc ?? null, difficulty: i.difficulty ?? null,
  }));
  if (!rows.length) throw bad("No keyword to add", "Type at least one keyword, one per line.");
  const res = await tx([tenantId], async (q) => {
    const before = (await q.one<{ n: number }>(`select count(*)::int n from seo_keywords where campaign_id = $1`, [c.id]))?.n ?? 0;
    if (before + rows.length > MAX_TRACKED + 500) throw unprocessable(`A brief tracks at most ${MAX_TRACKED} keywords`, "Remove some first, or import a shorter list.");
    for (let i = 0; i < rows.length; i += 1000)
      await q.q(
        `insert into seo_keywords (tenant_id, campaign_id, keyword, cluster, kw_type, target_url, target_position, volume, cpc, difficulty, origin)
         select $1::uuid, $2::uuid, keyword, cluster, kw_type, target_url, target_position, volume, cpc, difficulty, $4 from jsonb_to_recordset($3::jsonb) as x(keyword text, cluster text, kw_type text, target_url text, target_position int, volume float8, cpc float8, difficulty float8)
         on conflict (campaign_id, keyword) do update set cluster = coalesce(nullif(excluded.cluster,''), seo_keywords.cluster), kw_type = coalesce(nullif(excluded.kw_type,''), seo_keywords.kw_type),
           target_url = coalesce(nullif(excluded.target_url,''), seo_keywords.target_url), target_position = coalesce(excluded.target_position, seo_keywords.target_position),
           volume = coalesce(excluded.volume, seo_keywords.volume), cpc = coalesce(excluded.cpc, seo_keywords.cpc), difficulty = coalesce(excluded.difficulty, seo_keywords.difficulty)`,
        [tenantId, c.id, JSON.stringify(rows.slice(i, i + 1000)), origin]);
    const after = (await q.one<{ n: number }>(`select count(*)::int n from seo_keywords where campaign_id = $1`, [c.id]))?.n ?? 0;
    return { added: after - before, updated: rows.length - (after - before), total: after };
  });
  if (opts.backfill !== false) await backfillGscRanks(tenantId, c);
  return res;
}

/** Remove keywords (and their readings). `all` empties the tracked set. */
export async function removeKeywords(tenantId: string, campaignId: string, what: { ids?: number[]; keywords?: string[]; all?: boolean }): Promise<{ removed: number }> {
  return tx([tenantId], async (q) => {
    const rows = what.all
      ? await q.q<{ keyword: string }>(`delete from seo_keywords where campaign_id = $1 returning keyword`, [campaignId])
      : await q.q<{ keyword: string }>(`delete from seo_keywords where campaign_id = $1 and (id = any($2::bigint[]) or keyword = any($3::text[])) returning keyword`, [campaignId, what.ids ?? [], (what.keywords ?? []).map(normKeyword)]);
    if (rows.length) await q.q(`delete from seo_rank_history where campaign_id = $1 and keyword = any($2::text[])`, [campaignId, rows.map((r) => r.keyword)]);
    return { removed: rows.length };
  });
}

/** "Take from Search Console": the top non-brand and brand queries by clicks over the last 90 stored days. */
export async function takeFromGsc(tenantId: string, c: Campaign, opts: { limit?: number; brandLimit?: number; days?: number } = {}): Promise<{ added: number; updated: number; total: number; from: string | null; to: string | null; non_brand: number; brand: number }> {
  const limit = Math.max(1, Math.min(opts.limit ?? 100, 500)), brandLimit = Math.max(0, Math.min(opts.brandLimit ?? 20, 100)), days = Math.max(7, Math.min(opts.days ?? 90, 480));
  const df = demoFilter(c);
  const got = await tx([tenantId], async (q) => {
    const mx = await q.one<{ d: string | null }>(`select to_char(max(date),'YYYY-MM-DD') d from gsc_rows where tenant_id = $1 and ${df}`, [tenantId]);
    if (!mx?.d) return { to: null as string | null, rows: [] as { keyword: string; is_brand: boolean; url: string }[] };
    const rows = await q.q<{ keyword: string; is_brand: boolean; url: string }>(
      `with a as (select lower(query) keyword, (lower(query) ~ $2) is_brand, sum(clicks) clicks, sum(impressions) impressions, (array_agg(page order by clicks desc))[1] url
                    from gsc_rows where tenant_id = $1 and ${df} and search_type = 'web' and query <> '' and date > $3::date - $4::int group by 1, 2),
            r as (select *, row_number() over (partition by is_brand order by clicks desc, impressions desc, keyword) rn from a where clicks > 0 or impressions >= 50)
       select keyword, is_brand, url from r where (not is_brand and rn <= $5) or (is_brand and rn <= $6) order by is_brand, rn`, [tenantId, brandPattern(c), mx.d, days, limit, brandLimit]);
    return { to: mx.d, rows };
  });
  if (!got.rows.length) throw unprocessable("Search Console has no queries to take", got.to ? "No query earned a click in the last 90 stored days." : "Connect Search Console on Connect accounts and run Refresh data first.");
  const res = await addKeywords(tenantId, c, got.rows.map((r) => ({ keyword: r.keyword, kw_type: r.is_brand ? "brand" : "non_brand", target_url: r.url })), "gsc");
  return { ...res, from: got.to ? new Date(new Date(`${got.to}T00:00:00Z`).getTime() - (days - 1) * 86400000).toISOString().slice(0, 10) : null, to: got.to, non_brand: got.rows.filter((r) => !r.is_brand).length, brand: got.rows.filter((r) => r.is_brand).length };
}

type Parsed = {
  kind: "keywords" | "work" | "mixed" | "unknown"; keywords: KeywordInput[]; ranks: { keyword: string; date: string; position: number; url: string }[]; work: WorkInput[];
  sheets: { sheet: string; kind: string; rows: number }[]; notes: string[];
};
export type ImportResult = { kind: Parsed["kind"]; keywords_added: number; keywords_updated: number; readings: number; work_added: number; sheets: Parsed["sheets"]; notes: string[] };

/** Read a .xlsx / .csv on disk and store what it holds: keywords, position readings (source 'import') and shipped work. */
export async function importPath(tenantId: string, c: Campaign, file: string, filename: string): Promise<ImportResult> {
  const p = await runPy<Parsed>("seowins_parse_import", { path: file, filename }, { timeoutMs: 120_000 });
  if (p.kind === "unknown") throw unprocessable("Nothing in this file could be imported", p.notes.join(" ") || "The sheet needs a Keyword column, or a Task / Title column for shipped work.");
  let added = 0, updated = 0, readings = 0, work = 0;
  if (p.keywords.length) {
    const r = await addKeywords(tenantId, c, p.keywords, "import", { backfill: false });
    added = r.added; updated = r.updated;
    for (let i = 0; i < p.ranks.length; i += 2000) {
      const part = p.ranks.slice(i, i + 2000);
      await tx([tenantId], (q) => q.q(
        `insert into seo_rank_history (tenant_id, campaign_id, keyword, date, position, url, source)
         select $1::uuid, $2::uuid, keyword, date, position, coalesce(url,''), 'import' from jsonb_to_recordset($3::jsonb) as x(keyword text, date date, position float8, url text)
         on conflict (campaign_id, keyword, date, source) do update set position = excluded.position, url = excluded.url`, [tenantId, c.id, JSON.stringify(part)]));
      readings += part.length;
    }
    await backfillGscRanks(tenantId, c);
  }
  if (p.work.length) work = (await addWork(tenantId, c.id, p.work, "import")).added;
  return { kind: p.kind, keywords_added: added, keywords_updated: updated, readings, work_added: work, sheets: p.sheets, notes: p.notes };
}

/** An uploaded file → a temp file → importPath. */
export async function importUpload(tenantId: string, c: Campaign, file: File): Promise<ImportResult> {
  const ext = path.extname(file.name || "").toLowerCase();
  if (![".xlsx", ".xlsm", ".csv", ".tsv", ".txt"].includes(ext)) throw bad("Upload an .xlsx or .csv file", "Excel workbooks and comma-separated files are read.");
  if (file.size > 25 * 1024 * 1024) throw bad("That file is larger than 25 MB");
  const tmp = path.join(os.tmpdir(), `bmm-seo-import-${crypto.randomUUID()}${ext === ".xlsm" ? ".xlsx" : ext}`);
  fs.writeFileSync(tmp, Buffer.from(await file.arrayBuffer()));
  try {
    return await importPath(tenantId, c, tmp, file.name);
  } finally {
    fs.rmSync(tmp, { force: true });
  }
}
