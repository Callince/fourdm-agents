"use client";
import * as React from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { toast } from "sonner";
import { ChevronRight, Download, Filter, Link2, Plus, Search, Telescope, X } from "lucide-react";
import { PageHeader } from "@/components/page-header";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox, Input, Select } from "@/components/ui/form";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import { BarList, Chart, Heatmap, PALETTE } from "@/components/ui/charts";
import { Async, EmptyState, LoadingBlock } from "@/components/ui/states";
import { Table, TBody, TD, TR } from "@/components/ui/table";
import { useApi } from "@/lib/api";
import { NoCampaign } from "@/lib/campaign";
import { MeasureBar, useMeasure, type MeasureState } from "@/lib/period";
import { LENSES, type LensKey, type LensRow } from "@/lib/measure";
import { DRILL_NEXT, METRICS, lensLabel, TIME_LENSES, metricOf, type LensResult, type MetricKey, type Significance } from "@/components/measure/perf/shared";
import { FoldRows, GapNote, Method, Segmented, SigBadge, SortTH, show, useSort } from "@/components/measure/perf/ui";

const ACCENT = "var(--m-keywords)";
const GROUPS = ["Where", "Structure", "Who", "What was said", "When"] as const;
const isLens = (k: string | null): k is LensKey => !!k && LENSES.some((l) => l.key === k);
const lensName = (k: LensKey) => LENSES.find((l) => l.key === k)?.label ?? k;
const SIG = ["ctr", "cvr", "cpa"];
const EXPLORER_METHOD =
  "Each row is the sum of the daily platform rows that fall under that value in the period, after the filters. Ratios are worked out from the sums and shown as a dash when the denominator is zero. " +
  "Share of spend is always a share of the whole period, not of the filtered view. Medium and device read the platforms' breakdown rows, converted to the brief's currency. GA4 columns appear only for groupings at campaign level or above. " +
  "The badge compares each row with all the other rows in view: CTR and conversion rate by a 95% Newcombe interval (needs 1,000 impressions and 20 clicks, or 100 clicks and 10 conversions), cost per conversion by a bootstrap over days (needs 30 conversions and 7 days on each side). A difference whose interval includes zero is called no real difference.";

function LensOptions({ exclude }: { exclude?: LensKey }) {
  return <>{GROUPS.map((g) => <optgroup key={g} label={g}>{LENSES.filter((l) => l.group === g && l.key !== exclude).map((l) => <option key={l.key} value={l.key}>{l.label}</option>)}</optgroup>)}</>;
}

/** The view lives in the URL: ?lens=&by2=&metric=&view=&f.<lens>=a|b — so it can be shared. */
function useView() {
  const sp = useSearchParams(), router = useRouter(), path = usePathname();
  const lens: LensKey = isLens(sp.get("lens")) ? (sp.get("lens") as LensKey) : "platform";
  const by2raw = sp.get("by2");
  const by2: LensKey | null = isLens(by2raw) && by2raw !== lens ? by2raw : null;
  const metric: MetricKey = METRICS.some((x) => x.key === sp.get("metric")) ? (sp.get("metric") as MetricKey) : "spend";
  const view = sp.get("view") === "stacked" ? "stacked" : "heatmap";
  const spKey = sp.toString();
  const filters = React.useMemo(() => {
    const out: Partial<Record<LensKey, string[]>> = {};
    for (const [k, v] of new URLSearchParams(spKey).entries()) if (k.startsWith("f.") && isLens(k.slice(2))) out[k.slice(2) as LensKey] = v.split("|");
    return out;
  }, [spKey]);
  const set = React.useCallback((patch: { lens?: LensKey; by2?: LensKey | null; metric?: MetricKey; view?: string; filters?: Partial<Record<LensKey, string[]>> }) => {
    const q = new URLSearchParams(spKey);
    if (patch.lens) q.set("lens", patch.lens);
    if (patch.by2 !== undefined) { if (patch.by2) q.set("by2", patch.by2); else q.delete("by2"); }
    if (patch.metric) q.set("metric", patch.metric);
    if (patch.view) q.set("view", patch.view);
    if (patch.filters) {
      for (const k of [...q.keys()]) if (k.startsWith("f.")) q.delete(k);
      for (const [k, v] of Object.entries(patch.filters)) if (v && v.length) q.set(`f.${k}`, v.join("|"));
    }
    if (q.get("by2") === q.get("lens")) q.delete("by2");
    router.replace(`${path}?${q}`, { scroll: false });
  }, [spKey, router, path]);
  const query = React.useMemo(() => Object.entries(filters).map(([k, v]) => `&f.${k}=${encodeURIComponent((v ?? []).join("|"))}`).join(""), [filters]);
  return { lens, by2, metric, view, filters, set, query };
}

