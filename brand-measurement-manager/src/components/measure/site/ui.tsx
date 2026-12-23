"use client";
import * as React from "react";
import { Layer, Rectangle, ResponsiveContainer, Sankey, Tooltip } from "recharts";
import { CheckCircle2, Globe, Loader2, RefreshCw, TriangleAlert } from "lucide-react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Tip } from "@/components/ui/tooltip";
import { Guard } from "@/components/ui/states";
import { PALETTE } from "@/components/ui/charts";
import { api, useApi } from "@/lib/api";
import { useCanEdit } from "@/components/shell/app-shell";
import { cn, compact, fmtInt } from "@/lib/utils";
import type { CrawlState, FlowView, Idx, Rate, Sig } from "./types";
import { PAGE_TYPE_LABEL } from "./types";

export const pctText = (v: number | null | undefined, digits?: number) => (v == null ? "—" : `${(v * 100).toFixed(digits ?? (Math.abs(v) < 0.1 ? 1 : 0))}%`);
export const secsText = (v: number | null | undefined) => (v == null ? "—" : v >= 90 ? `${(v / 60).toFixed(1)} min` : `${Math.round(v)} s`);
export const numText = (v: number | null | undefined) => (v == null ? "—" : v >= 100000 ? compact(v) : fmtInt(Math.round(v)));
/** Own keys only: a page called "constructor" or "toString" must not pick up an object method. */
export const typeLabel = (k: string) => (Object.prototype.hasOwnProperty.call(PAGE_TYPE_LABEL, k) ? PAGE_TYPE_LABEL[k] : String(k ?? ""));

/** A rate with its interval on hover; under the minimum sample it shows "too few", never a number. */
export function RateCell({ r, digits, className }: { r: Rate | null | undefined; digits?: number; className?: string }) {
  if (!r) return <span className="text-muted-foreground">—</span>;
  if (!r.quoted || r.value == null)
    return <Tip content={<span className="block max-w-xs">{r.note || "Too few sessions to quote a rate."}</span>}><span className={cn("cursor-help text-xs text-muted-foreground", className)}>too few</span></Tip>;
  return (
    <Tip content={<span className="block max-w-xs">95% interval {pctText(r.low, digits ?? 1)} – {pctText(r.high, digits ?? 1)} on {fmtInt(Math.round(r.n))} sessions (Wilson).</span>}>
      <span className={cn("cursor-help tabular", className)}>{pctText(r.value, digits)}</span>
    </Tip>
  );
}

/** Above / below the site, only when the difference is significant. */
export function SigChip({ s, good = "above" }: { s: Sig | null | undefined; good?: "above" | "below" }) {
  if (!s || s.verdict === "thin") return null;
  if (s.verdict === "same")
    return <Tip content="The 95% interval of the difference crosses zero: not significant."><span className="cursor-help text-[11px] text-muted-foreground">≈ site</span></Tip>;
  const ok = s.verdict === good;
  return (
    <Tip content={<span className="block max-w-xs">{s.delta != null ? `${s.delta > 0 ? "+" : ""}${(s.delta * 100).toFixed(1)} pts against the rest of the site` : ""}{s.low != null && s.high != null ? ` (95% interval ${(s.low * 100).toFixed(1)} to ${(s.high * 100).toFixed(1)} pts)` : ""}. Significant.</span>}>
      <span className={cn("cursor-help text-[11px] font-semibold", ok ? "text-emerald-600 dark:text-emerald-400" : "text-rose-600 dark:text-rose-400")}>{s.verdict === "above" ? "▲ above" : "▼ below"}</span>
    </Tip>
  );
}

/** Index against the site: a bar around the 100 line. */
export function IndexBar({ i, color = "var(--m-aiq)" }: { i: Idx | null | undefined; color?: string }) {
  if (!i || !i.quoted || i.value == null) return <span className="text-xs text-muted-foreground">too few</span>;
  const v = Math.max(0, Math.min(200, i.value));
  const sure = (i.low ?? 0) > 100 || (i.high ?? 999) < 100;
  return (
    <Tip content={<span className="block max-w-xs">Index {Math.round(i.value)} (100 = site average){i.low != null && i.high != null ? `, 95% interval ${Math.round(i.low)}–${Math.round(i.high)}` : ""}. {sure ? "Significantly different from the site." : "Not significantly different from the site."}</span>}>
      <span className="flex cursor-help items-center gap-2">
        <span className="relative h-2 w-20 shrink-0 rounded-full bg-muted">
          <span className="absolute inset-y-0 rounded-full" style={{ left: v >= 100 ? "50%" : `${v / 2}%`, width: `${Math.abs(v - 100) / 2}%`, background: color, opacity: sure ? 1 : 0.4 }} />
          <span className="absolute inset-y-[-2px] left-1/2 w-px bg-foreground/50" />
        </span>
        <span className={cn("w-8 text-right text-xs tabular", sure ? "font-semibold" : "text-muted-foreground")}>{Math.round(i.value)}</span>
      </span>
    </Tip>
  );
}

