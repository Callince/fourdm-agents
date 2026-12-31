"use client";
import * as React from "react";
import { CartesianGrid, Line, LineChart, PolarAngleAxis, PolarGrid, PolarRadiusAxis, Radar, RadarChart, ReferenceArea, ResponsiveContainer, Tooltip, XAxis, YAxis, Legend } from "recharts";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/table";
import { BRAND_PILLARS, SCORE_BANDS, bandOf, type Basis } from "@/lib/measure";
import { cn, dateShort, pct, ink } from "@/lib/utils";
import { PILLAR_READ, points, score1 } from "./read";
import type { BrandHistory, BrandScore, Pillar } from "./types";

export const ACCENT = "var(--m-overview)";
const TONE: Record<string, { colour: string; badge: "success" | "info" | "warning" | "danger" }> = {
  success: { colour: "#10b981", badge: "success" }, info: { colour: "#0ea5e9", badge: "info" }, warning: { colour: "#f59e0b", badge: "warning" }, danger: { colour: "#f43f5e", badge: "danger" },
};
const toneOf = (score: number | null) => TONE[bandOf(score)?.tone ?? "info"];

export function BasisBadge({ basis, note }: { basis: Basis; note?: string }) {
  if (basis === "observed") return null;
  return <Badge title={note} variant={basis === "estimated" ? "warning" : "danger"}>{basis}</Badge>;
}

/** The composite as a half-dial: band colours on the track, the bootstrap interval as a thick arc, the score as a needle. */
export function Gauge({ b }: { b: BrandScore }) {
  const { score, low, high } = b.period;
  const R = 110, CX = 140, CY = 135;
  const at = (v: number, r = R) => { const a = Math.PI * (1 - Math.max(0, Math.min(100, v)) / 100); return [CX + r * Math.cos(a), CY - r * Math.sin(a)] as const; };
  const arc = (from: number, to: number, r = R) => { const [x0, y0] = at(from, r), [x1, y1] = at(to, r); return `M ${x0} ${y0} A ${r} ${r} 0 0 1 ${x1} ${y1}`; };
  const bands = [...SCORE_BANDS].reverse().map((band, i, all) => ({ ...band, to: all[i + 1]?.min ?? 100 }));
  const band = bandOf(score);
  const ch = b.change;
  return (
    <Card>
      <CardContent className="flex flex-col items-center gap-2 p-5 md:flex-row md:items-center md:gap-8">
        <svg viewBox="0 0 280 160" className="w-full max-w-sm shrink-0" role="img" aria-label={score == null ? "Brand connect score not available" : `Brand connect score ${score1(score)} out of 100`}>
          {bands.map((x) => <path key={x.label} d={arc(x.min + 0.6, x.to - 0.6)} fill="none" stroke={TONE[x.tone].colour} strokeOpacity={0.28} strokeWidth={16} />)}
          {low != null && high != null && <path d={arc(low, Math.max(high, low + 0.5))} fill="none" stroke={toneOf(score).colour} strokeWidth={16} />}
          {score != null && (() => { const [x, y] = at(score, R + 12), [x2, y2] = at(score, R - 26); return <line x1={x2} y1={y2} x2={x} y2={y} stroke="currentColor" strokeWidth={3} strokeLinecap="round" />; })()}
          {[0, 40, 60, 80, 100].map((v) => { const [x, y] = at(v, R + 22); return <text key={v} x={x} y={y + 3} textAnchor="middle" fontSize={9} fill="currentColor" opacity={0.55}>{v}</text>; })}
          <text x={CX} y={CY - 22} textAnchor="middle" fontSize={44} fontWeight={700} fill="currentColor">{score1(score)}</text>
          <text x={CX} y={CY - 4} textAnchor="middle" fontSize={11} fill="currentColor" opacity={0.6}>out of 100</text>
        </svg>
        <div className="min-w-0 flex-1 space-y-2 text-sm">
          <div className="flex flex-wrap items-center gap-2">
            {band ? <Badge variant={TONE[band.tone].badge} className="text-sm">{band.label}</Badge> : <Badge variant="muted">Not available</Badge>}
            <BasisBadge basis="estimated" note="A composite index built from observed behaviour; it is not a survey measure." />
            {b.period.coverage < 1 && <Badge variant="warning" title="Share of the score's weight that could be measured. Missing pillars are left out and the rest re-weighted; they are never scored as zero.">{pct(b.period.coverage, 0)} of the score measured</Badge>}
          </div>
          {band && <p className="text-base">{band.read}</p>}
          {low != null && high != null && <p className="text-muted-foreground">Interval {score1(low)} to {score1(high)} <span title="The days of the period are resampled with replacement and the score recomputed; this is the middle 95% of the results.">(day bootstrap, 95%)</span>.</p>}
          {ch && b.compare?.score != null ? (
            <p><span className={cn("font-semibold tabular", ch.real ? (ch.delta > 0 ? "text-emerald-600" : "text-rose-600") : "")}>{points(ch.delta)}</span> against the comparison period ({score1(b.compare.score)}, interval {score1(b.compare.low)} to {score1(b.compare.high)}). {ch.note}</p>
          ) : <p className="text-muted-foreground">No comparison score, so the change is not shown.</p>}
          {b.weakest && b.strongest && b.weakest.key !== b.strongest.key && <p className="text-muted-foreground">Strongest pillar: {b.strongest.label} ({score1(b.strongest.score)}). Weakest: {b.weakest.label} ({score1(b.weakest.score)}).</p>}
        </div>
      </CardContent>
    </Card>
  );
}