export default function ExplorerPage() {
  const m = useMeasure();
  const v = useView();
  const state = useApi<LensResult>(m.withP(`/api/measure/perf/lens?lens=${v.lens}${v.by2 ? `&by2=${v.by2}` : ""}${v.query}&limit=500`));
  const sigOn = SIG.includes(v.metric);
  const sig = useApi<Significance>(sigOn ? m.withP(`/api/measure/perf/significance?lens=${v.lens}&metric=${v.metric}${v.query}`) : null);
  const [adding, setAdding] = React.useState<LensKey | null | "pick">(null);
  const exportUrl = (format: string) => m.withP(`/api/measure/perf/export?lens=${v.lens}${v.query}&format=${format}`);
  const header = (
    <PageHeader icon={Telescope} accent={ACCENT} title="Explore any way"
      description="Group the paid delivery by any lens, cross it with a second one, filter it down and drill in. The view is kept in the address bar, so it can be shared."
      actions={<MeasureBar m={m} compare={false} />} />
  );
  if (!m.loading && !m.campaign) return <>{header}<NoCampaign what="the explorer" /></>;
  const fl = Object.entries(v.filters) as [LensKey, string[]][];
  const mdef = metricOf(v.metric);

  return (
    <div>
      {header}
      <Card className="mb-4">
        <CardContent className="space-y-3 p-4">
          <div className="grid gap-3 sm:grid-cols-3">
            <label className="block text-xs font-semibold text-muted-foreground">Group by
              <Select className="mt-1" value={v.lens} onChange={(e) => v.set({ lens: e.target.value as LensKey })} aria-label="Group by"><LensOptions /></Select>
            </label>
            <label className="block text-xs font-semibold text-muted-foreground">Cross with (optional)
              <Select className="mt-1" value={v.by2 ?? ""} onChange={(e) => v.set({ by2: (e.target.value || null) as LensKey | null })} aria-label="Cross with"><option value="">Nothing</option><LensOptions exclude={v.lens} /></Select>
            </label>
            <label className="block text-xs font-semibold text-muted-foreground">Metric
              <Select className="mt-1" value={v.metric} onChange={(e) => v.set({ metric: e.target.value as MetricKey })} aria-label="Metric">{METRICS.filter((x) => x.key !== "entities" && x.key !== "days").map((x) => <option key={x.key} value={x.key}>{x.label}</option>)}</Select>
            </label>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Filter className="size-4 text-muted-foreground" />
            {fl.length === 0 && <span className="text-sm text-muted-foreground">No filters — everything delivered in the period.</span>}
            {fl.map(([k, vals]) => (
              <span key={k} className="inline-flex max-w-full items-center gap-1 rounded-full border bg-card py-1 pl-3 pr-1 text-xs">
                <button type="button" className="min-w-0 cursor-pointer truncate text-left" onClick={() => setAdding(k)} title="Change this filter">
                  <span className="font-semibold">{lensName(k)}:</span> {vals.slice(0, 2).map((x) => labelOf(k, x)).join(", ")}{vals.length > 2 ? ` +${vals.length - 2}` : ""}
                </button>
                <button type="button" aria-label={`Remove the ${lensName(k)} filter`} className="cursor-pointer rounded-full p-1 text-muted-foreground hover:bg-muted" onClick={() => { const f = { ...v.filters }; delete f[k]; v.set({ filters: f }); }}><X className="size-3" /></button>
              </span>
            ))}
            <Button size="sm" variant="outline" onClick={() => setAdding("pick")}><Plus /> Add filter</Button>
            {fl.length > 0 && <Button size="sm" variant="ghost" onClick={() => v.set({ filters: {} })}>Clear all</Button>}
            <span className="ml-auto flex flex-wrap items-center gap-2">
              <Button size="sm" variant="ghost" onClick={() => { navigator.clipboard?.writeText(window.location.href).then(() => toast.success("Link to this view copied")).catch(() => toast.error("The link could not be copied")); }}><Link2 /> Copy link</Button>
              {exportUrl("xlsx") && <Button asChild size="sm" variant="outline"><a href={exportUrl("xlsx")!} download><Download /> Excel</a></Button>}
              {exportUrl("csv") && <Button asChild size="sm" variant="ghost"><a href={exportUrl("csv")!} download>CSV</a></Button>}
            </span>
          </div>
        </CardContent>
      </Card>

      <Async state={state} loading={<LoadingBlock rows={10} />}>{(d) => d.lens !== v.lens ? <LoadingBlock rows={10} /> : (
        <Result d={d} v={v} sig={sigOn ? sig.data : null} sigLoading={sigOn && sig.loading && !sig.data} sigError={sigOn && !!sig.error} mdef={mdef} />
      )}</Async>

      <FilterDialog m={m} open={adding} onClose={() => setAdding(null)} filters={v.filters} onApply={(k, vals) => { const f = { ...v.filters }; if (vals.length) f[k] = vals; else delete f[k]; v.set({ filters: f }); setAdding(null); }} />
    </div>
  );
}

