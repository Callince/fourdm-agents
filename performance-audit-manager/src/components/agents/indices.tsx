"use client";
import type { AgentViewProps } from "./index";
import { Badge } from "@/components/ui/badge";
import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/table";
import { ScoreBar, ScoreRing, StatusChip, scoreColor } from "@/app/(app)/campaigns/parts";

/** S5 · the headline score with its pillars, and every index against both benchmarks. */
const rec = (v: unknown): Record<string, unknown> => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {});
const arr = (v: unknown): Record<string, unknown>[] => (Array.isArray(v) ? (v as Record<string, unknown>[]) : []);
const num = (v: unknown): number | null => (typeof v === "number" && isFinite(v) ? v : null);

export default function View({ output }: AgentViewProps) {
  const o = rec(output);
  const score = rec(o.score), account = arr(o.account), pillars = arr(score.pillars), bench = rec(o.benchmarks), cat = rec(bench.category), own = rec(bench.own);
  if (!account.length && !pillars.length) return null;
  const dropped = Array.isArray(score.dropped) ? (score.dropped as string[]) : [];
  return (
    <div className="space-y-4">
      <div className="flex flex-col gap-5 rounded-2xl border p-4 sm:flex-row sm:items-center">
        <div className="flex flex-col items-center gap-2"><ScoreRing value={num(score.value)} size={132} /><Badge variant="brand">Performance Audit Score</Badge></div>
        <div className="min-w-0 flex-1 space-y-2">
          {pillars.map((p) => (
            <div key={String(p.pillar)} className="grid grid-cols-[minmax(0,9.5rem)_1fr_auto] items-center gap-2 text-xs">
              <span className="truncate font-medium">{String(p.label ?? p.pillar)}</span>
              <div className="h-2 overflow-hidden rounded-full bg-muted"><div className="h-full rounded-full" style={{ width: `${Math.max(2, num(p.score) ?? 0)}%`, background: scoreColor(num(p.score)) }} /></div>
              <span className="w-[4.5rem] text-right tabular"><span className="font-semibold">{Math.round(num(p.score) ?? 0)}</span> <span className="text-muted-foreground">· {Math.round((num(p.weight) ?? 0) * 100)}%</span></span>
            </div>
          ))}
          <p className="pt-1 text-xs text-muted-foreground">
            {dropped.length ? `No data for ${dropped.join(", ").replace(/_/g, " ")}: left out and the rest re-weighted. ` : ""}
            Own benchmark: {own.from ? `${String(own.from)} to ${String(own.to)}` : "not available"}. Category: {String(cat.note ?? "not available")}.
            {cat.is_demo ? <Badge variant="warning" className="ml-1.5">demo data</Badge> : null}
          </p>
        </div>
      </div>
      {account.length > 0 && (
        <div className="overflow-x-auto rounded-2xl border">
          <Table>
            <THead><TR><TH>Index</TH><TH className="text-right">Value</TH><TH className="text-right">Own 6 months</TH><TH className="text-right">Category</TH><TH>Score</TH><TH>Status</TH></TR></THead>
            <TBody>
              {account.map((r) => (
                <TR key={String(r.index_key)}>
                  <TD className="min-w-[11rem]"><p className="font-medium">{String(r.label ?? r.index_key)}</p><p className="text-[11px] text-muted-foreground">{String(r.reason_na ?? r.tells ?? "")}</p></TD>
                  <TD className="text-right tabular">
                    {r.reason_na ? <span className="text-muted-foreground">—</span> : <span className="font-semibold">{String(r.display ?? "—")}</span>}
                    {r.significant === false && <p className="text-[11px] text-muted-foreground">not significant</p>}
                    {r.basis && r.basis !== "observed" && !r.reason_na ? <Badge variant="info" className="mt-0.5">{String(r.basis)}</Badge> : null}
                  </TD>
                  <TD className="whitespace-nowrap text-right text-muted-foreground tabular">{String(r.own_display ?? "—")}</TD>
                  <TD className="whitespace-nowrap text-right text-muted-foreground tabular">{String(r.category_display ?? "—")}</TD>
                  <TD><ScoreBar score={num(r.score)} /></TD>
                  <TD><StatusChip status={String(r.status ?? "na")} reason={r.reason_na ? String(r.reason_na) : null} /></TD>
                </TR>
              ))}
            </TBody>
          </Table>
        </div>
      )}
    </div>
  );
}
