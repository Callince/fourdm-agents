"use client";
import * as React from "react";
import { toast } from "sonner";
import { AlertOctagon, CheckCircle2, Clock, Eraser, FileClock, History, ShieldCheck, Siren, TriangleAlert } from "lucide-react";
import { PageHeader } from "@/components/page-header";
import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Field, Input, Select } from "@/components/ui/form";
import { Async, EmptyState } from "@/components/ui/states";
import { Donut } from "@/components/ui/charts";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { api, useApi, type ApiClientError } from "@/lib/api";
import { ago, cn, dateTime, fmtInt } from "@/lib/utils";
import { useShell } from "@/components/shell/app-shell";

type Incident = { id: string; title: string; severity: string; detected_at: string; is_drill: boolean; status: string; board_notified_at: string | null; principals_notified_at: string | null; closed_at: string | null; timeline: { at: string; step: string; by: string }[]; affected_estimate: number | null };
type Resp = {
  consent: { category: string; granted: number; denied: number }[];
  principals: number;
  identified: number;
  retention: { data_category: string; days: number; last_purged_at: string | null; last_purged_rows: number | null }[];
  categories: { key: string; label: string }[];
  erasures: { id: string; subject_type: string; counts: Record<string, number>; requested_at: string }[];
  incidents: Incident[];
  steps: { key: string; label: string }[];
  checklist: { key: string; label: string; ok: boolean; detail: string }[];
};

function Countdown({ from }: { from: string }) {
  const [now, setNow] = React.useState(Date.now());
  React.useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 30000);
    return () => clearInterval(id);
  }, []);
  const left = new Date(from).getTime() + 72 * 3600e3 - now;
  const h = Math.floor(Math.abs(left) / 3600e3);
  const m = Math.floor((Math.abs(left) % 3600e3) / 60000);
  return <Badge variant={left < 0 ? "danger" : left < 12 * 3600e3 ? "warning" : "info"}><Clock />{left < 0 ? `${h}h ${m}m past 72h` : `${h}h ${m}m to Board deadline`}</Badge>;
}

function IncidentCard({ inc, steps, onChange }: { inc: Incident; steps: Resp["steps"]; onChange: () => void }) {
  const done = new Set(inc.timeline.map((t) => t.step));
  async function mark(step: string) {
    try {
      await api.patch(`/api/compliance/incidents/${inc.id}`, { step });
      onChange();
    } catch (e) {
      toast.error((e as Error).message);
    }
  }
  const allDone = steps.every((s) => done.has(s.key));
  return (
    <Card className={cn(inc.status === "open" && !inc.is_drill && "border-destructive/40")}>
      <CardHeader>
        <div className="flex flex-wrap items-center gap-2">
          <CardTitle>{inc.title}</CardTitle>
          {inc.is_drill ? <Badge variant="info">Drill</Badge> : <Badge variant="danger">{inc.severity}</Badge>}
          {inc.status === "closed" ? <Badge variant="success">Closed {ago(inc.closed_at)}</Badge> : !inc.board_notified_at && <Countdown from={inc.detected_at} />}
        </div>
        <CardDescription>Detected {dateTime(inc.detected_at)}{inc.affected_estimate != null ? ` · ~${fmtInt(inc.affected_estimate)} principals affected` : ""}</CardDescription>
      </CardHeader>
      <CardContent>
        <ol className="grid gap-2">
          {steps.map((s, i) => {
            const d = inc.timeline.find((t) => t.step === s.key);
            return (
              <li key={s.key} className="flex items-center gap-3 rounded-xl border p-2.5">
                <span className={cn("grid size-7 place-items-center rounded-full text-xs font-bold", d ? "bg-emerald-500 text-white" : "bg-muted text-muted-foreground")}>{d ? <CheckCircle2 className="size-4" /> : i + 1}</span>
                <span className="flex-1 text-sm">{s.label}{d && <span className="block text-xs text-muted-foreground">{dateTime(d.at)} · {d.by}</span>}</span>
                {!d && inc.status === "open" && <Button size="sm" variant="outline" onClick={() => mark(s.key)}>Mark done</Button>}
              </li>
            );
          })}
        </ol>
      </CardContent>
      {inc.status === "open" && (
        <CardFooter className="justify-end">
          <Button size="sm" variant={allDone ? "default" : "ghost"} onClick={() => mark("close")} disabled={!allDone}>Close {inc.is_drill ? "drill" : "incident"}</Button>
        </CardFooter>
      )}
    </Card>
  );
}

