/**
 * Stage documents carry figures as `{{cell_id}}` tokens. The server fills them; until it does on every route, this fills
 * them on the client when the response brings a `cells` map along. With no map the text is returned untouched —
 * a figure is never invented here.
 *
 * Accepted shapes of `cells`: `{id: "display"}`, `{id: {display}}`, or `[{cell_id | id, display}]`.
 */
export type CellsIn = Record<string, string | { display?: string | null } | null> | { cell_id?: string; id?: string; display?: string | null }[] | null | undefined;

export function cellMap(cells: CellsIn): Map<string, string> | null {
  if (!cells || typeof cells !== "object") return null;
  const m = new Map<string, string>();
  if (Array.isArray(cells)) {
    for (const c of cells) {
      const id = c?.cell_id ?? c?.id;
      if (typeof id === "string" && typeof c.display === "string") m.set(id, c.display);
    }
  } else {
    for (const [id, v] of Object.entries(cells)) {
      if (typeof v === "string") m.set(id, v);
      else if (v && typeof v === "object" && typeof v.display === "string") m.set(id, v.display);
    }
  }
  return m.size ? m : null;
}

const TOKEN = /\{\{\s*([^{}]+?)\s*\}\}/g;

/** Replace `{{id}}` with its display string. A token with no cell becomes "[figure not available]" (the server's wording) and is reported. */
export function fillTokens(text: string | null | undefined, cells: CellsIn): { text: string; missing: string[]; filled: number } {
  const src = text ?? "";
  const map = cellMap(cells);
  if (!map) return { text: src, missing: [], filled: 0 };
  const missing: string[] = [];
  let filled = 0;
  const out = src.replace(TOKEN, (_, id: string) => {
    const d = map.get(id.trim());
    if (d == null) { missing.push(id.trim()); return "[figure not available]"; }
    filled++;
    return d;
  });
  return { text: out, missing, filled };
}

/** How many unfilled tokens a text still carries (shown as a small note under a document). */
export const countTokens = (text: string | null | undefined) => (text ?? "").match(TOKEN)?.length ?? 0;
