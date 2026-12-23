"use client";
import * as React from "react";
import { toast } from "sonner";
import { CheckCircle2, Coins, Cpu, ExternalLink, KeyRound, Lock, RotateCcw, Settings, ShieldCheck, XCircle } from "lucide-react";
import { PageHeader } from "@/components/page-header";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input, Select } from "@/components/ui/form";
import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/table";
import { Async } from "@/components/ui/states";
import { api, useApi, type ApiClientError } from "@/lib/api";
import { ago } from "@/lib/utils";

type Key = { kind: string; label: string; group: "models" | "tools"; fields: string[]; used: string; docs: string; placeholder: string; configured: boolean; source: "brand" | "workspace" | "shared" | null; from?: string };
type Route = { task: string; label: string; why: string; first_party?: boolean; locked?: "anthropic" | null; default: { provider: string; model: string }; fallback?: { provider: string; model: string }; current: { provider: string; model: string; effort?: string; resolved?: string } };
type Data = { keys: Key[]; routes: Route[]; usage: { task: string; provider: string; model: string; calls: number; tokens_in: number; tokens_out: number; cost_usd: number | null; last_at: string }[]; anthropicModels: { id: string; label: string; inPerM: number; outPerM: number }[]; off: boolean };
type Cat = { models: { id: string; name: string; inPerM: number | null; outPerM: number | null }[] };

function KeyCard({ k, onDone }: { k: Key; onDone: () => void }) {
  const [v, setV] = React.useState("");
  const [login, setLogin] = React.useState("");
  const [busy, setBusy] = React.useState(false);
  const [test, setTest] = React.useState<{ ok: boolean; message: string } | null>(null);
  const needsLogin = k.fields.includes("login");
  async function save() {
    setBusy(true);
    try {
      const r = await api.put<{ test: { ok: boolean; message: string } }>("/api/settings/keys", { kind: k.kind, value: v, ...(needsLogin && login ? { login } : {}) });
      setTest(r.test);
      setV("");
      setLogin("");
      if (r.test.ok) toast.success(`${k.label}: ${r.test.message}`); else toast.error(`${k.label}: ${r.test.message}`, { duration: 10000 });
      onDone();
    } catch (e) {
      const err = e as ApiClientError;
      toast.error(err.message, { description: err.hint });
    } finally {
      setBusy(false);
    }
  }
  async function remove() {
    await api.del(`/api/settings/keys?kind=${k.kind}`).catch((e) => toast.error((e as Error).message));
    setTest(null);
    onDone();
  }
  return (
    <Card><CardContent className="space-y-3 p-5">
      <div className="flex flex-wrap items-center gap-2">
        <p className="font-display font-bold">{k.label}</p>
        {k.configured ? <Badge variant="success"><CheckCircle2 /> {k.source === "brand" ? "Saved for this brand" : k.source === "workspace" ? `Using the workspace key (saved while on ${k.from})` : "Using the agency's shared key"}</Badge> : <Badge variant="warning">Not configured</Badge>}
        <a href={k.docs} target="_blank" rel="noreferrer" className="ml-auto inline-flex items-center gap-1 text-xs font-semibold text-primary hover:underline">Get a key <ExternalLink className="size-3" /></a>
      </div>
      <p className="text-sm text-muted-foreground">{k.used}</p>
      <div className="flex flex-wrap gap-2">
        {needsLogin && (
          <label className="flex max-w-[15rem] flex-1 flex-col gap-1 text-xs font-semibold">
            API login
            <Input autoComplete="off" value={login} onChange={(e) => setLogin(e.target.value)} placeholder="the e-mail on your DataForSEO account" aria-label={`${k.label} API login`} />
          </label>
        )}
        <label className={`flex max-w-sm flex-1 flex-col gap-1 text-xs font-semibold`}>
          {needsLogin ? "API key" : <span className="sr-only">{k.label} key</span>}
          <Input type="password" autoComplete="off" value={v} onChange={(e) => setV(e.target.value)} placeholder={k.configured ? "Paste a new API key to replace it" : needsLogin ? "Paste the DataForSEO API key" : k.placeholder || "Paste the key"} aria-label={`${k.label} API key`} />
        </label>
        <Button className="self-end" onClick={save} loading={busy} variant={v ? "default" : "outline"} disabled={!v && !k.configured}>{v ? "Save & test" : "Test"}</Button>
        {k.source === "brand" && <Button className="self-end" variant="ghost" onClick={remove}>Remove</Button>}
      </div>
      {needsLogin && <p className="text-xs text-muted-foreground">Find both in your DataForSEO dashboard under <b>API Access</b>: the API login is your account e-mail and the API key is the &quot;API password&quot; shown there (not your sign-in password). If you paste the long encoded value from DataForSEO&apos;s cURL example as the API key, leave the login empty — it is recognised and never encoded twice.</p>}
      {test && <p className={`flex items-start gap-2 text-sm ${test.ok ? "text-emerald-600 dark:text-emerald-400" : "text-destructive"}`}>{test.ok ? <CheckCircle2 className="mt-0.5 size-4 shrink-0" /> : <XCircle className="mt-0.5 size-4 shrink-0" />}<span>{test.message}</span></p>}
    </CardContent></Card>
  );
}

