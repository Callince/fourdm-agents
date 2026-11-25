"use client";
import * as React from "react";
import { Crosshair, X } from "lucide-react";
import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Select } from "@/components/ui/form";
import { Chart } from "@/components/ui/charts";
import { EmptyState } from "@/components/ui/states";
import { Tip } from "@/components/ui/tooltip";
import { cn, fmt } from "@/lib/utils";
import type { ScopeResult } from "@/server/s2s/types";
import { ACCENT, ConfidenceBadge, SectionTitle, StatusBadge, lagTxt, pTxt, rTxt, scopeKey, scopeLabel, scopeResult, type S2SResponse, type Scope } from "./shared";

/** Correlation by lag, with the block-permutation band (pointwise 95%) and the best-lag threshold. */
export function LagChart({ s }: { s: ScopeResult }) {
  const lags = s.lags;
  if (!lags.length || lags.every((l) => l.r == null)) {
    return <EmptyState className="py-8" icon={Crosshair} title="No lag profile yet" body={s.needs ? `Needs ${[s.needs.weeks ? `${s.needs.weeks} more weeks` : "", s.needs.deals ? `${s.needs.deals} more closed deals` : ""].filter(Boolean).join(" and ") || "more data"} in this scope.` : "Not enough overlapping weeks in this scope."} />;
  }
  const m = Math.max(0.3, s.threshold ?? 0, ...lags.flatMap((l) => [Math.abs(l.r ?? 0), Math.abs(l.hi ?? 0), Math.abs(l.lo ?? 0)])) * 1.1;
  const y = (v: number) => 50 - (v / m) * 50; // % from top
  return (
    <div>
      <div className="relative h-52 select-none">
        {/* zero line + threshold */}
        <div className="absolute inset-x-0 top-1/2 border-t border-border" />
        {s.threshold != null && (
          <div className="absolute inset-x-0 border-t border-dashed" style={{ top: `${y(s.threshold)}%`, borderColor: `color-mix(in oklab, ${ACCENT} 70%, transparent)` }}>
            <span className="absolute -top-4 right-0 rounded bg-card px-1 text-[10px] font-semibold tabular" style={{ color: ACCENT }}>
              95% of shuffles &lt; {rTxt(s.threshold)}
            </span>
          </div>
        )}
        <div className="absolute inset-0 flex gap-1 sm:gap-1.5">
          {lags.map((l) => {
            const best = l.lag === s.lag && s.status !== "insufficient";
            const r = l.r ?? 0;
            return (
              <Tip key={l.lag} content={<span className="tabular">Lag {l.lag} wk · r = {rTxt(l.r)} · {l.n} week-pairs{l.lo != null && l.hi != null ? ` · shuffled 95% band ${rTxt(l.lo)} to ${rTxt(l.hi)}` : ""}</span>}>
                <div className="relative h-full flex-1 cursor-help" aria-label={`Lag ${l.lag}: r ${rTxt(l.r)}`}>
                  {l.lo != null && l.hi != null && (
                    <div className="absolute inset-x-0 rounded-md bg-muted-foreground/10" style={{ top: `${y(l.hi)}%`, bottom: `${100 - y(l.lo)}%` }} />
                  )}
                  {l.r != null && (
                    <div
                      className={cn("absolute inset-x-[18%] transition-all", r >= 0 ? "rounded-t-md" : "rounded-b-md")}
                      style={{
                        top: r >= 0 ? `${y(r)}%` : "50%",
                        bottom: r >= 0 ? "50%" : `${100 - y(r)}%`,
                        background: best ? `linear-gradient(180deg, ${ACCENT}, color-mix(in oklab, ${ACCENT} 70%, var(--c6)))` : "color-mix(in oklab, var(--c6) 45%, transparent)",
                        boxShadow: best ? `0 0 0 2px color-mix(in oklab, ${ACCENT} 30%, transparent)` : undefined,
                      }}
                    />
                  )}
                </div>
              </Tip>
            );
          })}
        </div>
      </div>
      <div className="mt-1.5 flex gap-1 sm:gap-1.5">
        {lags.map((l) => (
          <span key={l.lag} className={cn("flex-1 text-center text-[10px] tabular text-muted-foreground", l.lag === s.lag && s.status !== "insufficient" && "font-bold text-foreground")}>
            {l.lag}
          </span>
        ))}
      </div>
      <p className="mt-1 text-center text-[11px] text-muted-foreground">Lag in weeks (visibility leads deals by…) · grey band = where 95% of block-shuffled r fall</p>
    </div>
  );
}

