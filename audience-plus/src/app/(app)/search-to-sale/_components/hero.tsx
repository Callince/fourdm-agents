"use client";
import * as React from "react";
import { FlaskConical, Radar, Timer, TrendingUp } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Card } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/states";
import { Sparkline } from "@/components/ui/charts";
import { ago, cn, fmt } from "@/lib/utils";
import { ACCENT, ConfidenceBadge, InfoTip, StatusBadge, lagTxt, pTxt, rTxt, type S2SResponse } from "./shared";

function Ring({ value }: { value: number | null }) {
  const r = 52, c = 2 * Math.PI * r;
  const v = value == null ? 0 : Math.max(0, Math.min(100, value));
  return (
    <svg viewBox="0 0 128 128" className="size-32 shrink-0 -rotate-90 sm:size-40" aria-hidden>
      <circle cx="64" cy="64" r={r} fill="none" stroke="var(--muted)" strokeWidth="10" />
      <circle cx="64" cy="64" r={r} fill="none" stroke="url(#s2s-ring)" strokeWidth="10" strokeLinecap="round" strokeDasharray={`${(v / 100) * c} ${c}`} style={{ transition: "stroke-dasharray .8s cubic-bezier(.22,1,.36,1)" }} />
      <defs>
        <linearGradient id="s2s-ring" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0%" stopColor={ACCENT} />
          <stop offset="100%" stopColor="var(--c6)" />
        </linearGradient>
      </defs>
    </svg>
  );
}

export function HeroSkeleton() {
  return (
    <Card className="overflow-hidden p-6">
      <div className="flex flex-col gap-6 md:flex-row md:items-center">
        <Skeleton className="size-36 rounded-full" />
        <div className="flex-1 space-y-3">
          <Skeleton className="h-7 w-3/4" />
          <Skeleton className="h-5 w-1/2" />
          <div className="grid grid-cols-3 gap-3 pt-2">
            <Skeleton className="h-16" />
            <Skeleton className="h-16" />
            <Skeleton className="h-16" />
          </div>
        </div>
      </div>
    </Card>
  );
}

function Stat({ icon: Icon, label, value, sub, info }: { icon: React.ComponentType<{ className?: string }>; label: string; value: React.ReactNode; sub?: React.ReactNode; info: React.ReactNode }) {
  return (
    <div className="rounded-2xl border bg-card/70 p-3.5 backdrop-blur-sm">
      <p className="flex items-center gap-1.5 text-[12px] font-semibold text-muted-foreground">
        <Icon className="size-3.5" /> {label} <InfoTip>{info}</InfoTip>
      </p>
      <p className="mt-1 font-display text-2xl font-bold tabular tracking-tight">{value}</p>
      {sub && <p className="mt-0.5 text-xs text-muted-foreground">{sub}</p>}
    </div>
  );
}

