"use client";
import * as React from "react";
import { ArrowDownRight, ArrowUpRight, BadgeCheck, CircleSlash, Coins, Gauge as GaugeIcon, Info, ListOrdered, Route, Ruler, ShieldCheck, Sparkles, Target, Wrench } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/table";
import { cn, fmtInt, money, pct } from "@/lib/utils";
import { BasisBadge, Kpi, Section, arr, n, rec, s, strs, type Rec } from "./past";

const STATUS: Record<string, { label: string; color: string; variant: "success" | "info" | "warning" | "danger" | "muted" }> = {
  achievable: { label: "Achievable", color: "var(--c5)", variant: "success" },
  tight: { label: "Achievable but tight", color: "var(--c6)", variant: "info" },
  stretch: { label: "Stretch", color: "var(--c4)", variant: "warning" },
  not_achievable: { label: "Not achievable at this budget", color: "var(--c7)", variant: "danger" },
  no_target: { label: "No numeric target stated", color: "var(--muted-foreground)", variant: "muted" },
  unknown: { label: "Cannot be tested", color: "var(--muted-foreground)", variant: "muted" },
};
const BASIS_COLOR: Record<string, string> = { measured: "var(--c5)", estimated: "var(--c6)", assumed: "var(--c4)" };

/** Half-dial: the forecast range as a band, the central forecast as a needle, the stated target as a tick. */
function Dial({ title, value, low, high, target, format, color, lowerIsBetter }: { title: string; value: number | null; low: number | null; high: number | null; target: number | null; format: (v: number | null) => string; color: string; lowerIsBetter?: boolean }) {
  if (value == null) return <div className="grid h-full place-items-center rounded-2xl border border-dashed p-6 text-center text-sm text-muted-foreground">{title}: no forecast could be computed.</div>;
  const max = Math.max(value, high ?? value, target ?? 0) * 1.18 || 1;
  const cx = 140, cy = 124, r = 86;
  const pt = (v: number, rad = r) => {
    const a = Math.PI * (1 - Math.min(1, Math.max(0, v / max)));
    return [cx + rad * Math.cos(a), cy - rad * Math.sin(a)] as const;
  };
  const arc = (from: number, to: number) => {
    const [x1, y1] = pt(from), [x2, y2] = pt(to);
    return `M ${x1.toFixed(2)} ${y1.toFixed(2)} A ${r} ${r} 0 0 1 ${x2.toFixed(2)} ${y2.toFixed(2)}`;
  };
  const [nx, ny] = pt(value, r - 20);
  const hit = target == null ? null : lowerIsBetter ? value <= target : value >= target;
  return (
    <div className="rounded-2xl border p-4">
      <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">{title}</p>
      <svg viewBox="0 0 280 144" className="mx-auto mt-1 w-full max-w-[340px]" role="img" aria-label={`${title}: forecast ${format(value)}${target != null ? `, target ${format(target)}` : ""}`}>
        <path d={arc(0, max)} fill="none" stroke="var(--muted)" strokeWidth={16} strokeLinecap="round" />
        {low != null && high != null && <path d={arc(low, high)} fill="none" stroke={color} strokeWidth={16} strokeLinecap="round" opacity={0.85} />}
        {target != null && (() => {
          const [a1, b1] = pt(target, r - 13), [a2, b2] = pt(target, r + 13), [lx, ly] = pt(target, r + 24);
          return (
            <g>
              <line x1={a1} y1={b1} x2={a2} y2={b2} stroke="var(--foreground)" strokeWidth={3} strokeLinecap="round" />
              <text x={lx} y={ly + 3} textAnchor={lx < cx - 30 ? "end" : lx > cx + 30 ? "start" : "middle"} fontSize={10} fontWeight={700} fill="var(--foreground)">target</text>
            </g>
          );
        })()}
        <line x1={cx} y1={cy} x2={nx} y2={ny} stroke="var(--foreground)" strokeWidth={3.5} strokeLinecap="round" />
        <circle cx={cx} cy={cy} r={6} fill="var(--foreground)" />
      </svg>
      <div className="-mt-1 text-center">
        <p className="font-display text-2xl font-bold tabular">{format(value)}</p>
        <p className="text-xs text-muted-foreground tabular">range {format(low)} – {format(high)}</p>
        {target != null && <p className={cn("mt-1 text-xs font-semibold tabular", hit ? "text-emerald-600 dark:text-emerald-400" : "text-rose-600 dark:text-rose-400")}>target {format(target)} · central forecast {hit ? "clears it" : "misses it"}</p>}
      </div>
    </div>
  );
}

