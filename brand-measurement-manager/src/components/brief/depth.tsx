"use client";
import * as React from "react";
import { Check, Layers, Layers2, Layers3 } from "lucide-react";
import { COST_CAP_USD, DEPTHS, type Depth } from "@/lib/audit";
import { cn, ink } from "@/lib/utils";
import { MIN_CAP_USD } from "./types";

const COLOR: Record<Depth, string> = { lite: "var(--c2)", standard: "var(--c1)", deep: "var(--c4)" };
const ICON: Record<Depth, React.ComponentType<{ className?: string; style?: React.CSSProperties }>> = { lite: Layers2, standard: Layers, deep: Layers3 };

/** What a depth buys, straight from DEPTHS (no figure here is typed by hand). */
function buys(k: Depth): string[] {
  const d = DEPTHS[k];
  return [
    "Every connected first-party source, at daily grain",
    "Brand reading from the brief and its documents",
    k === "lite" ? "Smallest model allowance for campaign names" : k === "standard" ? "Larger model allowance for campaign names" : "Largest model allowance for campaign names",
    `Allowance for modules that read public data: up to ${d.competitors} competitors`,
  ];
}

/** Lite / Standard / Deep as cards with the estimated cost of one data refresh. */
export function DepthCards({ value, onChange, disabled, compact }: { value: Depth; onChange: (d: Depth) => void; disabled?: boolean; compact?: boolean }) {
  return (
    <div className={cn("grid gap-3", compact ? "sm:grid-cols-3" : "md:grid-cols-3")} role="radiogroup" aria-label="Run depth">
      {(Object.keys(DEPTHS) as Depth[]).map((k) => {
        const d = DEPTHS[k], on = value === k, c = COLOR[k], Icon = ICON[k];
        return (
          <button type="button" key={k} role="radio" aria-checked={on} disabled={disabled} onClick={() => onChange(k)}
            className={cn("relative flex flex-col gap-2 rounded-2xl border p-4 text-left transition disabled:cursor-not-allowed disabled:opacity-60", on ? "border-transparent" : "hover:bg-muted/60")}
            style={on ? { background: `color-mix(in oklab, ${c} 11%, transparent)`, boxShadow: `inset 0 0 0 2px ${c}` } : undefined}>
            <span className="flex items-center gap-2.5">
              <span className="grid size-9 shrink-0 place-items-center rounded-xl" style={{ background: on ? c : `color-mix(in oklab, ${c} 15%, transparent)`, color: on ? "white" : c }}><Icon className="size-[18px]" /></span>
              <span className="min-w-0 flex-1">
                <span className="block font-display text-base font-bold">{d.label}</span>
                <span className="block text-[11px] text-muted-foreground">estimated per refresh</span>
              </span>
              <span className="ink font-display text-xl font-bold tabular" style={ink(c)}>${d.est_usd.toFixed(2)}</span>
            </span>
            <span className="text-[13px] leading-snug text-muted-foreground">{d.what}</span>
            {!compact && (
              <ul className="mt-1 space-y-1 text-xs text-muted-foreground">
                {buys(k).map((b) => <li key={b} className="flex gap-1.5"><Check className="mt-0.5 size-3 shrink-0" style={{ color: c }} strokeWidth={3} />{b}</li>)}
              </ul>
            )}
          </button>
        );
      })}
    </div>
  );
}

/** The per-run cost cap, 0.25 – 2.50 USD. The server clamps to the same range. */
export function CapControl({ value, onChange, disabled, depth }: { value: number; onChange: (v: number) => void; disabled?: boolean; depth: Depth }) {
  const est = DEPTHS[depth].est_usd;
  const below = value + 1e-9 < est;
  return (
    <div>
      <div className="flex flex-wrap items-center gap-3">
        <input type="range" min={MIN_CAP_USD} max={COST_CAP_USD} step={0.05} value={value} disabled={disabled} onChange={(e) => onChange(Number(e.target.value))}
          className="h-2 min-w-[160px] flex-1 cursor-pointer accent-[var(--c5)] disabled:cursor-not-allowed" aria-label="Cost cap for one run, in US dollars" />
        <label className="flex items-center gap-1.5 text-sm font-semibold">$
          <input type="number" min={MIN_CAP_USD} max={COST_CAP_USD} step={0.05} value={value} disabled={disabled}
            onChange={(e) => { const n = Number(e.target.value); if (isFinite(n)) onChange(Math.min(COST_CAP_USD, Math.max(MIN_CAP_USD, Math.round(n * 100) / 100))); }}
            className="h-10 w-24 rounded-xl border bg-card px-3 text-sm tabular" aria-label="Cost cap in US dollars" />
        </label>
      </div>
      <p className={cn("mt-2 text-xs", below ? "text-amber-700 dark:text-amber-300" : "text-muted-foreground")}>
        {below
          ? `Below the ${DEPTHS[depth].label} estimate of $${est.toFixed(2)}: paid steps stop the moment the cap is reached and the stages finish from the computed numbers. First-party data is never dropped.`
          : `A run stops paying for anything the moment this amount is reached and finishes from the computed numbers. The ceiling is $${COST_CAP_USD.toFixed(2)}.`}
      </p>
    </div>
  );
}
