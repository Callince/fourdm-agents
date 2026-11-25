"use client";
import * as React from "react";
import { Check, Save, Sparkles, Wand2, ListChecks, Pencil } from "lucide-react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Checkbox, Input, Select, Switch, Label } from "@/components/ui/form";
import { Chart } from "@/components/ui/charts";
import { EmptyState, ErrorState, Skeleton } from "@/components/ui/states";
import { api, type ApiClientError } from "@/lib/api";
import { cn, fmtInt, pct } from "@/lib/utils";
import { Composition, ConsentNotice, ProfileStats } from "./composition";
import { InsightPanel } from "./insight-panel";
import type { ClusterCard, Discovery } from "./types";

export function DiscoverTab({ onSaved }: { onSaved: () => void }) {
  const [auto, setAuto] = React.useState(true);
  const [k, setK] = React.useState(4);
  const [run, setRun] = React.useState<Discovery | null>(null);
  const [error, setError] = React.useState<ApiClientError | null>(null);
  const [busy, setBusy] = React.useState(false);
  const [selected, setSelected] = React.useState<Set<number>>(new Set());
  const [names, setNames] = React.useState<Record<number, string>>({});
  const [focus, setFocus] = React.useState<number>(0);
  const [schedule, setSchedule] = React.useState("nightly");
  const [saving, setSaving] = React.useState(false);

  const discover = async () => {
    setBusy(true);
    setError(null);
    try {
      const r = await api.post<Discovery>("/api/segments/preview", { kind: "cluster", ...(auto ? {} : { k }) });
      setRun(r);
      setSelected(new Set());
      setNames({});
      setFocus(0);
      if (auto) setK(r.k);
    } catch (e) {
      setError(e as ApiClientError);
    } finally {
      setBusy(false);
    }
  };

  const save = async (only?: number) => {
    if (!run) return;
    const clusters = only != null ? [only] : [...selected];
    if (!clusters.length) return toast.error("Pick at least one cluster");
    setSaving(true);
    try {
      const r = await api.post<{ saved: { id: string; name: string; size: number }[] }>("/api/segments", {
        kind: "cluster",
        runId: run.runId,
        k: run.k,
        clusters,
        names: Object.fromEntries(clusters.filter((c) => names[c]?.trim()).map((c) => [String(c), names[c].trim()])),
        refresh_schedule: schedule,
      });
      toast.success(`Saved ${r.saved.length} segment${r.saved.length > 1 ? "s" : ""}`, { description: r.saved.map((s) => `${s.name} (${fmtInt(s.size)})`).join(", ") });
      setSelected(new Set());
      onSaved();
    } catch (e) {
      const err = e as ApiClientError;
      toast.error(err.message, { description: err.hint });
    } finally {
      setSaving(false);
    }
  };

  const fc = run?.clusters[focus] ?? null;
  return (
    <div className="space-y-4">
      <Card>
        <CardContent className="flex flex-col gap-4 pt-5 lg:flex-row lg:items-center">
          <div className="flex-1">
            <p className="font-display font-semibold">Discover clusters</p>
            <p className="text-sm text-muted-foreground">
              k-means++ over each visitor&apos;s feature vector (engagement, recency, funnel stage, content-affinity shares, device, region), standardised. Auto picks the k between 3 and 7 with the best silhouette score; set k yourself (2–8) to override.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-4">
            <label className="flex items-center gap-2 text-sm font-semibold">
              <Switch checked={auto} onCheckedChange={setAuto} /> Auto k
            </label>
            <div className={cn("flex items-center gap-2", auto && "opacity-50")}>
              <Label htmlFor="k">k = {k}</Label>
              <input id="k" type="range" min={2} max={8} value={k} disabled={auto} onChange={(e) => setK(Number(e.target.value))} className="w-32 accent-[var(--m-audience)]" />
            </div>
            <Button onClick={discover} loading={busy}>
              <Wand2 /> {run ? "Re-run" : "Discover clusters"}
            </Button>
          </div>
        </CardContent>
      </Card>

      {error && <ErrorState error={error} onRetry={discover} />}
      {busy && !run && (
        <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
          {[0, 1, 2].map((i) => (
            <Skeleton key={i} className="h-56 rounded-2xl" />
          ))}
        </div>
      )}
      {!run && !busy && !error && (
        <EmptyState icon={Sparkles} title="No clusters yet" body="Run discovery to let the statistics find natural groups in your audience. Names are added afterwards, from each cluster's numbers." action={<Button onClick={discover}>Discover clusters</Button>} />
      )}

      {run && (
        <>
          <div className="grid gap-4 lg:grid-cols-3">
            <Card className="lg:col-span-1">
              <CardHeader>
                <CardTitle>Model fit</CardTitle>
                <CardDescription>
                  k = {run.k} ({run.auto ? "best silhouette of k = 3–7" : "your choice"}) · silhouette {run.silhouette.toFixed(3)} · {fmtInt(run.n)} visitors · {(run.ms / 1000).toFixed(1)}s
                </CardDescription>
              </CardHeader>
              <CardContent>
                <Chart spec={{ type: "bar", height: 150, x: "label", data: run.scores.map((s) => ({ label: `k=${s.k}${s.k === run.k ? " ✓" : ""}`, value: +s.silhouette.toFixed(3) })), series: [{ key: "value", label: "Silhouette", color: "var(--m-audience)" }] }} />
                <p className="mt-2 text-xs text-muted-foreground">
                  Silhouette −1…1: higher means tighter, better-separated clusters. Sampled on {fmtInt(run.sample.silhouette)} visitors; fitted on {fmtInt(run.sample.fit)}.
                </p>
                <div className="mt-2">
                  {run.naming.named_by === "llm" ? (
                    <Badge variant="brand">
                      <Sparkles /> Named by AI · {run.naming.model?.split("/").pop()}
                    </Badge>
                  ) : (
                    <Badge variant="muted">
                      <ListChecks /> Named by rules
                    </Badge>
                  )}
                  {run.naming.error && <p className="mt-1 text-xs text-destructive">{run.naming.error}</p>}
                  {run.naming.named_by === "rules" && !run.naming.error && <p className="mt-1 text-xs text-muted-foreground">Rule-based names — add an OpenRouter key in Settings → Credentials for AI naming.</p>}
                </div>
              </CardContent>
            </Card>
            <div className="lg:col-span-2">
              {fc && <InsightPanel title={names[fc.index] || fc.naming.name} context={`Cluster ${fc.index + 1} of ${run.k} from k-means. ${fc.naming.description}`} profile={fc.profile} fallback={`${fc.naming.description} ${fc.naming.who}`} />}
              {fc && (
                <Card className="mt-4">
                  <CardHeader>
                    <CardTitle className="truncate">Composition · {names[fc.index] || fc.naming.name}</CardTitle>
                  </CardHeader>
                  <CardContent className="space-y-3">
                    <ProfileStats p={fc.profile} />
                    <Composition p={fc.profile} />
                  </CardContent>
                </Card>
              )}
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-3 rounded-2xl border bg-card p-3">
            <p className="text-sm">
              <b className="tabular">{selected.size}</b> selected
            </p>
            <Select value={schedule} onChange={(e) => setSchedule(e.target.value)} className="h-9 w-40" aria-label="Refresh schedule">
              <option value="hourly">Refresh hourly</option>
              <option value="nightly">Refresh nightly</option>
              <option value="manual">Manual refresh</option>
            </Select>
            <Button size="sm" onClick={() => save()} loading={saving} disabled={!selected.size}>
              <Save /> Save selected as segments
            </Button>
            <p className="text-xs text-muted-foreground">Each cluster becomes its own segment; refreshes re-assign visitors to these saved centroids.</p>
          </div>

          <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
            {run.clusters.map((c) => (
              <ClusterCardView
                key={c.index}
                c={c}
                active={focus === c.index}
                selected={selected.has(c.index)}
                name={names[c.index] ?? c.naming.name}
                onName={(v) => setNames((n) => ({ ...n, [c.index]: v }))}
                onFocus={() => setFocus(c.index)}
                onToggle={() =>
                  setSelected((s) => {
                    const n = new Set(s);
                    if (n.has(c.index)) n.delete(c.index);
                    else n.add(c.index);
                    return n;
                  })
                }
                onSave={() => save(c.index)}
                saving={saving}
              />
            ))}
          </div>
        </>
      )}
    </div>
  );
}