/** One medium's benchmark as a low–high band on a shared log scale, with the own-history and house-prior markers. */
function RangeRow({ r, currency, lo, hi }: { r: Rec; currency: string; lo: number; hi: number }) {
  const basis = rec(r.basis), own = rec(basis.own_detail), prior = rec(basis.market_prior), range = rec(r.range);
  const metric = s(range.metric) || "cpl";
  const val = n(r[metric]);
  const color = BASIS_COLOR[s(r.basis_label)] ?? "var(--c1)";
  const pos = (v: number | null) => (v == null || v <= 0 || hi <= lo ? null : Math.min(100, Math.max(0, ((Math.log(v) - Math.log(lo)) / (Math.log(hi) - Math.log(lo))) * 100)));
  const a = pos(n(range.low)), b = pos(n(range.high)), c = pos(val), po = pos(n(own[metric])), pp = pos(n(prior[metric]));
  const onScale = metric === "cpl";
  return (
    <li className="rounded-xl border p-3">
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <p className="min-w-0 basis-full truncate text-sm font-semibold sm:flex-1 sm:basis-0">{s(r.medium)} <span className="font-normal text-muted-foreground">· {s(r.platform)}</span></p>
        <BasisBadge basis={r.basis_label} />
        <Badge variant="outline">{s(r.confidence)} confidence</Badge>
        <p className="font-display text-sm font-bold tabular">{metric.toUpperCase()} {money(val, currency)}</p>
      </div>
      {onScale && a != null && b != null ? (
        <div className="relative mt-3 h-6">
          <div className="absolute inset-x-0 top-2.5 h-1 rounded-full bg-muted" />
          <div className="absolute top-1.5 h-3 rounded-full" style={{ left: `${a}%`, width: `${Math.max(1.5, b - a)}%`, background: color, opacity: 0.35 }} />
          {pp != null && <span className="absolute top-0 -ml-[5px] size-2.5 rotate-45 border-2 bg-card" style={{ left: `${pp}%`, borderColor: "var(--c4)", top: 7 }} title={`House prior (assumed): ${money(n(prior[metric]), currency)}`} />}
          {po != null && <span className="absolute -ml-[5px] size-2.5 rounded-full border-2 bg-card" style={{ left: `${po}%`, borderColor: "var(--c5)", top: 7 }} title={`Own measured: ${money(n(own[metric]), currency)}`} />}
          {c != null && <span className="absolute -ml-[7px] size-3.5 rounded-full border-2 border-card shadow" style={{ left: `${c}%`, background: color, top: 5 }} title={`Benchmark: ${money(val, currency)}`} />}
        </div>
      ) : (
        <p className="mt-2 rounded-lg bg-muted/60 p-2 text-xs text-muted-foreground">No click path worth planning on — benchmarked on {metric.toUpperCase()} only: {money(n(range.low), currency)} – {money(n(range.high), currency)}. Cost per lead is deliberately left blank, not zero.</p>
      )}
      <div className="mt-1.5 flex flex-wrap gap-x-4 gap-y-1 text-[11px] text-muted-foreground tabular">
        {onScale && <span>Range <b className="text-foreground">{money(n(range.low), currency)} – {money(n(range.high), currency)}</b></span>}
        <span>CPM {money(n(r.cpm), currency)}</span><span>CPC {money(n(r.cpc), currency)}</span><span>CTR {pct(n(r.ctr), 2)}</span><span>Click → lead {pct(n(r.cvr), 2)}</span>
        <span>Own weight {pct(n(basis.own_weight), 0)}{basis.own_level ? ` (${s(basis.own_level)} level)` : ""}</span>
        <span>Competitors active: {basis.competitor === "estimated" ? fmtInt(n(basis.competitors_active)) : "not observed"}</span>
        <span>Season ×{n(basis.seasonal_adj)?.toFixed(2) ?? "—"}</span>
      </div>
      {(r.role || r.scale_note || r.strategist_note) ? <p className="mt-2 text-xs leading-relaxed text-muted-foreground">{[s(r.role), s(r.scale_note), s(r.strategist_note)].filter(Boolean).join(" ")}</p> : null}
    </li>
  );
}

