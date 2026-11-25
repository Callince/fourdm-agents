"use client";
import * as React from "react";
import { AlertTriangle, CalendarDays, CalendarClock, FlaskConical, Filter, Layers, PieChart as PieIcon, ShieldAlert, Sparkles, Wallet, ListChecks } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Donut, PALETTE } from "@/components/ui/charts";
import { cn, fmtInt, money, pct } from "@/lib/utils";
import { BasisBadge, Kpi, PointList, Section, arr, monthLabel, n, rec, s, strs, type Rec } from "./past";

const STAGE: Record<string, { label: string; color: string }> = {
  upper: { label: "Upper funnel", color: "var(--c6)" },
  mid: { label: "Mid funnel", color: "var(--c1)" },
  lower: { label: "Lower funnel", color: "var(--c5)" },
};
const day = (iso: string) => new Date(`${iso}T00:00:00Z`).getTime();
const dshort = (iso: unknown) => {
  const d = new Date(`${s(iso)}T00:00:00Z`);
  return Number.isNaN(d.getTime()) ? s(iso) : d.toLocaleDateString("en-GB", { day: "numeric", month: "short", timeZone: "UTC" });
};

/** Platform × month heatmap with money cells and exact row / column totals. */
function Matrix({ platforms, months, cells, currency }: { platforms: Rec[]; months: Rec[]; cells: Rec[]; currency: string }) {
  const get = (p: string, m: string) => n(cells.find((c) => s(c.platform) === p && s(c.month) === m)?.amount) ?? 0;
  const max = Math.max(1, ...cells.map((c) => n(c.amount) ?? 0));
  return (
    <div className="overflow-x-auto scrollbar-thin">
      <table className="w-full min-w-[420px] border-separate border-spacing-1.5 text-xs">
        <thead>
          <tr>
            <th />
            {months.map((m) => <th key={s(m.month)} className="px-1 pb-1 font-semibold text-muted-foreground">{monthLabel(m.month)}</th>)}
            <th className="px-1 pb-1 text-right font-semibold text-muted-foreground">Total</th>
          </tr>
        </thead>
        <tbody>
          {platforms.map((p, i) => (
            <tr key={s(p.platform)}>
              <td className="whitespace-nowrap pr-2 font-semibold"><span className="mr-1.5 inline-block size-2 rounded-full" style={{ background: PALETTE[i % PALETTE.length] }} />{s(p.platform)}</td>
              {months.map((m) => {
                const v = get(s(p.platform), s(m.month));
                const k = v / max;
                return (
                  <td key={s(m.month)} title={`${s(p.platform)} · ${monthLabel(m.month)}: ${money(v, currency)}`} className="h-11 min-w-[72px] rounded-lg text-center font-semibold tabular"
                    style={{ background: `color-mix(in oklab, ${PALETTE[i % PALETTE.length]} ${Math.round(10 + k * 78)}%, var(--muted))`, color: k > 0.5 ? "white" : undefined }}>
                    {v ? money(v, currency, true) : "—"}
                  </td>
                );
              })}
              <td className="pl-2 text-right font-bold tabular">{money(n(p.amount), currency, true)}</td>
            </tr>
          ))}
          <tr>
            <td className="pr-2 pt-1 text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">Month total</td>
            {months.map((m) => <td key={s(m.month)} className="pt-1 text-center font-bold tabular">{money(n(m.amount), currency, true)}</td>)}
            <td className="pl-2 pt-1 text-right font-bold tabular brand-text">{money(platforms.reduce((a, p) => a + (n(p.amount) ?? 0), 0), currency, true)}</td>
          </tr>
        </tbody>
      </table>
    </div>
  );
}

