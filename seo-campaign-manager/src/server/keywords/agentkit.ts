import "server-only";
import type { AgentCtx, Evidence } from "../agents/types";
import { STYLE, briefBlock, clip } from "../agents/shared";

export type Rec = Record<string, unknown>;
export const rec = (v: unknown): Rec => (v && typeof v === "object" && !Array.isArray(v) ? (v as Rec) : {});
export const recs = (v: unknown): Rec[] => (Array.isArray(v) ? v.filter((x) => x && typeof x === "object" && !Array.isArray(x)).map((x) => x as Rec) : []);
export const str = (v: unknown, max = 600): string => (typeof v === "string" ? v.trim().slice(0, max) : "");
export const strs = (v: unknown, max = 12, each = 500): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string" && !!x.trim()).map((x) => x.trim().slice(0, each)).slice(0, max) : []);
export const num = (v: unknown): number | null => (typeof v === "number" && isFinite(v) ? v : null);
export const int = (n: number | null | undefined) => (n == null || !isFinite(n) ? "—" : new Intl.NumberFormat("en-IN", { maximumFractionDigits: 0 }).format(Math.round(n)));
export const pc = (n: number | null | undefined, d = 1) => (n == null || !isFinite(n) ? "—" : `${(n * 100).toFixed(d)}%`);
export const pos = (n: number | null | undefined) => (n == null || !isFinite(n) ? "—" : n % 1 ? n.toFixed(1) : String(n));
export const words = (md: string) => md.split(/\s+/).filter((w) => /[A-Za-z0-9]/.test(w)).length;
export const pathOf = (u: string) => u.replace(/^https?:\/\/[^/]+/i, "") || "/";

/** Every number that appears in the computed tables — a model sentence may only repeat these. */
export function factSet(...tables: unknown[]): Set<string> {
  const out = new Set<string>();
  const add = (n: number) => {
    if (!isFinite(n)) return;
    const a = Math.abs(n);
    for (const v of [a, a * 100]) for (const d of [0, 1, 2]) out.add(String(Number(v.toFixed(d))));
    out.add(String(Math.round(a)));
  };
  const walk = (v: unknown) => {
    if (typeof v === "number") add(v);
    else if (typeof v === "string") for (const m of v.match(/\d[\d,]*\.?\d*/g) ?? []) add(Number(m.replace(/,/g, "")));
    else if (Array.isArray(v)) v.forEach(walk);
    else if (v && typeof v === "object") Object.values(v as Rec).forEach(walk);
  };
  tables.forEach(walk);
  return out;
}
/** True when every figure in the model's sentence exists in the computed tables (small integers are allowed as counts). */
export function grounded(text: string, facts: Set<string>): boolean {
  for (const m of text.match(/\d[\d,]*\.?\d*/g) ?? []) {
    const n = Number(m.replace(/,/g, "").replace(/\.$/, ""));
    if (!isFinite(n) || (Number.isInteger(n) && n <= 12) || (n >= 2000 && n <= 2100 && Number.isInteger(n))) continue;
    if (!facts.has(String(Number(n.toFixed(2)))) && !facts.has(String(Math.round(n)))) return false;
  }
  return true;
}
export const groundedList = (v: unknown, facts: Set<string>, max = 8, each = 500) => strs(v, max * 2, each).filter((t) => grounded(t, facts)).slice(0, max);

/** One JSON call to the agent's model. null → no key / failed / not an object: the caller writes from the numbers. */
export async function askJson(ctx: AgentCtx, role: string, ask: string, tables: Rec): Promise<Rec | null> {
  const r = await ctx.llm({
    system: `${STYLE}\n${role}\nReturn ONE JSON object and nothing else. You never supply a number that is not in the tables below; you word reasons, meaning and strategy.`,
    prompt: `BRIEF\n${clip(briefBlock(ctx.campaign), 3500)}\n\nCOMPUTED TABLES (the only source of figures)\n${clip(tables, 22000, 40)}\n\nTASK\n${ask}`,
    json: true,
  });
  if (!r) return null;
  let j: unknown = r.json;
  if (j == null && r.text) {
    try {
      j = JSON.parse(r.text.replace(/^```(?:json)?/i, "").replace(/```\s*$/, "").trim());
    } catch {
      j = null;
    }
  }
  if (!j || typeof j !== "object" || Array.isArray(j)) {
    ctx.log("The model's reply was not the JSON asked for — writing this document from the computed numbers.");
    return null;
  }
  return j as Rec;
}

export function evidenceBook(prefix: string) {
  const list: Evidence[] = [];
  const seen = new Map<string, string>();
  let n = 0;
  return {
    list,
    add(kind: Evidence["kind"], ref: string, note: string): string {
      const key = `${kind}|${ref}`;
      const have = seen.get(key);
      if (have) return have;
      const id = `${prefix}-E${String(++n).padStart(3, "0")}`;
      seen.set(key, id);
      list.push({ id, kind, ref: ref.slice(0, 400), note: note.slice(0, 400) });
      return id;
    },
  };
}

/** Keep a document inside the word limit by dropping whole optional sections (by heading prefix), in the order given. */
export function fitWords(md: string, dropInOrder: string[], max = 1500): string {
  let out = md;
  for (const h of dropInOrder) {
    if (words(out) <= max) break;
    const i = out.indexOf(`## ${h}`);
    if (i < 0) continue;
    const j = out.indexOf("\n## ", i + 3);
    out = out.slice(0, i) + (j < 0 ? "" : out.slice(j + 1));
  }
  return out;
}

/** Keep an agent's structured output inside the size budget: apply the shrink steps in order until it fits. */
export function fitBytes<T>(output: T, steps: ((o: T) => void)[], max = 185_000): T {
  for (const step of steps) {
    if (Buffer.byteLength(JSON.stringify(output)) <= max) break;
    step(output);
  }
  return output;
}
