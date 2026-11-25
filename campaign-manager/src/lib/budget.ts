/** Pure budget/period helpers shared by the brief form (live preview) and the server. */
export type Budget = { currency: string; total: number; monthly: { month: string; amount: number }[]; note?: string };

/** Months (YYYY-MM) covered by the campaign period, inclusive. */
export function campaignMonths(c: { start_date: string | null; end_date: string | null }): string[] {
  if (!c.start_date || !c.end_date) return [];
  const out: string[] = [];
  const s = new Date(c.start_date + "T00:00:00Z"), e = new Date(c.end_date + "T00:00:00Z");
  for (let d = new Date(Date.UTC(s.getUTCFullYear(), s.getUTCMonth(), 1)); d <= e && out.length < 60; d = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1)))
    out.push(`${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`);
  return out;
}

const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
function amount(raw: string): number | null {
  const m = raw.replace(/,/g, "").match(/(\d+(?:\.\d+)?)\s*(cr|crore|crores|l|lac|lacs|lakh|lakhs|k|m|mn|million)?\b/i);
  if (!m) return null;
  const n = parseFloat(m[1]);
  const u = (m[2] ?? "").toLowerCase();
  const mult = u.startsWith("cr") ? 1e7 : u.startsWith("l") ? 1e5 : u === "k" ? 1e3 : u.startsWith("m") ? 1e6 : 1;
  return n * mult;
}

/**
 * Parse the free-text budget box in code (no model): lines like "Dec 2026: 12 lakh", "Jan - 8,00,000",
 * "Total 30L" or a single figure. Months without a line get an even share of what is left; the
 * original text is always kept alongside so nothing the user typed is lost.
 */
export function parseBudget(text: string, months: string[]): Budget {
  const currency = /\$|usd/i.test(text) ? "USD" : /€|eur/i.test(text) ? "EUR" : /£|gbp/i.test(text) ? "GBP" : /aed/i.test(text) ? "AED" : "INR";
  const by = new Map<string, number>();
  let total: number | null = null;
  for (const line of text.split(/\n|;/)) {
    const l = line.trim();
    if (!l) continue;
    const mi = MONTHS.findIndex((m) => new RegExp(`\\b${m}[a-z]*\\b`, "i").test(l));
    const rest = l.replace(/\b(19|20)\d{2}\b/g, " ").replace(/\b[a-z]{3,9}\b\s*[:\-–]?/i, (w) => (mi >= 0 && MONTHS.some((m) => w.toLowerCase().startsWith(m)) ? " " : w));
    const a = amount(mi >= 0 ? rest : l.replace(/\b(19|20)\d{2}\b/g, " "));
    if (a == null) continue;
    if (mi >= 0) {
      const key = months.find((m) => Number(m.slice(5)) === mi + 1) ?? null;
      if (key) by.set(key, (by.get(key) ?? 0) + a);
    } else if (/total|overall|budget|entire|whole/i.test(l) || total == null) total = a;
  }
  const named = [...by.values()].reduce((s, v) => s + v, 0);
  if (total == null || total < named) total = named;
  const open = months.filter((m) => !by.has(m));
  const each = open.length ? Math.max(0, total - named) / open.length : 0;
  const monthly = months.map((m) => ({ month: m, amount: Math.round(by.get(m) ?? each) }));
  return { currency, total: Math.round(total), monthly, note: by.size ? (open.length && each ? "Months without a figure share the remainder evenly." : undefined) : months.length > 1 ? "No monthly split given — spread evenly; the budget agent re-weights it." : undefined };
}

