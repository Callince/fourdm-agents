import "server-only";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { tx } from "../db";

const BATCH = 50_000; // rows held in memory at a time
const MAX_ROWS = 6_000_000; // a runaway query, not a large account
const cell = (v: unknown) => {
  if (v == null) return "";
  const s = v instanceof Date ? v.toISOString() : typeof v === "object" ? JSON.stringify(v) : String(v);
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

/**
 * Tenant-scoped query → temp CSV for pandas. The rows are read through a cursor, 50,000 at a time, so a large account
 * (a real brand's ad-level daily facts or keyword report runs past a million rows) neither fails nor fills memory.
 * The Python side should `os.remove(path)` when it has read it.
 */
export async function exportCsv(tenantId: string, sql: string, params: unknown[] = []): Promise<{ path: string; rows: number }> {
  const file = path.join(os.tmpdir(), `pam-${crypto.randomUUID()}.csv`);
  const out = fs.createWriteStream(file);
  const write = (s: string) => new Promise<void>((res) => (out.write(s) ? res() : out.once("drain", () => res())));
  let n = 0;
  try {
    await tx([tenantId], async (q) => {
      await q.q(`declare pam_export no scroll cursor for ${sql}`, params);
      let cols: string[] | null = null;
      for (;;) {
        const rows = await q.q<Record<string, unknown>>(`fetch forward ${BATCH} from pam_export`);
        if (!rows.length) break;
        if (!cols) { cols = Object.keys(rows[0]); await write(cols.join(",") + "\n"); }
        const c = cols;
        for (let i = 0; i < rows.length; i += 5000) await write(rows.slice(i, i + 5000).map((r) => c.map((k) => cell(r[k])).join(",")).join("\n") + "\n");
        n += rows.length;
        if (n > MAX_ROWS) throw new Error(`This export passed ${MAX_ROWS.toLocaleString("en-IN")} rows, which no audit should need — the query is missing a filter.`);
        if (rows.length < BATCH) break;
      }
      await q.q(`close pam_export`);
      if (!cols) await write("\n");
    });
    await new Promise<void>((res, rej) => out.end((e?: Error | null) => (e ? rej(e) : res())));
  } catch (e) {
    out.destroy();
    fs.rm(file, { force: true }, () => {});
    throw e;
  }
  return { path: file, rows: n };
}
