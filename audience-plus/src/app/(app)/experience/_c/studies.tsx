"use client";
import * as React from "react";
import { toast } from "sonner";
import { FlaskConical, Play, Plus, Trash2 } from "lucide-react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox, Field, Input, Select } from "@/components/ui/form";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import { Async, EmptyState, LoadingBlock } from "@/components/ui/states";
import { Table, THead, TBody, TR, TH, TD } from "@/components/ui/table";
import { api, useApi, type ApiClientError } from "@/lib/api";
import { ago, fmtInt } from "@/lib/utils";
import { CHANNEL_LABEL, FRICTION_KINDS, FRICTION_LABEL, type FrictionKind, type StudyChannel } from "@/lib/experience";
import { Gate, canAnalyse, pctOrGate, type Me } from "./shared";

type Cmp = { page: string | null; metric: "cr" | "friction" | "eqi"; a: StudyChannel; b: StudyChannel; valueA: number; valueB: number; rel: number | null; p: number; q: number; significant: boolean; meaningful: boolean };
type Cohort = {
  channel: StudyChannel; sessions: number; enough: boolean; cr: number | null; qualRate: number | null; leads: number; qualified: number;
  eqiMedian: number | null; engagedShare: number | null; friction: { F: number; rates: Record<FrictionKind, number> } | null; frictionShare: number | null;
  sqi: Record<string, unknown>;
};
type Result = {
  generatedAt: string; window: { days: number }; gate: number; minEffect: number; cohorts: Cohort[];
  pages: { path_t: string; sessions: number; cells: { channel: StudyChannel; sessions: number; enough: boolean; cr: number | null; crAdj: number | null; F: number | null; frictionShare: number | null }[]; best: { channel: string; crAdj: number } | null; priority: number }[];
  comparisons: Cmp[]; findings: Cmp[]; notes: string[];
};
type Study = { id: string; name: string; config: { channels: StudyChannel[]; days: number; device: string }; status: string; error: string | null; createdAt: string; runAt: string | null; findingCount: number };

const METRIC: Record<Cmp["metric"], string> = { cr: "Conversion (mix-adjusted)", friction: "Sessions with friction", eqi: "Median EQI" };
const fmtVal = (c: Cmp, v: number) => (c.metric === "eqi" ? v.toFixed(0) : `${(v * 100).toFixed(1)}%`);

function Finding({ c }: { c: Cmp }) {
  const higher = c.valueA > c.valueB ? c.a : c.b, lower = higher === c.a ? c.b : c.a;
  const hv = higher === c.a ? c.valueA : c.valueB, lv = higher === c.a ? c.valueB : c.valueA;
  return (
    <li className="rounded-xl border p-3 text-sm">
      <p>
        <b>{METRIC[c.metric]}</b>{c.page ? <> on <code className="rounded bg-muted px-1 text-xs">{c.page}</code></> : " across the site"}: {CHANNEL_LABEL[higher]} {fmtVal(c, hv)} vs {CHANNEL_LABEL[lower]} {fmtVal(c, lv)}
        {c.rel != null && <> ({c.rel > 0 ? "+" : ""}{Math.round(Math.abs(c.rel) * 100)}% relative)</>}.
      </p>
      <p className="mt-1 text-xs text-muted-foreground">q = {c.q < 0.001 ? "< 0.001" : c.q.toFixed(3)} after Benjamini–Hochberg · p = {c.p < 0.001 ? "< 0.001" : c.p.toFixed(3)}</p>
    </li>
  );
}

