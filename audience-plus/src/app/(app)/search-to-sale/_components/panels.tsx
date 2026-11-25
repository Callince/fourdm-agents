"use client";
import * as React from "react";
import { AlertTriangle, CheckCircle2, Database, FlaskConical, Lightbulb, Sigma } from "lucide-react";
import { Card } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Progress } from "@/components/ui/progress";
import { ago, cn, fmt, fmtInt } from "@/lib/utils";
import { ACCENT, SectionTitle, type S2SResponse } from "./shared";

const LEVEL = { early: { label: "Early", variant: "warning" as const }, developing: { label: "Developing", variant: "info" as const }, mature: { label: "Mature", variant: "success" as const } };

export function Maturity({ d }: { d: S2SResponse }) {
  const m = d.maturity;
  return (
    <Card className="h-full">
      <SectionTitle
        title="Data maturity"
        sub="The moat is the outcome corpus: every week of history and every close-out dealers record sharpens this read."
        right={<Badge variant={LEVEL[m.level].variant}>{LEVEL[m.level].label}</Badge>}
      />
      <div className="space-y-4 px-5 pb-5">
        <div>
          <div className="mb-1 flex items-baseline justify-between text-sm">
            <span className="font-medium">Weeks of closed-deal history</span>
            <span className="tabular"><b>{m.weeks}</b> <span className="text-muted-foreground">/ {m.weeksTarget}</span></span>
          </div>
          <Progress value={(100 * m.weeks) / m.weeksTarget} color={ACCENT} />
        </div>
        <div>
          <div className="mb-1 flex items-baseline justify-between text-sm">
            <span className="font-medium">Attributed closed deals</span>
            <span className="tabular"><b>{fmt(m.deals, 1)}</b> <span className="text-muted-foreground">/ {m.dealsTarget}</span></span>
          </div>
          <Progress value={(100 * m.deals) / m.dealsTarget} color="var(--c6)" />
        </div>
        <dl className="grid grid-cols-2 gap-3 text-sm">
          <div className="rounded-xl border p-2.5">
            <dt className="text-[11px] font-semibold text-muted-foreground">Outcomes recorded</dt>
            <dd className="font-display text-lg font-bold tabular">{fmtInt(m.outcomes)} <span className="text-xs font-normal text-muted-foreground">of {fmtInt(m.leads)} leads</span></dd>
          </div>
          <div className="rounded-xl border p-2.5">
            <dt className="text-[11px] font-semibold text-muted-foreground">Deals linked to research</dt>
            <dd className="font-display text-lg font-bold tabular">{m.attributedShare == null ? "—" : `${Math.round(m.attributedShare * 100)}%`}</dd>
          </div>
          <div className="rounded-xl border p-2.5">
            <dt className="text-[11px] font-semibold text-muted-foreground">Leads awaiting outcome (30d+)</dt>
            <dd className={cn("font-display text-lg font-bold tabular", m.leadsAwaitingOutcome > 0 && "text-amber-600 dark:text-amber-400")}>{fmtInt(m.leadsAwaitingOutcome)}</dd>
          </div>
          <div className="rounded-xl border p-2.5">
            <dt className="text-[11px] font-semibold text-muted-foreground">Weeks of market visibility</dt>
            <dd className="font-display text-lg font-bold tabular">{m.marketWeeks || "—"}</dd>
          </div>
        </dl>
        {m.unlocks.length > 0 && (
          <div>
            <p className="mb-1.5 flex items-center gap-1.5 text-[13px] font-semibold"><Lightbulb className="size-4" style={{ color: ACCENT }} /> What unlocks higher confidence</p>
            <ul className="space-y-1.5 text-sm text-muted-foreground">
              {m.unlocks.map((u) => <li key={u} className="flex gap-2"><span className="mt-2 size-1.5 shrink-0 rounded-full" style={{ background: ACCENT }} />{u}</li>)}
            </ul>
          </div>
        )}
      </div>
    </Card>
  );
}

