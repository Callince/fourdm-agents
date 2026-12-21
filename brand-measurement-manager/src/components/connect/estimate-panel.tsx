"use client";
import * as React from "react";
import { Calculator, ChevronDown, CircleAlert, CircleCheck, CircleDashed, RefreshCw, ShieldCheck } from "lucide-react";
import { useApi } from "@/lib/api";
import type { BuildEstimate } from "@/server/providers";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { ErrorState, LoadingBlock } from "@/components/ui/states";
import { cn } from "@/lib/utils";
import { lookOf, usd } from "./bits";

type State = { ok: boolean; reason?: string; note?: string; balance?: number | null };
type Status = Partial<Record<"dataforseo" | "apify" | "instagram" | "youtube", State>>;
const NAME: Record<string, string> = { dataforseo: "DataForSEO", apify: "Apify", anthropic: "Anthropic (Claude)", openrouter: "OpenRouter" };
const WHY: Record<string, string> = { off: "calls switched off on this server", demo: "not called for the demo brand", no_key: "no key saved", rejected: "key rejected", no_credit: "no credit left", plan: "the key lacks the plan or permission", error: "check failed" };
const PAID = ["apify", "dataforseo"] as const;
const MODELS = ["anthropic", "openrouter"] as const;

/**
 * What one data refresh is expected to cost — the cost governor's own plan (the depth of the brief, its cap, and what
 * the shared competitor cache already holds), next to what is left on each paid key. An estimate, and it says so;
 * the run meters what each service actually charges and never passes the cap.
 */
