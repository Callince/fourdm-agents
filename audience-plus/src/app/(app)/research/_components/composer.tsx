"use client";
import * as React from "react";
import { ArrowUp, BarChart3, Compass, Cpu, FlaskConical, Globe2, Layers, MapPin, Plus, Search, Target, Trash2, Users, X, Megaphone, type LucideIcon } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import { Field, Input, Select, Switch } from "@/components/ui/form";
import { Async, EmptyState, ErrorState, LoadingBlock, Skeleton } from "@/components/ui/states";
import { useApi } from "@/lib/api";
import { cn } from "@/lib/utils";
import { OPS_BY_TYPE, OP_LABELS, RULE_FIELDS, type Op, type Rule } from "@/server/segments/rules";
import type { CatalogItem, ModelsInfo, Override, RunParams } from "./types";

export type Submit = { assessment?: string; question?: string; params: RunParams; override?: Override };

const RANGES = [7, 30, 60, 90];
const STARTERS = [
  "Why are Chennai leads converting less?",
  "Did the range-anxiety video campaign lift conversions?",
  "Where do people abandon the test-ride form?",
  "Which channels bring buyers, not just clicks?",
  "What do visitors who end up buying do before they enquire?",
  "Which products do people compare, and what should we build?",
];
const CAT_ICON: Record<string, LucideIcon> = {
  Engagement: BarChart3,
  Journeys: Compass,
  "Content & search": Search,
  "Geography & time": Globe2,
  Audience: Users,
  "Leads & outcomes": Target,
  Acquisition: Megaphone,
  Causal: FlaskConical,
};
const ANTHROPIC_TASKS = new Set(["lead_scoring", "brand_uplift", "deep_research"]);

export function RangeControl({ days, compare, onChange }: { days: number; compare: boolean; onChange: (d: number, c: boolean) => void }) {
  return (
    <div className="flex flex-wrap items-center gap-2">
      <div className="inline-flex rounded-xl bg-muted p-1" role="radiogroup" aria-label="Date range">
        {RANGES.map((r) => (
          <button key={r} type="button" role="radio" aria-checked={days === r} onClick={() => onChange(r, compare)}
            className={cn("rounded-lg px-2.5 py-1 text-xs font-semibold transition", days === r ? "bg-card shadow-sm" : "text-muted-foreground hover:text-foreground")}>
            {r}d
          </button>
        ))}
      </div>
      <label className="inline-flex cursor-pointer items-center gap-2 text-xs font-semibold text-muted-foreground">
        <Switch checked={compare} onCheckedChange={(v) => onChange(days, v)} aria-label="Compare to previous period" /> vs previous
      </label>
    </div>
  );
}