/** Six pillars, this period against the comparison. A pillar that is not available is left off the shape and named below. */
export function PillarRadar({ b }: { b: BrandScore }) {
  const was = new Map((b.compare?.pillars ?? []).map((p) => [p.key, p.score]));
  const have = b.period.pillars.filter((p) => p.score != null);
  const missing = b.period.pillars.filter((p) => p.score == null);
  const hasBefore = have.some((p) => was.get(p.key) != null);
  const data = have.map((p) => ({ pillar: p.label, now: Math.round(p.score! * 10) / 10, before: was.get(p.key) == null ? undefined : Math.round(was.get(p.key)! * 10) / 10 }));
  return (
    <Card>
      <CardHeader><CardTitle>Pillars</CardTitle><CardDescription>Each pillar from 0 to 100, this period{hasBefore ? " against the comparison period" : ""}.</CardDescription></CardHeader>
      <CardContent>
        {data.length >= 3 ? (
          <div style={{ height: 300 }}>
            <ResponsiveContainer width="100%" height="100%">
              <RadarChart data={data} outerRadius="72%">
                <PolarGrid stroke="var(--border)" />
                <PolarAngleAxis dataKey="pillar" tick={{ fontSize: 12, fill: "currentColor" }} />
                <PolarRadiusAxis domain={[0, 100]} tickCount={5} tick={{ fontSize: 9 }} axisLine={false} />
                {hasBefore && <Radar name="Comparison period" dataKey="before" stroke="var(--c4)" fill="var(--c4)" fillOpacity={0.08} strokeDasharray="4 3" isAnimationActive={false} />}
                <Radar name="This period" dataKey="now" stroke={ACCENT} fill={ACCENT} fillOpacity={0.25} isAnimationActive={false} />
                <Tooltip formatter={(v) => score1(Number(v))} contentStyle={{ borderRadius: 12, fontSize: 12 }} />
                <Legend wrapperStyle={{ fontSize: 12 }} />
              </RadarChart>
            </ResponsiveContainer>
          </div>
        ) : <p className="text-sm text-muted-foreground">Fewer than three pillars could be measured, so the shape is not drawn.</p>}
        {missing.length > 0 && <p className="mt-2 text-xs text-muted-foreground">Not on the chart (not available, not zero): {missing.map((p) => p.label).join(", ")}.</p>}
      </CardContent>
    </Card>
  );
}

