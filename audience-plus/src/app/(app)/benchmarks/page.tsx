"use client";
import * as React from "react";
import { toast } from "sonner";
import { ArrowDown, ArrowUp, EyeOff, FlaskConical, Lock, LogOut, ShieldCheck, Trophy, Users } from "lucide-react";
import { PageHeader } from "@/components/page-header";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Field, Select } from "@/components/ui/form";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import { Async, EmptyState, Skeleton } from "@/components/ui/states";
import { Tip } from "@/components/ui/tooltip";
import { api, useApi } from "@/lib/api";
import { cn, dateShort } from "@/lib/utils";
import { GROUP_LABELS, formatValue, type Band, type MetricGroup, type Unit } from "@/server/benchmarks/catalog";

/**
 * Benchmarks — "your number vs the category median". Anonymized, opt-in, give-to-get.
 * Everything shown here comes from GET /api/benchmarks, which only ever returns the brand's own
 * values plus rounded p25 / median / p75 of pools that pass the publication rules (≥ k brands,
 * no dominant brand, enough data per brand). No other brand's value ever reaches the browser.
 */

const ACCENT = "var(--m-overview)";

type Metric = {
  key: string; label: string; group: MetricGroup; unit: Unit; direction: "higher" | "lower" | "neutral"; directionLabel: string;
  description: string; minN: number; nLabel: string;
  own: { value: number | null; n: number; enough: boolean };
  status: "unlocked" | "locked";
  lockReason: "not_opted_in" | "k" | "min_n" | "dominance" | "no_peers" | null;
  peers: number; eligible: number; k: number;
  p25: number | null; p50: number | null; p75: number | null;
  band: Band | null; period: string | null; comparison: string;
};
type View = {
  optIn: boolean; category: string | null; categoryLabel: string | null; optedInBy: string | null; optedInAt: string | null;
  isDemo: boolean; demoPool: boolean; canManage: boolean;
  rules: { k: number; maxShare: number; windowMonths: number; minN: number };
  window: { from: string; to: string; period: string };
  pool: { peers: number; eligible: number; unlocked: number; total: number };
  metrics: Metric[];
};
type Category = { key: string; label: string; hint: string };

const BAND: Record<Band, { label: string; tone: "good" | "bad" | "mid" }> = {
  top_quartile: { label: "Top quartile", tone: "good" },
  above_median: { label: "Above median", tone: "good" },
  at_median: { label: "At median", tone: "mid" },
  below_median: { label: "Below median", tone: "bad" },
  bottom_quartile: { label: "Bottom quartile", tone: "bad" },
};

function bandChip(m: Metric) {
  if (!m.band) return null;
  if (m.direction === "neutral") {
    const label = m.band === "above_median" ? "Above median" : m.band === "below_median" ? "Below median" : "At median";
    return <Badge variant="muted">{label}</Badge>;
  }
  const b = BAND[m.band];
  return <Badge variant={b.tone === "good" ? "success" : b.tone === "bad" ? (m.band === "bottom_quartile" ? "danger" : "warning") : "info"}>{b.label}</Badge>;
}

function markerClass(m: Metric) {
  if (!m.band || m.direction === "neutral") return "bg-[var(--m-overview)]";
  const t = BAND[m.band].tone;
  return t === "good" ? "bg-emerald-500" : t === "bad" ? (m.band === "bottom_quartile" ? "bg-rose-500" : "bg-amber-500") : "bg-sky-500";
}

// ───────────────────────── range bar (p25–p75 band, median tick, own marker) ─────────────────────────

function RangeBar({ m }: { m: Metric }) {
  const p25 = m.p25!, p50 = m.p50!, p75 = m.p75!;
  const own = m.own.value;
  const lo0 = Math.min(p25, own ?? p25), hi0 = Math.max(p75, own ?? p75);
  const pad = (hi0 - lo0) * 0.18 || Math.abs(p50) * 0.2 || 1;
  const lo = Math.max(m.unit === "ratio" || m.unit === "inr" || m.unit === "days" || m.unit === "mins" ? 0 : -Infinity, lo0 - pad);
  const hi = m.unit === "ratio" ? Math.min(1, hi0 + pad) : hi0 + pad;
  const pos = (v: number) => `${Math.max(0, Math.min(100, ((v - lo) / (hi - lo || 1)) * 100))}%`;
  const f = (v: number | null) => formatValue(v, m.unit);
  return (
    <div className="mt-4">
      <div className="relative h-8" aria-hidden>
        <div className="absolute inset-x-0 top-1/2 h-2 -translate-y-1/2 rounded-full bg-muted" />
        <div
          className="absolute top-1/2 h-2 -translate-y-1/2 rounded-full"
          style={{ left: pos(p25), width: `calc(${pos(p75)} - ${pos(p25)})`, background: `color-mix(in oklab, ${ACCENT} 38%, transparent)` }}
        />
        <div className="absolute top-1/2 h-4 w-0.5 -translate-x-1/2 -translate-y-1/2 rounded-full bg-foreground/70" style={{ left: pos(p50) }} />
        {own != null && (
          <div
            className={cn("absolute top-1/2 size-4 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-card shadow", markerClass(m), !m.own.enough && "opacity-50")}
            style={{ left: pos(own) }}
          />
        )}
      </div>
      <div className="mt-1 grid grid-cols-3 text-[11px] text-muted-foreground tabular">
        <span>p25 {f(p25)}</span>
        <span className="text-center font-semibold text-foreground">median {f(p50)}</span>
        <span className="text-right">p75 {f(p75)}</span>
      </div>
      <p className="sr-only">{m.comparison}</p>
    </div>
  );
}

