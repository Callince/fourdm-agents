import "server-only";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { tx } from "../db";

const MAX_ROWS = 600_000;
const cell = (v: unknown) => {
  if (v == null) return "";
  const s = v instanceof Date ? v.toISOString() : typeof v === "object" ? JSON.stringify(v) : String(v);
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

/**
 * Tenant-scoped query → temp CSV for pandas. Aggregate in SQL first: this refuses more than 600k rows
 * (add `group by` or a date filter). The Python side should `os.remove(path)` when it has read it.
 */
export async function exportCsv(tenantId: string, sql: string, params: unknown[] = []): Promise<{ path: string; rows: number }> {
  const rows = await tx([tenantId], (q) => q.q<Record<string, unknown>>(`select * from (${sql}) _x limit ${MAX_ROWS + 1}`, params));
  if (rows.length > MAX_ROWS) throw new Error(`exportCsv: more than ${MAX_ROWS} rows — aggregate in SQL first`);
  const file = path.join(os.tmpdir(), `scm-${crypto.randomUUID()}.csv`);
  const cols = rows.length ? Object.keys(rows[0]) : [];
  const out = fs.createWriteStream(file);
  out.write(cols.join(",") + "\n");
  for (let i = 0; i < rows.length; i += 5000) out.write(rows.slice(i, i + 5000).map((r) => cols.map((c) => cell(r[c])).join(",")).join("\n") + "\n");
  await new Promise<void>((res, rej) => out.end((e?: Error | null) => (e ? rej(e) : res())));
  return { path: file, rows: rows.length };
}
