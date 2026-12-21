import "server-only";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { runPy } from "@/server/py";
import type { Scope } from "../period";
import { seoAchievements } from "./index";

const safe = (s: string) => s.replace(/[^A-Za-z0-9._-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 80) || "brand";

/** The achievements workbook for a scope, written to a temp folder by Python (xlsxwriter). Returns the file's path. */
export async function writeAchievements(s: Scope): Promise<{ path: string; dir: string; filename: string; sheets: string[] }> {
  const a = await seoAchievements(s);
  const dir = await fs.promises.mkdtemp(path.join(os.tmpdir(), "bmm-seo-"));
  const filename = `${safe(s.campaign.brand || s.campaign.name)}-seo-achievements-${s.period.from}-to-${s.period.to}.xlsx`;
  const out = path.join(dir, filename);
  const { period, compare, baseline, coverage, gaps, grain_note, brand, currency, is_demo, compare_mode, ...blocks } = a;
  void baseline; void coverage; void gaps; void grain_note; void is_demo; void compare_mode;
  const r = await runPy<{ sheets: string[] }>("seowins_export", {
    out, result: blocks, meta: { brand, currency, period: `${period.from} to ${period.to}`, compare: compare ? `${compare.from} to ${compare.to}` : null },
  }, { timeoutMs: 90_000 }).catch(async (e) => { await fs.promises.rm(dir, { recursive: true, force: true }); throw e; });
  return { path: out, dir, filename, sheets: r.sheets };
}

export async function exportAchievements(s: Scope): Promise<Response> {
  const f = await writeAchievements(s);
  try {
    const buf = await fs.promises.readFile(f.path);
    return new Response(new Uint8Array(buf), { headers: { "content-type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", "content-disposition": `attachment; filename="${f.filename}"`, "content-length": String(buf.length), "cache-control": "no-store" } });
  } finally {
    await fs.promises.rm(f.dir, { recursive: true, force: true });
  }
}
