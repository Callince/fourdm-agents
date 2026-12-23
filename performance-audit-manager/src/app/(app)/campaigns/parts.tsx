"use client";
import * as React from "react";
import { Badge } from "@/components/ui/badge";
import { Tip } from "@/components/ui/tooltip";
import { VERDICTS, type Verdict } from "@/lib/audit";
import { cn } from "@/lib/utils";

/** Shared pieces of the forensics page and the S4–S6 stage views. */
export const PLATFORM_LABEL: Record<string, string> = { meta: "Meta Ads", google_ads: "Google Ads", linkedin: "LinkedIn Ads", bing: "Microsoft Ads", tiktok: "TikTok Ads", youtube: "YouTube" };
export const PLATFORM_COLOR: Record<string, string> = { meta: "var(--c6)", google_ads: "var(--c4)", linkedin: "var(--c3)", bing: "var(--c5)", tiktok: "var(--c2)" };
export const STAGE_LABEL: Record<string, string> = { awareness: "Awareness", consideration: "Consideration", conversion: "Conversion", retargeting: "Retargeting", "": "Not classified" };
export const STAGE_COLOR: Record<string, string> = { awareness: "var(--c1)", consideration: "var(--c3)", conversion: "var(--c5)", retargeting: "var(--c4)", "": "var(--c8)" };
export const platformLabel = (p: string) => PLATFORM_LABEL[p] ?? p;

export function VerdictChip({ verdict, className }: { verdict: string | null | undefined; className?: string }) {
  const v = verdict && verdict in VERDICTS ? VERDICTS[verdict as Verdict] : null;
  if (!v) return <Badge variant="muted" className={className}>Not judged yet</Badge>;
  return (
    <Tip content={v.what}>
      <span className={cn("inline-flex items-center gap-1.5 whitespace-nowrap rounded-full px-2.5 py-0.5 text-[11px] font-bold", className)} style={{ color: v.color, background: `color-mix(in oklab, ${v.color} 14%, transparent)` }}>
        <span className="size-1.5 rounded-full" style={{ background: v.color }} />
        {v.label}
      </span>
    </Tip>
  );
}

const STATUS: Record<string, { label: string; variant: "success" | "warning" | "danger" | "muted" }> = {
  good: { label: "Good", variant: "success" }, watch: { label: "Watch", variant: "warning" }, poor: { label: "Poor", variant: "danger" }, na: { label: "Data needed", variant: "muted" },
};
export function StatusChip({ status, reason }: { status: string; reason?: string | null }) {
  const s = STATUS[status] ?? STATUS.na;
  const chip = <Badge variant={s.variant}>{s.label}</Badge>;
  return reason ? <Tip content={reason}>{chip}</Tip> : chip;
}
export function ConfidenceChip({ confidence }: { confidence: string | null | undefined }) {
  if (!confidence) return <span className="text-muted-foreground">—</span>;
  const n = confidence === "high" ? 3 : confidence === "medium" ? 2 : 1;
  return (
    <span className="inline-flex items-center gap-1.5 text-xs font-medium capitalize" title={`${confidence} confidence`}>
      <span className="flex items-end gap-0.5">{[1, 2, 3].map((i) => <span key={i} className="w-1 rounded-sm" style={{ height: 4 + i * 3, background: i <= n ? "var(--m-funnel)" : "var(--border)" }} />)}</span>
      {confidence}
    </span>
  );
}
export function PlatformDot({ platform }: { platform: string }) {
  return (
    <span className="inline-flex items-center gap-1.5 whitespace-nowrap text-xs text-muted-foreground">
      <span className="size-2 rounded-full" style={{ background: PLATFORM_COLOR[platform] ?? "var(--c8)" }} />
      {platformLabel(platform)}
    </span>
  );
}
export function StageTag({ stage }: { stage: string }) {
  const c = STAGE_COLOR[stage] ?? "var(--c8)";
  return <span className="inline-flex whitespace-nowrap rounded-md px-1.5 py-0.5 text-[11px] font-semibold" style={{ color: c, background: `color-mix(in oklab, ${c} 12%, transparent)` }}>{STAGE_LABEL[stage] ?? stage}</span>;
}
export const scoreColor = (s: number | null | undefined) => (s == null ? "var(--border)" : s >= 67 ? "var(--c5)" : s >= 40 ? "var(--c4)" : "var(--c7)");
export function ScoreBar({ score, className }: { score: number | null | undefined; className?: string }) {
  return (
    <div className={cn("flex items-center gap-2", className)}>
      <div className="h-1.5 w-16 overflow-hidden rounded-full bg-muted" role="progressbar" aria-valuenow={score == null ? undefined : Math.round(score)} aria-valuemin={0} aria-valuemax={100}>
        <div className="h-full rounded-full" style={{ width: `${Math.max(0, Math.min(100, score ?? 0))}%`, background: scoreColor(score) }} />
      </div>
      <span className="w-6 text-right text-xs font-semibold tabular">{score == null ? "—" : Math.round(score)}</span>
    </div>
  );
}

/** The headline score as a ring. */
export function ScoreRing({ value, size = 148, label = "out of 100" }: { value: number | null | undefined; size?: number; label?: string }) {
  const id = React.useId().replace(/:/g, "");
  const r = size / 2 - 11, c = 2 * Math.PI * r, v = Math.max(0, Math.min(100, value ?? 0));
  return (
    <div className="relative shrink-0" style={{ width: size, height: size }}>
      <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`} className="-rotate-90" role="img" aria-label={value == null ? "No score yet" : `Score ${Math.round(v)} out of 100`}>
        <defs><linearGradient id={`ring-${id}`} x1="0" y1="0" x2="1" y2="1"><stop offset="0%" stopColor="var(--c1)" /><stop offset="55%" stopColor="var(--c2)" /><stop offset="100%" stopColor="var(--c4)" /></linearGradient></defs>
        <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke="var(--muted)" strokeWidth={11} />
        {value != null && <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke={`url(#ring-${id})`} strokeWidth={11} strokeLinecap="round" strokeDasharray={`${(v / 100) * c} ${c}`} className="transition-all duration-700" />}
      </svg>
      <div className="absolute inset-0 grid place-items-center text-center">
        <div>
          <p className="font-display text-4xl font-bold leading-none tabular">{value == null ? "—" : Math.round(v)}</p>
          <p className="mt-1 text-[11px] font-medium text-muted-foreground">{label}</p>
        </div>
      </div>
    </div>
  );
}

export function Tile({ label, value, sub, icon: Icon, color }: { label: string; value: React.ReactNode; sub?: React.ReactNode; icon: React.ComponentType<{ className?: string; style?: React.CSSProperties }>; color: string }) {
  return (
    <div className="glow-card flex items-start gap-3 rounded-2xl border bg-card p-4">
      <span className="grid size-10 shrink-0 place-items-center rounded-xl" style={{ background: `color-mix(in oklab, ${color} 14%, transparent)` }}><Icon className="size-5" style={{ color }} /></span>
      <div className="min-w-0">
        <p className="text-xs font-medium text-muted-foreground">{label}</p>
        <p className="font-display text-2xl font-bold leading-tight tabular">{value}</p>
        {sub && <p className="mt-0.5 truncate text-xs text-muted-foreground">{sub}</p>}
      </div>
    </div>
  );
}