export function ShareBar({ v, color = "var(--m-flow)" }: { v: number | null | undefined; color?: string }) {
  return (
    <span className="flex items-center gap-2">
      <span className="h-1.5 w-16 shrink-0 overflow-hidden rounded-full bg-muted"><span className="block h-full rounded-full" style={{ width: `${Math.max(0, Math.min(1, v ?? 0)) * 100}%`, background: color }} /></span>
      <span className="w-10 text-right text-xs tabular">{pctText(v)}</span>
    </span>
  );
}

// ───────────── Sankey ─────────────
type NodeP = { x: number; y: number; width: number; height: number; index: number; payload: { name: string; kind: string; depth: number; value: number }; containerWidth: number };
function FlowNodeShape({ x, y, width, height, index, payload, containerWidth, label }: NodeP & { label: (n: string) => string }) {
  if (!payload || ![x, y, width, height].every((v) => Number.isFinite(v))) return null;   // a node the layout could not place
  const right = x + width + 6 > containerWidth - 110;
  const fill = payload.kind === "exit" ? "var(--muted-foreground)" : payload.kind === "other" ? "var(--c8)" : PALETTE[index % PALETTE.length];
  return (
    <Layer key={`n${index}`}>
      <Rectangle x={x} y={y} width={width} height={Math.max(height, 2)} fill={fill} fillOpacity={0.95} radius={2} />
      {height >= 10 && (
        <text x={right ? x - 6 : x + width + 6} y={y + height / 2} textAnchor={right ? "end" : "start"} dominantBaseline="middle" fontSize={11} fill="var(--foreground)">
          {String(label(String(payload.name ?? "")) ?? "").slice(0, 26)} <tspan fill="var(--muted-foreground)">{compact(Number(payload.value) || 0)}</tspan>
        </text>
      )}
    </Layer>
  );
}

function FlowTooltip({ active, payload, nameOf }: { active?: boolean; payload?: { name?: string; value?: number; payload?: { source?: { name: string }; target?: { name: string } } }[]; nameOf: (n: string) => string }) {
  if (!active || !payload?.length) return null;
  const p = payload[0], link = p?.payload?.source && p.payload?.target;
  if (!p) return null;
  return (
    <div className="rounded-xl border bg-card/95 px-3 py-2 text-xs shadow-xl backdrop-blur">
      <p className="font-semibold">{link ? `${nameOf(p.payload!.source!.name)} → ${nameOf(p.payload!.target!.name)}` : nameOf(String(p.name ?? ""))}</p>
      <p className="tabular text-muted-foreground">{fmtInt(Math.round(Number(p.value ?? 0)))} sessions</p>
    </div>
  );
}

/** The page-to-page flow. Nodes are (page, step) so the graph never loops; "Exit" collects every way out. */
export function FlowSankey({ view, byType, height = 440 }: { view: FlowView; byType: boolean; height?: number }) {
  const label = React.useCallback((n: string) => (byType || n === "(exit)" || n === "other pages" ? typeLabel(n) : n), [byType]);
  // Only links between nodes that exist, with a finite positive value: one bad row must not break the layout.
  const data = React.useMemo(() => {
    const nodes = (view.nodes ?? []).map((n) => ({ name: String(n.name ?? ""), kind: n.kind, depth: n.depth }));
    const ok = (i: unknown) => Number.isInteger(i) && (i as number) >= 0 && (i as number) < nodes.length;
    const links = (view.links ?? []).filter((l) => ok(l.source) && ok(l.target) && l.source !== l.target && Number.isFinite(l.value) && l.value > 0).map((l) => ({ source: l.source, target: l.target, value: l.value }));
    return { nodes, links };
  }, [view]);
  if (!data.links.length) return null;
  return (
    <Guard what="The flow chart" resetKey={view}>
      <div style={{ height }} role="img" aria-label="Flow of sessions from entry page to exit">
        <ResponsiveContainer width="100%" height="100%">
          <Sankey data={data} nodePadding={14} nodeWidth={10} iterations={48} margin={{ top: 8, right: 120, bottom: 8, left: 8 }}
            link={{ stroke: "var(--m-flow)", strokeOpacity: 0.22 }}
            node={((p: NodeP) => <FlowNodeShape {...p} label={label} />) as never}>
            {/* A render function, not an element: the chart library copies its own props onto an element and can replace ours. */}
            <Tooltip content={((p: { active?: boolean; payload?: never }) => <FlowTooltip active={p.active} payload={p.payload} nameOf={label} />) as never} />
          </Sankey>
        </ResponsiveContainer>
      </div>
    </Guard>
  );
}