function Overlay({ d, s, scope }: { d: S2SResponse; s: ScopeResult; scope: Scope }) {
  const ser = d.series.scopes[scopeKey(scope)];
  if (!ser) return <EmptyState className="py-8" title="No weekly series for this scope" />;
  const x = d.driver === "market" ? ser.x : ser.xfp;
  const lag = s.lag ?? 0;
  const maxX = Math.max(1e-9, ...x.filter((v): v is number => v != null));
  const maxY = Math.max(1e-9, ...ser.y.filter((v): v is number => v != null));
  const data = d.series.weeks
    .map((w, i) => {
      const xv = i - lag >= 0 ? x[i - lag] : null;
      return { label: new Date(`${w}T00:00:00Z`).toLocaleDateString("en-IN", { day: "numeric", month: "short", timeZone: "UTC" }), visibility: xv != null ? Math.round((100 * xv) / maxX) : null, deals: ser.y[i] != null ? Math.round((100 * ser.y[i]!) / maxY) : null };
    })
    .filter((p) => p.deals != null || p.visibility != null);
  const firstDeal = data.findIndex((p) => p.deals != null);
  const view = data.slice(Math.max(0, firstDeal - 4));
  if (!view.some((p) => p.deals != null)) return <EmptyState className="py-8" title="No closed deals in this scope yet" body="Once dealers record outcomes for leads here, the deal line appears." />;
  return (
    <Chart
      spec={{
        type: "line",
        x: "label",
        height: 230,
        data: view,
        series: [
          { key: "visibility", label: `${d.driver === "market" ? "Visibility" : "Organic demand"}${lag ? ` (shifted +${lag} wk)` : ""}`, color: ACCENT },
          { key: "deals", label: "Closed deals", color: "var(--c2)" },
        ],
      }}
    />
  );
}

export function Explore({ d, scope, setScope }: { d: S2SResponse; scope: Scope; setScope: (s: Scope) => void }) {
  const s = scopeResult(d, scope);
  const topics = Object.keys(d.config.topics);
  return (
    <Card id="s2s-explore" className="scroll-mt-24">
      <SectionTitle
        title="Explore a topic × region"
        sub={<>Pick a topic, a region, or both. Tiles, rows and heatmap cells below also set this.</>}
        info="Each bar is the pooled correlation between week-on-week changes in visibility and in closed deals that many weeks later. The highlighted bar is the S2S Lag. A bar has to clear the dashed line — the best-lag r that 95% of block-shuffled datasets stay below — to count."
        right={
          <div className="grid w-full grid-cols-2 gap-2 sm:w-auto sm:min-w-[380px]">
            <Select aria-label="Topic" value={scope.topic} onChange={(e) => setScope({ ...scope, topic: e.target.value })}>
              <option value="">All topics</option>
              {topics.map((t) => <option key={t} value={t}>{t}</option>)}
            </Select>
            <Select aria-label="Region" value={scope.region} onChange={(e) => setScope({ ...scope, region: e.target.value })}>
              <option value="">All regions</option>
              {d.config.regions.map((r) => <option key={r} value={r}>{r}</option>)}
            </Select>
          </div>
        }
      />
      <div className="px-5 pb-5">
        {!s ? (
          <EmptyState title="This scope isn't tracked" body="Add the topic or region in the S2S settings." />
        ) : (
          <>
            <div className="mb-4 flex flex-wrap items-center gap-2 rounded-2xl border bg-muted/40 p-3 text-sm">
              <span className="font-semibold">{scopeLabel(scope)}</span>
              <StatusBadge status={s.status} />
              {s.status !== "insufficient" && <ConfidenceBadge c={s.confidence} />}
              <span className="ml-auto flex flex-wrap gap-x-4 gap-y-1 text-xs tabular text-muted-foreground">
                <span>Index <b className="text-foreground">{s.index ?? "—"}</b></span>
                <span>Lag <b className="text-foreground">{s.status === "insufficient" ? "—" : lagTxt(s.lag)}</b></span>
                <span>r <b className="text-foreground">{rTxt(s.r)}</b></span>
                <span>p <b className="text-foreground">{pTxt(s.p)}</b></span>
                <span>{fmt(s.weeks)} wks · {fmt(s.deals, 1)} deals</span>
              </span>
              {(scope.topic || scope.region) && (
                <Button size="sm" variant="ghost" onClick={() => setScope({ topic: "", region: "" })}>
                  <X /> Reset
                </Button>
              )}
            </div>
            {s.status === "insufficient" && s.needs && (
              <p className="mb-4 rounded-xl border border-dashed p-3 text-sm text-muted-foreground">
                Withheld: this scope has {s.weeks} weeks and {fmt(s.deals, 1)} attributed closed deals. It needs {[s.needs.weeks ? `${s.needs.weeks} more week${s.needs.weeks === 1 ? "" : "s"} of history` : "", s.needs.deals ? `${s.needs.deals} more closed deals` : ""].filter(Boolean).join(" and ")} before a lag is claimed.
              </p>
            )}
            <div className="grid gap-6 lg:grid-cols-2">
              <div>
                <p className="mb-2 text-[13px] font-semibold">Correlation by lag</p>
                <LagChart s={s} />
              </div>
              <div>
                <p className="mb-2 text-[13px] font-semibold">Weekly series, lined up at the S2S Lag <span className="font-normal text-muted-foreground">(each indexed to its peak = 100)</span></p>
                <Overlay d={d} s={s} scope={scope} />
              </div>
            </div>
            {s.effect != null && s.status === "significant" && (
              <p className="mt-4 text-sm text-muted-foreground">
                Effect: +10 {d.driver === "market" ? "visibility points" : "organic sessions a week"} across this scope is followed {lagTxt(s.lag)} later by{" "}
                <b className="text-foreground">{s.effect > 0 ? "+" : ""}{fmt(s.effect, 1)}</b> closed deals a week (95% interval {fmt(s.effectLo, 1)} to {fmt(s.effectHi, 1)})
                {s.grangerP != null && <> · Granger F-test p {pTxt(s.grangerP)}</>}.
              </p>
            )}
          </>
        )}
      </div>
    </Card>
  );
}
