/**
 * Client-side CSV handling for outcome imports: RFC 4180 parsing (quotes, embedded commas/newlines,
 * CRLF, BOM), delimiter sniffing (, ; tab), column auto-matching, and per-row normalisation onto the
 * webhook field names. Pure functions — no DOM.
 */

export const FIELDS = ["external_id", "lead_id", "phone", "email", "status", "price", "price_band", "closed_at", "delivered_on", "lost_reason", "dealer_ref"] as const;
export type Field = (typeof FIELDS)[number];
export type Mapping = Partial<Record<Field, number>>;

export const FIELD_LABEL: Record<Field, string> = {
  external_id: "Deal / invoice id", lead_id: "Lead id", phone: "Phone", email: "Email", status: "Won / lost", price: "Price (₹)", price_band: "Price band",
  closed_at: "Closed on", delivered_on: "Delivered on", lost_reason: "Lost reason", dealer_ref: "Dealer",
};

const ALIASES: Record<Field, string[]> = {
  external_id: ["external_id", "externalid", "invoice_no", "invoice_number", "invoice", "booking_id", "booking_no", "deal_id", "order_id", "order_no", "enquiry_no", "id"],
  lead_id: ["lead_id", "leadid", "audience_lead_id", "lead"],
  phone: ["phone", "mobile", "mobile_no", "mobile_number", "phone_number", "contact", "contact_no", "customer_phone", "customer_mobile", "msisdn"],
  email: ["email", "e_mail", "email_id", "customer_email", "mail"],
  status: ["status", "outcome", "result", "stage", "deal_status", "won_lost"],
  price: ["price", "amount", "sale_price", "invoice_amount", "ex_showroom", "on_road_price", "value", "deal_value"],
  price_band: ["price_band", "band", "price_range"],
  closed_at: ["closed_at", "close_date", "closed_on", "closed", "sale_date", "invoice_date", "booking_date", "date"],
  delivered_on: ["delivered_on", "delivery_date", "delivered", "delivery"],
  lost_reason: ["lost_reason", "reason", "loss_reason", "lost_because", "remarks"],
  dealer_ref: ["dealer_ref", "dealer", "dealer_name", "dealer_code", "outlet", "showroom", "branch"],
};

export function parseCsv(text: string): string[][] {
  const src = text.replace(/^﻿/, "");
  const first = src.split(/\r?\n/, 1)[0] ?? "";
  const counts = [",", ";", "\t"].map((d) => ({ d, n: first.split(d).length }));
  const delim = counts.sort((a, b) => b.n - a.n)[0].d;
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let q = false;
  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    if (q) {
      if (c === '"') {
        if (src[i + 1] === '"') { cell += '"'; i++; } else q = false;
      } else cell += c;
    } else if (c === '"') q = true;
    else if (c === delim) { row.push(cell); cell = ""; }
    else if (c === "\n" || c === "\r") {
      if (c === "\r" && src[i + 1] === "\n") i++;
      row.push(cell); cell = "";
      if (row.some((x) => x.trim())) rows.push(row);
      row = [];
    } else cell += c;
  }
  row.push(cell);
  if (row.some((x) => x.trim())) rows.push(row);
  return rows;
}

const key = (h: string) => h.trim().toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_|_$/g, "");

export function autoMap(headers: string[]): Mapping {
  const m: Mapping = {};
  const used = new Set<number>();
  const hk = headers.map(key);
  for (const f of FIELDS) {
    for (const a of ALIASES[f]) {
      const i = hk.findIndex((h, j) => !used.has(j) && h === a);
      if (i >= 0) { m[f] = i; used.add(i); break; }
    }
  }
  // looser pass: header contains the alias (e.g. "Customer Mobile No.")
  for (const f of FIELDS) {
    if (m[f] != null) continue;
    for (const a of ALIASES[f].filter((x) => x.length > 3)) {
      const i = hk.findIndex((h, j) => !used.has(j) && h.includes(a));
      if (i >= 0) { m[f] = i; used.add(i); break; }
    }
  }
  return m;
}

const WON = /^(won|win|sold|sale|delivered|booked|booking|invoiced|converted|closed[\s_-]*won|yes|y|1|purchased)$/i;
const LOST = /^(lost|lose|loss|dropped|cancel+ed|closed[\s_-]*lost|no|n|0|not[\s_-]*interested|rejected)$/i;
export function normStatus(v: string): "won" | "lost" | string {
  const s = v.trim();
  return WON.test(s) ? "won" : LOST.test(s) ? "lost" : s;
}

/** dd/mm/yyyy (India) and dd-mm-yyyy → yyyy-mm-dd; ISO passes through. */
export function normDate(v: string): string {
  const s = v.trim();
  const m = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{2,4})(?:[ T](.*))?$/.exec(s);
  if (!m) return s;
  const y = m[3].length === 2 ? `20${m[3]}` : m[3];
  const d = `${y}-${m[2].padStart(2, "0")}-${m[1].padStart(2, "0")}`;
  return m[4] ? `${d}T${m[4]}` : d;
}

export function toRow(cells: string[], m: Mapping): Record<string, string> {
  const r: Record<string, string> = {};
  for (const f of FIELDS) {
    const i = m[f];
    if (i == null) continue;
    let v = (cells[i] ?? "").trim();
    if (!v) continue;
    if (f === "status") v = normStatus(v);
    if (f === "closed_at" || f === "delivered_on") v = normDate(v);
    if (f === "delivered_on") v = v.slice(0, 10);
    r[f] = v;
  }
  return r;
}