function PillarCard({ p, before }: { p: Pillar; before: Pillar | undefined }) {
  const tone = toneOf(p.score);
  const d = p.score != null && before?.score != null ? p.score - before.score : null;
  return (
    <Card className={cn(!p.available && "border-dashed")}>
      <CardHeader className="pb-2">
        <CardTitle className="flex items-baseline justify-between gap-2 text-base">
          <span>{p.label}</span>
          <span className="text-xs font-normal text-muted-foreground">weight {pct(p.weight, 0)}</span>
        </CardTitle>
        <CardDescription>{BRAND_PILLARS.find((x) => x.key === p.key)?.blurb}</CardDescription>
      </CardHeader>
      <CardContent className="space-y-3 text-sm">
        {p.score == null ? (
          <div className="rounded-xl bg-muted/60 p-3"><p className="font-semibold">Not available</p><p className="text-muted-foreground">{p.reason ?? "None of this pillar's signals could be measured in the period."} It is left out of the score and the other pillars are re-weighted.</p></div>
        ) : (
          <>
            <div className="flex items-end gap-3">
              <p className="ink text-3xl font-semibold tabular" style={ink(tone.colour)}>{score1(p.score)}</p>
              {d != null && <p className={cn("pb-1 text-sm tabular", d > 0.05 ? "text-emerald-600" : d < -0.05 ? "text-rose-600" : "text-muted-foreground")}>{points(d)}</p>}
              <div className="ml-auto pb-1"><BasisBadge basis={p.basis} /></div>
            </div>
            <div className="h-1.5 overflow-hidden rounded-full bg-muted"><div className="h-full rounded-full" style={{ width: `${Math.max(2, Math.min(100, p.score))}%`, background: tone.colour }} /></div>
            <p className="text-muted-foreground">{p.score >= 60 ? PILLAR_READ[p.key]?.strong : p.score < 40 ? PILLAR_READ[p.key]?.weak : "In the middle of its range: neither a strength nor a drag yet."}</p>
          </>
        )}
        <ul className="space-y-1.5">{p.signals.map((s) => (
          <li key={s.key} className="rounded-xl border p-2 text-xs">
            <div className="flex items-baseline justify-between gap-2"><span className="font-medium">{s.label}</span><span className="tabular font-semibold">{s.value == null ? "not measured" : s.display}</span></div>
            <p className="mt-0.5 text-muted-foreground">
              {s.score == null ? "No score." : <>Scores {score1(s.score)} ({s.blend}{s.history_score != null ? `: anchor ${score1(s.anchor_score)}, own history ${score1(s.history_score)} over ${s.windows} windows` : ""}). </>}
              Anchors {s.anchor.low_display} → 0, {s.anchor.high_display} → 100.{s.value != null && s.basis !== "observed" ? ` ${s.basis}.` : ""}{s.note ? ` ${s.note}` : ""}
            </p>
          </li>
        ))}</ul>
      </CardContent>
    </Card>
  );
}

export function PillarCards({ b }: { b: BrandScore }) {
  const was = new Map((b.compare?.pillars ?? []).map((p) => [p.key, p]));
  return <div className="grid gap-4 md:grid-cols-2 2xl:grid-cols-3">{b.period.pillars.map((p) => <PillarCard key={p.key} p={p} before={was.get(p.key)} />)}</div>;
}

/** The score over time with the four bands shaded behind it. */
export function ScoreHistory({ h, grain, onGrain }: { h: BrandHistory | null; grain: "weekly" | "monthly"; onGrain: (g: "weekly" | "monthly") => void }) {
  const data = (h?.points ?? []).filter((p) => p.score != null).map((p) => ({ to: p.to, label: dateShort(p.to), score: Math.round(p.score! * 10) / 10, from: p.from }));
  const bands = [...SCORE_BANDS].reverse().map((band, i, all) => ({ ...band, to: all[i + 1]?.min ?? 100 }));
  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex flex-wrap items-center justify-between gap-2">Score over time
          <span className="flex gap-1 text-xs font-normal">{(["weekly", "monthly"] as const).map((g) => (
            <button key={g} type="button" onClick={() => onGrain(g)} className={cn("rounded-full px-2.5 py-1", grain === g ? "bg-secondary font-semibold" : "text-muted-foreground hover:bg-muted")}>{g === "weekly" ? "Weekly" : "Monthly"}</button>
          ))}</span>
        </CardTitle>
        <CardDescription>{h ? `One point for ${h.window}. ${h.note}` : "Loading the history…"}</CardDescription>
      </CardHeader>
      <CardContent>
        {data.length >= 2 ? (
          <div style={{ height: 280 }}>
            <ResponsiveContainer width="100%" height="100%">
              <LineChart data={data} margin={{ top: 8, right: 12, bottom: 0, left: -18 }}>
                {bands.map((x) => <ReferenceArea key={x.label} y1={x.min} y2={x.to} fill={TONE[x.tone].colour} fillOpacity={0.07} stroke="none" label={{ value: x.label, position: "insideTopRight", fontSize: 10, fill: TONE[x.tone].colour }} />)}
                <CartesianGrid strokeDasharray="3 3" stroke="var(--border)" vertical={false} />
                <XAxis dataKey="label" tickLine={false} axisLine={false} fontSize={11} minTickGap={28} />
                <YAxis domain={[0, 100]} ticks={[0, 40, 60, 80, 100]} tickLine={false} axisLine={false} fontSize={11} />
                <Tooltip content={({ active, payload }) => {
                  const p = active && payload?.[0]?.payload as { from: string; to: string; score: number } | undefined;
                  if (!p) return null;
                  return <div className="rounded-xl border bg-card/95 px-3 py-2 text-xs shadow-xl"><p className="font-semibold">{dateShort(p.from)} – {dateShort(p.to)}</p><p className="tabular">{score1(p.score)} · {bandOf(p.score)?.label}</p></div>;
                }} />
                <Line type="monotone" dataKey="score" stroke={ACCENT} strokeWidth={2.5} dot={data.length <= 16} isAnimationActive={false} />
              </LineChart>
            </ResponsiveContainer>
          </div>
        ) : <p className="text-sm text-muted-foreground">{h ? (h.gaps[0] ?? "There is not enough history to draw the score over time.") : " "}</p>}
      </CardContent>
    </Card>
  );
}