const SOURCE_COLOR: Record<string, string> = { "least-cost path": "var(--c1)", "response curve": "var(--c6)", "benchmark confidence": "var(--c4)", "seasonality calendar": "var(--c2)", "target feasibility": "var(--c7)", "past campaign analysis": "var(--c5)", "platform algorithm agent": "var(--c3)" };

export default function View({ output }: { output: Record<string, unknown>; campaignId: string }) {
  const o = rec(output);
  const bm = arr(o.benchmarks), path = arr(o.least_cost_path), detail = arr(o.optimisation_detail);
  if (!bm.length) return null;
  const currency = s(o.currency) || "INR";
  const fc = rec(o.forecast), lc = rec(fc.least_cost), feas = rec(o.feasibility), cov = rec(o.coverage), seas = rec(o.seasonal), method = rec(o.method);
  const word = s(o.outcome) || "lead";
  const st = STATUS[s(feas.status)] ?? STATUS.unknown;
  const cpls = bm.flatMap((r) => { const g = rec(r.range); return s(g.metric) === "cpl" ? [n(g.low), n(g.high), n(rec(rec(r.basis).own_detail).cpl), n(rec(rec(r.basis).market_prior).cpl)] : []; }).filter((v): v is number => v != null && v > 0);
  const lo = cpls.length ? Math.min(...cpls) * 0.9 : 1, hi = cpls.length ? Math.max(...cpls) * 1.1 : 10;
  const maxAmt = Math.max(1, ...path.flatMap((p) => [n(p.planned_amount) ?? 0, n(p.least_cost_amount) ?? 0]));
  const notes = strs(o.notes);
  const optimisations = strs(o.optimisations);
  const sourceOf = (text: string) => s(detail.find((d) => s(d.action) === text)?.source) || "model";
  const gain = n(lc.gain);

  return (
    <div className="space-y-5">
      <div className="mesh rounded-2xl border p-4 sm:p-5">
        <div className="flex flex-wrap items-center gap-2">
          <Badge variant="brand"><Sparkles />Own history × competitors × season × house prior</Badge>
          <Badge variant="success">{fmtInt(n(cov.measured))} measured</Badge>
          <Badge variant="info">{fmtInt(n(cov.estimated))} estimated</Badge>
          <Badge variant="warning">{fmtInt(n(cov.assumed))} assumed</Badge>
          <Badge variant="outline">Seasonal CPM ×{n(seas.cpm_index)?.toFixed(2) ?? "1.00"} · demand ×{n(seas.demand_index)?.toFixed(2) ?? "1.00"} (assumed)</Badge>
        </div>
        <div className="mt-4 grid grid-cols-2 gap-3 lg:grid-cols-4">
          <Kpi icon={Target} label={`Forecast ${word}s`} value={fmtInt(n(fc.leads))} sub={`Range ${fmtInt(n(fc.low))} – ${fmtInt(n(fc.high))}`} color="var(--c5)" />
          <Kpi icon={Coins} label="Blended cost" value={money(n(fc.cpl), currency)} sub={`Range ${money(n(fc.cpl_low), currency)} – ${money(n(fc.cpl_high), currency)}`} color="var(--c2)" />
          <Kpi icon={Route} label="Least-cost path" value={gain == null ? "—" : `${gain >= 0 ? "+" : ""}${(gain * 100).toFixed(0)}%`} sub={`${fmtInt(n(lc.leads))} ${word}s at ${money(n(lc.cpl), currency)}`} color="var(--c1)" />
          <Kpi icon={st.variant === "success" ? ShieldCheck : st.variant === "muted" ? CircleSlash : GaugeIcon} label="Target check" value={<span className="text-lg leading-tight">{st.label}</span>} sub={strs(feas.found).join(" · ") || "No target in the objective"} color={st.color} />
        </div>
      </div>

      <Section title="Forecast vs the stated target" icon={GaugeIcon} color={st.color}
        description="The band is the forecast range, the needle the central forecast, the tick the target parsed from the objective. Forecasts are estimates, not promises."
        right={<Badge variant={st.variant}>{st.label}</Badge>}>
        <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
          <Dial title={`Volume — ${word}s`} value={n(fc.leads)} low={n(fc.low)} high={n(fc.high)} target={n(feas.target_leads)} format={(v) => fmtInt(v)} color="var(--c5)" />
          <Dial title={`Blended cost per ${word}`} value={n(fc.cpl)} low={n(fc.cpl_low)} high={n(fc.cpl_high)} target={n(feas.target_cpl)} format={(v) => money(v, currency)} color="var(--c2)" lowerIsBetter />
        </div>
        <p className="mt-4 rounded-xl p-3 text-sm leading-relaxed" style={{ background: `color-mix(in oklab, ${st.color} 9%, transparent)` }}>{s(o.target_reading) || s(feas.statement)}</p>
        {s(fc.method) ? <p className="mt-2 flex gap-1.5 text-[11px] text-muted-foreground"><Info className="mt-px size-3.5 shrink-0" />{s(fc.method)}.</p> : null}
      </Section>

      <Section title="Benchmark ranges by medium" icon={Ruler} color="var(--c6)"
        description="Cost per lead on a shared log scale. Band = low–high range, filled dot = benchmark, green ring = own measured, amber diamond = house prior (assumed).">
        <ul className="space-y-2">{bm.map((r, i) => <RangeRow key={i} r={r} currency={currency} lo={lo} hi={hi} />)}</ul>
        <div className="mt-3 flex flex-wrap gap-x-4 gap-y-1 text-[11px] text-muted-foreground">
          {cpls.length > 0 && <span className="tabular">Scale {money(lo, currency)} → {money(hi, currency)} (log)</span>}
          <span className="flex items-center gap-1"><i className="size-2.5 rounded-full" style={{ background: "var(--c5)" }} />Measured — led by own history</span>
          <span className="flex items-center gap-1"><i className="size-2.5 rounded-full" style={{ background: "var(--c6)" }} />Estimated — blend</span>
          <span className="flex items-center gap-1"><i className="size-2.5 rounded-full" style={{ background: "var(--c4)" }} />Assumed — {s(method.market) || "house planning assumption"}</span>
        </div>
      </Section>

      <Section title="Least-cost path" icon={ListOrdered} color="var(--c1)" description={s(o.least_cost_summary) || s(lc.note)}>
        <div className="overflow-x-auto scrollbar-thin">
          <Table className="min-w-[720px] text-sm">
            <THead><TR><TH className="w-8">#</TH><TH>Medium</TH><TH className="text-right">Expected cost</TH><TH>Planned vs least-cost</TH><TH className="text-right">Shift</TH><TH className="text-right">{word}s (plan → least-cost)</TH></TR></THead>
            <TBody>
              {path.map((p, i) => {
                const shift = n(p.shift) ?? 0;
                return (
                  <TR key={i} title={s(p.note)}>
                    <TD><span className={cn("grid size-6 place-items-center rounded-full text-[11px] font-bold tabular", i < 3 && n(p.expected_cost) != null ? "brand-gradient text-white" : "bg-muted text-muted-foreground")}>{fmtInt(n(p.rank))}</span></TD>
                    <TD><p className="font-medium">{s(p.medium)}</p><p className="text-[11px] text-muted-foreground">{s(p.platform)} · {s(p.stage)} funnel{p.protected ? " · kept for reach" : ""}</p></TD>
                    <TD className="text-right font-semibold tabular">{money(n(p.expected_cost), currency)}</TD>
                    <TD className="min-w-[200px]">
                      <div className="space-y-1">
                        <div className="flex items-center gap-2"><div className="h-2 rounded-full bg-muted-foreground/40" style={{ width: `${Math.max(1, ((n(p.planned_amount) ?? 0) / maxAmt) * 100)}%` }} /><span className="shrink-0 text-[11px] tabular text-muted-foreground">{money(n(p.planned_amount), currency, true)}</span></div>
                        <div className="flex items-center gap-2"><div className="h-2 rounded-full brand-gradient" style={{ width: `${Math.max(1, ((n(p.least_cost_amount) ?? 0) / maxAmt) * 100)}%` }} /><span className="shrink-0 text-[11px] font-semibold tabular">{money(n(p.least_cost_amount), currency, true)}</span></div>
                      </div>
                    </TD>
                    <TD className="text-right tabular">
                      {p.protected ? <span className="text-xs text-muted-foreground">kept</span> : (
                        <span className={cn("inline-flex items-center gap-0.5 font-semibold", shift > 0 ? "text-emerald-600 dark:text-emerald-400" : shift < 0 ? "text-rose-600 dark:text-rose-400" : "text-muted-foreground")}>
                          {shift > 0 ? <ArrowUpRight className="size-3.5" /> : shift < 0 ? <ArrowDownRight className="size-3.5" /> : null}{money(Math.abs(shift), currency, true)}
                        </span>
                      )}
                    </TD>
                    <TD className="text-right tabular">{fmtInt(n(p.expected_outcomes_planned))} → <b>{fmtInt(n(p.expected_outcomes_least_cost))}</b></TD>
                  </TR>
                );
              })}
            </TBody>
          </Table>
        </div>
        <p className="mt-2 text-[11px] text-muted-foreground">Grey bar = planned by the budget agent · gradient bar = least-cost.{s(o.least_cost_summary) ? "" : ` ${s(lc.note)}`}</p>
      </Section>

      <Section title="Optimisations to factor into the plan" icon={Wrench} color="var(--c5)" description="Each one is traceable to a computed figure or to an upstream agent.">
        {optimisations.length ? (
          <ol className="space-y-2">
            {optimisations.map((t, i) => {
              const src = sourceOf(t);
              return (
                <li key={i} className="flex gap-3 rounded-xl border p-3 text-sm leading-relaxed">
                  <span className="mt-0.5 grid size-6 shrink-0 place-items-center rounded-full text-[11px] font-bold text-white tabular" style={{ background: SOURCE_COLOR[src] ?? "var(--c8)" }}>{i + 1}</span>
                  <span className="min-w-0 flex-1">{t}<span className="mt-1 block"><Badge variant="outline" style={{ borderColor: SOURCE_COLOR[src] ?? "var(--c8)", color: SOURCE_COLOR[src] ?? "var(--c8)" }}>{src}</Badge></span></span>
                </li>
              );
            })}
          </ol>
        ) : <p className="text-sm text-muted-foreground">No optimisation could be derived from the available data.</p>}
      </Section>

      <Section title="How these numbers were built" icon={BadgeCheck} color="var(--c3)">
        <ul className="grid grid-cols-1 gap-2 text-xs leading-relaxed text-muted-foreground md:grid-cols-2">
          {(["blend", "competitor", "seasonal", "curve"] as const).filter((k) => s(method[k])).map((k) => <li key={k} className="rounded-lg border p-2.5"><b className="block capitalize text-foreground">{k === "curve" ? "Scale" : k}</b>{s(method[k])}</li>)}
        </ul>
        {notes.length > 0 && <ul className="mt-3 space-y-1.5">{notes.map((t, i) => <li key={i} className="flex gap-2 rounded-lg bg-amber-500/10 p-2.5 text-xs leading-relaxed"><Info className="mt-px size-3.5 shrink-0 text-amber-600 dark:text-amber-400" />{t}</li>)}</ul>}
      </Section>
    </div>
  );
}
