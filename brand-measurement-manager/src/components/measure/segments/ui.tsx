"use client";
import * as React from "react";
import { Check, Copy, Pencil, X } from "lucide-react";
import { CartesianGrid, ResponsiveContainer, Scatter, ScatterChart, Tooltip, XAxis, YAxis, ZAxis } from "recharts";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { BarList, Chart, PALETTE } from "@/components/ui/charts";
import { Input } from "@/components/ui/form";
import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/table";
import { api } from "@/lib/api";
import { cn, fmt, fmtInt, pct } from "@/lib/utils";
import type { Basis } from "@/lib/measure";
import type { Board, FitResult, Learning, Nurture, Propensity, Segment, TierKey } from "./types";

export const ACCENT = "var(--m-flow)";
export const TIER: Record<TierKey, { label: string; variant: "success" | "info" | "muted" | "danger"; read: string }> = {
  high_intent: { label: "High intent", variant: "success", read: "Acts well above the average: follow up fast." },
  warming: { label: "Warming", variant: "info", read: "Engages but has not acted yet: nurture." },
  cold: { label: "Cold", variant: "muted", read: "Arrives and leaves: fix the landing experience before buying more." },
  at_risk: { label: "At risk", variant: "danger", read: "Was engaged, now falling against the comparison period: win back." },
};
const KIND: Record<Learning["kind"], { label: string; variant: "success" | "danger" | "info" | "muted" }> = {
  win: { label: "Win", variant: "success" }, risk: { label: "Risk", variant: "danger" }, opportunity: { label: "Opportunity", variant: "info" }, learning: { label: "Learning", variant: "muted" },
};
const pts = (v: number | null | undefined, d = 1) => (v == null || !isFinite(v) ? "—" : `${v > 0 ? "+" : ""}${(v * 100).toFixed(d)} pts`);
export const colourOf = (idx: number) => PALETTE[idx % PALETTE.length];

export function BasisBadge({ basis, note }: { basis: Basis; note?: string }) {
  if (basis === "observed") return null;
  return <Badge title={note} variant={basis === "estimated" ? "warning" : "danger"}>{basis}</Badge>;
}

function Tops({ title, items }: { title: string; items: { label: string; share: number }[] }) {
  if (!items.length) return null;
  return (
    <div>
      <p className="mb-1 text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">{title}</p>
      <ul className="space-y-0.5 text-xs">{items.slice(0, 3).map((t) => (
        <li key={t.label} className="flex items-baseline justify-between gap-2"><span className="truncate" title={t.label}>{t.label}</span><span className="tabular text-muted-foreground">{pct(t.share, 0)}</span></li>
      ))}</ul>
    </div>
  );
}

