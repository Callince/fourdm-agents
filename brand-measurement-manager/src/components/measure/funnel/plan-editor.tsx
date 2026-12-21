"use client";
import * as React from "react";
import { ArrowDown, ArrowUp, FileUp, Lightbulb, Pencil, Plus, Sparkles, Trash2 } from "lucide-react";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Field, Input, Select, Switch, Textarea } from "@/components/ui/form";
import { ErrorState, LoadingBlock } from "@/components/ui/states";
import { api, type ApiClientError } from "@/lib/api";
import { STAGES } from "@/lib/measure";
import { compact, fmtInt } from "@/lib/utils";
import type { MeasureState } from "@/lib/period";
import type { MatchRules, PlanSegment, SegmentInput, Suggestion } from "@/server/measure/funnel/types";
import { PlatformChip, show } from "@/components/measure/perf/ui";

const PLATFORMS = [["", "Across platforms"], ["meta", "Meta Ads"], ["google_ads", "Google Ads"], ["linkedin", "LinkedIn Ads"], ["bing", "Microsoft Ads"], ["tiktok", "TikTok Ads"], ["snapchat", "Snapchat Ads"], ["pinterest", "Pinterest Ads"], ["x", "X (Twitter) Ads"], ["reddit", "Reddit Ads"], ["dv360", "Display & Video 360"], ["amazon_ads", "Amazon Ads"]] as const;
const SIZE_HINT = "Take the available size from the platform's own audience estimate: Meta Ads Manager's audience size, Google's Reach Planner or Keyword Planner, LinkedIn's forecast. A guess makes the fill a guess.";
const num = (v: string): number | null => { const n = Number(String(v).replace(/[,\s]/g, "")); return v.trim() && isFinite(n) && n > 0 ? n : null; };
const list = (v: string) => v.split(/[;\n]/).map((x) => x.trim()).filter(Boolean);
type Draft = { name: string; funnel_stage: string; platform: string; available: string; size_basis: "observed" | "estimated" | "assumed"; size_source: string; planned_reach: string; planned_budget: string;
  campaign_like: string; adset_like: string; audience_like: string; audience_types: string; funnel_stages: string; non_overlapping: boolean; notes: string };
const draftOf = (s?: Partial<PlanSegment> | SegmentInput): Draft => ({
  name: s?.name ?? "", funnel_stage: s?.funnel_stage ?? "awareness", platform: s?.platform ?? "", available: s?.available_size != null ? String(s.available_size) : "", size_basis: s?.size_basis ?? "observed",
  size_source: s?.size_source ?? "", planned_reach: s?.planned_reach != null ? String(s.planned_reach) : "", planned_budget: s?.planned_budget != null ? String(s.planned_budget) : "",
  campaign_like: (s?.match?.campaign_like ?? []).join("; "), adset_like: (s?.match?.adset_like ?? []).join("; "), audience_like: (s?.match?.audience_like ?? []).join("; "),
  audience_types: (s?.match?.audience_types ?? []).join("; "), funnel_stages: (s?.match?.funnel_stages ?? []).join("; "), non_overlapping: !!s?.match?.non_overlapping, notes: s?.notes ?? "",
});
function inputOf(d: Draft): SegmentInput {
  const match: MatchRules = {};
  if (d.platform) match.platforms = [d.platform];
  if (list(d.funnel_stages).length) match.funnel_stages = list(d.funnel_stages);
  if (list(d.audience_types).length) match.audience_types = list(d.audience_types);
  if (list(d.campaign_like).length) match.campaign_like = list(d.campaign_like);
  if (list(d.adset_like).length) match.adset_like = list(d.adset_like);
  if (list(d.audience_like).length) match.audience_like = list(d.audience_like);
  if (d.non_overlapping) match.non_overlapping = true;
  const available = num(d.available);
  return { name: d.name.trim(), funnel_stage: d.funnel_stage, platform: d.platform, available_size: available, size_basis: available ? d.size_basis : "assumed", size_source: d.size_source.trim(),
    planned_reach: num(d.planned_reach), planned_budget: num(d.planned_budget), match, notes: d.notes.trim() };
}
const rulesText = (s: { platform?: string; funnel_stage?: string; match?: MatchRules }) => {
  const m = s.match ?? {}, bits: string[] = [];
  if (m.campaign_like?.length) bits.push(`campaign contains ${m.campaign_like.join(" or ")}`);
  if (m.adset_like?.length) bits.push(`ad set contains ${m.adset_like.join(" or ")}`);
  if (m.audience_like?.length) bits.push(`audience contains ${m.audience_like.join(" or ")}`);
  if (m.audience_types?.length) bits.push(`audience type ${m.audience_types.map((x) => x || "not set").join(" or ")}`);
  if (m.funnel_stages?.length) bits.push(`stage ${m.funnel_stages.join(" or ")}`);
  if (!bits.length) bits.push(`all ${s.funnel_stage ?? ""} delivery${s.platform ? "" : " on any platform"}`);
  return bits.join(" · ");
};