function ModelPicker({ value, onChange }: { value?: Override; onChange: (o?: Override) => void }) {
  const [open, setOpen] = React.useState(false);
  const models = useApi<ModelsInfo>(open ? "/api/research/models" : null);
  const [provider, setProvider] = React.useState<Override["provider"]>(value?.provider ?? "anthropic");
  const [q, setQ] = React.useState("");
  const or = React.useMemo(() => {
    const list = models.data?.openrouter ?? [];
    const s = q.trim().toLowerCase();
    return (s ? list.filter((m) => m.id.toLowerCase().includes(s) || m.name.toLowerCase().includes(s)) : list).slice(0, 60);
  }, [models.data, q]);
  const pick = (model: string) => { onChange({ provider, model }); setOpen(false); };
  return (
    <>
      <Button type="button" size="sm" variant={value ? "secondary" : "ghost"} onClick={() => setOpen(true)} title="Choose the model for this run">
        <Cpu /> {value ? <span className="max-w-[140px] truncate">{value.model}</span> : "Default model"}
        {value && <span role="button" tabIndex={0} aria-label="Use default model" onClick={(e) => { e.stopPropagation(); onChange(undefined); }} className="-mr-1 rounded p-0.5 hover:bg-muted"><X className="size-3" /></span>}
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent title="Model for this run" description="Overrides the house default for this one job. Brand Uplift always runs on Anthropic, whatever you pick here.">
          <div className="mb-4 inline-flex rounded-xl bg-muted p-1">
            {(["anthropic", "openrouter"] as const).map((p) => (
              <button key={p} type="button" onClick={() => setProvider(p)} className={cn("rounded-lg px-3 py-1.5 text-sm font-semibold", provider === p ? "bg-card shadow-sm" : "text-muted-foreground")}>
                {p === "anthropic" ? "Anthropic" : "OpenRouter"}
              </button>
            ))}
          </div>
          {models.loading && !models.data ? <LoadingBlock rows={4} /> : models.error ? <ErrorState error={models.error} onRetry={models.reload} compact /> : models.data && (
            <div className="space-y-3">
              {!models.data.keys[provider] && (
                <p className="rounded-xl border border-amber-500/30 bg-amber-500/5 p-3 text-sm">No {provider === "anthropic" ? "Anthropic" : "OpenRouter"} key is configured — runs will fall back to a rule-based summary. Add one in Settings → Credentials.</p>
              )}
              {provider === "anthropic" ? (
                <ul className="space-y-1.5">
                  {models.data.anthropic.map((m) => (
                    <li key={m.id}>
                      <button type="button" onClick={() => pick(m.id)} className={cn("flex w-full items-center justify-between rounded-xl border px-3 py-2.5 text-left text-sm hover:bg-muted", value?.model === m.id && "border-m-research")}>
                        <span className="font-medium">{m.label}</span>
                        <span className="text-xs tabular text-muted-foreground">${m.inPerM} / ${m.outPerM} per M tokens</span>
                      </button>
                    </li>
                  ))}
                </ul>
              ) : (
                <>
                  <Input placeholder="Search 300+ models (e.g. llama, qwen, gemini)" value={q} onChange={(e) => setQ(e.target.value)} autoFocus />
                  {models.data.catalogError ? <ErrorState error={`Couldn't load the OpenRouter catalog: ${models.data.catalogError}`} compact /> : (
                    <ul className="max-h-72 space-y-1 overflow-y-auto scrollbar-thin">
                      {or.length === 0 && <li className="p-3 text-sm text-muted-foreground">No model matches “{q}”.</li>}
                      {or.map((m) => (
                        <li key={m.id}>
                          <button type="button" onClick={() => pick(m.id)} className={cn("flex w-full items-center justify-between gap-3 rounded-lg px-3 py-2 text-left text-sm hover:bg-muted", value?.model === m.id && "bg-muted")}>
                            <span className="min-w-0"><span className="block truncate font-medium">{m.name}</span><span className="block truncate font-mono text-[11px] text-muted-foreground">{m.id}</span></span>
                            <span className="shrink-0 text-[11px] tabular text-muted-foreground">{m.inPerM != null ? `$${m.inPerM.toFixed(2)}/$${(m.outPerM ?? 0).toFixed(2)}` : "—"}</span>
                          </button>
                        </li>
                      ))}
                    </ul>
                  )}
                </>
              )}
              <p className="text-xs text-muted-foreground">Defaults: narration {models.data.defaults.stat_narration?.model} · deep research {models.data.defaults.deep_research?.model} · brand uplift {models.data.defaults.brand_uplift?.model} (locked to Anthropic).</p>
            </div>
          )}
        </DialogContent>
      </Dialog>
    </>
  );
}

