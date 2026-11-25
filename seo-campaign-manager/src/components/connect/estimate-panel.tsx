"use client";
import * as React from "react";
import { Calculator, ChevronDown, CircleAlert, CircleCheck, CircleDashed, RefreshCw } from "lucide-react";
import { useApi } from "@/lib/api";
import type { BuildEstimate } from "@/server/providers";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { ErrorState, LoadingBlock } from "@/components/ui/states";
import { cn, fmtInt } from "@/lib/utils";
import { lookOf, usd } from "./bits";

type Status = Record<"dataforseo" | "ahrefs" | "apify", { ok: boolean; reason?: string; note?: string; balance?: number | null }>;
const NAME = { dataforseo: "DataForSEO", ahrefs: "Ahrefs", apify: "Apify" } as const;
const WHY: Record<string, string> = { off: "calls switched off on this server", demo: "not called for the demo brand", no_key: "no key saved", rejected: "key rejected", no_credit: "no credit left", plan: "plan lacks API access", error: "check failed" };

/**
 * What the full build is expected to consume on the paid tools, next to what is left on each key —
 * shown before the build starts. Everything here is an estimate from assumed prices, and says so.
 */
export function EstimatePanel({ campaignId, reloadKey }: { campaignId: string; reloadKey: string }) {
  const state = useApi<{ estimate: BuildEstimate; status: Status }>(`/api/connect/estimate?c=${campaignId}&_=${reloadKey}`);
  const [open, setOpen] = React.useState(false);
  const d = state.data;
  return (
    <Card>
      <CardHeader className="flex-row flex-wrap items-start justify-between gap-3">
        <div className="flex items-start gap-3">
          <span className="grid size-10 shrink-0 place-items-center rounded-xl" style={{ background: "color-mix(in oklab, var(--c3) 16%, transparent)" }}><Calculator className="size-[18px]" style={{ color: "var(--c3)" }} /></span>
          <div>
            <CardTitle className="flex flex-wrap items-center gap-2">What a full build will consume <Badge variant="warning">Estimate · assumed prices</Badge></CardTitle>
            <CardDescription className="mt-1 max-w-2xl">Worked out from the brief before anything is spent: the depth setting, the tracked keywords and the competitors. Compare it with what is left on each key.</CardDescription>
          </div>
        </div>
        <Button size="sm" variant="ghost" onClick={state.reload} aria-label="Recalculate"><RefreshCw /></Button>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        {state.error && !d ? <ErrorState error={state.error} onRetry={state.reload} compact /> : !d ? <LoadingBlock rows={3} /> : (
          <>
            <div className="grid gap-3 sm:grid-cols-3">
              {(["dataforseo", "ahrefs", "apify"] as const).map((p) => {
                const need = p === "ahrefs" ? d.estimate.by_provider.ahrefs.units : d.estimate.by_provider[p].usd;
                const st = d.status[p];
                const bal = st.balance;
                const enough = st.ok && bal != null ? bal >= need : null;
                const { icon: Icon, color } = lookOf({ key: p });
                const fmtNeed = p === "ahrefs" ? `${fmtInt(need)} units` : usd(need);
                return (
                  <div key={p} className="rounded-2xl border p-4">
                    <div className="flex items-center gap-2">
                      <span className="grid size-8 place-items-center rounded-lg" style={{ background: `color-mix(in oklab, ${color} 16%, transparent)` }}><Icon className="size-4" style={{ color }} /></span>
                      <span className="font-display font-semibold">{NAME[p]}</span>
                    </div>
                    <p className="mt-3 text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">Estimated for one build</p>
                    <p className="font-display text-2xl font-bold tabular">≈ {fmtNeed}</p>
                    <p className={cn("mt-2 flex items-start gap-1.5 text-xs", enough === true ? "text-emerald-600 dark:text-emerald-400" : enough === false ? "text-amber-700 dark:text-amber-300" : "text-muted-foreground")}>
                      {enough === true ? <CircleCheck className="mt-0.5 size-3.5 shrink-0" /> : enough === false ? <CircleAlert className="mt-0.5 size-3.5 shrink-0" /> : <CircleDashed className="mt-0.5 size-3.5 shrink-0" />}
                      <span>
                        {!st.ok ? `Balance not known — ${WHY[st.reason ?? "error"] ?? st.reason}.`
                          : bal == null ? "Key accepted; the balance was not reported."
                          : `${p === "ahrefs" ? `${fmtInt(bal)} units` : usd(bal)} left — ${enough ? "enough for a full build" : "less than a full build is expected to need"}.`}
                      </span>
                    </p>
                  </div>
                );
              })}
            </div>
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl bg-muted/50 px-4 py-3">
              <p className="text-sm">
                <span className="font-semibold">One {d.estimate.inputs.depth} build:</span> <span className="font-display font-bold tabular">≈ {usd(d.estimate.total_usd)}</span> across DataForSEO and Apify, plus about <span className="font-semibold tabular">{fmtInt(d.estimate.ahrefs_units)}</span> Ahrefs API units.
                <span className="text-muted-foreground"> Once live: ≈ {usd(d.estimate.monthly_usd)} a month.{d.estimate.cached_calls ? ` ${fmtInt(d.estimate.cached_calls)} calls are already cached for this brand and will not be paid for again.` : ""}</span>
              </p>
              <Button size="sm" variant="outline" onClick={() => setOpen((o) => !o)} aria-expanded={open}>{open ? "Hide" : "Show"} the working <ChevronDown className={cn("transition-transform", open && "rotate-180")} /></Button>
            </div>
            {open && (
              <>
                <div className="overflow-x-auto rounded-xl border">
                  <table className="w-full text-sm">
                    <thead><tr className="text-left text-[11px] uppercase tracking-wide text-muted-foreground"><th className="px-3 py-2 font-semibold">Tool</th><th className="px-3 py-2 font-semibold">What it is used for</th><th className="px-3 py-2 text-right font-semibold">Units</th><th className="px-3 py-2 text-right font-semibold">≈ USD</th></tr></thead>
                    <tbody>
                      {d.estimate.lines.map((l, i) => (
                        <tr key={i} className="border-t align-top">
                          <td className="whitespace-nowrap px-3 py-2 font-semibold">{NAME[l.provider]}{l.when === "monthly" && <Badge variant="muted" className="ml-1.5">monthly, when live</Badge>}</td>
                          <td className="px-3 py-2">{l.what}{l.note && <span className="block text-xs text-muted-foreground">{l.note}</span>}</td>
                          <td className="whitespace-nowrap px-3 py-2 text-right tabular">{fmtInt(l.units)} <span className="text-xs text-muted-foreground">{l.unit}</span></td>
                          <td className="whitespace-nowrap px-3 py-2 text-right tabular">{l.provider === "ahrefs" ? "plan units" : usd(l.usd)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                <div className="rounded-xl border border-dashed p-3">
                  <p className="text-[11px] font-bold uppercase tracking-wider text-muted-foreground">Assumptions</p>
                  <ul className="mt-1.5 list-disc space-y-1 pl-5 text-xs leading-relaxed text-muted-foreground">{d.estimate.assumptions.map((a, i) => <li key={i}>{a}</li>)}</ul>
                </div>
              </>
            )}
            <p className="text-xs leading-relaxed text-muted-foreground">{d.estimate.basis}</p>
          </>
        )}
      </CardContent>
    </Card>
  );
}
