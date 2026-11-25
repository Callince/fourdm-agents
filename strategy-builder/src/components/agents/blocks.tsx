"use client";
import * as React from "react";
import { AlertTriangle, CheckCircle2, Info, XCircle } from "lucide-react";
import type { Block } from "@/lib/strategy";
import { Card, CardContent } from "@/components/ui/card";
import { Chart, PALETTE, type ChartSpec } from "@/components/ui/charts";
import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/table";
import { cn } from "@/lib/utils";

const TONE = { good: "var(--c5)", warn: "var(--c4)", bad: "var(--c7)", info: "var(--c6)" } as const;
const ToneIcon = { good: CheckCircle2, warn: AlertTriangle, bad: XCircle, info: Info } as const;
const scoreColor = (s: number | null) => (s == null ? "var(--muted-foreground)" : s >= 65 ? "var(--c5)" : s >= 45 ? "var(--c4)" : "var(--c7)");

function Title({ title, note }: { title: string; note?: string }) {
  return (
    <div className="mb-3">
      <h3 className="font-display text-base font-bold">{title}</h3>
      {note && <p className="mt-0.5 text-xs text-muted-foreground">{note}</p>}
    </div>
  );
}

function Cloud({ words }: { words: { text: string; weight: number }[] }) {
  const max = Math.max(1, ...words.map((w) => w.weight));
  return (
    <div className="flex flex-wrap items-baseline justify-center gap-x-3 gap-y-1.5 px-2 py-3" role="list" aria-label="Word cloud">
      {words.map((w, i) => {
        const k = w.weight / max;
        return <span key={`${w.text}-${i}`} role="listitem" title={`weight ${w.weight}`} className="font-display font-bold leading-tight" style={{ fontSize: `${12 + k * 26}px`, color: PALETTE[i % PALETTE.length], opacity: 0.55 + k * 0.45 }}>{w.text}</span>;
      })}
    </div>
  );
}

function Ring({ score }: { score: number | null }) {
  const r = 46, c = 2 * Math.PI * r, v = score == null ? 0 : Math.max(0, Math.min(100, score));
  return (
    <svg viewBox="0 0 110 110" className="size-28 shrink-0" role="img" aria-label={score == null ? "Score not available" : `Score ${score} out of 100`}>
      <circle cx="55" cy="55" r={r} fill="none" stroke="var(--muted)" strokeWidth="10" />
      <circle cx="55" cy="55" r={r} fill="none" stroke={scoreColor(score)} strokeWidth="10" strokeLinecap="round" strokeDasharray={`${(v / 100) * c} ${c}`} transform="rotate(-90 55 55)" />
      <text x="55" y="58" textAnchor="middle" className="font-display fill-foreground" style={{ fontSize: 26, fontWeight: 800 }}>{score ?? "—"}</text>
      <text x="55" y="76" textAnchor="middle" className="fill-muted-foreground" style={{ fontSize: 10 }}>/ 100</text>
    </svg>
  );
}

