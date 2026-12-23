import "server-only";

/**
 * Span-level rewriting. The checks name the sentences that failed, so only the paragraphs holding them go to the
 * rewriting model, and code puts the rewritten paragraphs back. The rest of the text is never re-generated (or paid for).
 */
const tok = (s: string) => (s.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []);

export const blocksOf = (md: string) => md.split(/\n{2,}/);

/** Indexes of the blocks that hold any of the flagged sentences or quoted passages. */
export function flaggedBlocks(md: string, sentences: string[]): number[] {
  const blocks = blocksOf(md).map((b) => ` ${tok(b.replace(/\]\([^)]*\)/g, "]")).join(" ")} `);
  const hit = new Set<number>();
  for (const s of sentences) {
    const t = tok(s);
    if (t.length < 3) continue;
    const head = ` ${t.slice(0, 7).join(" ")} `, tail = ` ${t.slice(-6).join(" ")} `;
    const i = blocks.findIndex((b) => b.includes(head));
    const j = i >= 0 ? i : blocks.findIndex((b) => b.includes(tail));
    if (j >= 0) hit.add(j);
  }
  return [...hit].sort((a, b) => a - b);
}

/** Read `<p n="3">…</p>` blocks out of a reply. */
export function parseSpans(reply: string): Map<number, string> {
  const out = new Map<number, string>();
  const text = String(reply ?? "").replace(/&lt;(\/?)p([^&]*)&gt;/gi, "<$1p$2>");
  for (const m of text.matchAll(/<p\s+n\s*=\s*["']?(\d+)["']?\s*>([\s\S]*?)<\/p>/gi)) {
    const body = m[2].trim();
    if (body) out.set(Number(m[1]), body);
  }
  return out;
}

/** Put rewritten blocks back. A heading stays a heading and a paragraph stays one paragraph. */
export function spliceBlocks(md: string, repl: Map<number, string>): { text: string; replaced: number } {
  const blocks = blocksOf(md);
  let replaced = 0;
  for (const [i, raw] of repl) {
    if (i < 0 || i >= blocks.length) continue;
    const old = blocks[i];
    let neu = raw.replace(/\n{2,}/g, "\n").trim();
    const h = old.match(/^(#{1,6})\s/);
    if (h) neu = `${h[1]} ${neu.replace(/^#+\s*/, "").split("\n")[0]}`;
    else if (/^#{1,6}\s/.test(neu)) continue;      // a paragraph must not come back as a heading
    if (neu && neu !== old) { blocks[i] = neu; replaced++; }
  }
  return { text: blocks.join("\n\n"), replaced };
}

/** Whether span rewriting suits this round: something specific is flagged, and it is a minority of the text. */
export function spanPlan(md: string, sentences: string[]): { idx: number[]; blocks: string[] } | null {
  const blocks = blocksOf(md);
  const idx = flaggedBlocks(md, sentences);
  if (!idx.length) return null;
  const words = (s: string) => tok(s).length;
  const total = blocks.reduce((t, b) => t + words(b), 0), part = idx.reduce((t, i) => t + words(blocks[i]), 0);
  if (part > 0.65 * total) return null;            // most of the piece is flagged: one whole rewrite is the cheaper, better job
  return { idx, blocks };
}
