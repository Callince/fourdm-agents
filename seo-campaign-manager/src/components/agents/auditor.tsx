"use client";
import * as React from "react";
import { CheckCircle2, ChevronDown, FileSearch, Flag, GitCompareArrows, ShieldCheck, Wrench } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { cn, fmtInt } from "@/lib/utils";
import { Tile } from "./forecast";

type R = Record<string, unknown>;
const arr = (v: unknown): R[] => (Array.isArray(v) ? (v.filter((x) => x && typeof x === "object") as R[]) : []);
const o = (v: unknown): R => (v && typeof v === "object" && !Array.isArray(v) ? (v as R) : {});
const num = (v: unknown): number | null => (typeof v === "number" && isFinite(v) ? v : null);
const str = (v: unknown) => (typeof v === "string" ? v : "");
const V: Record<string, { badge: "success" | "warning" | "danger"; color: string }> = { passed: { badge: "success", color: "var(--c5)" }, corrected: { badge: "warning", color: "var(--c4)" }, flagged: { badge: "danger", color: "var(--c7)" } };
const X: Record<string, "success" | "danger" | "muted"> = { pass: "success", fail: "danger", "n/a": "muted" };

function Report({ r }: { r: R }) {
  const [open, setOpen] = React.useState(false);
  const flagged = arr(r.flagged), corrected = arr(r.corrected);
  const v = V[str(r.verdict)] ?? V.flagged;
  const has = flagged.length + corrected.length > 0;
  return (
    <div className="overflow-hidden rounded-xl border" style={{ borderLeft: `4px solid ${v.color}` }}>
      <button disabled={!has} onClick={() => setOpen(!open)} aria-expanded={open} className={cn("flex w-full flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2.5 text-left text-sm", has && "cursor-pointer hover:bg-muted/40")}>
        <span className="min-w-0 flex-1 basis-40 font-semibold">{str(r.label) || str(r.agent)}</span>
        <span className="text-xs tabular text-muted-foreground">{fmtInt(num(r.checks))} checks · {fmtInt(num(r.numbers_checked))} figures traced</span>
        <Badge variant={v.badge}>{str(r.verdict)}{num(r.flagged_total) ? ` · ${num(r.flagged_total)}` : ""}</Badge>
        {has && <ChevronDown className={cn("size-4 text-muted-foreground transition-transform", open && "rotate-180")} />}
      </button>
      {open && (
        <div className="space-y-2 border-t bg-muted/30 p-3 text-[13px]">
          {flagged.map((f, i) => <p key={`f${i}`} className="flex items-start gap-2"><Flag className="mt-0.5 size-3.5 shrink-0 text-rose-500" /><span className="min-w-0 break-words"><b>{str(f.claim)}</b> — {str(f.why)}</span></p>)}
          {corrected.map((f, i) => <p key={`c${i}`} className="flex items-start gap-2"><Wrench className="mt-0.5 size-3.5 shrink-0 text-amber-500" /><span className="min-w-0 break-words"><b>{str(f.claim)}</b> → {str(f.to)}</span></p>)}
          {(num(r.flagged_total) ?? 0) > flagged.length && <p className="text-xs text-muted-foreground">…and {(num(r.flagged_total) as number) - flagged.length} more.</p>}
          {str(r.second_opinion) && <p className="rounded-lg border bg-card p-2 text-xs"><span className="font-semibold">Second reading: </span>{str(r.second_opinion)}</p>}
        </div>
      )}
    </div>
  );
}

export default function View({ output }: { output: Record<string, unknown>; campaignId: string }) {
  const t = o(output.totals), reports = arr(output.reports), cross = arr(output.cross_checks), notAudited = arr(output.not_audited), method = o(output.method), second = o(output.second_lab);
  return (
    <div className="space-y-5">
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Tile icon={CheckCircle2} color="var(--c5)" label="Passed" value={num(t.passed) ?? "—"} sub={`of ${num(t.reports) ?? 0} report(s)`} />
        <Tile icon={Wrench} color="var(--c4)" label="Corrected" value={num(t.corrected) ?? "—"} sub="rounding or a dangling evidence id" />
        <Tile icon={Flag} color="var(--c7)" label="Flagged" value={num(t.flagged) ?? "—"} sub="a claim could not be traced" />
        <Tile icon={FileSearch} color="var(--c1)" label="Figures traced" value={fmtInt(num(t.numbers_checked))} sub={`${fmtInt(num(t.checks))} checks in all`} />
      </div>
      <div className="grid gap-4 xl:grid-cols-5">
        <div className="rounded-2xl border bg-card p-4 xl:col-span-3">
          <p className="mb-3 flex items-center gap-2 font-semibold"><ShieldCheck className="size-4 text-primary" /> Verdict per report</p>
          {reports.length ? <div className="space-y-2">{reports.map((r, i) => <Report key={i} r={r} />)}</div> : <p className="text-sm text-muted-foreground">No report has been audited.</p>}
          {notAudited.length > 0 && <p className="mt-3 text-xs text-muted-foreground">Not audited: {notAudited.map((n) => `${str(n.label)} (${str(n.status) === "skipped" ? "out of scope" : str(n.status)})`).join(" · ")}</p>}
        </div>
        <div className="space-y-4 xl:col-span-2">
          <div className="rounded-2xl border bg-card p-4">
            <p className="mb-3 flex items-center gap-2 font-semibold"><GitCompareArrows className="size-4 text-primary" /> Consistency between reports</p>
            <ul className="space-y-2.5">{cross.map((x, i) => <li key={i} className="text-sm"><p className="flex items-start justify-between gap-2"><span className="font-medium">{str(x.check)}</span><Badge variant={X[str(x.status)] ?? "muted"}>{str(x.status)}</Badge></p><p className="mt-0.5 text-xs text-muted-foreground">{str(x.note)}</p></li>)}</ul>
            {!cross.length && <p className="text-sm text-muted-foreground">No cross-check was run.</p>}
          </div>
          <div className="rounded-2xl border bg-card p-4 text-xs text-muted-foreground">
            <p className="mb-2 text-sm font-semibold text-foreground">How the audit works</p>
            <ul className="space-y-1.5">{[method.numbers, method.not_checked, method.corrected, method.flagged].map(str).filter(Boolean).map((m, i) => <li key={i} className="flex gap-2"><span className="mt-1.5 size-1 shrink-0 rounded-full bg-muted-foreground" />{m}</li>)}</ul>
            {str(second.note) && <p className="mt-3 border-t pt-3">{str(second.note)}</p>}
          </div>
        </div>
      </div>
    </div>
  );
}