function One({ b }: { b: Block }) {
  if (b.type === "kpis") {
    return (
      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
        {b.items.map((k, i) => (
          <Card key={i}><CardContent className="p-4">
            <p className="text-xs text-muted-foreground">{k.label}</p>
            <p className="mt-0.5 font-display text-2xl font-bold tabular" style={{ color: k.tone ? TONE[k.tone] : undefined }}>{k.value}</p>
            {k.sub && <p className="mt-0.5 text-[11px] text-muted-foreground">{k.sub}</p>}
          </CardContent></Card>
        ))}
      </div>
    );
  }
  if (b.type === "note") {
    const t = b.tone ?? "info", I = ToneIcon[t];
    return <div className="flex items-start gap-3 rounded-2xl border p-4 text-sm" style={{ borderColor: `color-mix(in oklab, ${TONE[t]} 40%, transparent)`, background: `color-mix(in oklab, ${TONE[t]} 9%, transparent)` }}><I className="mt-0.5 size-5 shrink-0" style={{ color: TONE[t] }} /><p>{b.text}</p></div>;
  }
  if (b.type === "chart") {
    if (!b.spec?.data?.length) return null;
    return <Card><CardContent className="p-5"><Title title={b.title} note={b.note} /><Chart spec={{ ...(b.spec as unknown as ChartSpec), height: b.spec.type === "hbar" ? Math.max(180, Math.min(620, b.spec.data.length * 30 + 40)) : 280 }} /></CardContent></Card>;
  }
  if (b.type === "table") {
    if (!b.rows?.length) return null;
    return (
      <Card><CardContent className="p-5"><Title title={b.title} note={b.note} />
        <div className="max-h-[520px] overflow-auto rounded-xl border scrollbar-thin">
          <Table>
            <THead><TR>{b.columns.map((c) => <TH key={c} className="whitespace-nowrap">{c}</TH>)}</TR></THead>
            <TBody>{b.rows.map((r, i) => <TR key={i}>{b.columns.map((_, j) => <TD key={j} className={cn("align-top text-[13px]", typeof r[j] === "number" && "tabular text-right", j === 0 && "font-semibold")}>{r[j] == null || r[j] === "" ? "—" : String(r[j])}</TD>)}</TR>)}</TBody>
          </Table>
        </div>
      </CardContent></Card>
    );
  }
  if (b.type === "cloud") {
    if (!b.words?.length) return null;
    return <Card><CardContent className="p-5"><Title title={b.title} note={b.note} /><Cloud words={b.words} /></CardContent></Card>;
  }
  if (b.type === "list") {
    if (!b.items?.length) return null;
    const t = b.tone ?? "info";
    return <Card style={{ borderLeft: `4px solid ${TONE[t]}` }}><CardContent className="p-5"><Title title={b.title} /><ul className="space-y-2 text-sm">{b.items.map((x, i) => <li key={i} className="flex gap-2"><span className="mt-2 size-1.5 shrink-0 rounded-full" style={{ background: TONE[t] }} /><span>{x}</span></li>)}</ul></CardContent></Card>;
  }
  if (b.type === "score") {
    return (
      <Card><CardContent className="p-5"><Title title={b.title} note={b.note} />
        <div className="flex flex-col gap-5 sm:flex-row sm:items-center">
          <Ring score={b.score} />
          <div className="min-w-0 flex-1 space-y-2.5">
            {b.parts.map((p) => (
              <div key={p.label}>
                <div className="flex items-baseline justify-between gap-3 text-sm"><span className="font-semibold">{p.label}</span><span className="tabular font-bold" style={{ color: scoreColor(p.score) }}>{p.score ?? "not measured"}</span></div>
                <div className="mt-1 h-2 overflow-hidden rounded-full bg-muted"><div className="h-full rounded-full" style={{ width: `${p.score ?? 0}%`, background: scoreColor(p.score) }} /></div>
                {p.note && <p className="mt-0.5 truncate text-[11px] text-muted-foreground" title={p.note}>{p.note}</p>}
              </div>
            ))}
          </div>
        </div>
      </CardContent></Card>
    );
  }
  if (b.type === "swot") {
    const q = [["Strengths", b.s, "var(--c5)"], ["Weaknesses", b.w, "var(--c7)"], ["Opportunities", b.o, "var(--c6)"], ["Threats", b.t, "var(--c4)"]] as const;
    return <Card><CardContent className="p-5"><Title title={b.title} /><div className="grid gap-3 sm:grid-cols-2">{q.map(([h, items, c]) => <div key={h} className="rounded-xl border p-3" style={{ borderTop: `3px solid ${c}` }}><p className="text-xs font-bold uppercase tracking-wider" style={{ color: c }}>{h}</p><ul className="mt-2 space-y-1.5 text-sm">{items.map((x, i) => <li key={i}>{x}</li>)}</ul></div>)}</div></CardContent></Card>;
  }
  return null;
}

/** Renders an agent's `output.display`. Safe on any or partial input. */
export function Blocks({ blocks }: { blocks: unknown }) {
  const list = Array.isArray(blocks) ? (blocks.filter((b) => b && typeof b === "object" && typeof (b as { type?: unknown }).type === "string") as Block[]) : [];
  if (!list.length) return <p className="rounded-2xl border bg-card p-6 text-sm text-muted-foreground">This agent stored no findings to show. Open the Document tab for its write-up.</p>;
  return <div className="space-y-4">{list.map((b, i) => <BlockBoundary key={i}><One b={b} /></BlockBoundary>)}</div>;
}

/** One malformed block must never take the page down. */
class BlockBoundary extends React.Component<{ children: React.ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  render() {
    return this.state.failed ? <p className="rounded-xl border border-dashed p-3 text-xs text-muted-foreground">One panel could not be drawn from the stored data — the Document tab has the full write-up.</p> : this.props.children;
  }
}