function Sqi({ c }: { c: Cohort }) {
  const s = c.sqi as Record<string, unknown>;
  if (c.channel === "paid") {
    const camps = (s.campaigns as { campaign: string; sessions: number; enough: boolean; engagedShare: number | null; qualified: number; spend: number | null; costPerQualifiedLead: number | null }[]) ?? [];
    return (
      <div className="space-y-2 text-sm">
        {s.spendConnected ? (
          <p>Spend ₹{fmtInt(s.spend as number)} · cost per engaged session {s.costPerEngagedSession ? `₹${fmtInt(s.costPerEngagedSession as number)}` : "—"} · cost per qualified lead {s.costPerQualifiedLead ? `₹${fmtInt(s.costPerQualifiedLead as number)}` : "—"}</p>
        ) : <p className="text-muted-foreground">No ad spend in the window — connect Windsor.ai on Campaigns for cost metrics.</p>}
        <Table>
          <THead><TR><TH>Campaign</TH><TH className="text-right">Sessions</TH><TH className="text-right">Engaged</TH><TH className="text-right">Qualified</TH><TH className="text-right">₹ / qualified</TH></TR></THead>
          <TBody>{camps.map((x) => (
            <TR key={x.campaign}><TD className="max-w-[200px] truncate text-xs">{x.campaign}</TD><TD className="text-right tabular">{fmtInt(x.sessions)}</TD><TD className="text-right">{pctOrGate(x.engagedShare, x.sessions, 0)}</TD><TD className="text-right tabular">{fmtInt(x.qualified)}</TD><TD className="text-right tabular">{x.costPerQualifiedLead ? `₹${fmtInt(x.costPerQualifiedLead)}` : "—"}</TD></TR>
          ))}</TBody>
        </Table>
      </div>
    );
  }
  if (c.channel === "seo") {
    const lps = (s.landingPages as { page: string; sessions: number; cr: number | null; qualRate: number | null; eqiMedian: number | null }[]) ?? [];
    return (
      <Table>
        <THead><TR><TH>Landing page</TH><TH className="text-right">Sessions</TH><TH className="text-right">Conversion</TH><TH className="text-right">Qualified</TH><TH className="text-right">Median EQI</TH></TR></THead>
        <TBody>{lps.map((x) => (
          <TR key={x.page}><TD className="font-mono text-xs">{x.page}</TD><TD className="text-right tabular">{fmtInt(x.sessions)}</TD><TD className="text-right">{pctOrGate(x.cr, x.sessions)}</TD><TD className="text-right">{pctOrGate(x.qualRate, x.sessions)}</TD><TD className="text-right tabular">{x.eqiMedian == null ? "—" : x.eqiMedian.toFixed(0)}</TD></TR>
        ))}</TBody>
      </Table>
    );
  }
  const r = s.returning as { sessions: number; cr: number | null } | undefined, n = s.newVisitors as { sessions: number; cr: number | null } | undefined;
  return (
    <div className="grid gap-2 text-sm sm:grid-cols-2">
      <p>Returning: {fmtInt(r?.sessions ?? 0)} sessions · conversion {pctOrGate(r?.cr ?? null, r?.sessions ?? 0)}</p>
      <p>New: {fmtInt(n?.sessions ?? 0)} sessions · conversion {pctOrGate(n?.cr ?? null, n?.sessions ?? 0)}</p>
    </div>
  );
}

