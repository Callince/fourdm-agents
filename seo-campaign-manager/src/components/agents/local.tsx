"use client";
import * as React from "react";
import { FileWarning, Grid3x3, MapPin, MapPinned, Medal, Star, Store, Trophy } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/table";
import { cn } from "@/lib/utils";
import { ActionsCard, BasisBadge, CoverageCard, Empty, Kpi, Meter, NarrativeCard, Scroll, Section, arr, n, num, rec, s, share, strs } from "./algorithms";

const COMP: [string, string, string][] = [["pack", "Local pack", "var(--c1)"], ["rank", "Map rank", "var(--c6)"], ["reviews", "Reviews", "var(--c4)"], ["rating", "Rating", "var(--c5)"], ["pages", "Pages", "var(--c3)"], ["citations", "Citations", "var(--c8)"]];
const rankTone = (r: number | null, pack: unknown) => (r == null ? "bg-rose-500/20 text-rose-800 dark:text-rose-100" : pack === true || r <= 3 ? "bg-emerald-500/25 text-emerald-800 dark:text-emerald-200" : r <= 7 ? "bg-amber-500/25 text-amber-800 dark:text-amber-200" : "bg-rose-500/12 text-rose-700 dark:text-rose-200");

/** Agent 10 — Location SEO. Scorecard against competitors and the category average; every step is a recommendation. */
export default function View({ output: o }: { output: Record<string, unknown>; campaignId: string }) {
  const locations = arr(o.locations), card = arr(o.scorecard), grid = arr(o.grid), services = strs(o.services);
  const avg = rec(o.category_avg), w = rec(o.weights);
  const me = card.find((c) => c.is_brand === true);
  const has = o.has_data === true;
  const lead = [...card].filter((c) => c.is_brand !== true && n(c.score) != null).sort((a, b) => (n(b.score) ?? 0) - (n(a.score) ?? 0))[0];
  const inPack = locations.filter((l) => (n(l.pack_presence) ?? 0) > 0).length;
  const cell = (loc: string, kw: string) => grid.find((g) => g.location === loc && g.keyword === kw);
  return (
    <div className="space-y-4">
      <div className="grid grid-cols-2 gap-3 xl:grid-cols-5">
        <Kpi icon={Trophy} label="Location score" value={num(me?.score, 1)} sub={has ? "out of 100" : "not measured"} color="var(--c1)" />
        <Kpi icon={Medal} label="Category average" value={num(avg.score, 1)} sub={n(avg.entities) ? `${num(avg.entities)} competitors` : undefined} color="var(--c6)" />
        <Kpi icon={Store} label="Strongest competitor" value={lead ? num(lead.score, 1) : "—"} sub={lead ? s(lead.entity) : undefined} color="var(--c2)" />
        <Kpi icon={MapPinned} label="Locations in a local pack" value={has ? `${inPack} / ${locations.length}` : "—"} sub={`${services.length} services checked`} color="var(--c5)" />
        <Kpi icon={FileWarning} label="Locations without a page" value={locations.some((l) => l.has_page != null) ? arr(o.missing_pages).length : "—"} sub={locations.some((l) => l.has_page != null) ? "from the site crawl" : "crawl has not run"} color="var(--c7)" />
      </div>
      <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">{has ? <BasisBadge basis={o.basis} /> : <Badge variant="muted">Local results not read</Badge>}<span>A results-page snapshot per city and service. The app only recommends — it never edits a Business Profile or replies to a review.</span></div>
      <NarrativeCard o={o} color="var(--c5)" />
      {card.length > 0 && (
        <Section title="Scorecard: brand vs competitors vs category average" icon={Trophy} color="var(--c1)"
          description={`Each component is 0–100; the score is their weighted mean (${COMP.filter(([k]) => (n(w[k]) ?? 0) > 0).map(([k, l]) => `${l.toLowerCase()} ${num(w[k])}`).join(", ")}). “—” = not measured and given no weight.`}>
          <Scroll><Table>
            <THead><TR><TH>Entity</TH><TH className="text-right">Score</TH>{COMP.map(([k, l]) => <TH key={k}>{l}</TH>)}</TR></THead>
            <TBody>
              {card.map((c) => { const comp = rec(c.components); return <TR key={s(c.entity)} className={cn(c.is_brand === true && "bg-primary/5")}><TD className={cn("font-medium", c.is_brand === true && "font-bold")}>{s(c.entity)}</TD><TD className="text-right font-display text-base font-bold tabular">{num(c.score, 1)}</TD>{COMP.map(([k, , col]) => <TD key={k}><Meter value={comp[k]} color={col} /></TD>)}</TR>; })}
              {n(avg.score) != null && <TR className="border-t-2 text-muted-foreground"><TD className="font-semibold">Category average</TD><TD className="text-right font-display text-base font-bold tabular">{num(avg.score, 1)}</TD>{COMP.map(([k, , col]) => <TD key={k}><Meter value={rec(avg.components)[k]} color={col} /></TD>)}</TR>}
            </TBody>
          </Table></Scroll>
        </Section>
      )}
      {locations.length > 0 ? (
        <Section title="By location" description="Local pack presence, map rank, reviews and whether the site has a page for the city." icon={MapPin} color="var(--c5)">
          <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
            {locations.map((l) => (
              <div key={s(l.location)} className="rounded-2xl border p-4">
                <div className="flex items-start justify-between gap-2"><p className="flex items-center gap-1.5 font-display text-base font-bold"><MapPin className="size-4 text-[var(--c5)]" />{s(l.location)}</p><span className="font-display text-xl font-bold tabular">{num(l.score, 0)}</span></div>
                <dl className="mt-3 grid grid-cols-2 gap-x-3 gap-y-1.5 text-[13px]">
                  <dt className="text-muted-foreground">In the pack</dt><dd className="text-right font-semibold tabular">{share(l.pack_presence)}</dd>
                  <dt className="text-muted-foreground">Avg map rank</dt><dd className="text-right font-semibold tabular">{n(l.avg_rank) == null ? (has ? "not in top 20" : "—") : num(l.avg_rank, 1)}</dd>
                  <dt className="text-muted-foreground">Rating · reviews</dt><dd className="flex items-center justify-end gap-1 font-semibold tabular">{n(l.rating) != null && <Star className="size-3.5 fill-amber-400 text-amber-400" />}{num(l.rating, 1)} · {num(l.reviews)}</dd>
                  <dt className="text-muted-foreground">Location page</dt><dd className="text-right">{l.has_page === true ? <Badge variant="success">Yes</Badge> : l.has_page === false ? <Badge variant="danger">None found</Badge> : <Badge variant="muted">Not checked</Badge>}</dd>
                  <dt className="text-muted-foreground">City queries (90 d)</dt><dd className="text-right font-semibold tabular">{n(l.demand_impressions) == null ? "—" : `${num(l.demand_impressions)} impr.`}</dd>
                </dl>
                {strs(l.gaps).length > 0 && <ul className="mt-3 space-y-1 border-t pt-2 text-xs text-muted-foreground">{strs(l.gaps).map((g, i) => <li key={i} className="flex gap-1.5"><span className="mt-1.5 size-1 shrink-0 rounded-full bg-rose-500" />{g}</li>)}</ul>}
              </div>
            ))}
          </div>
        </Section>
      ) : <Empty>The brief names no cities or areas, so there is no location grid. Add the priority locations to the geography in the brief.</Empty>}
      {grid.length > 0 && (
        <Section title="Location × service grid" description="The brand's rank in the map results and who leads. Green = in the local pack or top 3." icon={Grid3x3} color="var(--c6)">
          <Scroll>
            <table className="w-full border-separate border-spacing-1 text-xs">
              <thead><tr><th />{services.map((k) => <th key={k} className="px-1 font-semibold text-muted-foreground">{k}</th>)}</tr></thead>
              <tbody>{locations.map((l) => (
                <tr key={s(l.location)}><td className="whitespace-nowrap pr-2 font-semibold">{s(l.location)}</td>
                  {services.map((k) => { const g = cell(s(l.location), k), r = g ? n(g.brand_rank) : null; return <td key={k} title={g ? `Pack: ${strs(g.pack).join(", ") || "—"}${n(g.organic_rank) != null ? ` · organic #${num(g.organic_rank)}` : ""}` : ""} className={cn("min-w-[120px] rounded-lg px-2 py-2 text-center", g ? rankTone(r, g.in_pack) : "bg-muted text-muted-foreground")}>{g ? <><b className="tabular">{r == null ? "not in top 20" : `#${r}`}</b>{g.in_pack === true && " · pack"}<span className="block text-[10px] opacity-75">leader: {s(g.leader)}</span></> : "—"}</td>; })}
                </tr>
              ))}</tbody>
            </table>
          </Scroll>
        </Section>
      )}
      {(arr(o.presence_no_visibility).length > 0 || arr(o.missing_pages).length > 0) && (
        <div className="grid gap-4 lg:grid-cols-2">
          <Section title="Present but not visible" description="A location page exists, but the brand is in no local pack there." icon={MapPinned} color="var(--c4)">
            {arr(o.presence_no_visibility).length ? <ul className="space-y-2 text-[13px]">{arr(o.presence_no_visibility).map((p) => <li key={s(p.location)} className="rounded-xl bg-amber-500/10 p-2.5"><b>{s(p.location)}</b> — {s(p.why)}</li>)}</ul> : <Empty>None found.</Empty>}
          </Section>
          <Section title="Demand but no page" description="Cities with no page on the site (from the crawl)." icon={FileWarning} color="var(--c7)">
            {arr(o.missing_pages).length ? <ul className="space-y-2 text-[13px]">{arr(o.missing_pages).map((p) => <li key={s(p.location)} className="rounded-xl bg-rose-500/8 p-2.5"><b>{s(p.location)}</b> — {s(p.why)}{n(p.demand_impressions) ? ` · ${num(p.demand_impressions)} Search Console impressions for city queries in 90 days` : ""}</li>)}</ul> : <Empty>{locations.some((l) => l.has_page != null) ? "Every location has a page." : "Not checked — the site crawl has not run."}</Empty>}
          </Section>
        </div>
      )}
      {strs(o.not_measured).length > 0 && <p className="rounded-xl bg-muted/60 px-3 py-2 text-xs text-muted-foreground"><b className="text-foreground">Not measured:</b> {strs(o.not_measured).join(" · ")}.</p>}
      <ActionsCard o={o} />
      <CoverageCard o={o} />
    </div>
  );
}