// ───────────────────────── progress ring for locked pools ─────────────────────────

function ProgressRing({ value, total }: { value: number; total: number }) {
  const r = 22, c = 2 * Math.PI * r;
  const frac = Math.max(0, Math.min(1, total ? value / total : 0));
  return (
    <div className="relative grid size-14 shrink-0 place-items-center" role="img" aria-label={`${value} of ${total} brands`}>
      <svg viewBox="0 0 56 56" className="absolute inset-0 -rotate-90">
        <circle cx="28" cy="28" r={r} fill="none" strokeWidth="5" className="stroke-muted" />
        <circle cx="28" cy="28" r={r} fill="none" strokeWidth="5" strokeLinecap="round" stroke={ACCENT} strokeDasharray={`${c * frac} ${c}`} />
      </svg>
      <span className="text-xs font-semibold tabular">{Math.min(value, total)}/{total}</span>
    </div>
  );
}

// ───────────────────────── metric card ─────────────────────────

function MetricCard({ m }: { m: Metric }) {
  const DirIcon = m.direction === "higher" ? ArrowUp : m.direction === "lower" ? ArrowDown : null;
  return (
    <Card className="flex flex-col">
      <CardContent className="flex flex-1 flex-col p-5">
        <div className="flex items-start justify-between gap-2">
          <div className="min-w-0">
            <Tip content={m.description}>
              <p className="truncate text-sm font-semibold">{m.label}</p>
            </Tip>
            <p className="mt-0.5 flex items-center gap-1 text-[11px] text-muted-foreground">
              {DirIcon && <DirIcon className="size-3" />}
              {m.directionLabel}
            </p>
          </div>
          {m.status === "unlocked" ? bandChip(m) : <Badge variant="outline"><Lock />Locked</Badge>}
        </div>

        <div className="mt-3 flex items-baseline gap-2">
          <span className="font-display text-3xl font-bold tabular">{formatValue(m.own.value, m.unit)}</span>
          <span className="text-xs text-muted-foreground">
            {m.own.value == null ? "no data yet" : `you · ${m.own.n.toLocaleString("en-IN")} ${m.nLabel}`}
          </span>
        </div>
        {m.own.value != null && !m.own.enough && (
          <p className="mt-1 text-[11px] text-amber-700 dark:text-amber-300">Below {m.minN} {m.nLabel} — shown, but not ranked.</p>
        )}

        {m.status === "unlocked" ? (
          <RangeBar m={m} />
        ) : (
          <div className="mt-4 flex items-center gap-3 rounded-xl bg-muted/50 p-3">
            {m.lockReason === "not_opted_in" ? (
              <div className="grid size-14 shrink-0 place-items-center rounded-full bg-muted"><Lock className="size-5 text-muted-foreground" /></div>
            ) : m.lockReason === "dominance" ? (
              <div className="grid size-14 shrink-0 place-items-center rounded-full bg-muted"><EyeOff className="size-5 text-muted-foreground" /></div>
            ) : (
              <ProgressRing value={m.eligible} total={m.k} />
            )}
            <p className="text-xs text-muted-foreground">
              {m.lockReason === "k" || m.lockReason === "no_peers" ? <span className="block font-semibold text-foreground">Unlocks when {m.k} brands contribute</span> : null}
              {m.comparison}
            </p>
          </div>
        )}
        {m.status === "unlocked" && <p className="mt-3 text-xs text-muted-foreground">{m.comparison}</p>}
      </CardContent>
    </Card>
  );
}

// ───────────────────────── privacy explainer ─────────────────────────