export function EstimatePanel({ campaignId, reloadKey }: { campaignId: string; reloadKey: string }) {
  const state = useApi<{ estimate: BuildEstimate; status: Status }>(`/api/connect/estimate?c=${campaignId}&_=${reloadKey}`);
  const [open, setOpen] = React.useState(false);
  const d = state.data;
  const lines = d?.estimate?.lines ?? [];
  const sum = (p: string) => lines.filter((l) => l.provider === p).reduce((t, l) => t + (l.usd || 0), 0);
  return (
    <Card>
      <CardHeader className="flex-row flex-wrap items-start justify-between gap-3">
        <div className="flex items-start gap-3">
          <span className="grid size-10 shrink-0 place-items-center rounded-xl" style={{ background: "color-mix(in oklab, var(--c3) 16%, transparent)" }}><Calculator className="size-[18px]" style={{ color: "var(--c3)" }} /></span>
          <div>
            <CardTitle className="flex flex-wrap items-center gap-2">What one data refresh will cost <Badge variant="warning">Estimate · list prices</Badge></CardTitle>
            <CardDescription className="mt-1 max-w-2xl">Priced from the brief before anything is spent. Every index, the forensics maths and the funnel are computed on the brand&apos;s own data at no cost; what is bought is competitor data and model judgement.</CardDescription>
          </div>
        </div>
        <Button size="sm" variant="ghost" onClick={state.reload} aria-label="Recalculate"><RefreshCw /></Button>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        {state.error && !d ? <ErrorState error={state.error} onRetry={state.reload} compact /> : !d?.estimate ? <LoadingBlock rows={3} /> : (
          <>
            <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
              {PAID.map((p) => {
                const need = sum(p);
                const st = d.status?.[p];
                const bal = st?.balance;
                const enough = st?.ok && bal != null ? bal >= need : null;
                const { icon: Icon, color } = lookOf({ key: p });
                return (
                  <div key={p} className="rounded-2xl border p-4">
                    <div className="flex items-center gap-2">
                      <span className="grid size-8 place-items-center rounded-lg" style={{ background: `color-mix(in oklab, ${color} 16%, transparent)` }}><Icon className="size-4" style={{ color }} /></span>
                      <span className="font-display font-semibold">{NAME[p]}</span>
                    </div>
                    <p className="mt-3 text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">Estimated for one run</p>
                    <p className="font-display text-2xl font-bold tabular">≈ {usd(need)}</p>
                    <p className={cn("mt-2 flex items-start gap-1.5 text-xs", enough === true ? "text-emerald-600 dark:text-emerald-400" : enough === false ? "text-amber-700 dark:text-amber-300" : "text-muted-foreground")}>
                      {enough === true ? <CircleCheck className="mt-0.5 size-3.5 shrink-0" /> : enough === false ? <CircleAlert className="mt-0.5 size-3.5 shrink-0" /> : <CircleDashed className="mt-0.5 size-3.5 shrink-0" />}
                      <span>
                        {!st ? "Balance not known." : !st.ok ? `Balance not known — ${WHY[st.reason ?? "error"] ?? st.reason}.`
                          : bal == null ? "Key accepted; the balance was not reported."
                          : `${usd(bal)} left — ${enough ? "enough for a run" : "less than one run is expected to need"}.`}
                      </span>
                    </p>
                  </div>
                );
              })}
              {MODELS.map((p) => (
                <div key={p} className="rounded-2xl border p-4">
                  <p className="font-display font-semibold">{NAME[p]}</p>
                  <p className="mt-3 text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">Estimated for one run</p>
                  <p className="font-display text-2xl font-bold tabular">≈ {usd(sum(p))}</p>
                  <p className="mt-2 flex items-start gap-1.5 text-xs text-muted-foreground">
                    <ShieldCheck className="mt-0.5 size-3.5 shrink-0 text-emerald-600" />
                    <span>{p === "anthropic" ? "Every step that may carry the client's own data runs here and nowhere else." : "Public scraped data only, through providers that retain nothing."}</span>
                  </p>
                </div>
              ))}
            </div>
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl bg-muted/50 px-4 py-3">
              <p className="text-sm">
                <span className="font-semibold capitalize">One {d.estimate.depth} run:</span> <span className="font-display font-bold tabular">≈ {usd(d.estimate.total_usd)}</span>
                <span className="text-muted-foreground"> under a hard cap of <span className="font-semibold tabular text-foreground">{usd(d.estimate.cap_usd)}</span>. {d.estimate.fits ? "The plan fits the cap." : "The plan is above the cap even after dropping every optional item — the run stops at the cap and says what it could not buy."}</span>
              </p>
              <Button size="sm" variant="outline" onClick={() => setOpen((o) => !o)} aria-expanded={open}>{open ? "Hide" : "Show"} the working <ChevronDown className={cn("transition-transform", open && "rotate-180")} /></Button>
            </div>
            {(d.estimate.dropped?.length ?? 0) > 0 && (
              <p className="rounded-xl border border-amber-500/30 bg-amber-500/5 p-3 text-sm">
                <span className="font-semibold">To fit the cap, the plan leaves out:</span> {d.estimate.dropped.join("; ")}. First-party indices, the funnel, the competitor ad pull and the QA gate are never dropped.
              </p>
            )}
            {open && (
              <div className="overflow-x-auto rounded-xl border">
                <table className="w-full text-sm">
                  <thead><tr className="text-left text-[11px] uppercase tracking-wide text-muted-foreground"><th className="px-3 py-2 font-semibold">Service</th><th className="px-3 py-2 font-semibold">What it buys</th><th className="px-3 py-2 font-semibold">Volume</th><th className="px-3 py-2 text-right font-semibold">≈ USD</th></tr></thead>
                  <tbody>
                    {lines.map((l) => (
                      <tr key={l.key} className="border-t align-top">
                        <td className="whitespace-nowrap px-3 py-2 font-semibold">{NAME[l.provider] ?? l.provider}</td>
                        <td className="px-3 py-2">{l.what} {l.optional && <Badge variant="muted" className="ml-1">optional</Badge>} {l.cached && <Badge variant="success" className="ml-1">in the shared cache</Badge>}</td>
                        <td className="px-3 py-2 text-muted-foreground">{l.units}</td>
                        <td className="whitespace-nowrap px-3 py-2 text-right tabular">{usd(l.usd)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
            <p className="text-xs leading-relaxed text-muted-foreground">{d.estimate.basis}</p>
          </>
        )}
      </CardContent>
    </Card>
  );
}
