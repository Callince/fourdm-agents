import "server-only";
import { clearEvidence, putEvidence } from "@fourdm/core/evidence";
import { tx } from "./db";

/**
 * The numbers register. Every figure that may be printed — in a stage document, the report, the deck, the workbook or
 * the dashboard — is registered here first, with exactly how it is displayed. Narratives refer to a figure as
 * {{cell_id}}; `fillCells` swaps the token for the display string, and the S10 verifier rejects any figure in a
 * narrative that is not the display string of a registered cell. A model never supplies a number.
 */
export type Cell = {
  id: string;                         // e.g. "S5.mei.account", "S6.cpa.meta|vm_bofu_leads", "S8.spend.ather.low"
  label: string;
  value?: number | null;
  text?: string | null;
  unit?: "currency" | "pct" | "ratio" | "index" | "count" | "days" | "score" | "x" | "";
  /** Exactly as printed. When absent it is built from value + unit + currency. */
  display?: string;
  basis?: "observed" | "modelled" | "assumed";
  low?: number | null;
  high?: number | null;
  source?: string;
  as_of?: string | null;
};

const EVIDENCE_APP = "brand-measurement";
const SYM: Record<string, string> = { INR: "₹", USD: "$", EUR: "€", GBP: "£", AED: "AED " };
/** The one number formatter. Everything printed goes through it so the verifier can match text to cells. */
export function displayOf(c: Pick<Cell, "value" | "text" | "unit">, currency = "INR"): string {
  if (c.value == null || !isFinite(c.value)) return c.text ?? "—";
  const v = c.value, abs = Math.abs(v);
  const n = (d: number) => new Intl.NumberFormat(currency === "INR" ? "en-IN" : "en", { maximumFractionDigits: d, minimumFractionDigits: 0 }).format(v);
  switch (c.unit) {
    case "currency": return `${SYM[currency] ?? currency + " "}${n(abs < 100 ? 2 : 0)}`;
    case "pct": return `${n(abs < 10 ? 1 : 0)}%`;
    case "ratio": return n(2);
    case "x": return `${n(abs < 10 ? 2 : 1)}x`;
    case "index": case "score": return n(abs < 10 ? 1 : 0);
    case "days": return `${n(0)} days`;
    case "count": return n(0);
    default: return n(abs < 10 ? 2 : abs < 100 ? 1 : 0);
  }
}

export async function putCells(tenantId: string, campaignId: string, stage: string, cells: Cell[], currency = "INR") {
  const seen = new Set<string>();
  const rows = cells.filter((c) => c && c.id && !seen.has(c.id) && seen.add(c.id)).map((c) => ({
    cell_id: c.id.slice(0, 300), label: (c.label ?? "").slice(0, 300), value: c.value != null && isFinite(c.value) ? c.value : null, text_value: c.text ?? null, unit: c.unit ?? "",
    display: c.display ?? displayOf(c, currency), basis: c.basis ?? "observed", low: c.low ?? null, high: c.high ?? null, source: (c.source ?? "").slice(0, 300), as_of: c.as_of ?? null,
  }));
  for (let i = 0; i < rows.length; i += 1500)
    await tx([tenantId], (q) => q.q(
      `insert into cells (tenant_id, campaign_id, cell_id, stage, label, value, text_value, unit, display, basis, low, high, source, as_of)
       select $1, $2, x.cell_id, $3, x.label, x.value, x.text_value, x.unit, x.display, x.basis, x.low, x.high, x.source, x.as_of::date
         from jsonb_to_recordset($4::jsonb) as x(cell_id text, label text, value float8, text_value text, unit text, display text, basis text, low float8, high float8, source text, as_of text)
       on conflict (campaign_id, cell_id) do update set stage = excluded.stage, label = excluded.label, value = excluded.value, text_value = excluded.text_value, unit = excluded.unit,
         display = excluded.display, basis = excluded.basis, low = excluded.low, high = excluded.high, source = excluded.source, as_of = excluded.as_of`,
      [tenantId, campaignId, stage, JSON.stringify(rows.slice(i, i + 1500))]));
  // DigitalWorkFactory step 0.8: the same numbers, copied to the factory's one evidence register. Never throws.
  await putEvidence({ app: EVIDENCE_APP, appTenantId: tenantId, scope: campaignId }, rows.map((r) => ({
    key: r.cell_id, stage, label: r.label, value: r.value, text: r.text_value, unit: r.unit, currency: r.unit === "currency" ? currency : null, display: r.display,
    basis: r.basis, low: r.low, high: r.high, source: r.source, kind: "cell", asOf: r.as_of,
  })));
  return rows.length;
}

export type StoredCell = { cell_id: string; stage: string; label: string; value: number | null; text_value: string | null; unit: string; display: string; basis: string; low: number | null; high: number | null; source: string; as_of: string | null };
export const getCells = (tenantId: string, campaignId: string, stage?: string) =>
  tx([tenantId], (q) => q.q<StoredCell>(`select cell_id, stage, label, value, text_value, unit, display, basis, low, high, source, to_char(as_of,'YYYY-MM-DD') as_of from cells where campaign_id = $1 ${stage ? "and stage = $2" : ""} order by cell_id`, stage ? [campaignId, stage] : [campaignId]));
/** Remove a stage's cells before it runs again, so a figure that no longer exists cannot linger. */
export async function clearCells(tenantId: string, campaignId: string, stage: string) {
  const out = await tx([tenantId], (q) => q.q(`delete from cells where campaign_id = $1 and stage = $2`, [campaignId, stage]));
  await clearEvidence({ app: EVIDENCE_APP, appTenantId: tenantId, scope: campaignId }, stage);
  return out;
}

/** Swap {{cell_id}} tokens for display strings. Unknown tokens become "[figure not available]" and are returned. */
export function fillCells(text: string, cells: Map<string, { display: string }>): { text: string; missing: string[] } {
  const missing: string[] = [];
  const out = text.replace(/\{\{\s*([^{}]+?)\s*\}\}/g, (_, id: string) => {
    const c = cells.get(id.trim());
    if (!c) { missing.push(id.trim()); return "[figure not available]"; }
    return c.display;
  });
  return { text: out, missing };
}