// ───────────── the site read ─────────────
/** "Read the site": starts the crawl job, shows its live log, and says when what is stored is stale. */
export function SiteRead({ url, onDone, accent = "var(--m-flow)", compactWhenFresh = true }: { url: string | null; onDone?: () => void; accent?: string; compactWhenFresh?: boolean }) {
  const canRun = useCanEdit();
  const [polling, setPolling] = React.useState(false);
  const st = useApi<CrawlState>(url, { poll: polling ? 1500 : undefined });
  const [err, setErr] = React.useState<string | null>(null);
  const [starting, setStarting] = React.useState(false);
  const running = st.data?.job?.status === "running";
  const wasRunning = React.useRef(false);
  if (st.data && polling !== !!running) setPolling(!!running);   // derived from the fetched job state (adjusted during render, not in an effect)
  React.useEffect(() => {
    if (wasRunning.current && !running && st.data?.job?.status === "done") onDone?.();
    wasRunning.current = !!running;
  }, [running, st.data?.job?.status, onDone]);
  const d = st.data;
  if (!url || !d) return null;
  const start = async () => {
    setErr(null); setStarting(true);
    try { st.setData(await api.post<CrawlState>(url)); }
    catch (e) { setErr(e instanceof Error ? e.message : String(e)); }
    finally { setStarting(false); }
  };
  const failed = d.job?.status === "failed";
  if (compactWhenFresh && d.pages > 0 && !d.stale && !running && !failed)
    return (
      <p className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
        <CheckCircle2 className="size-3.5 text-emerald-600 dark:text-emerald-400" />
        {d.pages} pages of {d.is_demo ? "the demo site" : d.site || "the site"} read{d.read_at ? ` on ${new Date(d.read_at).toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric" })}` : ""}
        {d.view_share != null && <span>· they carry {pctText(d.view_share)} of this period&apos;s page views</span>}
        {canRun && <button type="button" onClick={start} className="inline-flex cursor-pointer items-center gap-1 font-semibold text-foreground hover:underline"><RefreshCw className="size-3" /> Read again</button>}
      </p>
    );
  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2"><Globe className="size-4" style={{ color: accent }} /> Read the site {d.stale && !running && <Badge variant="warning">{d.pages ? "stale" : "not read yet"}</Badge>}</CardTitle>
        <CardDescription>
          {d.reason} Reading the brand&apos;s own most visited pages tells this page what each one is — product, article, pricing, form — so the flow can be shown by page type and content affinity can be measured.
          {d.is_demo ? " For the demo brand the pages are generated; nothing is fetched." : d.site ? ` Up to 150 pages of ${d.site}, at most two requests a second, robots.txt respected.` : " The brief has no brand URL yet."}
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-3">
        {canRun && <Button onClick={start} loading={starting || running} disabled={!d.is_demo && !d.site}>{running ? "Reading the site" : d.pages ? "Read the site again" : "Read the site"}</Button>}
        {err && <p className="flex items-center gap-2 text-sm text-rose-600 dark:text-rose-400"><TriangleAlert className="size-4" />{err}</p>}
        {failed && d.job?.error && <p className="flex items-start gap-2 text-sm text-rose-600 dark:text-rose-400"><TriangleAlert className="mt-0.5 size-4 shrink-0" />{d.job.error}</p>}
        {d.job && d.job.log.length > 0 && (running || failed || d.stale) && (
          <div className="max-h-48 overflow-y-auto rounded-xl bg-muted p-3 font-mono text-xs leading-relaxed text-muted-foreground scrollbar-thin" aria-live="polite">
            {d.job.log.slice(-40).map((l, i) => <p key={i}>{l}</p>)}
            {running && <p className="flex items-center gap-1.5 text-foreground"><Loader2 className="size-3 animate-spin" /> working</p>}
          </div>
        )}
      </CardContent>
    </Card>
  );
}