export default function CompliancePage() {
  const shell = useShell();
  const state = useApi<Resp>(shell.tenantId ? "/api/compliance" : null);
  const auditState = useApi<{ items: { id: string; actor: string; action: string; target: string | null; created_at: string }[] }>(shell.tenantId ? "/api/compliance/audit" : null);
  const [er, setEr] = React.useState({ type: "phone", value: "" });
  const [erRes, setErRes] = React.useState<{ counts: Record<string, number>; matched: boolean } | null>(null);
  const [erErr, setErErr] = React.useState<string | null>(null);
  const [busy, setBusy] = React.useState<string | null>(null);
  const [ret, setRet] = React.useState<Record<string, number>>({});
  const [inc, setInc] = React.useState({ title: "", severity: "high", affected: "" });

  React.useEffect(() => {
    if (state.data) setRet(Object.fromEntries(state.data.retention.map((r) => [r.data_category, r.days])));
  }, [state.data]);

  async function erase(e: React.FormEvent) {
    e.preventDefault();
    if (!confirm(`Permanently erase everything linked to this ${er.type}? This cannot be undone.`)) return;
    setBusy("erase");
    setErErr(null);
    try {
      const r = await api.post<{ counts: Record<string, number>; matched: boolean }>("/api/compliance/erasure", er);
      setErRes(r);
      r.matched ? toast.success("Erasure completed") : toast.message("No matching data found", { description: "The request is still logged." });
      state.reload();
    } catch (e) {
      setErErr((e as ApiClientError).message);
    } finally {
      setBusy(null);
    }
  }
  async function saveRetention() {
    setBusy("ret");
    try {
      await api.put("/api/compliance/retention", { policies: Object.entries(ret).map(([data_category, days]) => ({ data_category, days })) });
      toast.success("Retention policies saved");
      state.reload();
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy(null);
    }
  }
  async function purge() {
    setBusy("purge");
    try {
      const r = await api.post<{ purged: Record<string, number> }>("/api/compliance/purge");
      const total = Object.values(r.purged).reduce((a, b) => a + b, 0);
      toast.success(`Purge complete · ${fmtInt(total)} expired rows removed`);
      state.reload();
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy(null);
    }
  }
  async function openIncident(drill: boolean) {
    setBusy(drill ? "drill" : "inc");
    try {
      await api.post("/api/compliance/incidents", { title: drill ? `Breach drill — ${new Date().toLocaleDateString("en-IN")}` : inc.title, severity: drill ? "high" : inc.severity, affected: inc.affected ? Number(inc.affected) : undefined, drill });
      toast.success(drill ? "Drill started — walk the steps below" : "Incident opened — 72-hour clock started");
      setInc({ title: "", severity: "high", affected: "" });
      state.reload();
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy(null);
    }
  }

  if (!shell.tenantId) return <PageHeader title="Privacy & compliance" icon={ShieldCheck} accent="var(--m-settings)" />;
  return (
    <>
      <PageHeader title="Privacy & compliance" description="DPDP mechanics built in: itemized notice, per-purpose consent, retention purge, cascading erasure and a tested breach workflow." icon={ShieldCheck} accent="var(--m-settings)" />
      <Async state={state}>
        {(d) => (
          <Tabs defaultValue="readiness">
            <TabsList>
              <TabsTrigger value="readiness"><ShieldCheck />Readiness</TabsTrigger>
              <TabsTrigger value="erasure"><Eraser />Erasure</TabsTrigger>
              <TabsTrigger value="retention"><FileClock />Retention</TabsTrigger>
              <TabsTrigger value="breach"><Siren />Breach response</TabsTrigger>
              <TabsTrigger value="audit"><History />Audit log</TabsTrigger>
            </TabsList>

            <TabsContent value="readiness">
              <div className="grid gap-4 lg:grid-cols-[1.4fr_1fr]">
                <Card>
                  <CardHeader><CardTitle>DPDP readiness</CardTitle><CardDescription>Designed for the full May 2027 rulebook, not the lighter interim state.</CardDescription></CardHeader>
                  <CardContent>
                    <ul className="grid gap-2">
                      {d.checklist.map((c) => (
                        <li key={c.key} className="flex items-start gap-3 rounded-xl border p-3">
                          {c.ok ? <CheckCircle2 className="mt-0.5 size-5 text-emerald-500" /> : <TriangleAlert className="mt-0.5 size-5 text-amber-500" />}
                          <div><p className="text-sm font-semibold">{c.label}</p><p className="text-xs text-muted-foreground">{c.detail}</p></div>
                        </li>
                      ))}
                    </ul>
                  </CardContent>
                </Card>
                <Card>
                  <CardHeader><CardTitle>Consent on file</CardTitle><CardDescription>{fmtInt(d.principals)} data principals · {fmtInt(d.identified)} identified by phone/email</CardDescription></CardHeader>
                  <CardContent className="flex flex-col gap-4">
                    {d.consent.length ? d.consent.map((c) => (
                      <div key={c.category}>
                        <div className="mb-1 flex justify-between text-sm"><span className="font-semibold capitalize">{c.category.replace("_", " ")}</span><span className="tabular text-muted-foreground">{((c.granted / Math.max(1, c.granted + c.denied)) * 100).toFixed(1)}% granted</span></div>
                        <Donut data={[{ label: "Granted", value: c.granted }, { label: "Declined / withdrawn", value: c.denied }]} height={110} />
                      </div>
                    )) : <EmptyState title="No consent decisions yet" body="They appear as soon as visitors respond to the banner." />}
                  </CardContent>
                </Card>
              </div>
            </TabsContent>

            <TabsContent value="erasure">
              <div className="grid gap-4 lg:grid-cols-2">
                <Card>
                  <CardHeader><CardTitle>Erase a data principal</CardTitle><CardDescription>Cascades across raw events, session rollups, visitor profile, segment membership, leads and outcomes, identity links and consent records. Only a hashed receipt is kept.</CardDescription></CardHeader>
                  <CardContent>
                    <form onSubmit={erase} className="flex flex-col gap-3">
                      <div className="grid grid-cols-[140px_1fr] gap-2">
                        <Select value={er.type} onChange={(e) => setEr({ ...er, type: e.target.value })} aria-label="Identifier type"><option value="phone">Phone</option><option value="email">Email</option><option value="anon_id">Anonymous ID</option></Select>
                        <Input value={er.value} onChange={(e) => setEr({ ...er, value: e.target.value })} placeholder={er.type === "phone" ? "+91 98xxxxxxxx" : er.type === "email" ? "person@example.com" : "a_…"} required />
                      </div>
                      {erErr && <p className="text-sm text-destructive">{erErr}</p>}
                      <Button type="submit" variant="destructive" loading={busy === "erase"}><Eraser /> Erase permanently</Button>
                    </form>
                    {erRes && (
                      <div className="mt-4 rounded-xl bg-muted p-3 text-sm">
                        <p className="font-semibold">{erRes.matched ? "Removed:" : "Nothing matched — request logged."}</p>
                        {erRes.matched && <ul className="mt-1 grid grid-cols-2 gap-x-4 text-xs">{Object.entries(erRes.counts).map(([k, v]) => <li key={k} className="flex justify-between"><span className="text-muted-foreground">{k.replace(/_/g, " ")}</span><b className="tabular">{fmtInt(v)}</b></li>)}</ul>}
                      </div>
                    )}
                  </CardContent>
                </Card>
                <Card>
                  <CardHeader><CardTitle>Erasure receipts</CardTitle><CardDescription>Subject stored only as a SHA-256 hash.</CardDescription></CardHeader>
                  <CardContent>
                    {d.erasures.length ? (
                      <ul className="divide-y text-sm">
                        {d.erasures.map((e) => (
                          <li key={e.id} className="flex items-center gap-3 py-2">
                            <Badge variant="outline">{e.subject_type}</Badge>
                            <span className="text-muted-foreground">{fmtInt(Object.values(e.counts).reduce((a, b) => a + b, 0))} rows</span>
                            <span className="ml-auto text-xs text-muted-foreground">{ago(e.requested_at)}</span>
                          </li>
                        ))}
                      </ul>
                    ) : <EmptyState title="No erasure requests yet" />}
                  </CardContent>
                </Card>
              </div>
            </TabsContent>

            <TabsContent value="retention">
              <Card>
                <CardHeader><CardTitle>Purpose-based retention</CardTitle><CardDescription>Each data category is purged nightly once it passes its retention period (DPDP Rule 8).</CardDescription></CardHeader>
                <CardContent className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
                  {d.categories.map((c) => {
                    const r = d.retention.find((x) => x.data_category === c.key);
                    return (
                      <div key={c.key} className="rounded-xl border p-3">
                        <Field label={c.label} hint={r?.last_purged_at ? `Last purge ${ago(r.last_purged_at)} · ${fmtInt(r.last_purged_rows ?? 0)} rows` : "Not purged yet"}>
                          <div className="flex items-center gap-2"><Input type="number" min={7} max={3650} value={ret[c.key] ?? ""} onChange={(e) => setRet({ ...ret, [c.key]: Number(e.target.value) })} className="w-28" /><span className="text-sm text-muted-foreground">days</span></div>
                        </Field>
                      </div>
                    );
                  })}
                </CardContent>
                <CardFooter className="justify-end gap-2">
                  <Button variant="outline" onClick={purge} loading={busy === "purge"}>Run purge now</Button>
                  <Button onClick={saveRetention} loading={busy === "ret"}>Save policies</Button>
                </CardFooter>
              </Card>
            </TabsContent>

            <TabsContent value="breach">
              <div className="flex flex-col gap-4">
                <Card>
                  <CardHeader><CardTitle className="flex items-center gap-2"><AlertOctagon className="size-4 text-destructive" /> 72-hour breach workflow</CardTitle><CardDescription>Tested, not just documented. Run a drill regularly; open a real incident the moment one is suspected.</CardDescription></CardHeader>
                  <CardContent className="grid gap-3 sm:grid-cols-[1fr_140px_140px_auto_auto] sm:items-end">
                    <Field label="What happened"><Input value={inc.title} onChange={(e) => setInc({ ...inc, title: e.target.value })} placeholder="e.g. Exposed export link" /></Field>
                    <Field label="Severity"><Select value={inc.severity} onChange={(e) => setInc({ ...inc, severity: e.target.value })}>{["low", "medium", "high", "critical"].map((s) => <option key={s}>{s}</option>)}</Select></Field>
                    <Field label="Affected (est.)"><Input type="number" min={0} value={inc.affected} onChange={(e) => setInc({ ...inc, affected: e.target.value })} /></Field>
                    <Button variant="destructive" onClick={() => openIncident(false)} disabled={inc.title.trim().length < 3} loading={busy === "inc"}>Open incident</Button>
                    <Button variant="outline" onClick={() => openIncident(true)} loading={busy === "drill"}>Start a drill</Button>
                  </CardContent>
                </Card>
                {d.incidents.length ? <div className="grid gap-4 lg:grid-cols-2">{d.incidents.map((i) => <IncidentCard key={i.id} inc={i} steps={d.steps} onChange={state.reload} />)}</div> : <EmptyState icon={Siren} title="No incidents or drills yet" body="Start a drill to prove the workflow end to end." />}
              </div>
            </TabsContent>

            <TabsContent value="audit">
              <Card>
                <CardHeader><CardTitle>Audit log</CardTitle><CardDescription>Every configuration and credential change for this brand. Append-only.</CardDescription></CardHeader>
                <CardContent>
                  <Async state={auditState} isEmpty={(a) => !a.items.length} empty={<EmptyState title="Nothing logged yet" />}>
                    {(a) => (
                      <ul className="divide-y text-sm">
                        {a.items.map((r) => (
                          <li key={r.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 py-2">
                            <Badge variant="outline" className="font-mono">{r.action}</Badge>
                            {r.target && <span className="max-w-[220px] truncate font-semibold">{r.target}</span>}
                            <span className="text-muted-foreground">{r.actor}</span>
                            <span className="ml-auto text-xs text-muted-foreground">{dateTime(r.created_at)}</span>
                          </li>
                        ))}
                      </ul>
                    )}
                  </Async>
                </CardContent>
              </Card>
            </TabsContent>
          </Tabs>
        )}
      </Async>
    </>
  );
}