function ResultView({ r }: { r: Result }) {
  return (
    <div className="space-y-5">
      <div className="grid gap-3 md:grid-cols-3">
        {r.cohorts.map((c) => (
          <Card key={c.channel}>
            <CardHeader className="pb-2"><CardTitle className="text-base">{CHANNEL_LABEL[c.channel]}</CardTitle><CardDescription>{fmtInt(c.sessions)} sessions · {fmtInt(c.leads)} leads · {fmtInt(c.qualified)} qualified</CardDescription></CardHeader>
            <CardContent className="grid grid-cols-2 gap-2 text-sm">
              <div><p className="text-xs text-muted-foreground">Conversion</p>{pctOrGate(c.cr, c.sessions)}</div>
              <div><p className="text-xs text-muted-foreground">Qualified rate</p>{pctOrGate(c.qualRate, c.sessions)}</div>
              <div><p className="text-xs text-muted-foreground">Median EQI</p>{c.eqiMedian == null ? <Gate n={c.sessions} /> : <span className="tabular">{c.eqiMedian.toFixed(0)}</span>}</div>
              <div><p className="text-xs text-muted-foreground">Friction F</p>{c.friction == null ? <Gate n={c.sessions} /> : <span className="tabular">{c.friction.F.toFixed(1)}</span>}</div>
            </CardContent>
          </Card>
        ))}
      </div>

      <Card>
        <CardHeader><CardTitle>Findings</CardTitle><CardDescription>Significant after correction (q &lt; 0.05) and at least {Math.round(r.minEffect * 100)}% relative.</CardDescription></CardHeader>
        <CardContent>
          {r.findings.length ? <ul className="space-y-2">{r.findings.map((c, i) => <Finding key={i} c={c} />)}</ul> : <EmptyState title="No difference clears the bar" body="Either the cohorts behave alike here, or cells are still below 385 sessions. Widen the window or include more pages." />}
        </CardContent>
      </Card>

      <Card>
        <CardHeader><CardTitle>Pages by cohort</CardTitle><CardDescription>Conversion re-weighted to each page&apos;s device mix. Priority = sessions × F × gap to the best cohort.</CardDescription></CardHeader>
        <CardContent>
          <Table>
            <THead><TR><TH>Page</TH>{r.cohorts.map((c) => <TH key={c.channel} className="text-right">{CHANNEL_LABEL[c.channel]}</TH>)}<TH className="text-right">Priority</TH></TR></THead>
            <TBody>{r.pages.map((p) => (
              <TR key={p.path_t}>
                <TD className="max-w-[220px] truncate font-mono text-xs">{p.path_t}</TD>
                {p.cells.map((c) => <TD key={c.channel} className="text-right">{c.crAdj == null ? <Gate n={c.sessions} /> : <span className="tabular">{(c.crAdj * 100).toFixed(1)}% <span className="text-xs text-muted-foreground">· F {c.F?.toFixed(1)}</span></span>}</TD>)}
                <TD className="text-right tabular">{p.priority ? p.priority.toFixed(1) : "—"}</TD>
              </TR>
            ))}</TBody>
          </Table>
        </CardContent>
      </Card>

      {r.cohorts.map((c) => (
        <Card key={c.channel}>
          <CardHeader><CardTitle className="text-base">Source quality — {CHANNEL_LABEL[c.channel]}</CardTitle></CardHeader>
          <CardContent><Sqi c={c} /></CardContent>
        </Card>
      ))}

      <details className="rounded-2xl border p-4 text-sm">
        <summary className="cursor-pointer font-semibold">All {r.comparisons.length} comparisons and method notes</summary>
        <Table className="mt-3">
          <THead><TR><TH>Metric</TH><TH>Page</TH><TH>A vs B</TH><TH className="text-right">A</TH><TH className="text-right">B</TH><TH className="text-right">q</TH><TH /></TR></THead>
          <TBody>{r.comparisons.map((c, i) => (
            <TR key={i}><TD>{METRIC[c.metric]}</TD><TD className="font-mono text-xs">{c.page ?? "site"}</TD><TD>{CHANNEL_LABEL[c.a]} vs {CHANNEL_LABEL[c.b]}</TD><TD className="text-right tabular">{fmtVal(c, c.valueA)}</TD><TD className="text-right tabular">{fmtVal(c, c.valueB)}</TD><TD className="text-right tabular">{c.q.toFixed(3)}</TD><TD>{c.significant && c.meaningful ? <Badge variant="success">finding</Badge> : c.significant ? <Badge variant="muted">small</Badge> : null}</TD></TR>
          ))}</TBody>
        </Table>
        <ul className="mt-3 list-disc space-y-1 pl-5 text-muted-foreground">{r.notes.map((n) => <li key={n}>{n}</li>)}</ul>
        <p className="mt-2 text-xs text-muted-foreground">Friction kinds: {FRICTION_KINDS.map((k) => FRICTION_LABEL[k]).join(", ")}.</p>
      </details>
    </div>
  );
}

