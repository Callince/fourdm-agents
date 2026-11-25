"use client";
import * as React from "react";
import { ArrowUpDown, MapPinned } from "lucide-react";
import { Card } from "@/components/ui/card";
import { Select } from "@/components/ui/form";
import { EmptyState } from "@/components/ui/states";
import { Heatmap } from "@/components/ui/charts";
import { Table, THead, TBody, TR, TH, TD } from "@/components/ui/table";
import { Tip } from "@/components/ui/tooltip";
import { cn, fmt } from "@/lib/utils";
import type { RegionRow, TopicRow } from "@/server/s2s/types";
import { ACCENT, SectionTitle, StatusBadge, indexBg, lagTxt, pTxt, rTxt, type S2SResponse, type Scope } from "./shared";

type SortKey = "index" | "deals" | "yield" | "name";
const sorters: Record<SortKey, (a: RegionRow, b: RegionRow) => number> = {
  index: (a, b) => (b.index ?? -1) - (a.index ?? -1) || b.deals - a.deals,
  deals: (a, b) => b.deals - a.deals,
  yield: (a, b) => (b.yield ?? -1) - (a.yield ?? -1),
  name: (a, b) => a.label.localeCompare(b.label),
};

const abbr = (s: string) => {
  const w = s.split(/\s+/);
  return w.length > 1 ? w.map((x) => x[0]).join("").toUpperCase() : s.slice(0, 3).toUpperCase();
};

export function RegionGrid({ d, scope, pick }: { d: S2SResponse; scope: Scope; pick: (s: Scope) => void }) {
  const [sort, setSort] = React.useState<SortKey>("index");
  const rows = [...d.regions].sort(sorters[sort]);
  return (
    <Card>
      <SectionTitle
        title="By region"
        sub="Each state's own S2S Index across all tracked topics. Tap a tile to explore it."
        info="Tiles are coloured by the S2S Index. Dashed tiles are withheld — too few weeks or closed deals in that state for a lagged read; the tile says what's missing. Yield is exact: closed deals from organic-search buyers per 1,000 organic-search sessions in the state."
        right={
          <div className="flex items-center gap-2">
            <ArrowUpDown className="size-4 text-muted-foreground" />
            <Select aria-label="Sort regions" value={sort} onChange={(e) => setSort(e.target.value as SortKey)} className="h-9 w-44">
              <option value="index">Sort: S2S Index</option>
              <option value="deals">Sort: closed deals</option>
              <option value="yield">Sort: yield</option>
              <option value="name">Sort: name</option>
            </Select>
          </div>
        }
      />
      <div className="px-5 pb-5">
        {!rows.length ? (
          <EmptyState icon={MapPinned} title="No regions tracked" body="Add Indian states in the S2S settings — they should match the region on your leads." />
        ) : (
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-6">
            {rows.map((r) => {
              const active = scope.region === r.label && !scope.topic;
              const withheld = r.index == null;
              return (
                <button
                  key={r.key}
                  type="button"
                  onClick={() => pick({ topic: "", region: r.label })}
                  aria-pressed={active}
                  className={cn(
                    "group relative flex min-h-[112px] flex-col justify-between rounded-2xl border p-3 text-left transition hover:-translate-y-0.5 hover:shadow-md",
                    withheld && "border-dashed bg-muted/30",
                  )}
                  style={{ background: indexBg(r.index), boxShadow: active ? `0 0 0 2px var(--background), 0 0 0 4px ${ACCENT}` : undefined }}
                >
                  <div className="flex items-start justify-between gap-1">
                    <span className="min-w-0">
                      <span className="block truncate text-[13px] font-semibold">{r.label}</span>
                      <span className="block text-[11px] text-muted-foreground">{fmt(r.deals, 1)} deals · {fmt(r.organicSessions)} organic</span>
                    </span>
                    <span className="font-display text-2xl font-bold tabular leading-none">{withheld ? "—" : r.index}</span>
                  </div>
                  <div className="mt-2 flex flex-wrap items-center justify-between gap-1 text-[11px] tabular">
                    {withheld ? (
                      <span className="text-muted-foreground">Needs {[r.needs?.weeks ? `${r.needs.weeks} wks` : "", r.needs?.deals ? `${r.needs.deals} deals` : ""].filter(Boolean).join(" + ") || "more data"}</span>
                    ) : (
                      <span className="font-semibold">{r.status === "significant" ? `leads by ${lagTxt(r.lag)}` : r.status === "emerging" ? `emerging · ${lagTxt(r.lag)}` : "no reliable lead"}</span>
                    )}
                    <span className="text-muted-foreground">yield {r.yield == null ? "—" : fmt(r.yield, 1)}</span>
                  </div>
                </button>
              );
            })}
          </div>
        )}
      </div>
    </Card>
  );
}

