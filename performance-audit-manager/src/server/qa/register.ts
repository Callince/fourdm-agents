import "server-only";
import { displayOf, type Cell, type StoredCell } from "../cells";
import type { GuardCells } from "./guard";

export type RegCell = { display: string; value: number | null; unit: string; basis: string; low: number | null; high: number | null; label: string; stage: string; source: string; as_of: string | null };

/**
 * A stage's working view of the numbers register: the cells already stored by the stages before it, plus the ones it
 * adds. `put` registers a figure and hands back its token, so a sentence can never carry a number that is not a cell.
 */
export class Register {
  readonly map = new Map<string, RegCell>();
  readonly own: Cell[] = [];
  constructor(stored: StoredCell[], private currency: string, private stage: string, private asOf: string | null = null) {
    for (const c of stored) this.map.set(c.cell_id, { display: c.display, value: c.value, unit: c.unit, basis: c.basis, low: c.low, high: c.high, label: c.label, stage: c.stage, source: c.source, as_of: c.as_of });
  }
  /** For guardText. (The Map is shared, so cells added later are seen.) */
  get guard(): GuardCells { return this.map as unknown as GuardCells; }
  has(id: string | null | undefined): id is string { return !!id && this.map.has(id); }
  get(id: string) { return this.map.get(id) ?? null; }
  display(id: string | null | undefined): string { return (id && this.map.get(id)?.display) || "—"; }
  /** Register one figure of this stage; returns its token. A null value registers nothing and returns "not available". */
  put(c: Cell): string {
    if ((c.value == null || !isFinite(c.value)) && !c.text && !c.display) return "not available";
    const id = c.id.replace(/[{}]/g, "").slice(0, 300);
    const display = c.display ?? displayOf(c, this.currency);
    const cell: Cell = { ...c, id, display, as_of: c.as_of ?? this.asOf };
    const i = this.own.findIndex((x) => x.id === id);
    if (i >= 0) this.own[i] = cell; else this.own.push(cell);
    this.map.set(id, { display, value: c.value ?? null, unit: c.unit ?? "", basis: c.basis ?? "observed", low: c.low ?? null, high: c.high ?? null, label: c.label, stage: this.stage, source: c.source ?? "", as_of: cell.as_of ?? null });
    return `{{${id}}}`;
  }
  /** The token of an upstream cell when it is in the register, else this stage registers `fallback` and uses that. */
  ref(id: string | null | undefined, fallback: Cell): string {
    return this.has(id) ? `{{${id}}}` : this.put(fallback);
  }
  /** Display string of a value formatted exactly as a cell would be (for tables built from computed values). */
  fmt(value: number | null | undefined, unit: Cell["unit"] = ""): string {
    return value == null || !isFinite(value) ? "—" : displayOf({ value, unit }, this.currency);
  }
}

export const slug = (s: string) => s.toLowerCase().replace(/[{}]/g, "").replace(/\s+/g, "-").slice(0, 120);