/** Seasonality timeline: every event's buying window laid over the campaign period. */
function Timeline({ events, start, end }: { events: Rec[]; start: string; end: string }) {
  const a = day(start), b = day(end);
  if (!Number.isFinite(a) || !Number.isFinite(b) || b <= a) return null;
  const pos = (iso: unknown) => Math.min(100, Math.max(0, ((day(s(iso)) - a) / (b - a)) * 100));
  const ticks: { at: number; label: string }[] = [];
  for (let d = new Date(a); d.getTime() <= b; d = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1))) ticks.push({ at: ((d.getTime() - a) / (b - a)) * 100, label: d.toLocaleString("en-GB", { month: "short", timeZone: "UTC" }) });
  return (
    <div>
      <div className="sm:grid sm:grid-cols-[minmax(0,15rem)_1fr] sm:gap-x-3">
        <div className="hidden sm:block" />
        <div className="relative h-6 text-[11px] font-semibold text-muted-foreground">
          {ticks.map((t) => <span key={t.at} className="absolute top-0 border-l pl-1.5" style={{ left: `${t.at}%` }}>{t.label}</span>)}
        </div>
      </div>
      <div className="space-y-2">
        {events.map((e, i) => {
          const l = pos(e.window_start), r = pos(e.window_end);
          const unsure = s(e.confidence) === "to_confirm", season = s(e.confidence) === "season";
          const rel = n(e.relevance) ?? 0;
          const color = rel >= 1 ? "var(--c2)" : rel >= 0.5 ? "var(--c4)" : "var(--c6)";
          return (
            <div key={i} className="sm:grid sm:grid-cols-[minmax(0,15rem)_1fr] sm:items-center sm:gap-x-3" title={s(e.effect)}>
              <div className="mb-1 flex items-baseline gap-2 sm:mb-0 sm:block">
                <p className="truncate text-xs font-semibold">{s(e.name)}</p>
                <p className="shrink-0 text-[11px] text-muted-foreground tabular">
                  {unsure ? <span className="font-semibold text-amber-600 dark:text-amber-400">date to confirm</span> : season ? "indicative season" : s(e.date_label).split(" to ").map(dshort).join(" – ")}
                  <span style={{ color }}> · +{Math.round((n(e.cpm_uplift) ?? 0) * (0.5 + 0.5 * rel) * 100)}% CPM</span>
                </p>
              </div>
              <div className="relative h-7 rounded-lg bg-muted/60">
                {ticks.map((t) => <span key={t.at} className="absolute inset-y-0 border-l border-dashed border-border" style={{ left: `${t.at}%` }} />)}
                <div className={cn("absolute inset-y-1 rounded-md", unsure && "border-2 border-dashed")} style={{ left: `${l}%`, width: `${Math.max(1.5, r - l)}%`, background: unsure ? `color-mix(in oklab, ${color} 22%, transparent)` : season ? `repeating-linear-gradient(135deg, color-mix(in oklab, ${color} 45%, transparent) 0 6px, color-mix(in oklab, ${color} 22%, transparent) 6px 12px)` : color, borderColor: color }} />
              </div>
            </div>
          );
        })}
      </div>
      <div className="mt-3 flex flex-wrap gap-x-4 gap-y-1 text-[11px] text-muted-foreground">
        <span><i className="mr-1 inline-block size-2 rounded-sm" style={{ background: "var(--c2)" }} />High relevance to the category</span>
        <span><i className="mr-1 inline-block size-2 rounded-sm" style={{ background: "var(--c6)" }} />General retail effect</span>
        <span><i className="mr-1 inline-block size-2 rounded-sm border border-dashed" style={{ borderColor: "var(--c2)" }} />Date to confirm — approximate window</span>
        <span><i className="mr-1 inline-block size-2 rounded-sm" style={{ background: "repeating-linear-gradient(135deg, var(--c2) 0 2px, transparent 2px 4px)" }} />Season — no single date</span>
        <span>Uplifts are assumed planning factors.</span>
      </div>
    </div>
  );
}