function Bar({ label, from, to, total, note, x, w }: { label: string; from: number; to: number; total?: boolean; note: string; x: (v: number) => string; w: (a: number, c: number) => string }) {
  return (
    <div className="grid grid-cols-[9.5rem_1fr_5.5rem] items-center gap-2 text-sm">
      <span className={cn("truncate", total && "font-semibold")} title={label}>{label}</span>
      <div className="relative h-6 rounded bg-muted/50">
        <div className="absolute inset-y-1 rounded" style={{ left: x(Math.min(from, to)), width: w(from, to), background: total ? ACCENT : to >= from ? "#10b981" : "#f43f5e", opacity: total ? 0.85 : 0.8 }} />
      </div>
      <span className={cn("text-right tabular", total ? "font-semibold" : to >= from ? "text-emerald-600" : "text-rose-600")}>{note}</span>
    </div>
  );
}

/** What moved the score: each pillar's contribution to the change, as a waterfall from the comparison score to this one. */
export function Waterfall({ b }: { b: BrandScore }) {
  const mv = b.moved;
  if (!mv || b.compare?.score == null || b.period.score == null) {
    return <Card><CardHeader><CardTitle>What moved it</CardTitle></CardHeader><CardContent><p className="text-sm text-muted-foreground">There is no comparison score, so the movement cannot be split by pillar.</p></CardContent></Card>;
  }
  const steps = [...mv.steps, ...(Math.abs(mv.other) >= 0.05 ? [{ pillar: "_other", label: "Change in what could be measured", contribution: mv.other, score_now: NaN, score_before: NaN }] : [])];
  let run = b.compare.score;
  const rows = steps.map((s) => { const from = run; run += s.contribution; return { ...s, from, to: run }; });
  const lo = Math.min(b.compare.score, b.period.score, ...rows.map((r) => Math.min(r.from, r.to))), hi = Math.max(b.compare.score, b.period.score, ...rows.map((r) => Math.max(r.from, r.to)));
  const pad = Math.max(2, (hi - lo) * 0.15), min = Math.max(0, lo - pad), max = Math.min(100, hi + pad), span = max - min || 1;
  const x = (v: number) => `${((v - min) / span) * 100}%`, w = (a: number, c: number) => `${Math.max(0.6, (Math.abs(c - a) / span) * 100)}%`;
  return (
    <Card>
      <CardHeader><CardTitle>What moved it</CardTitle><CardDescription>From {score1(b.compare.score)} to {score1(b.period.score)}: each pillar&apos;s weighted contribution to the change of {points(mv.delta)}.</CardDescription></CardHeader>
      <CardContent className="space-y-1.5">
        <Bar x={x} w={w} label="Comparison period" from={min} to={b.compare.score} total note={score1(b.compare.score)} />
        {rows.map((r) => <Bar key={r.pillar} x={x} w={w} label={r.label} from={r.from} to={r.to} note={points(r.contribution)} />)}
        <Bar x={x} w={w} label="This period" from={min} to={b.period.score} total note={score1(b.period.score)} />
        {Math.abs(mv.other) >= 0.05 && <p className="pt-1 text-xs text-muted-foreground">{mv.other_note}</p>}
        {b.change && !b.change.real && <p className="pt-1 text-xs text-muted-foreground">The intervals of the two periods overlap, so read these contributions as direction, not as a confirmed change.</p>}
      </CardContent>
    </Card>
  );
}