function NewStudy({ open, onOpenChange, onDone, isDemo }: { open: boolean; onOpenChange: (o: boolean) => void; onDone: (id: string) => void; isDemo: boolean }) {
  const [name, setName] = React.useState("SEO vs paid vs direct");
  const [channels, setChannels] = React.useState<StudyChannel[]>(["seo", "paid", "direct"]);
  const [days, setDays] = React.useState(90);
  const [device, setDevice] = React.useState("all");
  const [synthetic, setSynthetic] = React.useState(isDemo);
  const [busy, setBusy] = React.useState(false);
  const [errors, setErrors] = React.useState<Record<string, string>>({});
  const toggle = (c: StudyChannel) => setChannels((cs) => (cs.includes(c) ? cs.filter((x) => x !== c) : [...cs, c]));
  const submit = async () => {
    setBusy(true);
    setErrors({});
    try {
      const r = await api.post<{ id: string }>("/api/experience/studies", { name, channels, days, device, pages: [], includeSynthetic: synthetic });
      toast.success("Study complete");
      onDone(r.id);
      onOpenChange(false);
    } catch (e) {
      const err = e as ApiClientError;
      if (err.fields) setErrors(err.fields);
      toast.error(err.message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent title="New first-party study" description="Pick the cohorts to study and compare. Results run on the window you choose and are saved.">
        <div className="space-y-4">
          <Field label="Name" error={errors.name}><Input value={name} onChange={(e) => setName(e.target.value)} maxLength={80} /></Field>
          <Field label="Traffic cohorts" error={errors.channels} hint="One cohort profiles it; two or three also compare them.">
            <div className="flex flex-wrap gap-4">
              {(["seo", "paid", "direct"] as StudyChannel[]).map((c) => (
                <label key={c} className="flex items-center gap-2 text-sm"><Checkbox checked={channels.includes(c)} onCheckedChange={() => toggle(c)} /> {CHANNEL_LABEL[c]}</label>
              ))}
            </div>
          </Field>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Window"><Select value={days} onChange={(e) => setDays(Number(e.target.value))}>{[30, 60, 90, 180].map((d) => <option key={d} value={d}>Last {d} days</option>)}</Select></Field>
            <Field label="Device"><Select value={device} onChange={(e) => setDevice(e.target.value)}><option value="all">All devices</option><option value="mobile">Mobile</option><option value="tablet">Tablet</option><option value="desktop">Desktop</option></Select></Field>
          </div>
          {isDemo && <label className="flex items-center gap-2 text-sm"><Checkbox checked={synthetic} onCheckedChange={(v) => setSynthetic(v === true)} /> Include synthetic demo sessions</label>}
          <div className="flex justify-end gap-2">
            <Button variant="outline" onClick={() => onOpenChange(false)}>Cancel</Button>
            <Button onClick={submit} loading={busy} disabled={!channels.length || name.trim().length < 2}><Play /> Run study</Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}

export function StudiesTab({ me }: { me: Me }) {
  const list = useApi<{ studies: Study[] }>("/api/experience/studies");
  const [openNew, setOpenNew] = React.useState(false);
  const [picked, setSel] = React.useState<string | null>(null);
  const sel = picked ?? list.data?.studies[0]?.id ?? null;
  const detail = useApi<{ id: string; name: string; result: Result | null; status: string; error: string | null }>(sel ? `/api/experience/studies/${sel}` : null);
  const [running, setRunning] = React.useState(false);
  const can = canAnalyse(me);
  const rerun = async () => {
    if (!sel) return;
    setRunning(true);
    try { await api.post(`/api/experience/studies/${sel}/run`); detail.reload(); list.reload(); toast.success("Re-run on the current window"); }
    catch (e) { toast.error((e as Error).message); }
    finally { setRunning(false); }
  };
  const remove = async () => {
    if (!sel || !confirm("Delete this study? Its saved results go with it.")) return;
    try { await api.del(`/api/experience/studies/${sel}`); setSel(null); list.reload(); toast.success("Study deleted"); }
    catch (e) { toast.error((e as Error).message); }
  };
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="max-w-2xl text-sm text-muted-foreground">A study profiles one traffic cohort or compares SEO, paid and direct on the same pages, devices and window — with the 385-session gate, mix adjustment and multiple-comparison correction applied.</p>
        {can && <Button onClick={() => setOpenNew(true)}><Plus /> New study</Button>}
      </div>
      <Async state={list} isEmpty={(d) => d.studies.length === 0} empty={<EmptyState icon={FlaskConical} title="No studies yet" body="Run one to compare how SEO, paid and direct visitors behave and convert." action={can ? <Button onClick={() => setOpenNew(true)}><Plus /> New study</Button> : undefined} />}>
        {(d) => (
          <div className="grid gap-4 lg:grid-cols-[260px_1fr]">
            <ul className="space-y-1">
              {d.studies.map((s) => (
                <li key={s.id}>
                  <button type="button" onClick={() => setSel(s.id)} className={`w-full rounded-xl border px-3 py-2 text-left text-sm transition ${sel === s.id ? "border-[var(--m-audience)] bg-muted" : "hover:bg-muted/60"}`}>
                    <p className="font-semibold">{s.name}</p>
                    <p className="text-xs text-muted-foreground">{s.config.channels.map((c) => CHANNEL_LABEL[c]).join(" · ")} · {s.config.days}d · {s.runAt ? ago(s.runAt) : "not run"}</p>
                    {s.status === "failed" ? <Badge variant="danger" className="mt-1">failed</Badge> : <Badge variant={s.findingCount ? "success" : "muted"} className="mt-1">{s.findingCount} finding{s.findingCount === 1 ? "" : "s"}</Badge>}
                  </button>
                </li>
              ))}
            </ul>
            <div>
              {detail.loading && !detail.data ? <LoadingBlock rows={4} /> : detail.data && (
                <div className="space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <h3 className="font-display text-lg font-bold">{detail.data.name}</h3>
                    {can && <div className="flex gap-2"><Button size="sm" variant="outline" onClick={rerun} loading={running}><Play /> Re-run</Button><Button size="sm" variant="ghost" onClick={remove} aria-label="Delete study"><Trash2 /></Button></div>}
                  </div>
                  {detail.data.status === "failed" && <p className="text-sm text-destructive">{detail.data.error}</p>}
                  {detail.data.result && <ResultView r={detail.data.result} />}
                </div>
              )}
            </div>
          </div>
        )}
      </Async>
      <NewStudy open={openNew} onOpenChange={setOpenNew} onDone={(id) => { list.reload(); setSel(id); }} isDemo={!!me.tenant?.is_demo} />
    </div>
  );
}
