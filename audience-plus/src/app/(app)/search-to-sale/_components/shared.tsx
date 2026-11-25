"use client";
import * as React from "react";
import { Info } from "lucide-react";
import type { S2SPayload, ScopeResult, Status, Confidence } from "@/server/s2s/types";
import { Badge } from "@/components/ui/badge";
import { Tip } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";

export type Role = "admin" | "analyst" | "dealer_ops" | "viewer";
export type S2SResponse = S2SPayload & {
  history: { at: string; index: number | null }[];
  fresh: boolean;
  collecting: { startedAt: string } | null;
  role: Role;
};

export const ACCENT = "var(--m-research)";

export type Scope = { topic: string; region: string };
export const scopeKey = (s: Scope) => (s.topic && s.region ? `c:${s.topic}|${s.region}` : s.topic ? `t:${s.topic}` : s.region ? `r:${s.region}` : "all");
export function scopeResult(d: S2SPayload, s: Scope): ScopeResult | null {
  const k = scopeKey(s);
  if (k === "all") return d.overall;
  if (k.startsWith("r:")) return d.regions.find((r) => r.key === k) ?? null;
  if (k.startsWith("t:")) return d.topics.find((r) => r.key === k) ?? null;
  return d.cells.find((c) => c.key === k) ?? null;
}
export const scopeLabel = (s: Scope) => (s.topic && s.region ? `"${s.topic}" in ${s.region}` : s.topic ? `"${s.topic}" (all regions)` : s.region ? `${s.region} (all topics)` : "All topics · all regions");

export const pTxt = (p: number | null | undefined) => (p == null ? "—" : p <= 0.001 ? "< 0.001" : p < 0.01 ? p.toFixed(3) : p.toFixed(2));
export const rTxt = (r: number | null | undefined) => (r == null ? "—" : r.toFixed(2));
export const lagTxt = (l: number | null | undefined) => (l == null ? "—" : l === 0 ? "same week" : `${l} wk${l === 1 ? "" : "s"}`);
export const daysTxt = (d: number | null | undefined) => (d == null ? "—" : d < 0.5 ? "same day" : d < 1.5 ? "~1 day" : `${Math.round(d)} days`);

const STATUS: Record<Status, { label: string; variant: "success" | "warning" | "muted" | "outline"; hint: string }> = {
  significant: { label: "Significant", variant: "success", hint: "The best-lag correlation beats 95% of block-shuffled datasets (p ≤ 0.05)." },
  emerging: { label: "Emerging", variant: "warning", hint: "Suggestive (0.05 < p ≤ 0.10) — not strong enough to act on alone." },
  no_signal: { label: "No reliable lead", variant: "muted", hint: "The best lag is within what shuffled data produces — no lead is claimed." },
  insufficient: { label: "Not enough data", variant: "outline", hint: "Below the minimum weeks / closed deals for a lagged read — the number is withheld." },
};
export function StatusBadge({ status, className }: { status: Status; className?: string }) {
  const s = STATUS[status];
  return (
    <Tip content={s.hint}>
      <Badge variant={s.variant} className={cn("cursor-help", className)}>{s.label}</Badge>
    </Tip>
  );
}
const CONF: Record<Confidence, { variant: "success" | "info" | "muted"; hint: string }> = {
  high: { variant: "success", hint: "26+ weeks, 150+ attributed deals, p ≤ 0.01 and an effect interval above zero." },
  medium: { variant: "info", hint: "12+ weeks, 40+ attributed deals, p ≤ 0.05 and an effect interval above zero." },
  low: { variant: "muted", hint: "Short history, few deals, or not significant — treat as a hypothesis." },
};
export function ConfidenceBadge({ c }: { c: Confidence }) {
  return (
    <Tip content={CONF[c].hint}>
      <Badge variant={CONF[c].variant} className="cursor-help capitalize">{c} confidence</Badge>
    </Tip>
  );
}

export function InfoTip({ children, label = "What is this?" }: { children: React.ReactNode; label?: string }) {
  return (
    <Tip content={<span className="block max-w-xs leading-relaxed">{children}</span>}>
      <button type="button" aria-label={label} className="inline-grid size-5 place-items-center rounded-full text-muted-foreground transition hover:bg-muted hover:text-foreground">
        <Info className="size-3.5" />
      </button>
    </Tip>
  );
}

/** Colour for an index 0–100 on the research accent (null = withheld). Token-based, so dark mode follows. */
export function indexBg(idx: number | null | undefined) {
  if (idx == null) return undefined;
  const k = Math.round(8 + Math.min(100, Math.max(0, idx)) * 0.55);
  return `color-mix(in oklab, ${ACCENT} ${k}%, var(--card))`;
}

export function SectionTitle({ title, sub, right, info }: { title: string; sub?: React.ReactNode; right?: React.ReactNode; info?: React.ReactNode }) {
  return (
    <div className="flex flex-col gap-2 p-5 pb-3 sm:flex-row sm:items-start sm:justify-between">
      <div className="min-w-0">
        <h3 className="flex items-center gap-1.5 font-display text-base font-semibold leading-tight">
          {title}
          {info && <InfoTip>{info}</InfoTip>}
        </h3>
        {sub && <p className="mt-1 text-sm text-muted-foreground">{sub}</p>}
      </div>
      {right && <div className="flex shrink-0 flex-wrap items-center gap-2">{right}</div>}
    </div>
  );
}
