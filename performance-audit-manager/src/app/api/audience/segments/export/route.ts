import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { tenantRoute, query, notFound } from "@/server/http";
import { activeCampaign } from "@/server/campaigns";
import { audienceRun, segmentsFor } from "@/server/audience";
import { runPy } from "@/server/py";

type Any = Record<string, unknown>;
const csvCell = (v: unknown) => {
  const s = v == null ? "" : typeof v === "object" ? JSON.stringify(v) : String(v);
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

/** The segment list as .xlsx (default) or .csv — for the person who will build the audiences. Nothing is pushed anywhere. */
export const GET = tenantRoute(async ({ auth, req }) => {
  const qy = query(req);
  const c = await activeCampaign(auth.tenantId, qy.c);
  const [segments, run] = await Promise.all([segmentsFor(auth.tenantId, c.id), audienceRun(auth.tenantId, c.id)]);
  if (!segments.length || !run) throw notFound("Segment list (run the audit's Audience & funnel stage first)");
  const o = run.output;
  const extra = new Map((Array.isArray(o.segments) ? (o.segments as Any[]) : []).map((s) => [String(s.key), s]));
  const names = new Map(segments.map((s) => [s.key, s.name]));
  const rows = segments.map((s) => ({ ...s, exclusions: (extra.get(s.key)?.exclusions as string[] | undefined) ?? [] }));
  const base = `${c.brand || "brand"}-segments-${c.end_date ?? ""}`.replace(/[^A-Za-z0-9._-]+/g, "-");
  if (qy.format === "csv") {
    const head = ["Segment", "Definition", "Estimated size", "Size basis", "Recency (days)", "Destination", "Use in the next campaign", "Exclusions", "Overlap rules", "Definition (structured)"];
    const lines = rows.map((s) => [s.name, s.definition, s.size == null ? "" : Math.round(s.size), s.size_basis, s.recency_days, s.destination, s.use_next, s.exclusions.map((k) => names.get(k) ?? k).join("; "),
      s.overlap.filter((x) => x.rule).map((x) => x.rule).join(" | "), s.ga4_definition].map(csvCell).join(","));
    return new Response("﻿" + [head.join(","), ...lines].join("\r\n") + "\r\n", { headers: { "content-type": "text/csv; charset=utf-8", "content-disposition": `attachment; filename="${base}.csv"`, "cache-control": "no-store" } });
  }
  const out = path.join(os.tmpdir(), `pam-segments-${crypto.randomUUID()}.xlsx`);
  try {
    await runPy("audience_segments_xlsx", { segments: rows, overlap: o.overlap ?? [], out_path: out, brand: c.brand, depth: o.depth }, { timeoutMs: 60_000 });
    const buf = fs.readFileSync(out);
    return new Response(new Uint8Array(buf), { headers: { "content-type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", "content-disposition": `attachment; filename="${base}.xlsx"`, "cache-control": "no-store" } });
  } finally {
    fs.rmSync(out, { force: true });
  }
});