type Mode = { kind: "list" } | { kind: "edit"; id: string | null; draft: Draft } | { kind: "suggest" } | { kind: "import" };
type Preview = { segments: (SegmentInput & Partial<Suggestion>)[]; notes: string[]; title: string };

/** Add, edit, delete and reorder the planned segments; suggest them from the campaigns that ran; import a media plan. */
export function PlanEditor({ open, onOpenChange, m, start, onChanged, currency }: {
  open: boolean; onOpenChange: (o: boolean) => void; m: MeasureState; start: "list" | "suggest" | "import" | "add"; onChanged: () => void; currency: string;
}) {
  const c = m.campaignId;
  const [plan, setPlan] = React.useState<PlanSegment[] | null>(null);
  const [mode, setMode] = React.useState<Mode>({ kind: "list" });
  const [busy, setBusy] = React.useState(false);
  const [err, setErr] = React.useState<ApiClientError | Error | null>(null);
  const [preview, setPreview] = React.useState<Preview | null>(null);
  const [picked, setPicked] = React.useState<Set<number>>(new Set());
  const [replace, setReplace] = React.useState(false);
  const fileRef = React.useRef<HTMLInputElement>(null);
  const url = `/api/measure/funnel/plan?c=${c}`;

  const run = React.useCallback(async <T,>(fn: () => Promise<T>): Promise<T | null> => {
    setBusy(true); setErr(null);
    try { return await fn(); } catch (e) { setErr(e as Error); return null; } finally { setBusy(false); }
  }, []);
  const suggest = React.useCallback(async () => {
    setMode({ kind: "suggest" }); setPreview(null);
    const u = m.withP("/api/measure/funnel/plan/suggest");
    if (!u) return;
    const r = await run(() => api.get<{ segments: Suggestion[]; gaps: string[] }>(u));
    if (r) { setPreview({ segments: r.segments, notes: r.gaps, title: "Segments suggested from the campaigns that ran" }); setPicked(new Set(r.segments.map((_, i) => i))); }
  }, [m, run]);

  React.useEffect(() => {
    if (!open || !c) return;
    setErr(null); setPreview(null); setReplace(false);
    void run(() => api.get<{ segments: PlanSegment[] }>(url)).then((r) => r && setPlan(r.segments));
    if (start === "suggest") void suggest();
    else if (start === "import") setMode({ kind: "import" });
    else if (start === "add") setMode({ kind: "edit", id: null, draft: draftOf() });
    else setMode({ kind: "list" });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, c, start]);

  const saved = (r: { segments: PlanSegment[] } | null) => { if (r) { setPlan(r.segments); setMode({ kind: "list" }); setPreview(null); onChanged(); } };
  const saveDraft = async (id: string | null, d: Draft) => {
    if (!d.name.trim()) { setErr(new Error("Give the segment a name")); return; }
    const seg = inputOf(d);
    saved(await run(() => (id ? api.put<{ segments: PlanSegment[] }>(url, { id, patch: seg }) : api.post<{ segments: PlanSegment[] }>(url, { segment: seg }))));
  };
  const remove = async (s: PlanSegment) => { if (window.confirm(`Delete “${s.name}” from the plan?`)) saved(await run(() => api.del<{ segments: PlanSegment[] }>(`${url}&id=${s.id}`))); };
  const move = async (i: number, by: number) => {
    if (!plan) return;
    const next = [...plan]; const j = i + by;
    if (j < 0 || j >= next.length) return;
    [next[i], next[j]] = [next[j], next[i]];
    setPlan(next);
    saved(await run(() => api.put<{ segments: PlanSegment[] }>(url, { order: next.map((x) => x.id) })));
  };
  const upload = async (file: File) => {
    setPreview(null);
    const r = await run(async () => {
      const form = new FormData(); form.append("file", file);
      const res = await fetch("/api/measure/funnel/plan/import", { method: "POST", body: form, credentials: "same-origin" });
      const data = await res.json().catch(() => null);
      if (!res.ok) throw Object.assign(new Error(data?.error?.message ?? "The file could not be read"), { hint: data?.error?.hint });
      return data as { segments: SegmentInput[]; warnings: string[]; source: string; rows: number };
    });
    if (r) { setPreview({ segments: r.segments, notes: r.warnings, title: `${r.rows} segment${r.rows === 1 ? "" : "s"} read from ${file.name}` }); setPicked(new Set(r.segments.map((_, i) => i))); }
  };
  const addPicked = async () => {
    if (!preview) return;
    const segments = preview.segments.filter((_, i) => picked.has(i)).map((s) => ({ name: s.name, funnel_stage: s.funnel_stage, platform: s.platform, available_size: s.available_size ?? null, size_basis: s.size_basis, size_source: s.size_source,
      planned_reach: s.planned_reach ?? null, planned_budget: s.planned_budget ?? null, match: s.match, notes: s.notes, origin: s.origin }));
    saved(await run(() => api.post<{ segments: PlanSegment[] }>(url, { segments, replace })));
  };

  const title = mode.kind === "edit" ? (mode.id ? "Edit segment" : "Add a segment") : mode.kind === "suggest" ? "Suggest from campaigns" : mode.kind === "import" ? "Import a media plan" : "Audience plan";
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent wide title={title} description="The audiences this brief planned to reach, and how big each one is. Fill is measured against these sizes.">
        <div className="space-y-4">
          {err && <ErrorState error={err} compact />}
          {mode.kind === "list" && (
            <>
              <div className="flex flex-wrap gap-2">
                <Button size="sm" onClick={() => setMode({ kind: "edit", id: null, draft: draftOf() })}><Plus className="size-4" /> Add a segment</Button>
                <Button size="sm" variant="outline" onClick={() => void suggest()}><Sparkles className="size-4" /> Suggest from campaigns</Button>
                <Button size="sm" variant="outline" onClick={() => setMode({ kind: "import" })}><FileUp className="size-4" /> Import a media plan (.xlsx/.csv)</Button>
              </div>
              <p className="flex items-start gap-2 rounded-xl bg-muted/60 p-3 text-xs leading-relaxed text-muted-foreground"><Lightbulb className="mt-0.5 size-4 shrink-0" />{SIZE_HINT}</p>
              {!plan ? <LoadingBlock rows={4} /> : !plan.length ? (
                <p className="rounded-xl border border-dashed p-6 text-center text-sm text-muted-foreground">No segments yet. Add one, suggest them from the campaigns that ran, or import the media plan.</p>
              ) : (
                <ul className="space-y-2">
                  {plan.map((s, i) => (
                    <li key={s.id} className="flex items-start gap-3 rounded-xl border p-3">
                      <div className="flex flex-col gap-1 pt-0.5">
                        <button type="button" aria-label="Move up" disabled={busy || i === 0} onClick={() => void move(i, -1)} className="rounded p-0.5 text-muted-foreground hover:bg-muted disabled:opacity-30"><ArrowUp className="size-3.5" /></button>
                        <button type="button" aria-label="Move down" disabled={busy || i === plan.length - 1} onClick={() => void move(i, 1)} className="rounded p-0.5 text-muted-foreground hover:bg-muted disabled:opacity-30"><ArrowDown className="size-3.5" /></button>
                      </div>
                      <div className="min-w-0 flex-1">
                        <p className="flex flex-wrap items-center gap-2 text-sm font-semibold"><span className="truncate">{s.name}</span>
                          <Badge variant="outline">{STAGES.find((x) => x.key === s.funnel_stage)?.label ?? s.funnel_stage}</Badge>
                          {s.platform ? <PlatformChip platform={s.platform} /> : <Badge variant="muted">Across platforms</Badge>}
                        </p>
                        <p className="mt-0.5 text-xs text-muted-foreground">
                          {s.available_size != null ? <>Available <span className="font-semibold text-foreground tabular">{fmtInt(s.available_size)}</span> ({s.size_basis}{s.size_source ? `, ${s.size_source}` : ""})</> : <span className="font-semibold text-amber-600 dark:text-amber-400">No available size yet</span>}
                          {s.planned_reach != null && <> · planned reach {compact(s.planned_reach)}</>}{s.planned_budget != null && <> · budget {show(s.planned_budget, "money", currency, true)}</>}
                        </p>
                        <p className="mt-0.5 truncate text-xs text-muted-foreground">Claims: {rulesText(s)}</p>
                      </div>
                      <div className="flex gap-1">
                        <Button size="sm" variant="ghost" aria-label={`Edit ${s.name}`} onClick={() => setMode({ kind: "edit", id: s.id, draft: draftOf(s) })}><Pencil className="size-4" /></Button>
                        <Button size="sm" variant="ghost" aria-label={`Delete ${s.name}`} disabled={busy} onClick={() => void remove(s)}><Trash2 className="size-4" /></Button>
                      </div>
                    </li>
                  ))}
                </ul>
              )}
              {plan && plan.length > 1 && <p className="text-xs text-muted-foreground">Order matters: a campaign belongs to the first segment whose rules all match it.</p>}
            </>
          )}

          {mode.kind === "edit" && <SegmentForm draft={mode.draft} busy={busy} onChange={(draft) => setMode({ ...mode, draft })} onCancel={() => setMode({ kind: "list" })} onSave={() => void saveDraft(mode.id, mode.draft)} />}

          {mode.kind === "import" && !preview && (
            <div className="space-y-3">
              <p className="text-sm leading-relaxed text-muted-foreground">Upload a table with the columns <b>name</b>, <b>stage</b>, <b>platform</b>, <b>available audience</b>, <b>planned reach</b> and <b>budget</b> (any order; extra columns are ignored). The media-plan workbook exported from the Performance Campaign Manager is read as well, though it carries no audience sizes.</p>
              <input ref={fileRef} type="file" accept=".xlsx,.xlsm,.csv,.tsv,.txt" className="hidden" onChange={(e) => { const f = e.target.files?.[0]; if (f) void upload(f); e.target.value = ""; }} />
              <div className="flex gap-2">
                <Button disabled={busy} onClick={() => fileRef.current?.click()}><FileUp className="size-4" /> {busy ? "Reading the file…" : "Choose a file"}</Button>
                <Button variant="ghost" onClick={() => setMode({ kind: "list" })}>Back</Button>
              </div>
            </div>
          )}
          {mode.kind === "suggest" && !preview && (busy ? <LoadingBlock rows={5} /> : <Button variant="ghost" onClick={() => setMode({ kind: "list" })}>Back</Button>)}

          {(mode.kind === "suggest" || mode.kind === "import") && preview && (
            <div className="space-y-3">
              <p className="text-sm font-semibold">{preview.title}</p>
              {preview.notes.length > 0 && <ul className="list-disc space-y-1 rounded-xl bg-muted/60 p-3 pl-7 text-xs leading-relaxed text-muted-foreground">{preview.notes.map((n) => <li key={n}>{n}</li>)}</ul>}
              {!preview.segments.length ? <p className="text-sm text-muted-foreground">Nothing to add.</p> : (
                <ul className="max-h-[42dvh] space-y-2 overflow-y-auto pr-1 scrollbar-thin">
                  {preview.segments.map((s, i) => (
                    <li key={`${s.name}-${i}`}>
                      <label className="flex cursor-pointer items-start gap-3 rounded-xl border p-3 hover:bg-muted/40">
                        <input type="checkbox" className="mt-1 size-4 accent-[var(--primary)]" checked={picked.has(i)} onChange={() => setPicked((p) => { const n = new Set(p); if (n.has(i)) n.delete(i); else n.add(i); return n; })} />
                        <span className="min-w-0 flex-1">
                          <span className="block truncate text-sm font-semibold">{s.name}</span>
                          <span className="block text-xs text-muted-foreground">
                            {s.available_size != null ? `Available ${fmtInt(s.available_size)}` : "No available size yet"}
                            {s.planned_reach != null && ` · planned reach ${compact(s.planned_reach)}`}{s.planned_budget != null && ` · budget ${show(s.planned_budget, "money", currency, true)}`}
                            {s.spend != null && ` · spent ${show(s.spend, "money", currency, true)}`}{s.reached?.value != null && ` · reached ${s.reached.basis === "estimated" ? "at least " : ""}${compact(s.reached.value)}`}
                          </span>
                          <span className="block truncate text-xs text-muted-foreground">Claims: {rulesText(s)}{s.campaigns?.length ? ` · e.g. ${s.campaigns.slice(0, 2).join(", ")}` : ""}</span>
                        </span>
                      </label>
                    </li>
                  ))}
                </ul>
              )}
              {plan && plan.length > 0 && <label className="flex items-center gap-2 text-sm"><Switch checked={replace} onCheckedChange={setReplace} /> Replace the current plan ({plan.length} segment{plan.length === 1 ? "" : "s"}) instead of adding to it</label>}
              <div className="flex flex-wrap gap-2">
                <Button disabled={busy || !picked.size} onClick={() => void addPicked()}>{busy ? "Saving…" : `${replace ? "Replace with" : "Add"} ${picked.size} segment${picked.size === 1 ? "" : "s"}`}</Button>
                <Button variant="ghost" onClick={() => { setPreview(null); setMode({ kind: "list" }); }}>Cancel</Button>
              </div>
              <p className="text-xs text-muted-foreground">{SIZE_HINT}</p>
            </div>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}

function SegmentForm({ draft: d, onChange, onSave, onCancel, busy }: { draft: Draft; onChange: (d: Draft) => void; onSave: () => void; onCancel: () => void; busy: boolean }) {
  const set = <K extends keyof Draft>(k: K, v: Draft[K]) => onChange({ ...d, [k]: v });
  return (
    <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); onSave(); }}>
      <Field label="Segment name"><Input value={d.name} onChange={(e) => set("name", e.target.value)} placeholder="e.g. Urban commuters 18–50, five cities" maxLength={140} autoFocus /></Field>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Funnel stage"><Select value={d.funnel_stage} onChange={(e) => set("funnel_stage", e.target.value)}>{STAGES.map((s) => <option key={s.key} value={s.key}>{s.label}</option>)}</Select></Field>
        <Field label="Platform"><Select value={d.platform} onChange={(e) => set("platform", e.target.value)}>{PLATFORMS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</Select></Field>
      </div>
      <div className="grid gap-3 sm:grid-cols-3">
        <Field label="Available audience" hint="People in this audience"><Input inputMode="numeric" value={d.available} onChange={(e) => set("available", e.target.value)} placeholder="e.g. 5200000" /></Field>
        <Field label="Where the size comes from"><Select value={d.size_basis} onChange={(e) => set("size_basis", e.target.value as Draft["size_basis"])}>
          <option value="observed">The platform's estimate</option><option value="estimated">A planning estimate</option><option value="assumed">An assumption</option></Select></Field>
        <Field label="Source"><Input value={d.size_source} onChange={(e) => set("size_source", e.target.value)} placeholder="e.g. Meta Ads Manager, 12 June" maxLength={200} /></Field>
      </div>
      <p className="flex items-start gap-2 rounded-xl bg-muted/60 p-3 text-xs leading-relaxed text-muted-foreground"><Lightbulb className="mt-0.5 size-4 shrink-0" />{SIZE_HINT}</p>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Planned reach" hint="Optional"><Input inputMode="numeric" value={d.planned_reach} onChange={(e) => set("planned_reach", e.target.value)} /></Field>
        <Field label="Planned budget" hint="Optional"><Input inputMode="numeric" value={d.planned_budget} onChange={(e) => set("planned_budget", e.target.value)} /></Field>
      </div>
      <fieldset className="space-y-3 rounded-xl border p-3">
        <legend className="px-1 text-xs font-semibold text-muted-foreground">Which delivery belongs to this segment</legend>
        <p className="text-xs text-muted-foreground">Every rule you fill in must match. Separate alternatives with a semicolon. Leave all empty to claim everything on this platform in this funnel stage.</p>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Campaign name contains"><Input value={d.campaign_like} onChange={(e) => set("campaign_like", e.target.value)} placeholder="e.g. TOFU; Launch" /></Field>
          <Field label="Ad set name contains"><Input value={d.adset_like} onChange={(e) => set("adset_like", e.target.value)} /></Field>
          <Field label="Audience contains"><Input value={d.audience_like} onChange={(e) => set("audience_like", e.target.value)} /></Field>
          <Field label="Audience type" hint="broad, interest, lookalike, retargeting, keyword…"><Input value={d.audience_types} onChange={(e) => set("audience_types", e.target.value)} /></Field>
        </div>
        <label className="flex items-start gap-2 text-sm"><Switch checked={d.non_overlapping} onCheckedChange={(v) => set("non_overlapping", v)} /><span>This segment shares no people with the other segments of its platform and stage<span className="block text-xs text-muted-foreground">Only then are their available audiences added together.</span></span></label>
      </fieldset>
      <Field label="Notes"><Textarea rows={2} value={d.notes} onChange={(e) => set("notes", e.target.value)} maxLength={600} /></Field>
      <div className="flex gap-2"><Button type="submit" disabled={busy}>{busy ? "Saving…" : "Save segment"}</Button><Button type="button" variant="ghost" onClick={onCancel}>Cancel</Button></div>
    </form>
  );
}