export default function SettingsPage() {
  const state = useApi<Data>("/api/settings");
  const cat = useApi<Cat>("/api/settings/catalog");
  async function setRoute(task: string, provider: string, model: string, reset = false) {
    try {
      await api.put("/api/settings/models", { task, provider, model, reset });
      state.reload();
    } catch (e) {
      const err = e as ApiClientError;
      toast.error(err.message, { description: err.hint });
    }
  }
  return (
    <div>
      <PageHeader icon={Settings} accent="var(--m-settings)" title="Settings" description="Keys for the models and the data tools, and the model each step of the audit uses. A key is sealed in this brand's vault and never shown again; a workspace-wide key is used when the brand has none." />
      <Async state={state}>{(d) => (
        <div className="space-y-8">
          <section>
            <h2 className="mb-1 flex items-center gap-2 font-display text-lg font-bold"><KeyRound className="size-5 text-[var(--m-settings)]" /> Data tools</h2>
            <p className="mb-3 text-sm text-muted-foreground">Windsor.ai reaches the brand&apos;s own accounts; Apify and DataForSEO buy competitor data and are metered against each audit&apos;s cost cap; the Instagram and YouTube keys read public posts at no cost. Each key has a test that proves the provider accepts it. The same keys appear on Connect accounts, beside the estimated cost of a run.</p>
            <div className="grid gap-4 lg:grid-cols-2">{d.keys.filter((k) => k.group === "tools").map((k) => <KeyCard key={k.kind} k={k} onDone={state.reload} />)}</div>
          </section>
          <section>
            <h2 className="mb-3 flex items-center gap-2 font-display text-lg font-bold"><KeyRound className="size-5 text-[var(--c3)]" /> Model keys</h2>
            <div className="grid gap-4 lg:grid-cols-2">{d.keys.filter((k) => k.group === "models").map((k) => <KeyCard key={k.kind} k={k} onDone={state.reload} />)}</div>
          </section>
          <section>
            <Card><CardHeader><CardTitle className="flex items-center gap-2"><Cpu className="size-5 text-[var(--c3)]" /> Model per task</CardTitle>
              <CardDescription>Each job goes to the cheapest model that does it well enough, and a model only ever writes the reasoning — every number is computed in code. One rule overrides cost and every choice made here: a step that may carry the client&apos;s own data runs on Anthropic directly and cannot be moved. OpenRouter handles public scraped data only, through providers with zero data retention; its model names are checked against the live catalogue on every call. {d.off && <b className="text-destructive">Model calls are currently switched off (PAM_LLM=off).</b>}</CardDescription></CardHeader>
              <CardContent><Table><THead><TR><TH>Task</TH><TH>Data</TH><TH>Provider</TH><TH>Model</TH><TH>Fallback</TH><TH /></TR></THead><TBody>
                {d.routes.map((r) => {
                  const changed = r.current.provider !== r.default.provider || r.current.model !== r.default.model;
                  const models = r.current.provider === "anthropic" ? d.anthropicModels.map((m) => ({ id: m.id, label: `${m.label} — $${m.inPerM}/$${m.outPerM} per M` }))
                    : (cat.data?.models ?? []).map((m) => ({ id: m.id, label: `${m.id}${m.inPerM != null ? ` — $${m.inPerM.toFixed(2)}/$${(m.outPerM ?? 0).toFixed(2)} per M` : ""}` }));
                  const has = models.some((m) => m.id === r.current.model);
                  return (
                    <TR key={r.task}>
                      <TD><p className="font-semibold">{r.label}</p><p className="text-xs text-muted-foreground">{r.why}</p></TD>
                      <TD className="w-36">{r.first_party ? <Badge variant="brand"><ShieldCheck /> First-party</Badge> : <Badge variant="muted">Public data</Badge>}</TD>
                      <TD className="w-44">{r.locked ? <span className="inline-flex items-center gap-1.5 text-sm font-semibold" title="First-party data is sent to Anthropic only"><Lock className="size-3.5 text-muted-foreground" /> Anthropic only</span>
                        : <Select value={r.current.provider} aria-label={`Provider for ${r.label}`} onChange={(e) => setRoute(r.task, e.target.value, e.target.value === "anthropic" ? (r.fallback?.model ?? "claude-sonnet-5-5") : r.default.provider === "openrouter" ? r.default.model : (cat.data?.models[0]?.id ?? r.default.model))}><option value="openrouter">OpenRouter</option><option value="anthropic">Anthropic</option></Select>}</TD>
                      <TD className="min-w-[260px]"><Select value={r.current.model} aria-label={`Model for ${r.label}`} onChange={(e) => setRoute(r.task, r.current.provider, e.target.value)}>{!has && <option value={r.current.model}>{r.current.model}</option>}{models.map((m) => <option key={m.id} value={m.id}>{m.label}</option>)}</Select>
                        {r.current.resolved && r.current.resolved !== r.current.model && <p className="mt-1 text-xs text-amber-700 dark:text-amber-300">Not in today&apos;s catalogue — {r.current.resolved} is used.</p>}</TD>
                      <TD className="w-44 text-xs text-muted-foreground">{r.fallback ? r.fallback.model : "—"}</TD>
                      <TD className="w-12">{changed && <Button variant="ghost" size="icon" title={`Back to ${r.default.model}`} onClick={() => setRoute(r.task, "", "", true)}><RotateCcw /></Button>}</TD>
                    </TR>
                  );
                })}
              </TBody></Table></CardContent></Card>
          </section>
          <section>
            <Card><CardHeader><CardTitle className="flex items-center gap-2"><Coins className="size-5 text-[var(--c4)]" /> Model usage — last 30 days</CardTitle><CardDescription>As reported by the providers for this brand.</CardDescription></CardHeader>
              <CardContent>{d.usage.length ? <Table><THead><TR><TH>Task</TH><TH>Model</TH><TH className="text-right">Calls</TH><TH className="text-right">Tokens in → out</TH><TH className="text-right">Cost</TH><TH>Last used</TH></TR></THead><TBody>
                {d.usage.map((u, i) => <TR key={i}><TD className="font-semibold">{d.routes.find((r) => r.task === u.task)?.label ?? u.task}</TD><TD className="text-muted-foreground">{u.model}</TD><TD className="text-right tabular">{u.calls}</TD><TD className="text-right tabular">{u.tokens_in.toLocaleString("en-IN")} → {u.tokens_out.toLocaleString("en-IN")}</TD><TD className="text-right tabular">{u.cost_usd != null ? `$${u.cost_usd.toFixed(4)}` : "—"}</TD><TD className="text-muted-foreground">{ago(u.last_at)}</TD></TR>)}
              </TBody></Table> : <p className="text-sm text-muted-foreground">No model calls yet for this brand.</p>}</CardContent></Card>
          </section>
        </div>
      )}</Async>
    </div>
  );
}
