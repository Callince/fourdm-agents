import "server-only";
import fs from "node:fs";
import path from "node:path";
import { DATA_DIR, tx } from "./db";

/**
 * Stored export files (the `exports` table). A module that builds a file writes it under `exportDir(tenantId)` and
 * registers it with `saveExport`; the page lists them with `listExports` and downloads one through `exportFile`.
 */
export type ExportFile = { id: string; kind: string; filename: string; size: number; created_at?: string };
export const exportDir = (tenantId: string) => path.join(DATA_DIR, "exports", tenantId);

export const listExports = (tenantId: string, campaignId: string) => tx([tenantId], (q) => q.q<ExportFile & { qa: Record<string, unknown> | null }>(
  `select id, kind, filename, size, qa, created_at from exports where campaign_id = $1 order by created_at desc`, [campaignId]));

/** Register a file that already sits inside `exportDir(tenantId)`. An earlier export of the same kind for the brief is replaced. */
export async function saveExport(tenantId: string, campaignId: string, f: { kind: string; filename: string; path: string; qa?: Record<string, unknown> | null; createdBy?: string | null }): Promise<ExportFile> {
  const dir = path.resolve(exportDir(tenantId)) + path.sep;
  if (!path.resolve(f.path).startsWith(dir)) throw new Error("An export must be written inside the brand's export folder.");
  const size = fs.statSync(f.path).size;
  return tx([tenantId], async (q) => {
    const old = await q.q<{ id: string; path: string }>(`select id, path from exports where campaign_id = $1 and kind = $2`, [campaignId, f.kind]);
    for (const o of old) {
      await q.q(`delete from exports where id = $1`, [o.id]);
      if (o.path !== f.path) { try { fs.unlinkSync(o.path); } catch {} }
    }
    const row = await q.one<{ id: string; created_at: string }>(
      `insert into exports (tenant_id, campaign_id, kind, filename, path, size, qa, created_by) values ($1,$2,$3,$4,$5,$6,$7::jsonb,$8) returning id, created_at`,
      [tenantId, campaignId, f.kind, f.filename, f.path, size, JSON.stringify(f.qa ?? null), f.createdBy ?? null]);
    return { id: row!.id, kind: f.kind, filename: f.filename, size, created_at: row!.created_at };
  });
}

/** A stored export, only if it belongs to this brand and sits inside its export folder. */
export async function exportFile(tenantId: string, id: string): Promise<{ filename: string; path: string; kind: string } | null> {
  if (!/^[0-9a-f-]{36}$/i.test(id)) return null;
  const r = await tx([tenantId], (q) => q.one<{ filename: string; path: string; kind: string }>(`select filename, path, kind from exports where id = $1`, [id]));
  if (!r) return null;
  const dir = path.resolve(exportDir(tenantId)) + path.sep;
  return path.resolve(r.path).startsWith(dir) && fs.existsSync(r.path) ? r : null;
}