function ClusterCardView({ c, active, selected, name, onName, onFocus, onToggle, onSave, saving }: { c: ClusterCard; active: boolean; selected: boolean; name: string; onName: (v: string) => void; onFocus: () => void; onToggle: () => void; onSave: () => void; saving: boolean }) {
  const [editing, setEditing] = React.useState(false);
  return (
    <Card className={cn("flex flex-col transition", active && "ring-2 ring-[var(--m-audience)]", selected && "border-[var(--m-audience)]")}>
      <CardHeader className="gap-2">
        <div className="flex items-start gap-2">
          <Checkbox checked={selected} onCheckedChange={onToggle} aria-label={`Select ${name}`} className="mt-1" />
          <div className="min-w-0 flex-1">
            {editing ? (
              <Input autoFocus value={name} onChange={(e) => onName(e.target.value)} onBlur={() => setEditing(false)} onKeyDown={(e) => e.key === "Enter" && setEditing(false)} className="h-8" maxLength={120} />
            ) : (
              <button type="button" onClick={onFocus} className="group flex items-center gap-1.5 text-left">
                <span className="font-display text-base font-semibold leading-tight">{name}</span>
              </button>
            )}
            <p className="mt-0.5 text-xs text-muted-foreground tabular">
              {fmtInt(c.size)} visitors · {pct(c.share)} of audience · conv {pct(c.conversionRate)}
            </p>
          </div>
          <Button size="icon" variant="ghost" className="size-7" aria-label="Rename" onClick={() => setEditing((e) => !e)}>
            <Pencil />
          </Button>
        </div>
      </CardHeader>
      <CardContent className="flex flex-1 flex-col gap-3">
        <p className="text-sm">{c.naming.description}</p>
        <div className="flex flex-wrap gap-1.5">
          {c.deviations.slice(0, 5).map((d) => (
            <Badge key={d.key} variant={d.z > 0 ? "info" : "muted"} title={`${d.label}: ${d.z > 0 ? "+" : ""}${d.z.toFixed(2)} SD vs average`}>
              {d.z > 0 ? "▲" : "▼"} {d.text}
            </Badge>
          ))}
        </div>
        {c.naming.suggested_actions.length > 0 && (
          <ul className="space-y-1 text-sm">
            {c.naming.suggested_actions.map((a) => (
              <li key={a} className="flex gap-2">
                <Check className="mt-0.5 size-3.5 shrink-0 text-m-audience" />
                <span>{a}</span>
              </li>
            ))}
          </ul>
        )}
        <ConsentNotice size={c.size} consented={c.consented} className="text-xs" />
        <div className="mt-auto flex gap-2 pt-1">
          <Button size="sm" variant="outline" onClick={onFocus}>
            Details
          </Button>
          <Button size="sm" onClick={onSave} loading={saving}>
            <Save /> Save as segment
          </Button>
        </div>
      </CardContent>
    </Card>
  );
}