/** One segment: editable name, size, tier, traits, key-event rate with its interval, sources, reading, movement. */
export function SegmentCard({ g, unit, canEdit, renameUrl, onRenamed }: { g: Segment; unit: string; canEdit: boolean; renameUrl: string | null; onRenamed: () => void }) {
  const [editing, setEditing] = React.useState(false);
  const [name, setName] = React.useState(g.name);
  const [busy, setBusy] = React.useState(false);
  const [err, setErr] = React.useState<string | null>(null);
  const save = async () => {
    if (!renameUrl) return;
    setBusy(true); setErr(null);
    try { await api.put(renameUrl, { name: name.trim() }); setEditing(false); onRenamed(); }
    catch (e) { setErr(e instanceof Error ? e.message : "Could not rename the segment"); }
    finally { setBusy(false); }
  };
  const t = g.trend, tier = TIER[g.tier];
  return (
    <Card className="flex flex-col">
      <CardHeader className="pb-2">
        <div className="flex items-start gap-2">
          <span className="mt-1.5 size-2.5 shrink-0 rounded-full" style={{ background: colourOf(g.idx) }} />
          {editing ? (
            <div className="flex min-w-0 flex-1 items-center gap-1">
              <Input autoFocus value={name} maxLength={80} onChange={(e) => setName(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") void save(); if (e.key === "Escape") { setEditing(false); setName(g.name); } }} aria-label="Segment name" />
              <Button size="icon" variant="ghost" loading={busy} onClick={() => void save()} aria-label="Save name"><Check className="size-4" /></Button>
              <Button size="icon" variant="ghost" onClick={() => { setEditing(false); setName(g.name); }} aria-label="Cancel"><X className="size-4" /></Button>
            </div>
          ) : (
            <CardTitle className="min-w-0 flex-1 text-base leading-snug">
              {g.name}
              {canEdit && g.id && <button type="button" className="ml-1.5 inline-flex align-middle text-muted-foreground hover:text-foreground" onClick={() => { setName(g.name); setEditing(true); }} aria-label={`Rename ${g.name}`}><Pencil className="size-3.5" /></button>}
            </CardTitle>
          )}
        </div>
        {err && <p className="text-xs text-rose-600">{err}</p>}
        <div className="flex flex-wrap items-center gap-1.5 pt-1">
          <Badge variant={tier.variant} title={g.tier_reason}>{tier.label}</Badge>
          {g.name_edited ? <Badge variant="outline" title={`Rule-written draft: ${g.draft_name}`}>named by an analyst</Badge> : <Badge variant="outline" title="Written by rules from the segment's dominant traits. Rename it to make it final.">draft name</Badge>}
          {g.stability_verdict !== "stable" && g.stability_verdict !== "unverified" && <Badge variant="warning" title={`Bootstrap Jaccard ${fmt(g.stability, 2)}: this group does not re-form reliably when the data is resampled.`}>{g.stability_verdict}</Badge>}
        </div>
      </CardHeader>
      <CardContent className="flex flex-1 flex-col gap-3 text-sm">
        <div className="grid grid-cols-2 gap-3">
          <div>
            <p className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">Size</p>
            <p className="text-xl font-semibold tabular">{pct(g.share)}</p>
            <p className="text-xs text-muted-foreground">{fmtInt(g.size)} {unit}{t?.share_change_pts != null && <span className={cn("ml-1", t.share_change_pts > 0 ? "text-emerald-600" : t.share_change_pts < 0 ? "text-rose-600" : "")}>{pts(t.share_change_pts)}</span>}</p>
          </div>
          <div>
            <p className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">Key-event rate</p>
            <p className="text-xl font-semibold tabular">{pct(g.key_event_rate, 2)}</p>
            <p className="text-xs text-muted-foreground" title="95% Wilson interval">{g.key_event_low != null ? `${pct(g.key_event_low, 2)} to ${pct(g.key_event_high, 2)}` : "no interval"}{g.key_event_index != null && ` · ${fmt(g.key_event_index, 1)}× average`}</p>
          </div>
        </div>
        {g.traits.length > 0 && (
          <ul className="space-y-0.5 text-xs text-muted-foreground">{g.traits.slice(0, 4).map((x) => <li key={x.key} title={`${x.display} against ${x.overall_display} overall`}>• {x.text}</li>)}</ul>
        )}
        <div className="grid grid-cols-2 gap-3">
          <Tops title="Sources" items={g.channels} />
          <Tops title="What they read" items={g.landing_pages.length ? g.landing_pages : g.page_types} />
        </div>
        <div className="mt-auto rounded-xl bg-muted/50 p-2.5 text-xs">
          {t && t.share_before != null ? (
            <p><span className="font-semibold">Against the comparison period:</span> share {pct(t.share_before)} → {pct(t.share_now)} ({pts(t.share_change_pts)}); key-event rate {pct(t.rate_before, 2)} → {pct(t.rate_now, 2)}
              {t.rate_significant == null ? "" : t.rate_significant ? " — a real change (the interval of the difference excludes zero)." : " — within the noise."}</p>
          ) : <p className="text-muted-foreground">No comparison period, so movement is not shown.</p>}
        </div>
      </CardContent>
    </Card>
  );
}

/** The segments in two dimensions: every point is a visit group (or a sample of users), bubble size = sessions. */
export function SegmentMap({ r }: { r: FitResult }) {
  const map = r.map;
  if (!map?.points.length) return null;
  const by = r.segments.map((g) => ({ g, pts: map.points.filter((p) => p.seg === g.idx) }));
  return (
    <Card>
      <CardHeader><CardTitle>Segment map</CardTitle><CardDescription>{map.method}. Each bubble is one {r.level === "user" ? "user" : "visit group"}; its size is its sessions. Distance on the map is similarity of behaviour, not geography.</CardDescription></CardHeader>
      <CardContent>
        <div style={{ height: 380 }}>
          <ResponsiveContainer width="100%" height="100%">
            <ScatterChart margin={{ top: 8, right: 12, bottom: 4, left: -18 }}>
              <CartesianGrid strokeDasharray="3 3" stroke="var(--border)" />
              <XAxis type="number" dataKey="x" tickLine={false} axisLine={false} fontSize={11} tickFormatter={(v) => fmt(Number(v), 1)} name="Dimension 1" />
              <YAxis type="number" dataKey="y" tickLine={false} axisLine={false} fontSize={11} tickFormatter={(v) => fmt(Number(v), 1)} name="Dimension 2" />
              <ZAxis type="number" dataKey="w" range={[24, 520]} name="Sessions" />
              <Tooltip cursor={{ strokeDasharray: "3 3" }} content={({ active, payload }) => {
                const p = active && payload?.[0]?.payload as { label: string; w: number; seg: number } | undefined;
                if (!p) return null;
                return <div className="max-w-xs rounded-xl border bg-card/95 px-3 py-2 text-xs shadow-xl"><p className="font-semibold">{r.segments.find((g) => g.idx === p.seg)?.name}</p><p className="text-muted-foreground">{p.label}</p><p className="tabular">{fmtInt(p.w)} sessions</p></div>;
              }} />
              {by.map(({ g, pts }) => <Scatter key={g.idx} name={g.name} data={pts} fill={colourOf(g.idx)} fillOpacity={0.55} isAnimationActive={false} />)}
            </ScatterChart>
          </ResponsiveContainer>
        </div>
        <ul className="mt-3 flex flex-wrap gap-x-4 gap-y-1 text-xs">{r.segments.map((g) => <li key={g.idx} className="flex items-center gap-1.5"><span className="size-2.5 rounded-full" style={{ background: colourOf(g.idx) }} />{g.name}</li>)}</ul>
      </CardContent>
    </Card>
  );
}

/** Baseline against the autoencoder: what was compared, which won and why (or why the autoencoder did not run). */
export function MethodPanel({ r }: { r: FitResult }) {
  const c = r.compared;
  if (!c) return null;
  const rows: { label: string; b: string; a: string; tip?: string }[] = [
    { label: "Segments (k)", b: String(c.baseline.k), a: c.autoencoder ? String(c.autoencoder.k) : "—" },
    { label: "Silhouette, original space", b: fmt(c.baseline.silhouette, 3), a: fmt(c.autoencoder?.silhouette ?? null, 3), tip: "How well separated the segments are, from −1 to 1. Both methods are measured in the same standardised feature space." },
    { label: `Stability (bootstrap Jaccard, ${c.resamples} resamples)`, b: fmt(c.baseline.stability, 2), a: fmt(c.autoencoder?.stability ?? null, 2), tip: "How reliably the same groups re-form when the data is resampled. 0.75 and above is stable." },
    { label: "Held-out reconstruction error", b: c.autoencoder?.pca_heldout_mse != null ? `${fmt(c.autoencoder.pca_heldout_mse, 3)} (PCA, same width)` : "—", a: fmt(c.autoencoder?.heldout_mse ?? null, 3), tip: "Mean squared error on the rows the autoencoder never saw, against a linear PCA of the same width." },
  ];
  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex flex-wrap items-center gap-2">Method <Badge variant="info">{c.chosen === "autoencoder" ? "Autoencoder embedding chosen" : "K-means baseline chosen"}</Badge></CardTitle>
        <CardDescription>{r.method}</CardDescription>
      </CardHeader>
      <CardContent className="space-y-3 text-sm">
        <Table>
          <THead><TR><TH>Check</TH><TH className="text-right">K-means baseline</TH><TH className="text-right">Keras autoencoder + k-means</TH></TR></THead>
          <TBody>{rows.map((x) => <TR key={x.label}><TD title={x.tip}>{x.label}</TD><TD className="text-right tabular">{x.b}</TD><TD className="text-right tabular">{x.a}</TD></TR>)}</TBody>
        </Table>
        <p><span className="font-semibold">Why:</span> {c.reason}</p>
        {c.fallback && <p className="rounded-xl bg-amber-500/10 p-2.5 text-amber-800 dark:text-amber-200">{c.fallback}</p>}
        <p className="text-xs text-muted-foreground">{c.rule}{c.autoencoder?.architecture ? ` Network: ${c.autoencoder.architecture}, ${fmtInt(c.autoencoder.params)} parameters, ${c.autoencoder.epochs} epochs, ${c.autoencoder.holdout_rows} rows held out.` : ""} Seed {r.seed}; the same data gives the same segments.</p>
        {r.tier_rules && <p className="text-xs text-muted-foreground"><span className="font-semibold">Tiers:</span> {r.tier_rules}</p>}
      </CardContent>
    </Card>
  );
}

/** The propensity model when it clears its gates; otherwise the honest "not enough signal" with the figures. */
export function PropensityPanel({ p }: { p: Propensity | null | undefined }) {
  if (!p) return null;
  const aucRows = Object.entries(p.auc ?? {}).filter(([, v]) => v != null) as [string, number][];
  const NAME: Record<string, string> = { logistic: "Logistic regression (baseline)", gbm: "Gradient boosting", mlp: "Keras network" };
  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex flex-wrap items-center gap-2">Propensity to reach a key event {p.shown ? <Badge variant="success">Model shown</Badge> : <Badge variant="warning">Not enough signal</Badge>}</CardTitle>
        <CardDescription>{p.method}</CardDescription>
      </CardHeader>
      <CardContent className="space-y-4 text-sm">
        {!p.shown && <p className="rounded-xl bg-muted/60 p-3">{p.reason} No scores are shown: a model that cannot separate converting visits from the rest on data it has not seen would mislead. Segment key-event rates are the better guide for now.</p>}
        {aucRows.length > 0 && (
          <Table>
            <THead><TR><TH>Model</TH><TH className="text-right">Holdout AUC</TH><TH className="text-right">Brier score</TH></TR></THead>
            <TBody>{aucRows.map(([k, v]) => <TR key={k}><TD>{NAME[k] ?? k}{p.chosen === k && <Badge className="ml-2" variant="info">chosen</Badge>}</TD><TD className="text-right tabular">{fmt(v, 3)}</TD><TD className="text-right tabular">{fmt(p.brier?.[k] ?? null, 4)}</TD></TR>)}</TBody>
          </Table>
        )}
        {p.shown && p.calibration.length > 0 && (
          <div className="grid gap-4 lg:grid-cols-2">
            <Chart spec={{ type: "line", title: "Calibration by decile", subtitle: "Predicted against observed key-event rate on the holdout", unit: "%", x: "decile", data: p.calibration.map((c) => ({ decile: `D${c.decile}`, predicted: c.predicted * 100, observed: c.observed * 100 })), series: [{ key: "predicted", label: "Predicted" }, { key: "observed", label: "Observed" }], height: 240 }} />
            <div>
              <p className="mb-2 text-sm font-semibold">What drives it</p>
              <BarList items={p.drivers.slice(0, 8).map((d) => ({ label: d.label, value: Math.round(d.importance * 1000) / 1000 }))} color={ACCENT} />
              <p className="mt-2 text-xs text-muted-foreground">Permutation importance: the drop in holdout AUC when the feature is shuffled.</p>
              {p.top_decile && <p className="mt-2">Top decile: {p.top_decile.display}</p>}
            </div>
          </div>
        )}
        <p className="text-xs text-muted-foreground">
          {p.holdout?.holdout_from ? `Time split: trained before ${p.holdout.holdout_from}, tested on ${p.holdout.holdout_from} to ${p.holdout.holdout_to} (${fmtInt(p.holdout.train_rows)} training rows, ${fmtInt(p.holdout.holdout_rows)} holdout rows). ` : ""}
          {p.gates ? `Shown only when the holdout AUC is at least ${fmt(p.gates.auc_min, 2)}; a more complex model must beat the logistic baseline by ${fmt(p.gates.beat_baseline_by, 3)}.` : ""}
        </p>
      </CardContent>
    </Card>
  );
}