function PrivacyCard({ k }: { k: number }) {
  const items = [
    { icon: ShieldCheck, title: "Opt-in, and only aggregates", body: `Nothing is shared unless an admin opts in. Peers only ever see rounded p25 / median / p75 across at least ${k} brands — never your number, your name or your sample sizes.` },
    { icon: EyeOff, title: "No identifiers leave your brand", body: "A nightly job turns your own data into monthly rates under a keyed pseudonym. No dealer, lead, customer or brand name is stored; opting out deletes everything you contributed." },
    { icon: Users, title: "Hidden when it could identify anyone", body: "A metric stays locked unless enough brands have enough data, no single brand dominates the pool, and brands run by your own agency are left out of your comparison." },
  ];
  return (
    <div className="mb-6 grid gap-3 sm:grid-cols-3">
      {items.map(({ icon: Icon, title, body }) => (
        <div key={title} className="flex gap-3 rounded-2xl border bg-card p-4">
          <span className="grid size-9 shrink-0 place-items-center rounded-xl" style={{ background: `color-mix(in oklab, ${ACCENT} 14%, transparent)` }}>
            <Icon className="size-4" style={{ color: ACCENT }} />
          </span>
          <div>
            <p className="text-sm font-semibold">{title}</p>
            <p className="mt-0.5 text-xs text-muted-foreground">{body}</p>
          </div>
        </div>
      ))}
    </div>
  );
}

// ───────────────────────── opt-in / settings ─────────────────────────