function UpliftDialog({ open, onOpenChange, onRun }: { open: boolean; onOpenChange: (o: boolean) => void; onRun: (design: Record<string, unknown>) => void }) {
  const [d, setD] = React.useState({ campaign: "", exposed: "", holdout: "", testFrom: "", testTo: "", preFrom: "", preTo: "" });
  const set = (k: keyof typeof d) => (e: React.ChangeEvent<HTMLInputElement>) => setD({ ...d, [k]: e.target.value });
  const list = (s: string) => s.split(",").map((x) => x.trim()).filter(Boolean);
  const submit = () => {
    const design: Record<string, unknown> = {};
    if (d.campaign.trim()) design.campaign = d.campaign.trim();
    if (list(d.exposed).length) design.exposed = list(d.exposed);
    if (list(d.holdout).length) design.holdout = list(d.holdout);
    for (const k of ["testFrom", "testTo", "preFrom", "preTo"] as const) if (d[k]) design[k] = new Date(d[k]).toISOString();
    onRun(design);
  };
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent wide title="Brand Uplift — study design" description="Leave anything blank to use the saved test plan (or auto-detect the campaign's regional footprint). The study reports effect sizes with 95% intervals and never claims causality the design can't support.">
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Campaign (utm_campaign)" className="sm:col-span-2"><Input placeholder="e.g. range_anxiety_video" value={d.campaign} onChange={set("campaign")} /></Field>
          <Field label="Exposed regions" hint="Comma-separated"><Input placeholder="Karnataka, Maharashtra" value={d.exposed} onChange={set("exposed")} /></Field>
          <Field label="Holdout regions" hint="Regions the campaign did not run in"><Input placeholder="Tamil Nadu, Telangana" value={d.holdout} onChange={set("holdout")} /></Field>
          <Field label="Test window start"><Input type="date" value={d.testFrom} onChange={set("testFrom")} /></Field>
          <Field label="Test window end"><Input type="date" value={d.testTo} onChange={set("testTo")} /></Field>
          <Field label="Pre window start" hint="Defaults to the same length before the test"><Input type="date" value={d.preFrom} onChange={set("preFrom")} /></Field>
          <Field label="Pre window end"><Input type="date" value={d.preTo} onChange={set("preTo")} /></Field>
        </div>
        <div className="mt-5 flex justify-end gap-2">
          <Button variant="ghost" onClick={() => onOpenChange(false)}>Cancel</Button>
          <Button onClick={submit}><FlaskConical /> Run the study</Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}

