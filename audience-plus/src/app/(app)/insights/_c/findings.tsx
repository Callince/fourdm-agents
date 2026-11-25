"use client";
import * as React from "react";
import { toast } from "sonner";
import { CheckCircle2, CircleSlash, FlaskConical, Info, RefreshCw, TriangleAlert, XCircle } from "lucide-react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Async, EmptyState } from "@/components/ui/states";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Table, THead, TBody, TR, TH, TD } from "@/components/ui/table";
import { api, useApi } from "@/lib/api";
import { ago, cn, fmt, fmtInt, pct } from "@/lib/utils";

type Status = "reportable" | "held" | "insufficient" | "error";
type Scenario = {
  scenario: string; status: Status; headline: string;
  value: number | null; unit: string | null;
  ci_low: number | null; ci_high: number | null; p_value: number | null; n_total: number | null;
  computed_at: string; payload: Record<string, unknown>;
};
type Resp = {
  lastRun: { started_at: string; finished_at: string | null; status: string; scenarios: number; reportable: number; notes: Record<string, unknown> } | null;
  scenarios: Scenario[];
  reportable: number;
};

const STATUS: Record<Status, { label: string; variant: "success" | "warning" | "muted" | "danger"; icon: React.ComponentType<{ className?: string }>; blurb: string }> = {
  reportable: { label: "Safe to report", variant: "success", icon: CheckCircle2, blurb: "Passed its sample-size, effect-size and significance gates." },
  held: { label: "Held back", variant: "warning", icon: TriangleAlert, blurb: "Computed, but it failed a gate. Visible to us; not for the client." },
  insufficient: { label: "Needs data", variant: "muted", icon: CircleSlash, blurb: "The inputs do not exist yet." },
  error: { label: "Failed", variant: "danger", icon: XCircle, blurb: "The analysis raised an error." },
};

/** Format the headline figure according to the unit the engine declared. */
function Figure({ s }: { s: Scenario }) {
  if (s.value === null) return null;
  const v = s.value;
  const cur = (s.payload.currency as string) ?? "INR";
  const sym = cur === "INR" ? "₹" : cur === "USD" ? "$" : "";
  const txt =
    s.unit === "rate" || s.unit === "rate_difference" ? pct(v)
    : s.unit === "currency" ? `${sym}${fmtInt(v)}`
    : s.unit === "auc" ? v.toFixed(3)
    : s.unit === "index" ? `${v.toFixed(2)}x`
    : fmt(v, Math.abs(v) < 10 ? 1 : 0);
  const ci = s.ci_low !== null && s.ci_high !== null;
  return (
    <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
      <span className="font-display text-3xl tabular">{txt}</span>
      {ci && (
        <span className="text-xs text-muted-foreground tabular">
          95% CI {s.unit === "rate" || s.unit === "rate_difference" ? `${pct(s.ci_low)} – ${pct(s.ci_high)}` : `${fmt(s.ci_low!, 2)} – ${fmt(s.ci_high!, 2)}`}
        </span>
      )}
      {s.p_value !== null && (
        <span className="text-xs text-muted-foreground tabular">p = {s.p_value < 0.0001 ? "<0.0001" : s.p_value.toFixed(4)}</span>
      )}
      {s.n_total !== null && <span className="text-xs text-muted-foreground tabular">n = {fmtInt(s.n_total)}</span>}
    </div>
  );
}

/** Any `rows` array in the payload, rendered generically so every scenario gets a detail table. */
function Rows({ rows }: { rows: Record<string, unknown>[] }) {
  if (!rows.length) return null;
  const cols = Object.keys(rows[0]).filter((k) => !["k"].includes(k)).slice(0, 8);
  const cell = (v: unknown) =>
    v === null || v === undefined ? "—"
    : typeof v === "number" ? (Math.abs(v) > 0 && Math.abs(v) < 1 ? pct(v) : fmt(v, Number.isInteger(v) ? 0 : 2))
    : typeof v === "boolean" ? (v ? "yes" : "no")
    : String(v);
  const label = (k: string) => k.replace(/_/g, " ").replace(/\b([a-z])/g, (m) => m.toUpperCase());
  return (
    <div className="max-h-72 overflow-auto scrollbar-thin rounded-xl border">
      <Table>
        <THead><TR>{cols.map((c) => <TH key={c} className={typeof rows[0][c] === "number" ? "text-right" : undefined}>{label(c)}</TH>)}</TR></THead>
        <TBody>
          {rows.slice(0, 60).map((r, i) => (
            <TR key={i}>{cols.map((c) => <TD key={c} className={cn("truncate", typeof r[c] === "number" && "text-right tabular")}>{cell(r[c])}</TD>)}</TR>
          ))}
        </TBody>
      </Table>
    </div>
  );
}