/** Filter values are keys; show them the way the table does. */
const labelOf = (lens: LensKey, key: string) => lensLabel(lens, key);

function Result({ d, v, sig, sigLoading, sigError, mdef }: { d: LensResult; v: ReturnType<typeof useView>; sig: Significance | null; sigLoading: boolean; sigError: boolean; mdef: ReturnType<typeof metricOf> }) {
  const cur = d.currency;
  const sigBy = React.useMemo(() => new Map((sig?.metric === v.metric ? sig.rows : []).map((r) => [r.key, r])), [sig, v.metric]);
  const { sorted, sort, dir, onSort, setSort, setDir } = useSort<LensRow>(d.rows, TIME_LENSES.includes(d.lens) ? "key" : "spend", TIME_LENSES.includes(d.lens) ? "asc" : "desc");
  React.useEffect(() => { if (TIME_LENSES.includes(d.lens)) { setSort("key"); setDir("asc"); } else { setSort(v.metric === "spend_share" ? "spend" : v.metric); setDir(mdef.good === "down" ? "asc" : "desc"); } }, [d.lens, v.metric, mdef.good, setSort, setDir]);
  const next = DRILL_NEXT[d.lens] ?? [];
  const drill = (r: LensRow, to?: LensKey) => {
    const target = to ?? next.find((n) => !v.filters[n]) ?? next[0];
    v.set({ filters: { ...v.filters, [d.lens]: [r.key] }, ...(target ? { lens: target } : {}), by2: v.by2 === target ? null : undefined });
  };
  if (!d.rows.length) return <div className="space-y-4"><EmptyState icon={Search} title="Nothing to show for this view" body={d.gaps[0] ?? "No delivery matches the period and the filters."} action={Object.keys(v.filters).length ? <Button variant="outline" onClick={() => v.set({ filters: {} })}>Clear the filters</Button> : undefined} /><Method method={EXPLORER_METHOD} gaps={d.gaps} /></div>;

  const unitOf = (u: string) => (u === "money" ? (cur === "INR" ? "₹" : "") : u === "pct" ? "%" : "") as "₹" | "%" | "";
  const val = (r: LensRow | undefined) => { const x = r?.[v.metric] as number | null | undefined; return x == null ? null : mdef.unit === "pct" ? x * 100 : x; };
  const hasGa4 = d.total.sessions != null, hasRev = d.total.revenue > 0;
  const cols = (["spend", "spend_share", "impressions", "clicks", "ctr", "cpm", "cpc", "conversions", "cvr", "cpa", ...(hasRev ? ["revenue", "roas"] : []), ...(hasGa4 ? ["sessions", "key_events"] : [])] as MetricKey[]);
  if (!cols.includes(v.metric) && d.total[v.metric] != null) cols.push(v.metric);
  const metricMissing = d.rows.every((r) => r[v.metric] == null);
  const top = [...d.rows].sort((a, b) => (b.spend - a.spend)).slice(0, 14);
  const time = TIME_LENSES.includes(d.lens);
  const sp = { sort, dir, onSort };

  return (
    <div className="space-y-4">
      <GapNote gaps={d.gaps} />
      <Card>
        <CardHeader className="flex-row flex-wrap items-center justify-between gap-2">
          <div><CardTitle>{mdef.label} by {lensName(d.lens).toLowerCase()}{d.by2 ? ` and ${lensName(d.by2.lens).toLowerCase()}` : ""}</CardTitle>
            <CardDescription>{d.rows.length} {d.rows.length === 1 ? "value" : "values"}{d.more ? ` (${d.more} more not listed)` : ""} · {show(d.total.spend, "money", cur, true)} of spend in view{d.source === "ad_rows" ? " · from the platforms' breakdown rows" : ""}</CardDescription></div>
          {d.by2 && <Segmented label="Chart" value={v.view} onChange={(x) => v.set({ view: x })} options={[{ key: "heatmap", label: "Heatmap" }, { key: "stacked", label: "Stacked bars" }]} />}
        </CardHeader>
        <CardContent>
          {metricMissing ? <EmptyState forClients title={`${mdef.label} is not available for this grouping`} body={d.gaps.find((g) => g.includes("GA4")) ?? "The figure could not be worked out for any row: its denominator is zero or the data does not exist at this level."} />
            : d.by2 ? (
              v.view === "stacked" && !mdef.ratio ? (
                <Chart spec={{ type: "stacked", x: "label", unit: unitOf(mdef.unit), height: 300,
                  data: (time ? d.rows : top).map((r) => ({ label: r.label, ...Object.fromEntries(d.by2!.keys.slice(0, 8).map((k2, i) => [`s${i}`, val(d.by2!.cells[r.key]?.[k2]) ?? 0])) })),
                  series: d.by2.keys.slice(0, 8).map((k2, i) => ({ key: `s${i}`, label: d.by2!.labels[k2], color: PALETTE[i % PALETTE.length] })) }} />
              ) : (
                <>
                  {v.view === "stacked" && mdef.ratio && <p className="mb-2 text-xs text-muted-foreground">A rate cannot be stacked, so the heatmap is shown.</p>}
                  <Heatmap rowKey="row" colKey="col" valueKey="value" unit={unitOf(mdef.unit)} rows={(time ? d.rows : top).map((r) => r.label)} cols={d.by2.keys.slice(0, 16).map((k2) => d.by2!.labels[k2])}
                    data={(time ? d.rows : top).flatMap((r) => d.by2!.keys.slice(0, 16).map((k2) => ({ row: r.label, col: d.by2!.labels[k2], value: val(d.by2!.cells[r.key]?.[k2]) ?? 0 })))} />
                  <p className="mt-2 text-xs text-muted-foreground">An empty cell means nothing was delivered there, or the figure cannot be worked out.{d.by2.keys.length > 16 ? ` Showing the 16 largest of ${d.by2.keys.length} columns.` : ""}</p>
                </>
              )
            ) : time ? (
              <Chart spec={{ type: d.lens === "weekday" ? "bar" : "line", x: "label", unit: unitOf(mdef.unit), height: 280, data: d.rows.map((r) => ({ label: r.label, value: val(r) })), series: [{ key: "value", label: mdef.label, color: ACCENT }] }} />
            ) : (
              <>
                <BarList color={ACCENT} unit={unitOf(mdef.unit)} items={[...d.rows].filter((r) => r[v.metric] != null).sort((a, b) => (mdef.good === "down" ? (a[v.metric] as number) - (b[v.metric] as number) : (b[v.metric] as number) - (a[v.metric] as number))).slice(0, 15)
                  .map((r) => ({ label: r.label, value: val(r) ?? 0, sub: v.metric === "spend" ? `${show(r.spend_share, "pct")} of spend` : `${show(r.spend, "money", cur, true)} spent` }))} />
                {d.rows.length > 15 && <p className="mt-2 text-xs text-muted-foreground">The chart shows 15 of {d.rows.length}; the table below has them all.</p>}
              </>
            )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>All {lensName(d.lens).toLowerCase()} values</CardTitle>
          <CardDescription>
            Select a row to drill in{next.length ? <> — it filters to that value and regroups by {lensName(next.find((n) => !v.filters[n]) ?? next[0]).toLowerCase()}</> : ""}.{" "}
            {SIG.includes(v.metric) ? (sigLoading ? "Testing which differences are real…" : sigError ? "The significance test could not be run." : "The badge says whether a row really differs from the rest.") : "Pick CTR, conversion rate or cost per conversion as the metric to test which differences are real."}
          </CardDescription>
        </CardHeader>
        <CardContent>
          {/* A row with neither the figure nor any spend folds away; a day or week in a timeline never does. */}
          <FoldRows rows={sorted} measure={(r) => (time ? 1 : (r[v.metric] as number | null) || r.spend)}>{(visible) => (
          <div className="rounded-xl border">
            <Table>
              <thead className="[&_tr]:border-b"><tr>
                <SortTH label={lensName(d.lens)} k={time ? "key" : "label"} align="left" {...sp} />
                {SIG.includes(v.metric) && <th className="h-9 whitespace-nowrap px-3 text-left text-[11px] font-bold uppercase tracking-wider text-muted-foreground">{mdef.label} vs the rest</th>}
                {cols.map((c) => <SortTH key={c} label={metricOf(c).label.replace(" (GA4)", "")} k={c} className={c === v.metric ? "text-foreground" : undefined} {...sp} />)}
                <th className="w-8" />
              </tr></thead>
              <TBody>
                {visible.map((r) => (
                  <TR key={r.key} className="group cursor-pointer" tabIndex={0} role="button" aria-label={`Drill into ${r.label}`} onClick={() => drill(r)} onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); drill(r); } }}>
                    <TD className="min-w-44 max-w-80"><p className="truncate font-medium" title={r.label}>{r.label}</p>
                      {(d.lens === "adset" || d.lens === "ad") && <p className="truncate text-[11px] text-muted-foreground" title={r.key}>{r.key.split("::").slice(1, -1).join(" › ")}</p>}</TD>
                    {SIG.includes(v.metric) && <TD>{sigLoading ? <span className="text-xs text-muted-foreground">…</span> : <SigBadge row={sigBy.get(r.key)} metric={v.metric} />}</TD>}
                    {cols.map((c) => <TD key={c} className={`text-right tabular ${c === v.metric ? "font-semibold" : ""}`}>{show(r[c] as number | null, metricOf(c).unit, cur, c === "spend" || c === "impressions" || c === "revenue")}</TD>)}
                    <TD className="text-muted-foreground"><ChevronRight className="size-4 opacity-40 transition-opacity group-hover:opacity-100" /></TD>
                  </TR>
                ))}
                <tr className="border-t-2 bg-muted/40 font-semibold">
                  <TD>Total in view</TD>{SIG.includes(v.metric) && <TD />}
                  {cols.map((c) => <TD key={c} className="text-right tabular">{show(d.total[c] as number | null, metricOf(c).unit, cur, c === "spend" || c === "impressions" || c === "revenue")}</TD>)}<TD />
                </tr>
              </TBody>
            </Table>
          </div>
          )}</FoldRows>
          {next.length > 1 && sorted.length > 0 && (
            <p className="mt-3 flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">After choosing a row you can also regroup by
              {next.map((n) => <Badge key={n} variant="outline" className="cursor-pointer hover:bg-muted" role="button" tabIndex={0} onClick={() => v.set({ lens: n })} onKeyDown={(e) => { if (e.key === "Enter") v.set({ lens: n }); }}>{lensName(n)}</Badge>)}</p>
          )}
          {sig && sig.metric === v.metric && SIG.includes(v.metric) && <p className="mt-2 text-xs text-muted-foreground">{sig.method}</p>}
        </CardContent>
      </Card>
      <Method method={EXPLORER_METHOD} gaps={d.gaps} />
    </div>
  );
}

