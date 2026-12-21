import "server-only";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import readline from "node:readline";
import crypto from "node:crypto";
import { sys, tx } from "../db";
import { runPy } from "../py";
import { csvLine } from "./demo";
import { upsertSystemConnection } from "./store";

/**
 * The lead sheet / CRM export uploaded with the measurement brief → crm_leads (source 'upload').
 *
 * Columns are matched by name in python/bmm/ingest (the sheet is whatever the client's CRM exports); what could not
 * be matched is returned and shown. Personal columns (name, phone, e-mail, address) are never stored. A flag the
 * sheet does not carry stays unknown — never "not qualified". Loading again replaces this brief's uploaded rows.
 * The demo brief keeps its generated lead sheet (source 'demo') untouched.
 *
 * Never throws: a missing file, an unreadable sheet or a sheet with no usable column comes back as `rows: 0` with
 * the reason in `notes` — the brief then runs without lead quality and says so.
 */
export type LeadLoad = {
  rows: number; columns_mapped: Record<string, string>; unmapped: string[];
  /** Where the rows came from: 'upload' (a sheet), 'demo' (the demo brand's generated sheet) or 'none'. */
  source: "upload" | "demo" | "none";
  filename: string | null; from: string | null; to: string | null; notes: string[];
  qualified_from: string | null; won_from: string | null; qualified_known: number; dropped_personal: string[];
};
type Parsed = { rows: number; out: string; columns_mapped: Record<string, string>; unmapped: string[]; dropped_personal: string[]; qualified_from: string | null; won_from: string | null; from: string | null; to: string | null; notes: string[]; qualified_known: number };

const empty = (notes: string[] = [], source: LeadLoad["source"] = "none", filename: string | null = null): LeadLoad =>
  ({ rows: 0, columns_mapped: {}, unmapped: [], source, filename, from: null, to: null, notes, qualified_from: null, won_from: null, qualified_known: 0, dropped_personal: [] });

const stored = (tenantId: string, campaignId: string, source: string) =>
  tx([tenantId], (q) => q.one<{ rows: number; from: string | null; to: string | null; known: number }>(
    `select count(*)::int rows, to_char(min(lead_date),'YYYY-MM-DD') "from", to_char(max(lead_date),'YYYY-MM-DD') "to", count(qualified)::int known from crm_leads where tenant_id = $1 and source = $2 and (campaign_id = $3 or campaign_id is null)`,
    [tenantId, source, campaignId]));

