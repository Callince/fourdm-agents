"use client";
import * as React from "react";
import Link from "next/link";
import { ArrowRight, Filter, HeartHandshake, IndianRupee, Loader2, MessagesSquare, Route, Sparkles } from "lucide-react";
import { Card, CardContent } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { ErrorState, LoadingBlock, NothingYet } from "@/components/ui/states";
import { useApi } from "@/lib/api";
import { MeasureBar, periodLabel, useMeasure } from "@/lib/period";
import type { Basis, Delta, Period } from "@/lib/measure";
import { BasisBadge, DeltaChip, WaitingCard, type Missing } from "@/components/measure/perf/ui";
import { CardLabel, KpiTile } from "@/components/measure/card";
import { useIsClient } from "@/components/shell/app-shell";
import { ago, cardMode, cn, num } from "@/lib/utils";

export type Tile = { key: string; label: string; unit: "money" | "int" | "pct" | "score" | "num" | "x"; delta: Delta; good: "up" | "down" | "none"; basis?: Basis; note?: string };
export type Group = { key: string; part: 1 | 2 | 3; title: string; href: string; accent: string; tiles: Tile[]; note?: string; band?: { label: string; tone: string; read: string } | null; error?: string };
type Payload = {
  campaign: { id: string; name: string; brand: string; is_demo: boolean; currency: string }; period: Period; compare: Period | null; groups: Group[];
  council: { id: string; headline: string; findings: { title: string; kind: string; agree: number; of: number }[]; mode: "council" | "rules"; created_at: string } | null;
};
export const PARTS: Record<1 | 2 | 3, { title: string; sub: string }> = {
  1: { title: "Part 1 · Performance", sub: "What ran, where, what it cost and how far it filled the audience funnel" },
  2: { title: "Part 2 · Website audience", sub: "How people move on the site, who they are, and how connected they are to the brand" },
  3: { title: "Part 3 · Organic search", sub: "What SEO achieved in the period and what it did for the brand" },
};
/** A reach estimate is a floor ("≥ 2.2M"); every other figure in the app-wide number style. */
export const val = (t: Tile, currency: string) => num(t.delta.now, t.unit, { currency, short: true, bound: t.key === "reach" && t.basis === "estimated" ? "floor" : undefined });

type Cell = { kind: "value"; t: Tile } | { kind: "waiting"; label: string; missing: Missing };
/** The comparison period's figure, in the tile's own format. */
const was = (t: Tile, currency: string) => (t.delta.before == null ? null : num(t.delta.before, t.unit, { currency, short: true }));
/** The four figures above the parts: group key, tile key, short label, icon. */
const HEADLINE = [["perf", "spend", "Spend", IndianRupee], ["funnel", "reach", "People reached", Filter], ["site", "sessions", "Sessions", Route], ["brand", "brand_connect", "Brand connect score", HeartHandshake]] as const;
const withQ = (href: string, q: string) => `${href}${href.includes("?") ? "&" : "?"}${q}`;

/** The line under an Overview group. A client reads only the band's read: the server's note is often the reason a figure
 *  is missing, which the card rule keeps from clients. Staff never read a reason a waiting cell already says. */
export function groupNote(g: { band?: { read?: string | null } | null; note?: string | null }, client: boolean, reasons: string[]): string | null {
  if (g.band?.read) return g.band.read;
  if (client || !g.note || reasons.includes(g.note)) return null;
  return g.note;
}

