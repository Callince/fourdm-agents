"""One-off: store.ts — replace each window in several short transactions (by groups of days)."""
import pathlib, re

p = pathlib.Path(__file__).resolve().parent.parent / "src/server/connect/store.ts"
s = p.read_text()
assert "daySlices" not in s

helper = '''
const DAY_MS = 864e5;
const SLICE_ROWS = 12_000;
/**
 * [from, to] cut into runs of whole days holding about SLICE_ROWS rows each (always at least one day, and
 * every day of the window is in exactly one run, including days with no rows — their old rows must still go).
 * Each run is replaced in its own short transaction, so a page that needs the database waits for one run,
 * not for the whole period. A reader may see new days next to old days for a moment, never a half-written day.
 */
export function daySlices<T extends { date: string }>(rows: T[], from: string, to: string, max = SLICE_ROWS): { from: string; to: string; rows: T[] }[] {
  const by = new Map<string, T[]>();
  for (const r of rows) if (r.date >= from && r.date <= to) (by.get(r.date) ?? by.set(r.date, []).get(r.date)!).push(r);
  const out: { from: string; to: string; rows: T[] }[] = [];
  let start = from, cur: T[] = [];
  for (let t = Date.parse(from); t <= Date.parse(to); t += DAY_MS) {
    const d = new Date(t).toISOString().slice(0, 10);
    const day = by.get(d) ?? [];
    if (cur.length && cur.length + day.length > max) {
      out.push({ from: start, to: new Date(t - DAY_MS).toISOString().slice(0, 10), rows: cur });
      start = d;
      cur = [];
    }
    cur = cur.length ? cur.concat(day) : day;
  }
  out.push({ from: start, to, rows: cur });
  return out;
}
'''
a = s.index("export async function replaceAds")
s = s[:a] + helper.lstrip("\n") + "\n" + s[a:]

for name in ["replaceAds", "replaceGa4", "replaceGsc"]:
    i = s.index(f"export async function {name}")
    j = s.index("\n}\n", i) + 3
    body = s[i:j]
    assert "  await tx([tenantId], async (q) => {" in body and "      rows.filter((r) => r.date >= from && r.date <= to),\n" in body, name
    new = body.replace("  await tx([tenantId], async (q) => {", "  for (const part of daySlices(rows, from, to)) {\n  await tx([tenantId], async (q) => {")
    new = new.replace("[tenantId, platform, from, to]", "[tenantId, platform, part.from, part.to]").replace("[tenantId, from, to]", "[tenantId, part.from, part.to]")
    new = new.replace("      rows.filter((r) => r.date >= from && r.date <= to),\n", "      part.rows,\n")
    new = new.replace("  });\n}\n", "  });\n  await breathe();\n  }\n}\n")
    assert new.count("part.from") == 1, name
    s = s[:i] + new + s[j:]
p.write_text(s)
print("ok")