export function LearningsList({ l }: { l: FitResult["learnings"] }) {
  if (!l?.learnings.length) return <p className="rounded-2xl border bg-card p-4 text-sm text-muted-foreground">No comparison passed its sample and significance gates in this period. {l?.gates.rule}</p>;
  return (
    <div className="space-y-3">
      {l.learnings.map((x) => (
        <Card key={x.id}>
          <CardContent className="space-y-2 p-4 text-sm">
            <div className="flex flex-wrap items-center gap-2"><Badge variant={KIND[x.kind].variant}>{KIND[x.kind].label}</Badge><p className="font-semibold">{x.title}</p><Badge variant="outline" className="ml-auto">{x.confidence} confidence</Badge></div>
            <p>{x.body}</p>
            <div className="flex flex-wrap gap-1.5">{x.evidence.map((e) => <Badge key={e.id} variant="muted" title={e.label}>{e.label}: {e.display}</Badge>)}</div>
            <p className="text-xs text-muted-foreground">Sample: {x.sample}</p>
            {x.action && <p className="rounded-xl bg-muted/50 p-2.5"><span className="font-semibold">Do:</span> {x.action}</p>}
          </CardContent>
        </Card>
      ))}
      <details className="rounded-2xl border bg-card p-4 text-sm text-muted-foreground">
        <summary className="cursor-pointer font-semibold text-foreground">How a learning earns its place{l.skipped.length ? ` · ${l.skipped.length} held back` : ""}</summary>
        <p className="mt-2">{l.gates.rule} Learnings are built by rules from the counts; no language model writes them.</p>
        {l.skipped.length > 0 && <ul className="mt-2 list-disc space-y-1 pl-5">{l.skipped.map((s) => <li key={s}>{s}</li>)}</ul>}
      </details>
    </div>
  );
}

