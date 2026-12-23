"use client";
import * as React from "react";
import { toast } from "sonner";
import { AlertTriangle, CheckCircle2, ChevronDown, Coins, MinusCircle, ShieldCheck } from "lucide-react";
import { Card, CardContent } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Progress } from "@/components/ui/progress";
import { EmptyState } from "@/components/ui/states";
import { CapControl, DepthCards } from "@/components/brief/depth";
import { api, type ApiClientError } from "@/lib/api";
import { DEPTHS, type Depth } from "@/lib/audit";
import { cn, dateTime } from "@/lib/utils";
import { PROVIDER_COLOR, PROVIDER_LABEL, usd, type BuilderState } from "./types";

function ProviderChips({ rows }: { rows: { key: string; usd: number }[] }) {
  if (!rows.length) return <span className="text-xs text-muted-foreground">Nothing has been charged.</span>;
  return (
    <span className="flex flex-wrap gap-1.5">
      {rows.map((r) => (
        <span key={r.key} className="inline-flex items-center gap-1.5 rounded-lg border bg-card px-2 py-1 text-[11px] font-semibold tabular">
          <span className="size-2 rounded-full" style={{ background: PROVIDER_COLOR[r.key] ?? "var(--c8)" }} />{PROVIDER_LABEL[r.key] ?? r.key} {usd(r.usd, 3)}
        </span>
      ))}
    </span>
  );
}

/**
 * The cost governor: depth, the hard cap, the priced plan (what was dropped and why, cached lines at $0), the live meter
 * while a run is in flight, and the actual spend of the last run. Every figure comes from the API — nothing is estimated here.
 */