export function Sources({ d }: { d: S2SResponse }) {
  const lc = d.lastCollection;
  const cost = typeof lc?.notes?.estCostUsd === "number" ? (lc.notes.estCostUsd as number) : null;
  return (
    <Card className="h-full">
      <SectionTitle title="Sources used" sub="Three domains no single tool sits across: market search, first-party behaviour, dealer close-outs." />
      <div className="space-y-2 px-5 pb-5">
        {d.sources.map((s) => (
          <div key={s.key} className={cn("flex items-start gap-3 rounded-xl border p-3", !s.active && "opacity-60", s.demo && s.active && "border-amber-500/40 bg-amber-500/5")}>
            {s.demo ? <FlaskConical className="mt-0.5 size-4 shrink-0 text-amber-600 dark:text-amber-400" /> : <Database className="mt-0.5 size-4 shrink-0 text-muted-foreground" />}
            <div className="min-w-0 flex-1">
              <p className="flex flex-wrap items-center gap-1.5 text-sm font-semibold">
                {s.label}
                {s.demo && <Badge variant="warning">Demo visibility data (synthetic)</Badge>}
                {!s.active && <Badge variant="muted">not used</Badge>}
              </p>
              <p className="text-xs text-muted-foreground tabular">
                {fmtInt(s.rows)} {s.key === "session_rollup" ? "organic sessions" : s.key === "deal_outcomes" ? "outcomes" : "rows"} · {s.weeks} weeks{s.lastFetched && !["session_rollup", "deal_outcomes"].includes(s.key) ? ` · fetched ${ago(s.lastFetched)}` : ""}
              </p>
            </div>
          </div>
        ))}
        {d.driver === "first_party" && (
          <div className="flex items-start gap-3 rounded-xl border border-dashed p-3 text-sm">
            <AlertTriangle className="mt-0.5 size-4 shrink-0 text-amber-600 dark:text-amber-400" />
            <p className="text-muted-foreground"><b className="text-foreground">Market visibility is missing.</b> The index is running on first-party organic-search demand. Connect DataForSEO (Google Trends + SERP) or Ahrefs in Settings → Credentials, then collect.</p>
          </div>
        )}
        <div className="rounded-xl bg-muted/50 p-3 text-xs text-muted-foreground">
          {lc ? (
            <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
              {lc.status === "ok" ? <CheckCircle2 className="size-3.5 text-emerald-600" /> : <AlertTriangle className="size-3.5 text-amber-600" />}
              Last collection {ago(lc.at)} · <b className="text-foreground">{lc.status}</b> · billed ${fmt(lc.costUsd, 3)}{cost != null ? ` (est. $${fmt(cost, 3)})` : ""}
              {Array.isArray(lc.notes?.errors) && (lc.notes.errors as string[]).length > 0 && <span className="block w-full text-amber-700 dark:text-amber-300">{(lc.notes.errors as string[])[0]}</span>}
            </span>
          ) : (
            "No market-data collection has run for this brand yet."
          )}
        </div>
      </div>
    </Card>
  );
}

export function Method({ d }: { d: S2SResponse }) {
  return (
    <Card>
      <SectionTitle title="How it's computed — and what it can't tell you" />
      <div className="grid gap-6 px-5 pb-5 lg:grid-cols-2">
        <div className="space-y-3 text-sm">
          <p className="flex items-center gap-1.5 text-[13px] font-semibold"><Sigma className="size-4" style={{ color: ACCENT }} /> Definitions</p>
          <p><b>S2S Index.</b> <span className="text-muted-foreground">{d.definition.index}</span></p>
          <p><b>S2S Lag.</b> <span className="text-muted-foreground">{d.definition.lag}</span></p>
          <p><b>S2S Yield.</b> <span className="text-muted-foreground">{d.definition.yield}</span></p>
          <p><b>Method.</b> <span className="text-muted-foreground">{d.definition.method} Every number is computed in code; the Deep Research narrative only quotes them.</span></p>
          {d.overall.components && (
            <p className="rounded-xl border p-2.5 font-mono text-xs tabular">
              {d.overall.index ?? "—"} = 100 × {d.overall.components.strength} (strength) × {d.overall.components.significance} (significance) × {d.overall.components.coverage} (coverage)
            </p>
          )}
        </div>
        <div className="space-y-2 text-sm">
          <p className="flex items-center gap-1.5 text-[13px] font-semibold"><AlertTriangle className="size-4 text-amber-600 dark:text-amber-400" /> Caveats</p>
          <ul className="space-y-1.5 text-muted-foreground">
            {d.caveats.map((c) => <li key={c} className="flex gap-2"><span className="mt-2 size-1.5 shrink-0 rounded-full bg-muted-foreground/50" />{c}</li>)}
          </ul>
        </div>
      </div>
    </Card>
  );
}