/** The whole brand on one screen for the chosen period: every module's headline figures, grouped by the three parts. */
export function Scorecard() {
  const m = useMeasure();
  const state = useApi<Payload>(m.campaign ? m.withP("/api/measure/overview") : null);
  const client = useIsClient();
  if (!m.campaign) return null;
  const d = state.data;
  const missingFor = (g: Group, t: Tile): Missing => g.key === "funnel" && (t.key === "available" || t.key === "fill")
    ? { reason: "No audience sizes in the plan yet", action: { label: "Add audience sizes", href: withQ(m.href("/funnel"), "plan=edit") } }
    : { reason: "Not measured for this period" };
  // Clients see only figures; staff see each missing figure once per reason, with its fix.
  const cellsOf = (g: Group): Cell[] => {
    const cells: Cell[] = [], byReason = new Map<string, Extract<Cell, { kind: "waiting" }>>();
    for (const t of g.tiles.slice(0, 6)) {
      const mode = cardMode(t.delta.now, client);
      if (mode === "value") cells.push({ kind: "value", t });
      else if (mode === "waiting") {
        const missing = missingFor(g, t), prev = byReason.get(missing.reason);
        if (prev) prev.label += ` · ${t.label}`;
        else { const c = { kind: "waiting" as const, label: t.label, missing }; byReason.set(missing.reason, c); cells.push(c); }
      }
    }
    return cells;
  };
  const shown = (g: Group) => !client || (!g.error && cellsOf(g).length > 0);
  const tileOf = (g: string, k: string) => d?.groups.find((x) => x.key === g && !x.error)?.tiles.find((t) => t.key === k);
  const nothing = !!d && client && !d.council && !d.groups.some(shown);
  return (
    <section className="space-y-5">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <h2 className="font-display text-xl font-bold">Brand scorecard</h2>
          <p className="text-sm text-muted-foreground">{m.period ? periodLabel(m.period) : ""}{m.compare ? ` · against ${periodLabel(m.compare)}` : ""}
            {state.loading && <span className="ml-2 inline-flex items-center gap-1 align-middle text-xs text-primary" aria-live="polite"><Loader2 className="size-3.5 animate-spin" /> Loading figures for this period…</span>}</p>
        </div>
        <MeasureBar m={m} />
      </div>
      {/* A changed period loads afresh: the old period's figures never sit under the new period's label. */}
      {state.loading ? <LoadingBlock rows={6} /> : state.error && !d ? <ErrorState error={state.error} onRetry={state.reload} /> : d ? (
        <>
          {nothing && <NothingYet />}
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
            {HEADLINE.map(([g, k, label, Icon]) => {
              const t = tileOf(g, k), group = d.groups.find((x) => x.key === g);
              const observed = !t?.basis || t.basis === "observed";
              return <KpiTile key={k} label={label} opens={{ m, k: `${g}.${k}` }} was={t && was(t, d.campaign.currency)}
                value={t && t.delta.now != null ? val(t, d.campaign.currency) : null} delta={t && observed ? t.delta : undefined} good={t?.good}
                icon={Icon} color={group?.accent ?? "var(--c1)"} basis={t?.basis} note={t?.note} />;
            })}
          </div>
          {(!client || d.council) && <Card className="overflow-hidden border-0 text-white shadow-lg" style={{ background: "linear-gradient(135deg, var(--m-settings), var(--m-overview))" }}>
            <CardContent className="flex flex-col gap-4 p-5 sm:flex-row sm:items-center sm:justify-between">
              <div className="min-w-0">
                <p className="flex items-center gap-2 text-xs font-semibold text-white/85"><Sparkles className="size-4" /> Insight council{d.council ? ` · ${d.council.mode === "council" ? "read by the panel" : "read by rules"} ${ago(d.council.created_at)}` : ""}</p>
                <p className="mt-1.5 font-display text-xl font-bold leading-snug sm:text-2xl">{d.council ? d.council.headline : "No council read of this period yet"}</p>
                {d.council ? (
                  <ul className="mt-2 space-y-1 text-sm text-white/90">{d.council.findings.map((f, i) => <li key={i}>• {f.title}{f.of > 0 ? ` (${f.agree} of ${f.of} analysts)` : ""}</li>)}</ul>
                ) : <p className="mt-1 text-sm text-white/85">Several models from different labs read these figures and say what they mean, with every number checked.</p>}
              </div>
              <Button asChild variant="secondary" className="shrink-0"><Link href={m.href("/insights")}><MessagesSquare /> {d.council ? "Open the full read" : "Convene the council"}</Link></Button>
            </CardContent>
          </Card>}
          {([1, 2, 3] as const).map((p) => {
            const groups = d.groups.filter((g) => g.part === p && shown(g));
            if (!groups.length) return null;
            return (
            <div key={p} className="space-y-3">
              <div><h3 className="font-display text-base font-bold">{PARTS[p].title}</h3><p className="text-xs text-muted-foreground">{PARTS[p].sub}</p></div>
              <div className="grid gap-3 xl:grid-cols-2">
                {groups.map((g, gi) => {
                  const cells = cellsOf(g);
                  // No blank boxes: two or four figures sit in pairs, others in threes, and the last row stretches.
                  const basis = cells.length === 1 ? "basis-full" : cells.length === 2 || cells.length === 4 ? "basis-1/2" : "basis-1/3";
                  return (
                  <Card key={g.key} className={cn("overflow-hidden", groups.length % 2 === 1 && gi === groups.length - 1 && "xl:col-span-2")}>
                    <CardContent className="p-0">
                      <Link href={m.href(g.href)} className="group flex items-center justify-between gap-2 border-b px-4 py-3 hover:bg-muted/50">
                        <span className="flex items-center gap-2 font-display text-sm font-bold"><span className="size-2.5 rounded-full" style={{ background: g.accent }} />{g.title}
                          {g.band && <Badge variant={g.band.tone === "good" ? "success" : g.band.tone === "bad" ? "danger" : "warning"}>{g.band.label}</Badge>}</span>
                        <ArrowRight className="size-4 text-muted-foreground transition group-hover:translate-x-0.5" />
                      </Link>
                      {g.error ? <p className="px-4 py-4 text-sm text-muted-foreground">Could not be measured for this period: {g.error}</p> : cells.length === 0 ? <p className="px-4 py-4 text-sm text-muted-foreground">{g.note || "Nothing measured for this period."}</p> : (
                        <dl className="-mb-px -mr-px flex flex-wrap">
                          {cells.map((c, ci) => (
                            <div key={c.kind === "value" ? c.t.key : `wait${ci}`} className={cn("group relative min-w-[9.5rem] flex-1 border-b border-r", c.kind === "value" && "transition hover:bg-muted/50", basis)}>
                              {c.kind === "waiting" ? <WaitingCard dense label={c.label} missing={c.missing} /> : (
                                <div className="min-w-0 px-4 py-3">
                                  <dt><CardLabel label={c.t.label} value={val(c.t, d.campaign.currency)} delta={c.t.delta} good={c.t.good} opens={{ m, k: `${g.key}.${c.t.key}` }} /></dt>
                                  <dd className="mt-1 whitespace-nowrap font-display text-xl font-bold tabular">{val(c.t, d.campaign.currency)}</dd>
                                  <dd className="mt-0.5 flex min-h-4 flex-wrap items-center gap-x-1.5 text-xs text-muted-foreground">{c.t.delta.before != null && <><DeltaChip d={c.t.delta} good={c.t.good} compactText /><span className="whitespace-nowrap tabular">from {was(c.t, d.campaign.currency)}</span></>}{c.t.basis && c.t.basis !== "observed" && <span className="relative z-10"><BasisBadge basis={c.t.basis} note={c.t.note} /></span>}</dd>
                                </div>
                              )}
                            </div>
                          ))}
                        </dl>
                      )}
                      {!g.error && cells.length > 0 && (() => { const note = groupNote(g, client, cells.flatMap((c) => (c.kind === "waiting" ? [c.missing.reason] : []))); return note && <p className="border-t px-4 py-2.5 text-xs text-muted-foreground">{note}</p>; })()}
                    </CardContent>
                  </Card>
                  );
                })}
              </div>
            </div>
            );
          })}
        </>
      ) : null}
    </section>
  );
}