export async function loadLeadSheet(tenantId: string, campaignId: string): Promise<LeadLoad> {
  try {
    const c = (await sys<{ is_demo: boolean }>(`select is_demo from campaigns where id = $1 and tenant_id = $2`, [campaignId, tenantId]))[0];
    if (!c) return empty(["The brief could not be found."]);
    const doc = await tx([tenantId], (q) => q.one<{ filename: string; path: string }>(`select filename, path from documents where campaign_id = $1 and kind in ('leads','sales') order by created_at desc limit 1`, [campaignId]));
    if (!doc) {
      // The demo brief carries a generated lead sheet; a real audit without a sheet simply has none.
      if (c.is_demo) {
        const d = await stored(tenantId, campaignId, "demo");
        if (d?.rows) return { ...empty(["Demo lead sheet — synthetic, generated for the demo brand."], "demo", "Lead sheet (demo)"), rows: d.rows, from: d.from, to: d.to, qualified_known: d.known,
          columns_mapped: { lead_date: "lead_date", utm_campaign: "utm_campaign", utm_source: "utm_source", utm_medium: "utm_medium", city: "city", stage: "stage", qualified: "qualified", won: "won", value: "value" }, qualified_from: "the 'qualified' column", won_from: "the 'won' column" };
      }
      return empty(["No lead sheet or CRM export was uploaded with the brief."]);
    }
    if (!fs.existsSync(doc.path)) return empty([`The uploaded file "${doc.filename}" is no longer in storage — upload it again on the brief.`], "none", doc.filename);
    const out = path.join(os.tmpdir(), `bmm-leads-${crypto.randomUUID()}.csv`);
    try {
      const p = await runPy<Parsed>("ingest_leads", { path: doc.path, out }, { timeoutMs: 120_000 });
      const n = await insert(tenantId, campaignId, out);
      await tx([tenantId], (q) => q.q(`update documents set status = 'analysed', error = null where campaign_id = $1 and path = $2`, [campaignId, doc.path])).catch(() => {});
      const res: LeadLoad = { rows: n, columns_mapped: p.columns_mapped ?? {}, unmapped: p.unmapped ?? [], source: "upload", filename: doc.filename, from: p.from ?? null, to: p.to ?? null, notes: p.notes ?? [],
        qualified_from: p.qualified_from ?? null, won_from: p.won_from ?? null, qualified_known: p.qualified_known ?? 0, dropped_personal: p.dropped_personal ?? [] };
      const limits = res.notes.filter((x) => !/^Personal columns/.test(x));
      await upsertSystemConnection(tenantId, "lead_sheet", "direct", [{ id: doc.filename, name: doc.filename }], n ? "ready" : "error", {
        at: new Date().toISOString(), ok: n > 0, access: true, rows: n, from: res.from ?? "", to: res.to ?? "", limits,
        message: n ? `${doc.filename}: ${n.toLocaleString("en-IN")} leads loaded${res.from ? `, ${res.from} to ${res.to}` : ""}. Matched columns: ${Object.entries(res.columns_mapped).map(([k, v]) => `${v} → ${k}`).join(", ") || "none"}.` : `${doc.filename}: no lead rows could be read.`,
        facts: [
          { label: "Tied to campaigns", value: res.columns_mapped.utm_campaign ? `Yes — "${res.columns_mapped.utm_campaign}"` : "No campaign column", ok: res.columns_mapped.utm_campaign ? true : null },
          { label: "Qualified / not qualified", value: res.qualified_from ? `From ${res.qualified_from}` : "Not in the sheet", ok: res.qualified_from ? true : null, note: res.qualified_from ? `${res.qualified_known.toLocaleString("en-IN")} of ${n.toLocaleString("en-IN")} rows could be told either way.` : undefined },
          { label: "Personal columns", value: res.dropped_personal.length ? `${res.dropped_personal.length} not stored` : "None found", ok: true, note: res.dropped_personal.slice(0, 8).join(", ") || undefined },
        ],
      }).catch(() => {});
      return res;
    } finally {
      fs.rmSync(out, { force: true });
    }
  } catch (e) {
    console.error("[connect] lead sheet:", (e as Error).message);
    return empty([`The lead sheet could not be read: ${(e as Error).message.slice(0, 200)}. The brief runs without lead quality.`]);
  }
}

const CHUNK = 2000;
async function insert(tenantId: string, campaignId: string, file: string): Promise<number> {
  const sql = `insert into crm_leads (tenant_id, campaign_id, source, lead_date, platform, utm_source, utm_medium, utm_campaign, city, stage, qualified, won, value, raw)
    select $1::uuid, $2::uuid, 'upload', lead_date, coalesce(platform,''), coalesce(utm_source,''), coalesce(utm_medium,''), coalesce(utm_campaign,''), coalesce(city,''), coalesce(stage,''), qualified, won, value, raw
      from jsonb_to_recordset($3::jsonb) as x(lead_date date, platform text, utm_source text, utm_medium text, utm_campaign text, city text, stage text, qualified boolean, won boolean, value float8, raw jsonb)`;
  await tx([tenantId], (q) => q.q(`delete from crm_leads where tenant_id = $1 and campaign_id = $2 and source = 'upload'`, [tenantId, campaignId]));
  if (!fs.existsSync(file)) return 0;
  const rl = readline.createInterface({ input: fs.createReadStream(file, "utf8"), crlfDelay: Infinity });
  let header: string[] | null = null;
  let rows: Record<string, unknown>[] = [];
  let n = 0;
  const flush = async () => {
    const part = rows;
    rows = [];
    if (part.length) await tx([tenantId], (q) => q.q(sql, [tenantId, campaignId, JSON.stringify(part)]));
  };
  const flag = (v: string) => (v === "True" || v === "true" ? true : v === "False" || v === "false" ? false : null);
  for await (const line of rl) {
    if (!line) continue;
    const f = csvLine(line);
    if (!header) {
      header = f;
      continue;
    }
    const r: Record<string, unknown> = {};
    header.forEach((c, i) => {
      const v = f[i] ?? "";
      r[c] = c === "qualified" || c === "won" ? flag(v) : c === "lead_date" ? (/^\d{4}-\d{2}-\d{2}$/.test(v) ? v : null) : c === "value" ? (v === "" || !Number.isFinite(Number(v)) ? null : Number(v)) : c === "raw" ? safe(v) : v;
    });
    rows.push(r);
    n++;
    if (rows.length >= CHUNK) await flush();
  }
  await flush();
  await sys(`analyze crm_leads`).catch(() => {});
  return n;
}
const safe = (v: string) => { try { return JSON.parse(v); } catch { return {}; } };