/** Pick a lens, then tick its values (read from the period, unfiltered). */
function FilterDialog(p: { m: MeasureState; open: LensKey | "pick" | null; onClose: () => void; filters: Partial<Record<LensKey, string[]>>; onApply: (k: LensKey, vals: string[]) => void }) {
  return (
    <Dialog open={!!p.open} onOpenChange={(o) => !o && p.onClose()}>
      <DialogContent title="Filter the view" description="Keep only the delivery that matches the values you tick. Filters on different lenses combine.">
        {p.open && <FilterBody key={p.open} {...p} start={p.open === "pick" ? (LENSES.find((l) => !p.filters[l.key])?.key ?? "platform") : p.open} />}
      </DialogContent>
    </Dialog>
  );
}
function FilterBody({ m, onClose, filters, onApply, start }: { m: MeasureState; onClose: () => void; filters: Partial<Record<LensKey, string[]>>; onApply: (k: LensKey, vals: string[]) => void; start: LensKey }) {
  const [lens, setLens] = React.useState<LensKey>(start);
  const [picked, setPicked] = React.useState<string[]>(filters[start] ?? []);
  const [q, setQ] = React.useState("");
  const values = useApi<LensResult>(m.withP(`/api/measure/perf/lens?lens=${lens}&limit=500`));
  const toggle = (k: string) => setPicked((p) => (p.includes(k) ? p.filter((x) => x !== k) : [...p, k]));
  return (
        <div className="space-y-3">
          <Select value={lens} onChange={(e) => { const k = e.target.value as LensKey; setLens(k); setPicked(filters[k] ?? []); setQ(""); }} aria-label="Filter on"><LensOptions /></Select>
          <div className="relative"><Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" /><Input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search values" aria-label="Search values" className="h-9 pl-9" /></div>
          <div className="max-h-72 overflow-y-auto rounded-xl border scrollbar-thin">
            <Async state={values} loading={<LoadingBlock className="p-3" />}>{(d) => {
              if (d.lens !== lens) return <LoadingBlock className="p-3" />;
              const rows = d.rows.filter((r) => !q.trim() || r.label.toLowerCase().includes(q.trim().toLowerCase()));
              if (!rows.length) return <p className="p-4 text-sm text-muted-foreground">{d.rows.length ? "No value matches the search." : d.gaps[0] ?? "No values in this period."}</p>;
              return (
                <ul className="divide-y">{rows.map((r) => (
                  <li key={r.key}>
                    <label className="flex cursor-pointer items-center gap-3 px-3 py-2 text-sm hover:bg-muted/50">
                      <Checkbox checked={picked.includes(r.key)} onCheckedChange={() => toggle(r.key)} />
                      <span className="min-w-0 flex-1 truncate" title={r.label}>{r.label}</span>
                      <span className="shrink-0 text-xs tabular text-muted-foreground">{show(r.spend, "money", d.currency, true)}</span>
                    </label>
                  </li>))}</ul>
              );
            }}</Async>
          </div>
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs text-muted-foreground">{picked.length} selected</span>
            <span className="flex gap-2"><Button variant="ghost" onClick={onClose}>Cancel</Button><Button variant="brand" onClick={() => onApply(lens, picked)}>{picked.length ? "Apply filter" : "Remove filter"}</Button></span>
          </div>
        </div>
  );
}