function OptInCard({ v, onChange }: { v: View; onChange: () => void }) {
  const cats = useApi<{ items: Category[] }>("/api/benchmarks/categories");
  const [category, setCategory] = React.useState<string>(v.category ?? "");
  const [busy, setBusy] = React.useState(false);
  const [confirmOut, setConfirmOut] = React.useState(false);
  const hint = cats.data?.items.find((c) => c.key === category)?.hint;

  async function save(optIn: boolean) {
    setBusy(true);
    try {
      const r = await api.put<{ action: string; contributedRows: number; deletedRows: number }>("/api/benchmarks/settings", { optIn, category: category || null });
      if (r.action === "benchmarks.opt_out") toast.success(`Opted out — ${r.deletedRows} contribution rows deleted`);
      else if (r.action === "benchmarks.opt_in") toast.success("You're in. Your first contribution is computed.");
      else toast.success("Benchmark settings saved");
      setConfirmOut(false);
      onChange();
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  if (!v.canManage) {
    return (
      <Card className="mb-6">
        <CardContent className="p-5 text-sm text-muted-foreground">
          {v.optIn
            ? <>This brand contributes to <span className="font-semibold text-foreground">{v.categoryLabel}</span>{v.optedInAt ? ` since ${dateShort(v.optedInAt)}` : ""}. Only a brand admin can change this.</>
            : "This brand hasn't joined benchmarking. Ask a brand admin to opt in — until then you can see your own numbers below, but not the category's."}
        </CardContent>
      </Card>
    );
  }

  const select = (
    <Field label="Category" hint={hint ?? "Pick the closest fit — you're compared only with brands in the same category."}>
      <Select value={category} onChange={(e) => setCategory(e.target.value)} disabled={busy || cats.loading} aria-label="Benchmark category">
        <option value="" disabled>{cats.loading ? "Loading…" : cats.error ? "Couldn't load categories" : "Choose a category"}</option>
        {cats.data?.items.map((c) => <option key={c.key} value={c.key}>{c.label}</option>)}
      </Select>
    </Field>
  );

  if (!v.optIn) {
    return (
      <Card className="mb-6">
        <CardHeader>
          <CardTitle>Join the benchmark pool</CardTitle>
          <CardDescription>Give-to-get: brands that contribute see the category&apos;s numbers. Off until you turn it on.</CardDescription>
        </CardHeader>
        <CardContent className="grid gap-5 md:grid-cols-[1fr_1.2fr]">
          <div className="flex flex-col gap-3">
            {select}
            <Button onClick={() => save(true)} disabled={busy || !category} className="self-start">
              <Trophy /> {busy ? "Opting in…" : "Opt in and compare"}
            </Button>
          </div>
          <div className="rounded-xl border bg-muted/40 p-4 text-xs">
            <p className="mb-2 font-semibold text-foreground">Exactly what is shared</p>
            <ul className="list-disc space-y-1 pl-4 text-muted-foreground">
              <li>Monthly rates and medians for the metrics below (trailing {v.rules.windowMonths} months), each with the sample size it rests on.</li>
              <li>Your category, and a keyed pseudonym in place of your brand — no name, dealers, leads, customers or campaign names.</li>
              <li>Peers only ever see rounded p25 / median / p75 across {v.rules.k}+ brands; your own value is never shown to anyone else.</li>
              <li>Opt out any time: future contributions stop and everything you contributed is deleted.</li>
            </ul>
            <p className="mt-2 text-muted-foreground">The change is recorded in the audit log.</p>
          </div>
        </CardContent>
      </Card>
    );
  }

  return (
    <Card className="mb-6">
      <CardContent className="flex flex-col gap-4 p-5 md:flex-row md:items-end md:justify-between">
        <div className="text-sm">
          <p className="font-semibold">Contributing to {v.categoryLabel}</p>
          <p className="text-xs text-muted-foreground">
            {v.optedInBy ? `Opted in by ${v.optedInBy}` : "Opted in"}{v.optedInAt ? ` on ${dateShort(v.optedInAt)}` : ""} · recomputed nightly from this brand&apos;s own data
          </p>
        </div>
        <div className="flex flex-col gap-2 sm:flex-row sm:items-end">
          <div className="sm:w-64">{select}</div>
          <Button variant="outline" onClick={() => save(true)} disabled={busy || !category || category === v.category}>Save category</Button>
          <Button variant="ghost" onClick={() => setConfirmOut(true)} disabled={busy}><LogOut /> Opt out</Button>
        </div>
      </CardContent>
      <Dialog open={confirmOut} onOpenChange={setConfirmOut}>
        <DialogContent title="Stop benchmarking?" description="Your brand stops contributing and every contribution row it ever made is deleted. You'll stop seeing the category's numbers too.">
          <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
            <Button variant="outline" onClick={() => setConfirmOut(false)} disabled={busy}>Keep contributing</Button>
            <Button variant="destructive" onClick={() => save(false)} disabled={busy}>{busy ? "Deleting…" : "Opt out and delete"}</Button>
          </div>
        </DialogContent>
      </Dialog>
    </Card>
  );
}

// ───────────────────────── page ─────────────────────────

function Loading() {
  return (
    <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3" aria-busy="true" aria-label="Loading benchmarks">
      {Array.from({ length: 6 }).map((_, i) => <Skeleton key={i} className="h-48 rounded-2xl" />)}
    </div>
  );
}

export default function BenchmarksPage() {
  const state = useApi<View>("/api/benchmarks");
  const v = state.data;
  return (
    <div>
      <PageHeader
        title="Benchmarks"
        description="Your dealer and funnel numbers against the category — anonymized, opt-in, and only when enough brands contribute."
        icon={Trophy}
        accent={ACCENT}
        actions={v?.demoPool ? <Badge variant="info"><FlaskConical />Demo peer pool (synthetic)</Badge> : undefined}
      />
      <PrivacyCard k={v?.rules.k ?? 5} />
      <Async state={state} loading={<Loading />} isEmpty={(d) => d.metrics.length === 0} empty={<EmptyState icon={Trophy} title="No benchmark metrics" body="Nothing to compare yet. Reload the page, or check that the benchmarks schema is installed." action={<Button variant="outline" onClick={state.reload}>Reload</Button>} />}>
        {(d) => (
          <>
            <OptInCard key={`${d.optIn}:${d.category ?? ""}`} v={d} onChange={state.reload} />
            {d.optIn && (
              <div className="mb-5 flex flex-wrap items-center gap-2 text-sm text-muted-foreground">
                <Badge variant="outline"><Users />{d.pool.eligible} of {d.rules.k}+ peer brands with enough data</Badge>
                <Badge variant={d.pool.unlocked ? "success" : "muted"}>{d.pool.unlocked} of {d.pool.total} benchmarks unlocked</Badge>
                <span className="text-xs">Trailing {d.rules.windowMonths} months to {dateShort(d.window.to)}{d.demoPool ? " · peers are synthetic demo brands" : ""}</span>
              </div>
            )}
            {d.optIn && d.pool.unlocked === 0 && (
              <EmptyState
                className="mb-6"
                icon={Lock}
                title={`${d.pool.eligible} of ${d.rules.k} brands in ${d.categoryLabel} contributing`}
                body={`Benchmarks unlock when ${d.rules.k} brands with enough data join this category. Your contribution is already counted — the pool grows as more brands opt in.`}
              />
            )}
            {(Object.keys(GROUP_LABELS) as MetricGroup[]).map((g) => {
              const list = d.metrics.filter((m) => m.group === g);
              if (!list.length) return null;
              return (
                <section key={g} className="mb-8">
                  <h2 className="mb-3 font-display text-lg font-semibold">{GROUP_LABELS[g]}</h2>
                  <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
                    {list.map((m) => <MetricCard key={m.key} m={m} />)}
                  </div>
                </section>
              );
            })}
          </>
        )}
      </Async>
    </div>
  );
}