export function GovernorPanel({ s, onChanged }: { s: BuilderState; onChanged: () => void }) {
  const c = s.campaign;
  const plan = s.live?.plan ?? s.plan;
  const ledger = s.live?.ledger ?? null;
  const [cap, setCap] = React.useState(s.budget.usd);
  const [savingCap, setSavingCap] = React.useState(false);
  const [savingDepth, setSavingDepth] = React.useState(false);
  const [open, setOpen] = React.useState(true);
  React.useEffect(() => setCap(s.budget.usd), [s.budget.usd]);
  const dirty = Math.abs(cap - s.budget.usd) > 1e-9;

  async function saveCap() {
    setSavingCap(true);
    try {
      const r = await api.put<{ usd: number }>("/api/builder/budget", { campaignId: c.id, usd: cap });
      toast.success(`Cost cap set to $${r.usd.toFixed(2)} per run`);
      onChanged();
    } catch (e) {
      toast.error((e as ApiClientError).message, { description: (e as ApiClientError).hint });
    } finally {
      setSavingCap(false);
    }
  }
  async function saveDepth(depth: Depth) {
    if (depth === c.depth) return;
    setSavingDepth(true);
    try {
      await api.patch("/api/brief", { campaignId: c.id, depth });
      toast.success(`Run depth set to ${DEPTHS[depth].label}`);
      onChanged();
    } catch (e) {
      toast.error((e as ApiClientError).message, { description: (e as ApiClientError).hint });
    } finally {
      setSavingDepth(false);
    }
  }

  const last = s.last_run;
  const finished = !!last?.finished_at && !s.building;
  const spentPct = ledger ? (ledger.spent / Math.max(0.01, ledger.budget)) * 100 : 0;

  return (
    <Card className="overflow-hidden" style={{ borderLeft: "5px solid var(--c5)" }}>
      <CardContent className="space-y-4 p-4 sm:p-5">
        <button type="button" onClick={() => setOpen((o) => !o)} aria-expanded={open} className="flex w-full flex-wrap items-center gap-x-3 gap-y-1 text-left">
          <span className="grid size-10 shrink-0 place-items-center rounded-xl" style={{ background: "color-mix(in oklab, var(--c5) 15%, transparent)" }}><Coins className="size-5 text-[var(--c5)]" /></span>
          <span className="min-w-0 flex-1">
            <span className="flex flex-wrap items-center gap-2 font-display text-base font-bold">Cost governor <Badge variant="success"><ShieldCheck /> hard cap {usd(s.budget.usd)}</Badge><Badge variant="outline">{DEPTHS[c.depth]?.label ?? c.depth} depth</Badge></span>
            <span className="block text-xs text-muted-foreground">
              {plan ? <>This run is priced at <b className="text-foreground tabular">{usd(plan.total_usd)}</b> before it starts{plan.dropped.length ? ` — ${plan.dropped.length} optional item${plan.dropped.length === 1 ? "" : "s"} dropped to fit the cap` : ""}.</> : "The plan could not be priced."}
            </span>
          </span>
          <ChevronDown className={cn("size-5 shrink-0 text-muted-foreground transition", open && "rotate-180")} />
        </button>

        {s.building && (
          <div className="rounded-2xl border bg-muted/40 p-3.5" aria-live="polite">
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <p className="flex items-center gap-2 text-sm font-semibold"><span className="pulse-dot size-2 rounded-full bg-[var(--c5)]" /> Live spend</p>
              {ledger ? <p className="font-display text-lg font-bold tabular">{usd(ledger.spent, 3)} <span className="text-sm font-medium text-muted-foreground">of {usd(ledger.budget)}</span></p> : <p className="text-xs text-muted-foreground">The meter opens with the first stage.</p>}
            </div>
            {ledger && (
              <>
                <Progress className="mt-2 h-2.5" value={spentPct} color={ledger.cap_reached ? "var(--c7)" : spentPct > 80 ? "var(--c6)" : "var(--c5)"} />
                <div className="mt-2.5 flex flex-wrap items-center gap-2">
                  <ProviderChips rows={ledger.by_provider.filter((p) => p.usd > 0)} />
                  <span className="ml-auto text-[11px] text-muted-foreground tabular">{ledger.calls} paid call{ledger.calls === 1 ? "" : "s"}{ledger.refused ? ` · ${ledger.refused} refused by the governor` : ""}</span>
                </div>
                {ledger.cap_reached && <p className="mt-2 flex items-start gap-2 text-xs font-medium text-amber-700 dark:text-amber-300"><AlertTriangle className="mt-0.5 size-3.5 shrink-0" />The cap is reached. The paid steps that are left are skipped and those stages finish from the computed numbers — the run will be marked partial.</p>}
              </>
            )}
          </div>
        )}

        {finished && last && (
          <div className="rounded-2xl border bg-muted/40 p-3.5">
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <p className="flex flex-wrap items-center gap-2 text-sm font-semibold">
                Last run{last.finished_at ? ` · ${dateTime(last.finished_at)}` : ""}
                {last.partial ? <Badge variant="warning"><AlertTriangle /> partial — the cap stopped paid steps</Badge> : <Badge variant="success"><CheckCircle2 /> inside the cap</Badge>}
              </p>
              <p className="font-display text-lg font-bold tabular">{usd(last.spent_usd ?? null, 3)} <span className="text-sm font-medium text-muted-foreground">spent{last.cap_usd != null ? ` of ${usd(last.cap_usd)}` : ""}</span></p>
            </div>
            {last.cap_usd != null && last.spent_usd != null && <Progress className="mt-2 h-2.5" value={(last.spent_usd / Math.max(0.01, last.cap_usd)) * 100} color={last.partial ? "var(--c6)" : "var(--c5)"} />}
            <div className="mt-2.5 flex flex-wrap items-center gap-2">
              <ProviderChips rows={(last.by_provider ?? []).filter((p) => p.usd > 0)} />
              <span className="ml-auto text-[11px] text-muted-foreground tabular">
                {last.estimate_usd != null ? `estimated ${usd(last.estimate_usd)} before the run` : ""}{last.depth ? ` · ${DEPTHS[last.depth]?.label ?? last.depth}` : ""}{last.refused_calls ? ` · ${last.refused_calls} call${last.refused_calls === 1 ? "" : "s"} refused by the governor` : ""}
              </span>
            </div>
            {last.partial && <p className="mt-2 text-xs text-muted-foreground">Stages whose paid steps were skipped wrote from the computed numbers and say so in their work logs. Raise the cap (up to {usd(s.budget.max)}) or lower the depth, then re-run those stages — cached pulls cost nothing the second time.</p>}
          </div>
        )}
        {!s.building && !finished && <p className="text-xs text-muted-foreground">This audit has not been run yet, so nothing has been spent on it.</p>}

        {open && (
          <>
            <div>
              <p className="mb-2 text-[13px] font-semibold">Run depth</p>
              <DepthCards compact value={c.depth} onChange={saveDepth} disabled={s.building || savingDepth} />
              {s.building && <p className="mt-2 text-xs text-muted-foreground">Depth and cap are fixed while a run is in flight — it follows the plan it was priced with.</p>}
            </div>

            <div className="rounded-2xl border p-3.5">
              <p className="mb-2 flex flex-wrap items-center gap-2 text-[13px] font-semibold">Cost cap for one run <span className="font-normal text-muted-foreground">{usd(s.budget.min)} – {usd(s.budget.max)}</span></p>
              <CapControl value={cap} onChange={setCap} depth={c.depth} disabled={s.building} />
              <div className="mt-3 flex flex-wrap items-center gap-2">
                <Button size="sm" variant={dirty ? "default" : "outline"} onClick={saveCap} loading={savingCap} disabled={!dirty || s.building}>Save cap</Button>
                {dirty && <Button size="sm" variant="ghost" onClick={() => setCap(s.budget.usd)}>Undo</Button>}
                {dirty && <span className="text-xs text-muted-foreground">The plan below is re-priced once the cap is saved.</span>}
              </div>
            </div>

            <div>
              <p className="mb-2 flex flex-wrap items-center gap-2 text-[13px] font-semibold">The priced plan {plan && (plan.fits ? <Badge variant="success">fits the cap</Badge> : <Badge variant="danger">above the cap</Badge>)}{s.live && <Badge variant="info">the plan this run follows</Badge>}</p>
              {!plan ? <EmptyState icon={Coins} title="No plan could be priced" body="The plan is priced from the brief's depth, cap and competitors. Reload the page; if it stays empty, check the server log." /> : (
                <>
                  <div className="overflow-x-auto rounded-xl border scrollbar-thin">
                    <table className="w-full min-w-[520px] text-[13px]">
                      <thead className="bg-muted/70 text-left text-[11px] uppercase tracking-wide text-muted-foreground">
                        <tr><th className="px-3 py-2 font-semibold">Line</th><th className="px-3 py-2 font-semibold">Volume</th><th className="px-3 py-2 font-semibold">Service</th><th className="px-3 py-2 text-right font-semibold">Estimate</th></tr>
                      </thead>
                      <tbody>
                        {plan.lines.map((l) => (
                          <tr key={l.key} className="border-t">
                            <td className="px-3 py-2"><span className="font-medium">{l.what}</span>{l.optional && <Badge variant="outline" className="ml-2">optional</Badge>}</td>
                            <td className="px-3 py-2 text-muted-foreground">{l.units}</td>
                            <td className="px-3 py-2"><span className="inline-flex items-center gap-1.5"><span className="size-2 rounded-full" style={{ background: PROVIDER_COLOR[l.provider] ?? "var(--c8)" }} />{PROVIDER_LABEL[l.provider] ?? l.provider}</span></td>
                            <td className="px-3 py-2 text-right tabular">{l.cached ? <span className="inline-flex items-center gap-1.5"><Badge variant="success">cached</Badge>$0.00</span> : usd(l.usd, l.usd < 0.1 ? 3 : 2)}</td>
                          </tr>
                        ))}
                        <tr className="border-t bg-muted/40 font-semibold">
                          <td className="px-3 py-2" colSpan={3}>Estimated total <span className="font-normal text-muted-foreground">against a cap of {usd(plan.cap_usd)}</span></td>
                          <td className="px-3 py-2 text-right font-display text-base tabular">{usd(plan.total_usd)}</td>
                        </tr>
                      </tbody>
                    </table>
                  </div>
                  {plan.dropped.length > 0 && (
                    <div className="mt-3 rounded-xl border border-amber-500/30 bg-amber-500/10 p-3 text-xs">
                      <p className="flex items-center gap-2 font-semibold text-amber-800 dark:text-amber-200"><MinusCircle className="size-3.5" /> Dropped from this run — the {DEPTHS[plan.depth]?.label ?? plan.depth} plan was above the {usd(plan.cap_usd)} cap</p>
                      <ul className="mt-1.5 list-disc space-y-0.5 pl-5 text-amber-900/80 dark:text-amber-100/80">{plan.dropped.map((d) => <li key={d}>{d}</li>)}</ul>
                      <p className="mt-1.5 text-muted-foreground">Optional items are dropped in a fixed order until the plan fits: comment text, Facebook posts, vision, written forensics, then the stronger planner. First-party indices, the funnel, the competitor ad pull and the QA gate are never dropped.</p>
                    </div>
                  )}
                  {!plan.fits && <p className="mt-2 text-xs font-medium text-destructive">Even with every optional item dropped the estimate is above the cap. The run still never spends past the cap: paid steps stop when it is reached and the run is marked partial.</p>}
                  <p className="mt-2 text-xs text-muted-foreground">{plan.basis}{c.is_demo ? " Paid data pulls are not made for the demo brand — its market data comes from the bundled demo world." : ""}</p>
                </>
              )}
            </div>
          </>
        )}
      </CardContent>
    </Card>
  );
}