export default function View({ output }: { output: Record<string, unknown>; campaignId: string }) {
  const o = rec(output);
  const [open, setOpen] = React.useState<string | null>(null);
  const byP = arr(o.by_platform), byMed = arr(o.by_medium), byMonth = arr(o.by_month), cells = arr(o.by_platform_month), season = arr(o.seasonality), funnel = arr(o.funnel);
  if (!byP.length) return null;
  const currency = s(o.currency) || "INR";
  const total = n(o.total);
  const period = rec(o.period), reserve = rec(o.reserve);
  const warnings = strs(o.warnings), assumptions = strs(o.assumptions), risks = strs(o.risks);
  const maxMed = Math.max(1, ...byMed.map((m) => n(m.amount) ?? 0));

  return (
    <div className="space-y-5">
      <div className="mesh rounded-2xl border p-4 sm:p-5">
        <div className="flex flex-wrap items-center gap-2">
          <Badge variant="brand"><Sparkles />Deterministic allocator</Badge>
          <Badge variant="outline"><CalendarDays />{dshort(period.start)} → {dshort(period.end)} · {fmtInt(n(period.days))} days</Badge>
          <Badge variant="outline">Objective read as {s(o.objective_type).replace("_", "-")}</Badge>
          <Badge variant={o.user_split ? "info" : "muted"}>{o.user_split ? "Monthly split kept as typed in the brief" : "Monthly split computed from days × season"}</Badge>
        </div>
        <div className="mt-4 grid grid-cols-2 gap-3 lg:grid-cols-5">
          <Kpi icon={Wallet} label="Budget" value={money(total, currency, true)} sub="Amounts add up exactly" color="var(--c1)" />
          <Kpi icon={PieIcon} label="Platforms" value={fmtInt(byP.length)} sub={`${fmtInt(byMed.length)} mediums`} color="var(--c2)" />
          <Kpi icon={CalendarClock} label="Months" value={fmtInt(byMonth.length)} sub={`${fmtInt(season.length)} seasonal events`} color="var(--c3)" />
          <Kpi icon={FlaskConical} label="Test & learn" value={money(n(reserve.amount), currency, true)} sub={`${pct(n(reserve.share), 0)} of each platform`} color="var(--c5)" />
          <Kpi icon={AlertTriangle} label="Warnings" value={fmtInt(warnings.length)} sub={warnings.length ? "Minimum viable budget" : "Every medium is viable"} color={warnings.length ? "var(--c4)" : "var(--c5)"} />
        </div>
      </div>

      <div className="grid grid-cols-1 gap-5 lg:grid-cols-5">
        <Section className="lg:col-span-2" title="Platform split" icon={PieIcon} color="var(--c1)" description="Share of the total budget.">
          <Donut data={byP.map((p) => ({ label: s(p.platform), value: n(p.amount) ?? 0 }))} unit={currency === "INR" ? "₹" : ""} height={200} />
        </Section>
        <Section className="lg:col-span-3" title="Why each platform gets its share" icon={ListChecks} color="var(--c2)" description="Objective fit (assumed) × own measured efficiency (observed) × competitor presence (estimated).">
          <ul className="space-y-2">
            {byP.map((p, i) => {
              const id = s(p.platform), isOpen = open === id;
              return (
                <li key={id} className="rounded-xl border">
                  <button type="button" onClick={() => setOpen(isOpen ? null : id)} className="flex w-full cursor-pointer items-center gap-3 p-3 text-left" aria-expanded={isOpen}>
                    <span className="size-2.5 shrink-0 rounded-full" style={{ background: PALETTE[i % PALETTE.length] }} />
                    <span className="min-w-0 flex-1">
                      <span className="block font-semibold">{id}</span>
                      <span className="block truncate text-[11px] text-muted-foreground">{strs(p.mediums).join(" · ")}</span>
                    </span>
                    <BasisBadge basis={p.basis} />
                    <span className="shrink-0 text-right">
                      <span className="block font-display font-bold tabular">{money(n(p.amount), currency, true)}</span>
                      <span className="block text-[11px] text-muted-foreground tabular">{pct(n(p.share), 1)}</span>
                    </span>
                  </button>
                  <div className={cn("px-3 pb-3 text-sm leading-relaxed text-muted-foreground", !isOpen && "line-clamp-2")}>
                    {s(p.why)}{isOpen && p.strategist_note ? <span className="mt-1.5 block text-foreground">{s(p.strategist_note)}</span> : null}
                    {isOpen ? <span className="mt-1.5 block text-xs">Test-and-learn reserve inside this amount: <b className="tabular text-foreground">{money(n(p.test_reserve), currency)}</b></span> : null}
                  </div>
                </li>
              );
            })}
          </ul>
        </Section>
      </div>

      <Section title="Medium split" icon={Layers} color="var(--c3)" description="Each bar is a medium's budget; the factors that produced it are beside it.">
        <ul className="space-y-2">
          {byMed.map((m, i) => {
            const st = STAGE[s(m.stage)] ?? STAGE.mid;
            return (
              <li key={i} className="rounded-xl border p-3" title={s(m.why)}>
                <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                  <p className="min-w-0 basis-full truncate text-sm font-semibold sm:flex-1 sm:basis-0">{s(m.medium)} <span className="font-normal text-muted-foreground">· {s(m.platform)}</span></p>
                  <Badge variant="outline" style={{ borderColor: st.color, color: st.color }}>{st.label}</Badge>
                  <BasisBadge basis={m.basis} />
                  <p className="font-display text-sm font-bold tabular">{money(n(m.amount), currency, true)} <span className="text-xs font-medium text-muted-foreground">{pct(n(m.share), 1)}</span></p>
                </div>
                <div className="mt-2 h-2 rounded-full bg-muted">
                  <div className="h-full rounded-full" style={{ width: `${Math.max(1.5, ((n(m.amount) ?? 0) / maxMed) * 100)}%`, background: `linear-gradient(90deg, ${st.color}, var(--c2))` }} />
                </div>
                <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-[11px] text-muted-foreground tabular">
                  <span>Fit {s(m.affinity)}/10</span>
                  <span>Own efficiency ×{n(m.efficiency)?.toFixed(2) ?? "—"}</span>
                  <span>Competitor ×{n(m.competitor)?.toFixed(2) ?? "—"}</span>
                  <span>Own CPL {rec(m.own).cpl != null ? money(n(rec(m.own).cpl), currency) : "no history"}</span>
                  {m.capped ? <span className="font-semibold text-amber-600 dark:text-amber-400">capped at 45%</span> : null}
                </div>
                {m.warning ? <p className="mt-2 flex gap-1.5 rounded-lg bg-amber-500/10 p-2 text-xs text-amber-800 dark:text-amber-200"><AlertTriangle className="mt-0.5 size-3.5 shrink-0" />{s(m.warning)}</p> : null}
              </li>
            );
          })}
        </ul>
      </Section>

      <div className="grid grid-cols-1 gap-5 lg:grid-cols-5">
        <Section className="lg:col-span-3" title="Platform × month" icon={CalendarDays} color="var(--c1)" description="Upper funnel is front-loaded, lower funnel back-loaded; every row and column adds up exactly.">
          <Matrix platforms={byP} months={byMonth} cells={cells} currency={currency} />
        </Section>
        <Section className="lg:col-span-2" title="Funnel split" icon={Filter} color="var(--c5)" description="Against a guideline for this objective (assumed).">
          <div className="flex h-9 overflow-hidden rounded-xl">
            {funnel.filter((f) => (n(f.share) ?? 0) > 0).map((f) => (
              <div key={s(f.stage)} className="grid place-items-center text-xs font-bold text-white tabular" style={{ width: `${(n(f.share) ?? 0) * 100}%`, background: STAGE[s(f.stage)]?.color }} title={`${STAGE[s(f.stage)]?.label}: ${money(n(f.amount), currency)}`}>
                {(n(f.share) ?? 0) >= 0.08 ? pct(n(f.share), 0) : ""}
              </div>
            ))}
          </div>
          <ul className="mt-3 space-y-2.5 text-sm">
            {funnel.map((f) => (
              <li key={s(f.stage)}>
                <div className="flex items-center gap-2">
                  <span className="size-2.5 rounded-full" style={{ background: STAGE[s(f.stage)]?.color }} />
                  <span className="font-semibold">{STAGE[s(f.stage)]?.label ?? s(f.stage)}</span>
                  <span className="ml-auto tabular">{money(n(f.amount), currency, true)} · {pct(n(f.share), 0)} <span className="text-muted-foreground">/ guide {pct(n(f.guide_share), 0)}</span></span>
                </div>
                <p className="pl-[18px] text-[11px] text-muted-foreground">{strs(f.mediums).join(", ") || "No medium selected at this stage"}{f.note ? ` — ${s(f.note)}` : ""}</p>
              </li>
            ))}
          </ul>
        </Section>
      </div>

      <Section title="Months and what drives them" icon={CalendarClock} color="var(--c4)" description={s(o.split_source) ? `Monthly split: ${s(o.split_source)}.` : undefined}>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-3">
          {byMonth.map((m) => (
            <div key={s(m.month)} className="rounded-xl border p-3">
              <div className="flex items-baseline justify-between gap-2">
                <p className="font-display font-bold">{monthLabel(m.month)}</p>
                <p className="font-display text-lg font-bold tabular">{money(n(m.amount), currency, true)}</p>
              </div>
              <div className="relative mt-2 h-2 rounded-full bg-muted">
                <div className="h-full rounded-full brand-gradient" style={{ width: `${Math.min(100, (n(m.weight) ?? 0) * 100)}%` }} />
                <span className="absolute -inset-y-1 w-0.5 rounded bg-foreground" style={{ left: `${Math.min(100, (n(m.suggested_weight) ?? 0) * 100)}%` }} title="Seasonal suggestion" />
              </div>
              <p className="mt-1.5 text-[11px] text-muted-foreground tabular">{pct(n(m.weight), 0)} of budget · season suggests {pct(n(m.suggested_weight), 0)} · auction index ×{n(m.cpm_index)?.toFixed(2) ?? "—"}</p>
              <div className="mt-2 flex flex-wrap gap-1">
                {strs(m.events).length ? strs(m.events).map((e) => <Badge key={e} variant={/confirm/i.test(e) ? "warning" : "default"}>{e.replace(/\s*\(season.*\)/, "").replace(/\(date to confirm.*\)/, "· date to confirm")}</Badge>) : <Badge variant="muted">No listed event</Badge>}
              </div>
              {m.comment ? <p className="mt-2 text-xs leading-relaxed text-muted-foreground">{s(m.comment)}</p> : null}
            </div>
          ))}
        </div>
      </Section>

      <Section title="Seasonality timeline" icon={CalendarDays} color="var(--c2)" description="Festivals and retail events inside the campaign period, drawn as the window in which buying and auction pressure build.">
        {season.length ? <Timeline events={season} start={s(period.start)} end={s(period.end)} /> : <p className="text-sm text-muted-foreground">No listed festival or retail event falls inside the campaign period.</p>}
      </Section>

      {warnings.length > 0 && (
        <Section title="Warnings" icon={AlertTriangle} color="var(--c4)" description="Resolve these before launch.">
          <ul className="space-y-2">{warnings.map((w, i) => <li key={i} className="flex gap-2 rounded-xl bg-amber-500/10 p-3 text-sm leading-relaxed"><AlertTriangle className="mt-0.5 size-4 shrink-0 text-amber-600 dark:text-amber-400" />{w}</li>)}</ul>
        </Section>
      )}

      <div className="grid grid-cols-1 gap-5 lg:grid-cols-2">
        <Section title="Assumptions" icon={ListChecks} color="var(--c6)"><PointList items={assumptions} color="var(--c6)" empty="No assumptions recorded." /></Section>
        <Section title="Risks" icon={ShieldAlert} color="var(--c7)"><PointList items={risks} color="var(--c7)" empty="No risks flagged by the allocator." /></Section>
      </div>
    </div>
  );
}