function CopyButton({ text }: { text: string }) {
  const [done, setDone] = React.useState(false);
  return (
    <Button size="sm" variant="outline" onClick={() => { void navigator.clipboard?.writeText(text).then(() => { setDone(true); window.setTimeout(() => setDone(false), 1500); }); }}>
      {done ? <Check className="size-3.5" /> : <Copy className="size-3.5" />} {done ? "Copied" : "Copy audience definition"}
    </Button>
  );
}

function Row({ k, children }: { k: string; children: React.ReactNode }) {
  return <div className="grid grid-cols-[7.5rem_1fr] gap-2"><dt className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">{k}</dt><dd>{children}</dd></div>;
}

export function NurtureProgramme({ n }: { n: Nurture | undefined }) {
  if (!n?.cards.length) return <p className="rounded-2xl border bg-card p-4 text-sm text-muted-foreground">The nurture programme is built from fitted segments. Fit the segments first.</p>;
  return (
    <div className="space-y-4">
      <div className="grid gap-3 md:grid-cols-3">{n.stages.map((s) => (
        <div key={s.stage} className="rounded-2xl border bg-card p-3 text-sm"><p className="font-semibold">{s.label}</p><p className="text-xs text-muted-foreground">{s.focus}</p><p className="mt-1 text-xs">{s.segments.length ? s.segments.join(" · ") : "No segment sits here"}</p></div>
      ))}</div>
      <div className="grid gap-4 xl:grid-cols-2">{n.cards.map((c) => (
        <Card key={c.idx}>
          <CardHeader className="pb-2">
            <CardTitle className="flex flex-wrap items-center gap-2 text-base"><span className="size-2.5 rounded-full" style={{ background: colourOf(c.idx) }} />{c.name}<Badge variant={TIER[c.tier].variant}>{TIER[c.tier].label}</Badge><Badge variant="outline">{c.stage_label}</Badge></CardTitle>
          </CardHeader>
          <CardContent className="space-y-3 text-sm">
            <dl className="space-y-1.5">
              <Row k="Next best action">{c.next_best_action}</Row>
              <Row k="Channel">{c.channel_label}</Row>
              <Row k="Message angle">{c.message_angle}</Row>
              <Row k="Content">{c.content.text}</Row>
              <Row k="Cadence">{c.cadence}</Row>
              <Row k="Goal">{c.goal}</Row>
              <Row k="Watch">{c.leading_indicator}</Row>
              {c.monthly_volume?.value != null && <Row k="Volume">{fmtInt(c.monthly_volume.value)} {c.monthly_volume.unit} <BasisBadge basis={c.monthly_volume.basis} note={c.monthly_volume.note} /></Row>}
            </dl>
            <div className="rounded-xl bg-muted/50 p-2.5">
              <p className="mb-1 text-xs font-semibold uppercase tracking-wide text-muted-foreground">Audience definition</p>
              <p className="whitespace-pre-wrap font-mono text-xs">{c.audience_definition}</p>
              <div className="mt-2"><CopyButton text={c.audience_definition} /></div>
            </div>
          </CardContent>
        </Card>
      ))}</div>
      <div className="grid gap-4 xl:grid-cols-2">
        <Card>
          <CardHeader><CardTitle>Always-on weekly calendar</CardTitle><CardDescription>The same rhythm every week; the segments re-fill themselves as people move.</CardDescription></CardHeader>
          <CardContent><Table><THead><TR><TH>Day</TH><TH>Activity</TH><TH>Segments</TH></TR></THead>
            <TBody>{n.calendar.map((d) => <TR key={d.day}><TD className="font-semibold">{d.day}</TD><TD>{d.activity}</TD><TD className="text-xs text-muted-foreground">{d.segments.join(" · ") || "—"}</TD></TR>)}</TBody></Table></CardContent>
        </Card>
        <Card>
          <CardHeader><CardTitle>When to re-evaluate</CardTitle><CardDescription>Triggers that should change the programme before the next refit.</CardDescription></CardHeader>
          <CardContent><ul className="space-y-2 text-sm">{n.triggers.map((t) => <li key={t.when} className="rounded-xl bg-muted/50 p-2.5"><span className="font-semibold">When</span> {t.when} <span className="font-semibold">then</span> {t.then}</li>)}</ul></CardContent>
        </Card>
      </div>
      <p className="text-xs text-muted-foreground">{n.method}{n.assumed.length ? ` Assumed: ${n.assumed.join(" ")}` : ""}</p>
    </div>
  );
}

