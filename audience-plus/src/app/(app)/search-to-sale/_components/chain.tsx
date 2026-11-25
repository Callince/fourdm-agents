"use client";
import * as React from "react";
import { ArrowDown, ArrowRight, Eye, Handshake, MapPinned, Search, UserPlus } from "lucide-react";
import { Card } from "@/components/ui/card";
import { Tip } from "@/components/ui/tooltip";
import { cn, compact, fmt } from "@/lib/utils";
import type { ChainStep, Hop } from "@/server/s2s/types";
import { ACCENT, SectionTitle, daysTxt, lagTxt, pTxt, rTxt, type S2SResponse } from "./shared";

const ICON: Record<ChainStep["key"], React.ComponentType<{ className?: string; style?: React.CSSProperties }>> = {
  visibility: Eye,
  research: Search,
  intent: MapPinned,
  lead: UserPlus,
  deal: Handshake,
};

function HopBadge({ hop, vertical }: { hop: Hop | undefined; vertical?: boolean }) {
  const Arrow = vertical ? ArrowDown : ArrowRight;
  if (!hop) return <Arrow className="size-4 text-muted-foreground" />;
  const series = hop.seriesLag != null ? `series lag ${lagTxt(hop.seriesLag)} (r = ${rTxt(hop.r)}, p ${pTxt(hop.p)})` : hop.status === "insufficient" ? "series too short for a lagged read" : null;
  const content = (
    <span className="block space-y-0.5">
      <span className="block font-semibold">{hop.from} → {hop.to}</span>
      {hop.medianDays != null ? (
        <span className="block">Median {daysTxt(hop.medianDays)} per buyer (middle half {daysTxt(hop.p25Days)}–{daysTxt(hop.p75Days)}, {hop.n} buyers)</span>
      ) : (
        <span className="block">No per-buyer timing for this hop</span>
      )}
      {series && <span className="block opacity-80">Weekly {series}</span>}
    </span>
  );
  return (
    <Tip content={content}>
      <button type="button" className={cn("flex items-center gap-1.5 rounded-full border bg-card px-2.5 py-1 text-[11px] font-semibold tabular shadow-sm transition hover:border-foreground/30", vertical ? "" : "flex-col gap-0.5 rounded-xl px-2 py-1.5")}>
        <Arrow className="size-3.5" style={{ color: ACCENT }} />
        <span>{hop.medianDays != null ? daysTxt(hop.medianDays) : hop.seriesLag != null ? lagTxt(hop.seriesLag) : "—"}</span>
      </button>
    </Tip>
  );
}

function Node({ s, i }: { s: ChainStep; i: number }) {
  const Icon = ICON[s.key];
  return (
    <div className="flex min-w-0 flex-1 items-center gap-3 rounded-2xl border bg-card p-3.5 lg:flex-col lg:items-start animate-fade-up" style={{ animationDelay: `${i * 60}ms` }}>
      <span className="grid size-10 shrink-0 place-items-center rounded-xl" style={{ background: `color-mix(in oklab, ${ACCENT} ${10 + i * 6}%, transparent)` }}>
        <Icon className="size-5" style={{ color: ACCENT }} />
      </span>
      <div className="min-w-0">
        <p className="text-[12px] font-semibold uppercase tracking-wider text-muted-foreground">{s.label}</p>
        <p className="font-display text-xl font-bold tabular">{s.value == null ? "—" : s.value >= 10000 ? compact(s.value) : fmt(s.value, s.value % 1 ? 1 : 0)}</p>
        <p className="truncate text-xs text-muted-foreground" title={s.note}>{s.unit ? `${s.unit} · ` : ""}{s.note}</p>
      </div>
    </div>
  );
}

export function Chain({ d }: { d: S2SResponse }) {
  const { steps, hops } = d.chain;
  const hopTo = (to: string) => hops.find((h) => h.to.toLowerCase() === to && h.from !== "Search");
  const s2l = hops.find((h) => h.from === "Search");
  const l2d = hops.find((h) => h.from === "Lead");
  return (
    <Card>
      <SectionTitle
        title="The search-to-sale chain"
        sub={
          <>
            Visibility → on-site research → dealer intent → lead → closed deal. Buyers took a median <b className="text-foreground">{daysTxt(s2l?.medianDays)}</b> from their first organic-search visit to the lead, and{" "}
            <b className="text-foreground">{daysTxt(l2d?.medianDays)}</b> from lead to close.
          </>
        }
        info="Counts cover the first-party window (organic-search sessions, intent sessions by those researchers, leads and dealer-confirmed closed deals). Hop timings are exact medians per buyer from identity-linked sessions; hover a hop for the weekly series lag."
      />
      <div className="px-5 pb-5">
        <div className="flex flex-col items-stretch gap-2 lg:flex-row lg:items-center">
          {steps.map((s, i) => (
            <React.Fragment key={s.key}>
              {i > 0 && (
                <div className="flex justify-center">
                  <span className="lg:hidden"><HopBadge hop={hopTo(s.key)} vertical /></span>
                  <span className="hidden lg:block"><HopBadge hop={hopTo(s.key)} /></span>
                </div>
              )}
              <Node s={s} i={i} />
            </React.Fragment>
          ))}
        </div>
      </div>
    </Card>
  );
}