type RuleRow = { field: string; op: Op; value: string };
function CohortDialog({ open, onOpenChange, onRun }: { open: boolean; onOpenChange: (o: boolean) => void; onRun: (cohort: { rules: unknown; label?: string }) => void }) {
  const fields = RULE_FIELDS.filter((f) => !f.dynamicKey);
  const [comb, setComb] = React.useState<"and" | "or">("and");
  const [rows, setRows] = React.useState<RuleRow[]>([{ field: "funnel_stage", op: "=", value: "considering" }]);
  const [label, setLabel] = React.useState("");
  const typeOf = (k: string) => fields.find((f) => f.key === k)?.type ?? "text";
  const upd = (i: number, patch: Partial<RuleRow>) => setRows(rows.map((r, j) => (j === i ? { ...r, ...patch } : r)));
  const valid = rows.length > 0 && rows.every((r) => ["is_true", "is_false"].includes(r.op) || r.value.trim());
  const submit = () => {
    const rules: Rule[] = rows.map((r) => {
      const t = typeOf(r.field);
      if (r.op === "is_true" || r.op === "is_false") return { field: r.field, op: r.op };
      const vals = r.value.split(",").map((x) => x.trim()).filter(Boolean);
      if (r.op === "in" || r.op === "not_in") return { field: r.field, op: r.op, value: t === "number" ? vals.map(Number) : vals };
      return { field: r.field, op: r.op, value: t === "number" ? Number(r.value) : r.value.trim() };
    });
    onRun({ rules: { combinator: comb, rules }, ...(label.trim() ? { label: label.trim() } : {}) });
  };
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent wide title="Define a cohort" description="Rules run over each visitor's feature vector. The cohort is compared with everyone else active in the period.">
        <div className="space-y-3">
          <div className="flex items-center gap-2 text-sm">
            Match
            <Select value={comb} onChange={(e) => setComb(e.target.value as "and" | "or")} className="h-8 w-24 text-xs"><option value="and">all</option><option value="or">any</option></Select>
            of these rules
          </div>
          {rows.map((r, i) => {
            const t = typeOf(r.field);
            const f = fields.find((x) => x.key === r.field);
            return (
              <div key={i} className="grid grid-cols-[1fr_auto] gap-2 rounded-xl border p-2 sm:grid-cols-[1.4fr_1fr_1.2fr_auto]">
                <Select value={r.field} onChange={(e) => upd(i, { field: e.target.value, op: OPS_BY_TYPE[typeOf(e.target.value)][0], value: "" })} className="col-span-1">
                  {fields.map((x) => <option key={x.key} value={x.key}>{x.label}</option>)}
                </Select>
                <Button variant="ghost" size="icon" className="sm:order-last" onClick={() => setRows(rows.filter((_, j) => j !== i))} aria-label="Remove rule"><Trash2 /></Button>
                <Select value={r.op} onChange={(e) => upd(i, { op: e.target.value as Op })}>
                  {OPS_BY_TYPE[t].map((o) => <option key={o} value={o}>{OP_LABELS[o]}</option>)}
                </Select>
                {!["is_true", "is_false"].includes(r.op) && (
                  f?.options ? (
                    <Select value={r.value} onChange={(e) => upd(i, { value: e.target.value })}><option value="">Choose…</option>{f.options.map((o) => <option key={o}>{o}</option>)}</Select>
                  ) : (
                    <Input value={r.value} inputMode={t === "number" ? "decimal" : undefined} placeholder={r.op === "in" || r.op === "not_in" ? "comma-separated" : f?.unit ?? "value"} onChange={(e) => upd(i, { value: e.target.value })} />
                  )
                )}
              </div>
            );
          })}
          <Button variant="outline" size="sm" onClick={() => setRows([...rows, { field: "sessions", op: ">=", value: "" }])}><Plus /> Add rule</Button>
          <Field label="Name (optional)"><Input placeholder="e.g. Evening mobile researchers" value={label} onChange={(e) => setLabel(e.target.value)} /></Field>
        </div>
        <div className="mt-5 flex justify-end gap-2">
          <Button variant="ghost" onClick={() => onOpenChange(false)}>Cancel</Button>
          <Button disabled={!valid} onClick={submit}><Layers /> Explore cohort</Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}