/** Data-depth banner: says plainly whether segments are people or groups of visits. */
export function DepthBanner({ b }: { b: Board }) {
  const user = b.depth.level === "user";
  return (
    <div className={cn("mb-4 flex flex-wrap items-center gap-2 rounded-2xl border p-3 text-sm", user ? "bg-emerald-500/5" : "bg-amber-500/5")}>
      <Badge variant={user ? "success" : "warning"}>{user ? "User level" : "Visit groups"}</Badge>
      <p className="min-w-0 flex-1">{b.depth.note}</p>
      <p className="text-xs text-muted-foreground tabular">{user ? `${fmtInt(b.depth.users)} users` : `${fmtInt(b.depth.cells)} visit groups · ${fmtInt(b.depth.sessions)} sessions · ${b.depth.days_with_data} days`}</p>
    </div>
  );
}

/** The live work log of the fit job. */
export function JobLog({ job }: { job: NonNullable<Board["job"]> }) {
  const ref = React.useRef<HTMLDivElement>(null);
  React.useEffect(() => { if (ref.current) ref.current.scrollTop = ref.current.scrollHeight; }, [job.log.length]);
  return (
    <div className="mb-4 rounded-2xl border bg-card p-3">
      <div className="mb-2 flex items-center gap-2 text-sm font-semibold">
        {job.status === "running" ? <><span className="size-2 animate-pulse rounded-full bg-sky-500" /> Fitting segments…</> : job.status === "failed" ? <Badge variant="danger">The fit failed</Badge> : <Badge variant="success">Fit finished</Badge>}
      </div>
      <div ref={ref} className="max-h-44 overflow-y-auto rounded-xl bg-muted/60 p-2.5 font-mono text-xs leading-relaxed">
        {job.log.length ? job.log.map((l, i) => <p key={i}>{l}</p>) : <p className="text-muted-foreground">Starting…</p>}
        {job.error && <p className="text-rose-600">{job.error}</p>}
      </div>
    </div>
  );
}