export function TopicTable({ d, scope, pick }: { d: S2SResponse; scope: Scope; pick: (s: Scope) => void }) {
  const rows: TopicRow[] = [...d.topics].sort((a, b) => (b.index ?? -1) - (a.index ?? -1) || b.deals - a.deals);
  const max = Math.max(1, ...rows.map((r) => r.index ?? 0));
  return (
    <Card>
      <SectionTitle title="By topic" sub="Deals are attributed to topics by what the buyer researched before the lead." info="A closed deal is split across the tracked topics its buyer read before the lead, in proportion to sessions — so topic deal counts can be fractional." />
      <div className="px-2 pb-3 sm:px-5 sm:pb-5">
        {!rows.length ? (
          <EmptyState title="No topics tracked" body="Add topics and keywords in the S2S settings." />
        ) : (
          <>
            <Table className="min-w-[640px]">
              <THead>
                <TR>
                  <TH>Topic</TH>
                  <TH className="w-40">S2S Index</TH>
                  <TH>Lag</TH>
                  <TH>r</TH>
                  <TH>p</TH>
                  <TH className="text-right">Deals</TH>
                  <TH className="text-right">Yield / 1k</TH>
                  <TH>Status</TH>
                </TR>
              </THead>
              <TBody>
                {rows.map((t) => (
                  <TR key={t.key} onClick={() => pick({ topic: t.label, region: "" })} className={cn("cursor-pointer", scope.topic === t.label && !scope.region && "bg-muted/60")}>
                    <TD>
                      <span className="font-medium">{t.label}</span>
                      <span className="block max-w-[220px] truncate text-[11px] text-muted-foreground" title={t.keywords.join(", ")}>{t.keywords.join(" · ")}</span>
                    </TD>
                    <TD>
                      <div className="flex items-center gap-2">
                        <div className="h-2 flex-1 overflow-hidden rounded-full bg-muted">
                          <div className="h-full rounded-full" style={{ width: `${((t.index ?? 0) / max) * 100}%`, background: ACCENT }} />
                        </div>
                        <span className="w-7 text-right font-semibold tabular">{t.index ?? "—"}</span>
                      </div>
                    </TD>
                    <TD className="tabular">{t.status === "insufficient" ? "—" : lagTxt(t.lag)}</TD>
                    <TD className="tabular">{rTxt(t.r)}</TD>
                    <TD className="tabular">{pTxt(t.p)}</TD>
                    <TD className="text-right tabular">{fmt(t.deals, 1)}</TD>
                    <TD className="text-right tabular">{t.yield == null ? "—" : fmt(t.yield, 1)}</TD>
                    <TD><StatusBadge status={t.status} /></TD>
                  </TR>
                ))}
              </TBody>
            </Table>
          </>
        )}
      </div>
    </Card>
  );
}

export function CellHeatmap({ d, pick }: { d: S2SResponse; pick: (s: Scope) => void }) {
  const topics = Object.keys(d.config.topics);
  const regions = d.config.regions;
  const data = d.cells.map((c) => ({ row: c.topic, col: abbr(c.region!), value: c.index ?? 0 }));
  const readable = d.cells.filter((c) => c.index != null);
  const best = [...readable].filter((c) => c.status === "significant").sort((a, b) => (b.index ?? 0) - (a.index ?? 0)).slice(0, 4);
  return (
    <Card>
      <SectionTitle
        title="Topic × region heatmap"
        sub={`S2S Index per cell. ${readable.length} of ${d.cells.length} cells have enough closed deals for their own read; blank = withheld or 0.`}
        info="Single cells are the noisiest scope — a handful of deals per state and topic. Treat a strong cell as a lead to investigate, and prefer the region and topic reads for decisions."
      />
      <div className="px-5 pb-5">
        {!readable.length ? (
          <EmptyState title="No cell has enough data yet" body={`A cell needs ${d.definition.constants.minWeeks} weeks and ${d.definition.constants.minDealsCell} attributed closed deals. The region and topic reads pool cells and unlock sooner.`} />
        ) : (
          <>
            <Heatmap data={data} rows={topics} cols={regions.map(abbr)} rowKey="row" colKey="col" valueKey="value" />
            <p className="mt-2 text-[11px] leading-relaxed text-muted-foreground">{regions.map((r) => `${abbr(r)} ${r}`).join(" · ")}</p>
            {best.length > 0 && (
              <div className="mt-3 flex flex-wrap items-center gap-2">
                <span className="text-xs font-semibold text-muted-foreground">Strongest cells:</span>
                {best.map((c) => (
                  <Tip key={c.key} content={`r = ${rTxt(c.r)}, p ${pTxt(c.p)} · ${fmt(c.deals, 1)} deals`}>
                    <button type="button" onClick={() => pick({ topic: c.topic!, region: c.region! })} className="rounded-full border px-2.5 py-1 text-xs font-semibold tabular transition hover:brightness-95" style={{ background: indexBg(c.index) }}>
                      {c.topic} · {c.region} — {c.index} @ {lagTxt(c.lag)}
                    </button>
                  </Tip>
                ))}
              </div>
            )}
          </>
        )}
      </div>
    </Card>
  );
}