/** How to read the score: what it is, the bands, the formula, the anchors, what a five-point move needs, what it is not. */
export function HowToRead({ b }: { b: BrandScore }) {
  const band = bandOf(b.period.score);
  const needs = b.five_points.filter((f) => f.need);
  return (
    <Card>
      <CardHeader><CardTitle>How to read this score</CardTitle><CardDescription>{b.method}</CardDescription></CardHeader>
      <CardContent className="space-y-5 text-sm leading-relaxed">
        <div>
          <p className="mb-2 font-semibold">What each band means</p>
          <Table>
            <THead><TR><TH>Score</TH><TH>Band</TH><TH>What it means and what to do</TH></TR></THead>
            <TBody>{SCORE_BANDS.map((x, i) => (
              <TR key={x.label} className={cn(band?.label === x.label && "bg-muted/60")}>
                <TD className="tabular whitespace-nowrap">{x.min}–{i === 0 ? 100 : SCORE_BANDS[i - 1].min}</TD>
                <TD><Badge variant={TONE[x.tone].badge}>{x.label}</Badge>{band?.label === x.label && <span className="ml-2 text-xs text-muted-foreground">this period</span>}</TD>
                <TD>{x.read}</TD>
              </TR>
            ))}</TBody>
          </Table>
        </div>
        <div>
          <p className="mb-1 font-semibold">How it is worked out</p>
          <ol className="list-decimal space-y-1 pl-5 text-muted-foreground">{b.formula.map((f) => <li key={f}>{f}</li>)}</ol>
          <p className="mt-2 text-muted-foreground">Weights: {BRAND_PILLARS.map((p) => `${p.label} ${pct(p.weight, 0)}`).join(" · ")}. A pillar that cannot be measured is left out and the rest are re-weighted; coverage says how much of the weight was measured ({pct(b.period.coverage, 0)} this period).</p>
        </div>
        {needs.length > 0 && (
          <div>
            <p className="mb-1 font-semibold">What a five-point rise would take</p>
            <p className="mb-2 text-muted-foreground">Each line moves one pillar alone, holding the others still.</p>
            <ul className="space-y-1.5">{needs.map((f) => <li key={f.pillar} className="rounded-xl bg-muted/50 p-2.5"><span className="font-semibold">{f.pillar_label}:</span> {f.need}{f.real ? ` — ${f.real.display}` : ""}{f.note ? <span className="text-muted-foreground"> {f.note}</span> : null}</li>)}</ul>
          </div>
        )}
        <details>
          <summary className="cursor-pointer font-semibold">The anchors behind every signal</summary>
          <p className="my-2 text-muted-foreground">The anchor half of each signal is a fixed scale: the low value scores 0, the high value scores 100, straight line between, clipped at both ends. The other half is where the value sits in this brand&apos;s own history of windows of the same length (used once there are at least {b.min_windows} such windows).</p>
          <Table>
            <THead><TR><TH>Pillar</TH><TH>Signal</TH><TH className="text-right">Scores 0 at</TH><TH className="text-right">Scores 100 at</TH></TR></THead>
            <TBody>{b.anchors.map((a) => <TR key={a.pillar + a.key}><TD>{BRAND_PILLARS.find((p) => p.key === a.pillar)?.label ?? a.pillar}</TD><TD>{a.label}</TD><TD className="text-right tabular">{a.low_display}</TD><TD className="text-right tabular">{a.high_display}</TD></TR>)}</TBody>
          </Table>
        </details>
        <div>
          <p className="mb-1 font-semibold">What this score is not</p>
          <ul className="list-disc space-y-1 pl-5 text-muted-foreground">{b.not.map((n) => <li key={n}>{n}</li>)}</ul>
        </div>
        <p className="text-xs text-muted-foreground">Sources this period — branded search: {b.sources.search === "none" ? "not available" : b.sources.search}; returning visitors: {b.sources.returning}; reach: {b.sources.reach}; high intent: {b.sources.intent === "site_pages" ? "views of buying pages" : "form starts, calls and chat clicks"}. Data stored from {b.data.from ?? "—"} to {b.data.to ?? "—"}.</p>
      </CardContent>
    </Card>
  );
}