function ScenarioCard({ s }: { s: Scenario }) {
  const [open, setOpen] = React.useState(false);
  const meta = STATUS[s.status];
  const Icon = meta.icon;
  const title = (s.payload.title as string) ?? s.scenario;
  const rows = Array.isArray(s.payload.rows) ? (s.payload.rows as Record<string, unknown>[]) : [];
  const note = s.payload.note as string | undefined;
  const reason = s.payload.reason as string | undefined;
  const needs = s.payload.needs as string | undefined;

  return (
    <Card className={cn(s.status === "reportable" && "border-emerald-500/30")}>
      <CardHeader>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <CardTitle className="flex items-center gap-2">
            <Icon className="size-4 shrink-0" />
            {title}
          </CardTitle>
          <Badge variant={meta.variant}>{meta.label}</Badge>
        </div>
        <CardDescription>{s.headline}</CardDescription>
      </CardHeader>
      <CardContent className="space-y-3">
        <Figure s={s} />
        {s.status === "held" && reason && (
          <p className="flex items-start gap-2 rounded-xl border border-amber-500/30 bg-amber-500/5 p-3 text-sm">
            <TriangleAlert className="mt-0.5 size-4 shrink-0 text-amber-600" />
            <span><b>Not for the client.</b> {reason}</span>
          </p>
        )}
        {s.status === "insufficient" && needs && (
          <p className="flex items-start gap-2 rounded-xl border bg-muted/40 p-3 text-sm">
            <Info className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
            <span><b>To switch this on:</b> {needs}</span>
          </p>
        )}
        {s.status === "error" && (
          <pre className="max-h-40 overflow-auto scrollbar-thin rounded-xl border bg-muted/40 p-3 text-xs">{String(s.payload.error ?? "").slice(0, 1500)}</pre>
        )}
        {note && <p className="text-xs text-muted-foreground">{note}</p>}
        {rows.length > 0 && (
          <>
            <Button variant="outline" size="sm" onClick={() => setOpen((o) => !o)}>
              {open ? "Hide" : `Show the ${rows.length > 60 ? "first 60 of " : ""}${rows.length} row(s)`}
            </Button>
            {open && <Rows rows={rows} />}
          </>
        )}
      </CardContent>
    </Card>
  );
}

export function FindingsTab() {
  const s = useApi<Resp>("/api/insights");
  const [busy, setBusy] = React.useState(false);
  const run = async () => {
    setBusy(true);
    try {
      const r = await api.post<{ ok: boolean; scenarios: number; reportable: number; error?: string }>("/api/insights/compute", {});
      if (r.ok) toast.success(`${r.reportable} of ${r.scenarios} findings are safe to report`);
      else toast.error(r.error ?? "The insight engine failed");
      s.reload();
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Async state={s} isEmpty={(d) => d.scenarios.length === 0}
      empty={
        <div className="space-y-3">
          <EmptyState icon={FlaskConical} title="No analysis has run yet"
            body="The engine computes a dozen analyses from this brand's own leads, dealers, ad spend, GA4 and Search Console — and holds back anything that fails its gates." />
          <Button variant="outline" disabled={busy} onClick={run}><RefreshCw /> {busy ? "Running…" : "Run the analysis"}</Button>
        </div>
      }>
      {(d) => (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="text-sm text-muted-foreground">
              <b className="text-foreground">{d.reportable} of {d.scenarios.length}</b> findings passed their gates.
              {d.lastRun && <> Last run {ago(d.lastRun.started_at)}{d.lastRun.status !== "ok" && <> · <span className="text-destructive">{d.lastRun.status}</span></>}.</>}
            </p>
            <Button variant="outline" disabled={busy} onClick={run}><RefreshCw /> {busy ? "Running…" : "Re-run"}</Button>
          </div>
          <p className="rounded-xl border bg-muted/30 p-3 text-xs text-muted-foreground">
            Every number is gated before it is shown as a finding: a minimum sample, a real effect, and significance
            after correction for testing a dozen things at once. Anything that fails is kept visible here with the
            reason, so we can see it without putting it in front of a client.
          </p>
          <div className="grid gap-4 lg:grid-cols-2">
            {d.scenarios.map((sc) => <ScenarioCard key={sc.scenario} s={sc} />)}
          </div>
        </div>
      )}
    </Async>
  );
}