export function Hero({ d }: { d: S2SResponse }) {
  const h = d.headline;
  const o = d.overall;
  const withheld = h.index == null;
  const hist = d.history.filter((x) => x.index != null).map((x) => x.index as number);
  return (
    <Card
      className="relative overflow-hidden border-0 p-0 shadow-lg animate-fade-up"
      style={{ background: `linear-gradient(135deg, color-mix(in oklab, ${ACCENT} 16%, var(--card)) 0%, var(--card) 55%, color-mix(in oklab, var(--c6) 12%, var(--card)) 100%)` }}
    >
      <div className="pointer-events-none absolute -right-24 -top-24 size-72 rounded-full opacity-30 blur-3xl" style={{ background: ACCENT }} />
      <div className="relative grid gap-6 p-5 sm:p-7 lg:grid-cols-[auto_1fr]">
        <div className="flex items-center gap-5">
          <div className="relative grid place-items-center">
            <Ring value={h.index} />
            <div className="absolute inset-0 grid place-items-center text-center">
              <div>
                <p className="font-display text-4xl font-bold tabular tracking-tight sm:text-5xl">{withheld ? "—" : h.index}</p>
                <p className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">of 100</p>
              </div>
            </div>
          </div>
          <div className="lg:hidden">
            <HeroBadges d={d} />
          </div>
        </div>

        <div className="min-w-0 space-y-4">
          <div className="hidden lg:block">
            <HeroBadges d={d} />
          </div>
          <div>
            <p className="flex items-center gap-1.5 text-[12px] font-bold uppercase tracking-wider" style={{ color: ACCENT }}>
              S2S Index
              <InfoTip label="How the S2S Index is defined">
                {d.definition.index} Withheld below {d.definition.constants.minWeeks} weeks of closed-deal history or {d.definition.constants.minDealsScope} attributed closed deals.
              </InfoTip>
            </p>
            <p className="mt-1 font-display text-xl font-semibold leading-snug sm:text-2xl">{h.sentence}</p>
            {!withheld && (
              <p className="mt-2 text-sm text-muted-foreground">
                Across all tracked topics and regions: best lag {lagTxt(o.lag)}, r = {rTxt(o.r)}, permutation p {pTxt(o.p).startsWith("<") ? pTxt(o.p) : `= ${pTxt(o.p)}`}
                {o.threshold != null && <> — 95% of shuffled datasets stay below r = {rTxt(o.threshold)}</>}.
              </p>
            )}
          </div>
          <div className="grid gap-3 sm:grid-cols-3">
            <Stat icon={Timer} label="S2S Lag" value={withheld ? "—" : lagTxt(h.lag)} sub={o.grangerP != null ? `Granger F-test p ${pTxt(o.grangerP).startsWith("<") ? pTxt(o.grangerP) : `= ${pTxt(o.grangerP)}`}` : "Weeks from visibility change to deals"} info={d.definition.lag} />
            <Stat icon={TrendingUp} label="S2S Yield" value={h.yield == null ? "—" : fmt(h.yield, 1)} sub="closed deals / 1,000 organic sessions" info={d.definition.yield} />
            <Stat
              icon={Radar}
              label="Effect size"
              value={h.effect == null || withheld ? "—" : `${h.effect > 0 ? "+" : ""}${fmt(h.effect, 1)}`}
              sub={h.effect == null || withheld ? "Needs a significant read" : `deals/wk per +10 ${d.driver === "market" ? "pts" : "sessions"} · 95% ${fmt(h.effectLo, 1)} to ${fmt(h.effectHi, 1)}`}
              info={`Pooled OLS slope of week-on-week closed deals on the ${d.driver === "market" ? "visibility" : "organic-demand"} change ${lagTxt(o.lag)} earlier, scaled to +10 units in every tracked topic × region cell. Interval: cluster bootstrap over cells (${d.definition.constants.bootstraps.toLocaleString("en-IN")} resamples).`}
            />
          </div>
          <div className="flex flex-wrap items-center justify-between gap-3 text-xs text-muted-foreground">
            <span>
              Driver: <b className="text-foreground">{d.driverLabel}</b> · computed {ago(d.computedAt)} · through week of {new Date(`${d.asOfWeek}T00:00:00Z`).toLocaleDateString("en-IN", { day: "numeric", month: "short", timeZone: "UTC" })}
            </span>
            {hist.length > 1 && (
              <span className="flex w-40 items-center gap-2">
                <span className="shrink-0">Index trend</span>
                <Sparkline data={hist} color={ACCENT} height={24} />
              </span>
            )}
          </div>
        </div>
      </div>
    </Card>
  );
}

function HeroBadges({ d }: { d: S2SResponse }) {
  return (
    <div className={cn("flex flex-wrap items-center gap-1.5")}>
      <Badge variant="brand">Flagship</Badge>
      <StatusBadge status={d.headline.status} />
      <ConfidenceBadge c={d.headline.confidence} />
      {d.demo && (
        <Badge variant="warning" className="gap-1">
          <FlaskConical /> Demo visibility data (synthetic)
        </Badge>
      )}
      {d.driver === "first_party" && <Badge variant="info">First-party proxy — no market data</Badge>}
    </div>
  );
}
