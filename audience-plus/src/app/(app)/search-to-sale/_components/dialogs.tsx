"use client";
import * as React from "react";
import { AlertTriangle, CloudDownload, Plus, RotateCcw, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Field, Input, Select, Switch } from "@/components/ui/form";
import { ErrorState, LoadingBlock } from "@/components/ui/states";
import { api, useApi, type ApiClientError } from "@/lib/api";
import { cn, fmt } from "@/lib/utils";
import type { CollectPlan } from "@/server/s2s/types";
import { ACCENT } from "./shared";

// ── Collect now ─────────────────────────────────────────────
export function CollectDialog({ open, onOpenChange, onStarted }: { open: boolean; onOpenChange: (o: boolean) => void; onStarted: () => void }) {
  const [plan, setPlan] = React.useState<CollectPlan | null>(null);
  const [err, setErr] = React.useState<ApiClientError | null>(null);
  const [busy, setBusy] = React.useState(false);
  const fetchPlan = React.useCallback(() => api.post<{ plan: CollectPlan }>("/api/s2s/collect?dryRun=1").then((r) => setPlan(r.plan)).catch((e) => setErr(e)), []);
  const load = () => {
    setPlan(null);
    setErr(null);
    void fetchPlan();
  };
  // Mounted only while open, so this runs once per opening; state is set in the promise callbacks.
  React.useEffect(() => { void fetchPlan(); }, [fetchPlan]);
  const start = async () => {
    setBusy(true);
    try {
      const r = await api.post<{ started: boolean; plan: CollectPlan }>("/api/s2s/collect");
      if (r.started) {
        toast.success("Collection started", { description: "Market visibility is being pulled; the index recomputes when it finishes." });
        onStarted();
        onOpenChange(false);
      } else toast.info("Nothing to collect", { description: r.plan.missing[0] });
    } catch (e) {
      toast.error((e as ApiClientError).message, { description: (e as ApiClientError).hint });
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent title="Collect market visibility" description="Pulls Google Trends interest (India + states) and the brand's Google positions. Nothing is called until you confirm.">
        {err ? (
          <ErrorState error={err} onRetry={load} />
        ) : !plan ? (
          <LoadingBlock rows={4} />
        ) : (
          <div className="space-y-4">
            {plan.calls.length ? (
              <ul className="divide-y rounded-2xl border">
                {plan.calls.map((c, i) => (
                  <li key={i} className="flex items-start justify-between gap-3 p-3 text-sm">
                    <span className="min-w-0">
                      <span className="block font-semibold">{c.count}× {c.provider === "ahrefs" ? "Ahrefs" : "DataForSEO"} <span className="font-mono text-[11px] font-normal text-muted-foreground">{c.endpoint}</span></span>
                      <span className="block text-xs text-muted-foreground">{c.purpose}</span>
                    </span>
                    <span className="shrink-0 font-semibold tabular">{c.provider === "ahrefs" ? `~${fmt(plan.ahrefsUnits)} units` : `$${fmt(c.costUsd, 3)}`}</span>
                  </li>
                ))}
                <li className="flex items-center justify-between p-3 text-sm font-bold">
                  <span>Estimated cost</span>
                  <span className="tabular">${fmt(plan.estCostUsd, 3)}{plan.ahrefsUnits ? ` + ~${fmt(plan.ahrefsUnits)} Ahrefs units` : ""}</span>
                </li>
              </ul>
            ) : (
              <p className="rounded-2xl border border-dashed p-4 text-sm text-muted-foreground">No market source is connected, so there is nothing to call. The index keeps running on first-party organic-search demand.</p>
            )}
            {plan.backfillWeeks > 0 && plan.calls.length > 0 && <p className="text-xs text-muted-foreground">First run: Google Trends backfills {plan.backfillWeeks} weeks in the same calls — no extra cost.</p>}
            {plan.missing.map((m) => (
              <p key={m} className="flex gap-2 rounded-xl bg-amber-500/8 p-2.5 text-xs text-amber-800 dark:text-amber-200"><AlertTriangle className="size-4 shrink-0" />{m}</p>
            ))}
            <p className="text-xs text-muted-foreground">Estimate uses list prices; the run records what DataForSEO actually billed. {plan.keywords} keywords · {plan.regions} regions tracked.</p>
            <div className="flex justify-end gap-2">
              <Button variant="outline" onClick={() => onOpenChange(false)}>Cancel</Button>
              <Button onClick={start} loading={busy} disabled={!plan.calls.length}>
                <CloudDownload /> Collect now{plan.estCostUsd ? ` · $${fmt(plan.estCostUsd, 2)}` : ""}
              </Button>
            </div>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}

// ── Settings (admin) ─────────────────────────────────────────────
type Cfg = { topics: Record<string, string[]>; regions: string[]; domain: string; cadence: "weekly" | "daily" | "manual"; maxSerpKeywords: number; regionalTrends: boolean; maxTrendsCalls: number; positionSource: "auto" | "dataforseo" | "ahrefs" | "none" };
type CfgResp = { config: Cfg; isDefault: boolean; isDemo: boolean; tenantDomain: string | null; domainUsable: boolean; defaults: { topics: Record<string, string[]>; regions: string[] }; regionsSeen: { region: string; leads: number }[]; market: { dataforseo: boolean; ahrefs: boolean } };
type TopicDraft = { id: number; name: string; keywords: string };

export function ConfigDialog({ open, onOpenChange, onSaved }: { open: boolean; onOpenChange: (o: boolean) => void; onSaved: () => void }) {
  const st = useApi<CfgResp>(open ? "/api/s2s/config" : null);
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent wide title="Search-to-Sale settings" description="Which topics and keywords to track, in which states, and how often to pull market data.">
        {st.error ? <ErrorState error={st.error} onRetry={st.reload} /> : !st.data ? <LoadingBlock rows={6} /> : <ConfigForm data={st.data} onCancel={() => onOpenChange(false)} onSaved={() => { onSaved(); onOpenChange(false); }} />}
      </DialogContent>
    </Dialog>
  );
}

function ConfigForm({ data, onCancel, onSaved }: { data: CfgResp; onCancel: () => void; onSaved: () => void }) {
  const seq = React.useRef(0);
  const toDrafts = (t: Record<string, string[]>) => Object.entries(t).map(([name, kws], i) => ({ id: i, name, keywords: kws.join(", ") }));
  const [topics, setTopics] = React.useState<TopicDraft[]>(() => toDrafts(data.config.topics));
  const [regions, setRegions] = React.useState<string[]>(data.config.regions);
  const [extraRegion, setExtraRegion] = React.useState("");
  const [cfg, setCfg] = React.useState<Omit<Cfg, "topics" | "regions">>(() => {
    const { topics: _t, regions: _r, ...rest } = data.config;
    void _t; void _r;
    return rest;
  });
  const [saving, setSaving] = React.useState(false);
  const [errors, setErrors] = React.useState<Record<string, string>>({});
  const nextId = () => 1000 + seq.current++;

  const allRegions = [...new Set([...data.regionsSeen.map((r) => r.region), ...regions])];
  const leadsFor = (r: string) => data.regionsSeen.find((x) => x.region === r)?.leads;

  const save = async () => {
    const t: Record<string, string[]> = {};
    const errs: Record<string, string> = {};
    for (const d of topics) {
      const name = d.name.trim();
      const kws = d.keywords.split(",").map((k) => k.trim()).filter(Boolean);
      if (!name) { errs[`t${d.id}`] = "Name the topic"; continue; }
      if (!kws.length) { errs[`t${d.id}`] = "Add at least one keyword"; continue; }
      if (t[name]) { errs[`t${d.id}`] = "Duplicate topic"; continue; }
      t[name] = kws;
    }
    if (!Object.keys(t).length) errs.topics = "Track at least one topic";
    if (!regions.length) errs.regions = "Pick at least one region";
    setErrors(errs);
    if (Object.keys(errs).length) return;
    setSaving(true);
    try {
      await api.put("/api/s2s/config", { ...cfg, domain: cfg.domain.trim() || undefined, topics: t, regions });
      toast.success("Search-to-Sale settings saved", { description: "The index is recomputing with the new topics and regions." });
      onSaved();
    } catch (e) {
      const ae = e as ApiClientError;
      if (ae.fields) setErrors(ae.fields);
      toast.error(ae.message, { description: ae.hint });
    } finally {
      setSaving(false);
    }
  };

  return (
          <div className="space-y-6">
            {data.isDefault && <p className="rounded-xl bg-muted/60 p-3 text-xs text-muted-foreground">These are defaults derived from your own data (most-researched topics, matching on-site searches, lead-producing states). Save to make them yours.</p>}

            <section className="space-y-2">
              <div className="flex items-center justify-between">
                <h4 className="font-display text-sm font-semibold">Topics & keywords</h4>
                <div className="flex gap-2">
                  <Button size="sm" variant="ghost" onClick={() => setTopics(toDrafts(data.defaults.topics))}><RotateCcw /> Defaults</Button>
                  <Button size="sm" variant="outline" disabled={topics.length >= 16} onClick={() => setTopics([...topics, { id: nextId(), name: "", keywords: "" }])}><Plus /> Topic</Button>
                </div>
              </div>
              <p className="text-xs text-muted-foreground">The topic name must match a topic or product tag in your events. The first keyword is the Google Trends head term; all keywords get rank checks (up to the SERP cap).</p>
              {errors.topics && <p className="text-xs font-medium text-destructive">{errors.topics}</p>}
              <div className="space-y-2">
                {topics.map((d, i) => (
                  <div key={d.id} className="grid gap-2 rounded-xl border p-2.5 sm:grid-cols-[160px_1fr_auto]">
                    <Input aria-label={`Topic ${i + 1} name`} placeholder="range" value={d.name} onChange={(e) => setTopics(topics.map((x) => (x.id === d.id ? { ...x, name: e.target.value } : x)))} aria-invalid={!!errors[`t${d.id}`]} />
                    <Input aria-label={`Topic ${i + 1} keywords`} placeholder="voltra range, electric scooter range" value={d.keywords} onChange={(e) => setTopics(topics.map((x) => (x.id === d.id ? { ...x, keywords: e.target.value } : x)))} aria-invalid={!!errors[`t${d.id}`]} />
                    <Button size="icon" variant="ghost" aria-label="Remove topic" onClick={() => setTopics(topics.filter((x) => x.id !== d.id))}><Trash2 /></Button>
                    {errors[`t${d.id}`] && <p className="text-xs font-medium text-destructive sm:col-span-3">{errors[`t${d.id}`]}</p>}
                  </div>
                ))}
              </div>
            </section>

            <section className="space-y-2">
              <h4 className="font-display text-sm font-semibold">Regions</h4>
              <p className="text-xs text-muted-foreground">Indian states, spelled as on your leads. Lead counts shown where known.</p>
              {errors.regions && <p className="text-xs font-medium text-destructive">{errors.regions}</p>}
              <div className="flex flex-wrap gap-1.5">
                {allRegions.map((r) => {
                  const on = regions.includes(r);
                  return (
                    <button key={r} type="button" aria-pressed={on} onClick={() => setRegions(on ? regions.filter((x) => x !== r) : [...regions, r])}
                      className={cn("rounded-full border px-3 py-1 text-xs font-semibold transition", on ? "text-white" : "text-muted-foreground hover:bg-muted")}
                      style={on ? { background: ACCENT, borderColor: ACCENT } : undefined}>
                      {r}{leadsFor(r) != null ? ` · ${leadsFor(r)}` : ""}
                    </button>
                  );
                })}
              </div>
              <div className="flex gap-2">
                <Input placeholder="Add a state, e.g. Punjab" value={extraRegion} onChange={(e) => setExtraRegion(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter" && extraRegion.trim()) { setRegions([...new Set([...regions, extraRegion.trim()])]); setExtraRegion(""); } }} />
                <Button variant="outline" disabled={!extraRegion.trim()} onClick={() => { setRegions([...new Set([...regions, extraRegion.trim()])]); setExtraRegion(""); }}>Add</Button>
              </div>
            </section>

            <section className="grid gap-4 sm:grid-cols-2">
              <Field label="Brand domain for rank checks" hint={data.domainUsable ? `Default: ${data.tenantDomain}` : `${data.tenantDomain ?? "No domain"} is a placeholder — set the real one to enable rank checks.`} error={errors.domain}>
                <Input placeholder={data.tenantDomain ?? "brand.in"} value={cfg.domain} onChange={(e) => setCfg({ ...cfg, domain: e.target.value })} />
              </Field>
              <Field label="Collection cadence" hint={data.isDemo ? "The demo brand never collects automatically." : "Nightly job checks whether a pull is due."}>
                <Select value={cfg.cadence} onChange={(e) => setCfg({ ...cfg, cadence: e.target.value as Cfg["cadence"] })}>
                  <option value="weekly">Weekly</option>
                  <option value="daily">Daily</option>
                  <option value="manual">Manual only</option>
                </Select>
              </Field>
              <Field label="Rank source" hint={`DataForSEO ${data.market.dataforseo ? "connected" : "not connected"} · Ahrefs ${data.market.ahrefs ? "connected" : "not connected"}`}>
                <Select value={cfg.positionSource} onChange={(e) => setCfg({ ...cfg, positionSource: e.target.value as Cfg["positionSource"] })}>
                  <option value="auto">Auto (DataForSEO, else Ahrefs)</option>
                  <option value="dataforseo">DataForSEO SERP</option>
                  <option value="ahrefs">Ahrefs organic keywords</option>
                  <option value="none">None (Trends demand only)</option>
                </Select>
              </Field>
              <Field label="SERP keywords per collection" hint="Cost cap: one live SERP call per keyword (~$0.002 each).">
                <Input type="number" min={0} max={200} value={cfg.maxSerpKeywords} onChange={(e) => setCfg({ ...cfg, maxSerpKeywords: Math.max(0, Math.min(200, Number(e.target.value) || 0)) })} />
              </Field>
              <Field label="Trends calls per collection" hint="Cost cap on Google Trends explore calls (~$0.009 each).">
                <Input type="number" min={0} max={200} value={cfg.maxTrendsCalls} onChange={(e) => setCfg({ ...cfg, maxTrendsCalls: Math.max(0, Math.min(200, Number(e.target.value) || 0)) })} />
              </Field>
              <div className="flex items-center justify-between gap-3 rounded-xl border p-3">
                <span className="text-sm">
                  <span className="block font-semibold">Per-state Trends series</span>
                  <span className="block text-xs text-muted-foreground">Off: states use the national series × their share of interest.</span>
                </span>
                <Switch checked={cfg.regionalTrends} onCheckedChange={(v) => setCfg({ ...cfg, regionalTrends: v })} aria-label="Per-state Trends series" />
              </div>
            </section>

            <div className="flex flex-col-reverse gap-2 sm:flex-row sm:items-center sm:justify-between">
              <span className="text-xs text-muted-foreground">{topics.length} topics · {regions.length} regions {data.isDemo && <Badge variant="warning" className="ml-1">Demo brand</Badge>}</span>
              <div className="flex justify-end gap-2">
                <Button variant="outline" onClick={onCancel}>Cancel</Button>
                <Button onClick={save} loading={saving}>Save settings</Button>
              </div>
            </div>
          </div>
  );
}
