/** "5 lakhs", "5L", "50k", "1.5 cr", "5,00,000", "₹2 lac" → a number. Null when it is not an amount. */
export function parseAmount(text: string): number | null {
  const t = text.toLowerCase().replace(/[₹$€£,\s]|rs\.?|inr/g, "");
  const m = t.match(/^(\d+(?:\.\d+)?)(k|thousand|l|lac|lacs|lakh|lakhs|cr|crore|crores|m|mn|million)?$/);
  if (!m) return null;
  const u = m[2] ?? "";
  const mult = !u ? 1 : u === "k" || u === "thousand" ? 1e3 : u.startsWith("l") ? 1e5 : u.startsWith("c") ? 1e7 : 1e6;
  const n = Math.round(Number(m[1]) * mult);
  return isFinite(n) && n > 0 ? n : null;
}
