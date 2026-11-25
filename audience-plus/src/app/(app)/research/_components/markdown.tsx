"use client";
import * as React from "react";
import { cn } from "@/lib/utils";

/**
 * A small, safe markdown renderer: headings, paragraphs, bullet/numbered lists, **bold**, *italic*,
 * `code`, and [F#] citation chips. It builds React elements from text — no HTML is ever injected.
 */

type Props = { text: string; onCite?: (id: string) => void; activeFact?: string | null; knownFacts?: Set<string>; className?: string };

function Inline({ text, onCite, activeFact, knownFacts }: Omit<Props, "className">) {
  const out: React.ReactNode[] = [];
  // Tokens: citations, bold, italic, code.
  const re = /(\[(?:F\d+\s*,?\s*)+\])|(\*\*[^*]+\*\*)|(`[^`]+`)|(\*[^*\s][^*]*\*)|(_[^_\s][^_]*_)/g;
  let last = 0;
  let m: RegExpExecArray | null;
  let k = 0;
  while ((m = re.exec(text))) {
    if (m.index > last) out.push(text.slice(last, m.index));
    const tok = m[0];
    if (m[1]) {
      const ids = tok.slice(1, -1).split(/[\s,]+/).filter(Boolean);
      out.push(
        <span key={k++} className="whitespace-nowrap">
          {ids.map((id) => {
            const known = !knownFacts || knownFacts.has(id);
            return (
              <button
                key={id}
                type="button"
                onClick={() => onCite?.(id)}
                title={known ? `Show fact ${id}` : `${id} is not in the facts table`}
                className={cn(
                  "mx-0.5 inline-flex h-[18px] items-center rounded-md px-1 align-[1px] font-mono text-[10.5px] font-semibold transition-colors",
                  !known ? "bg-rose-500/15 text-rose-700 line-through dark:text-rose-300" : activeFact === id ? "bg-m-research text-white" : "bg-m-research/12 text-m-research hover:bg-m-research/25",
                )}
              >
                {id}
              </button>
            );
          })}
        </span>,
      );
    } else if (m[2]) out.push(<strong key={k++} className="font-semibold">{tok.slice(2, -2)}</strong>);
    else if (m[3]) out.push(<code key={k++} className="rounded bg-muted px-1 py-0.5 font-mono text-[0.85em]">{tok.slice(1, -1)}</code>);
    else out.push(<em key={k++}>{tok.slice(1, -1)}</em>);
    last = m.index + tok.length;
  }
  if (last < text.length) out.push(text.slice(last));
  return <>{out}</>;
}

type Block = { kind: "h"; level: number; text: string } | { kind: "p"; text: string } | { kind: "ul" | "ol"; items: string[] };

function parse(md: string): Block[] {
  const lines = md.replace(/\r/g, "").split("\n");
  const blocks: Block[] = [];
  let para: string[] = [];
  const flush = () => {
    if (para.length) blocks.push({ kind: "p", text: para.join(" ").trim() });
    para = [];
  };
  for (const raw of lines) {
    const line = raw.trimEnd();
    const h = /^(#{1,4})\s+(.*)$/.exec(line.trim());
    const ul = /^\s*[-*•]\s+(.*)$/.exec(line);
    const ol = /^\s*\d+[.)]\s+(.*)$/.exec(line);
    if (!line.trim()) { flush(); continue; }
    if (h) { flush(); blocks.push({ kind: "h", level: h[1].length, text: h[2] }); continue; }
    if (ul || ol) {
      flush();
      const kind = ul ? "ul" : "ol";
      const prev = blocks[blocks.length - 1];
      const item = (ul ?? ol)![1];
      if (prev && prev.kind === kind) prev.items.push(item);
      else blocks.push({ kind, items: [item] });
      continue;
    }
    const prev = blocks[blocks.length - 1];
    // A continuation line of a list item.
    if (!para.length && prev && (prev.kind === "ul" || prev.kind === "ol") && /^\s{2,}/.test(raw)) {
      prev.items[prev.items.length - 1] += " " + line.trim();
      continue;
    }
    para.push(line.trim());
  }
  flush();
  // Merge lists separated only by blank lines.
  const merged: Block[] = [];
  for (const b of blocks) {
    const prev = merged[merged.length - 1];
    if (prev && (b.kind === "ul" || b.kind === "ol") && prev.kind === b.kind) prev.items.push(...b.items);
    else merged.push(b);
  }
  return merged;
}

export function Markdown({ text, className, ...inline }: Props) {
  const blocks = React.useMemo(() => parse(text), [text]);
  return (
    <div className={cn("space-y-3 text-[15px] leading-relaxed text-foreground/90", className)}>
      {blocks.map((b, i) => {
        if (b.kind === "h")
          return (
            <h4 key={i} className={cn("font-display font-semibold text-foreground", b.level <= 2 ? "pt-2 text-lg" : "pt-1.5 text-[15px]")}>
              <Inline text={b.text} {...inline} />
            </h4>
          );
        if (b.kind === "p") return <p key={i}><Inline text={b.text} {...inline} /></p>;
        const L = b.kind === "ul" ? "ul" : "ol";
        return (
          <L key={i} className={cn("space-y-1.5 pl-5", b.kind === "ul" ? "list-disc marker:text-m-research" : "list-decimal marker:text-muted-foreground")}>
            {b.items.map((it, j) => <li key={j} className="pl-1"><Inline text={it} {...inline} /></li>)}
          </L>
        );
      })}
    </div>
  );
}
