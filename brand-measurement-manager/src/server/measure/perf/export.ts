import "server-only";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { runPy } from "@/server/py";
import { LENSES, type LensKey, type LensRow } from "@/lib/measure";
import { METRICS, dayLabel, type LensResult } from "@/components/measure/perf/shared";
import type { Scope } from "../period";
import { lensRows, type LensOpts } from "./lens";

const lensName = (k: LensKey) => LENSES.find((l) => l.key === k)?.label ?? k;
const safe = (s: string) => s.replace(/[^A-Za-z0-9._-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 80) || "table";

function table(res: LensResult) {
  const cols = METRICS.filter((m) => !(m.key === "sessions" || m.key === "engaged_sessions" || m.key === "key_events") || res.total.sessions != null).filter((m) => m.key !== "roas" && m.key !== "revenue" || res.total.revenue > 0);
  return [{ key: "label", label: lensName(res.lens), unit: "text" }, ...cols.map((m) => ({ key: m.key as string, label: m.key === "spend" || m.unit === "money" ? `${m.label} (${res.currency})` : m.label, unit: m.unit }))];
}
const csvCell = (v: unknown) => { if (v == null) return ""; const t = String(v); return /[",\n\r]/.test(t) ? `"${t.replace(/"/g, '""')}"` : /^[=+\-@]/.test(t) && typeof v === "string" ? `'${t}` : t; };

/** The current lens table as a download: .xlsx (written by Python with xlsxwriter) or .csv. */
export async function exportLens(s: Scope, opts: LensOpts, format: "xlsx" | "csv" = "xlsx"): Promise<Response> {
  const res = await lensRows(s, { ...opts, by2: undefined, limit: 2000 });
  const cols = table(res);
  const filters = Object.entries(opts.filters ?? {}).filter(([, v]) => v?.length).map(([k, v]) => `${lensName(k as LensKey)}: ${(v as string[]).join(", ")}`);
  const subtitle = `${s.campaign.brand || s.campaign.name} · ${dayLabel(res.period.from)} – ${dayLabel(res.period.to)}${filters.length ? ` · ${filters.join("; ")}` : ""}`;
  const name = safe(`${s.campaign.brand || "brand"}-by-${res.lens}-${res.period.from}-to-${res.period.to}`);
  const rows = res.rows as (LensRow & Record<string, unknown>)[];
  if (format === "csv") {
    const lines = [cols.map((c) => csvCell(c.label)).join(","), ...rows.map((r) => cols.map((c) => csvCell(r[c.key])).join(",")), cols.map((c) => csvCell(c.key === "label" ? "Total" : (res.total as Record<string, unknown>)[c.key])).join(",")];
    return new Response("﻿" + lines.join("\r\n") + "\r\n", { headers: { "content-type": "text/csv; charset=utf-8", "content-disposition": `attachment; filename="${name}.csv"`, "cache-control": "no-store" } });
  }
  const dir = await fs.promises.mkdtemp(path.join(os.tmpdir(), "bmm-perf-"));
  const file = path.join(dir, `${name}.xlsx`);
  try {
    await runPy("perf_export_xlsx", {
      path: file, title: `Paid delivery by ${lensName(res.lens).toLowerCase()}`, subtitle, currency: res.currency, columns: cols, rows, total: { ...res.total, label: "Total" },
      notes: [subtitle, "Ratios are blank (—) where the denominator is zero.", `Source: ${res.source === "ad_rows" ? "platform breakdown rows, converted to the brief currency at the app's reference rate" : "daily platform rows in the brief currency"}.`, ...res.gaps],
    }, { timeoutMs: 60_000 });
    const buf = await fs.promises.readFile(file);
    return new Response(new Uint8Array(buf), { headers: { "content-type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", "content-disposition": `attachment; filename="${name}.xlsx"`, "content-length": String(buf.length), "cache-control": "no-store" } });
  } finally {
    await fs.promises.rm(dir, { recursive: true, force: true }).catch(() => {});
  }
}