export function Composer({ onSubmit, busy, compact, canRun }: { onSubmit: (s: Submit) => void; busy?: boolean; compact?: boolean; canRun: boolean }) {
  const [text, setText] = React.useState("");
  const [days, setDays] = React.useState(30);
  const [compare, setCompare] = React.useState(true);
  const [override, setOverride] = React.useState<Override | undefined>();
  const [dialog, setDialog] = React.useState<"brand_uplift" | "custom_cohort" | null>(null);
  const catalog = useApi<{ items: CatalogItem[] }>(compact ? null : "/api/assessments");
  const params: RunParams = { days, compare };
  const ask = (q: string) => {
    const question = q.trim();
    if (question.length < 8 || busy) return;
    onSubmit({ question, params, override });
    setText("");
  };
  const run = (key: string) => {
    if (key === "brand_uplift" || key === "custom_cohort") return setDialog(key);
    onSubmit({ assessment: key, params, override });
  };
  const groups = React.useMemo(() => {
    const m = new Map<string, CatalogItem[]>();
    for (const it of catalog.data?.items ?? []) m.set(it.category, [...(m.get(it.category) ?? []), it]);
    return [...m.entries()];
  }, [catalog.data]);

  return (
    <div className="space-y-6">
      <Card className={cn("p-3 sm:p-4", !compact && "shadow-lg shadow-m-research/5")}>
        <form onSubmit={(e) => { e.preventDefault(); ask(text); }}>
          <textarea
            value={text}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); ask(text); } }}
            rows={compact ? 2 : 3}
            maxLength={600}
            disabled={!canRun}
            placeholder={canRun ? (compact ? "Ask a follow-up…" : "Ask anything about your audience — e.g. “Why are Chennai leads converting less?”") : "You need the analyst role to run research"}
            aria-label="Research question"
            className="w-full resize-none bg-transparent px-1 text-[15px] leading-relaxed outline-none placeholder:text-muted-foreground/70"
          />
          <div className="mt-2 flex flex-wrap items-center gap-2 border-t pt-3">
            <RangeControl days={days} compare={compare} onChange={(d, c) => { setDays(d); setCompare(c); }} />
            <ModelPicker value={override} onChange={setOverride} />
            <Button type="submit" size="sm" className="ml-auto" disabled={!canRun || text.trim().length < 8} loading={busy} style={{ background: "var(--m-research)" }}>
              <ArrowUp /> Ask
            </Button>
          </div>
        </form>
      </Card>

      {!compact && (
        <>
          <div>
            <p className="mb-2 text-xs font-bold uppercase tracking-wider text-muted-foreground">Try asking</p>
            <div className="flex flex-wrap gap-2">
              {STARTERS.map((s) => (
                <button key={s} type="button" disabled={!canRun || busy} onClick={() => ask(s)} className="rounded-full border bg-card px-3 py-1.5 text-sm transition hover:border-m-research/50 hover:text-m-research disabled:opacity-50">{s}</button>
              ))}
            </div>
          </div>

          <div>
            <p className="mb-3 text-xs font-bold uppercase tracking-wider text-muted-foreground">Or run an assessment</p>
            <Async
              state={catalog}
              isEmpty={(d) => !d.items.length}
              empty={<EmptyState title="No assessments available" body="The catalog didn't load any entries. Reload the page." />}
              loading={<div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">{Array.from({ length: 6 }).map((_, i) => <Skeleton key={i} className="h-28" />)}</div>}
            >
              {() => (
                <div className="space-y-6">
                  {groups.map(([cat, items]) => {
                    const Icon = CAT_ICON[cat] ?? MapPin;
                    return (
                      <section key={cat}>
                        <h3 className="mb-2 flex items-center gap-2 font-display text-sm font-semibold"><Icon className="size-4 text-m-research" /> {cat}</h3>
                        <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
                          {items.map((it) => (
                            <button key={it.key} type="button" disabled={!canRun || busy} onClick={() => run(it.key)}
                              className="group flex flex-col rounded-2xl border bg-card p-4 text-left transition hover:-translate-y-0.5 hover:border-m-research/40 hover:shadow-md disabled:pointer-events-none disabled:opacity-60">
                              <span className="flex items-start justify-between gap-2">
                                <span className="font-display font-semibold group-hover:text-m-research">{it.name}</span>
                                <span className="flex shrink-0 gap-1">
                                  {it.needsMarket && <Badge variant="info" title="Adds DataForSEO / Ahrefs market data when connected">+ market</Badge>}
                                  {ANTHROPIC_TASKS.has(it.task) && <Badge variant="muted" title="Narrated on the Anthropic path">Claude</Badge>}
                                </span>
                              </span>
                              <span className="mt-1.5 text-sm text-muted-foreground">{it.question}</span>
                            </button>
                          ))}
                        </div>
                      </section>
                    );
                  })}
                </div>
              )}
            </Async>
          </div>
        </>
      )}

      <UpliftDialog open={dialog === "brand_uplift"} onOpenChange={(o) => !o && setDialog(null)} onRun={(design) => { setDialog(null); onSubmit({ assessment: "brand_uplift", params: { ...params, design }, override }); }} />
      <CohortDialog open={dialog === "custom_cohort"} onOpenChange={(o) => !o && setDialog(null)} onRun={(cohort) => { setDialog(null); onSubmit({ assessment: "custom_cohort", params: { ...params, cohort }, override }); }} />
    </div>
  );
}
