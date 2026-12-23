"use client";
import * as React from "react";
import { toast } from "sonner";
import { CheckCircle2, Coins, Cpu, ExternalLink, KeyRound, RotateCcw, Settings, XCircle } from "lucide-react";
import { PageHeader } from "@/components/page-header";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input, Select } from "@/components/ui/form";
import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/table";
import { Async } from "@/components/ui/states";
import { api, useApi, type ApiClientError } from "@/lib/api";
import { ago } from "@/lib/utils";

type Key = { kind: string; label: string; used: string; docs: string; placeholder: string; configured: boolean; source: "brand" | "workspace" | "shared" | null; from?: string; hint: string | null };
type Route = { task: string; label: string; why: string; default: { provider: string; model: string }; current: { provider: string; model: string; effort?: string } };
type Data = { keys: Key[]; routes: Route[]; usage: { task: string; provider: string; model: string; calls: number; tokens_in: number; tokens_out: number; cost_usd: number | null; last_at: string }[]; anthropicModels: { id: string; label: string; inPerM: number; outPerM: number }[]; off: boolean };
type Cat = { models: { id: string; name: string; inPerM: number | null; outPerM: number | null }[] };

function KeyCard({ k, onDone }: { k: Key; onDone: () => void }) {
  const [v, setV] = React.useState("");
  const [busy, setBusy] = React.useState(false);
  const [test, setTest] = React.useState<{ ok: boolean; message: string } | null>(null);
  async function save() {
    setBusy(true);
    try {
      const r = await api.put<{ test: { ok: boolean; message: string } }>("/api/settings/keys", { kind: k.kind, value: v });
      setTest(r.test);
      setV("");
      if (r.test.ok) toast.success(`${k.label}: ${r.test.message}`); else toast.error(`${k.label}: ${r.test.message}`);
      onDone();
    } catch (e) {
      toast.error((e as ApiClientError).message);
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
        {k.configured ? <Badge variant="success"><CheckCircle2 /> {k.source === "brand" ? "Saved for this brand" : k.source === "workspace" ? `Using the workspace key (saved while on ${k.from})` : "Using the shared workspace key"} {k.hint}</Badge> : <Badge variant="warning">Not configured</Badge>}
        <a href={k.docs} target="_blank" rel="noreferrer" className="ml-auto inline-flex items-center gap-1 text-xs font-semibold text-primary hover:underline">Get a key <ExternalLink className="size-3" /></a>
      </div>
      <p className="text-sm text-muted-foreground">{k.used}</p>
      <div className="flex flex-wrap gap-2">
        <Input className="max-w-sm flex-1" type="password" autoComplete="off" value={v} onChange={(e) => setV(e.target.value)} placeholder={k.configured ? "Paste a new key to replace it" : k.placeholder || "Paste the key"} />
        <Button onClick={save} loading={busy} variant={v ? "default" : "outline"}>{v ? "Save & check" : "Check"}</Button>
        {k.source === "brand" && <Button variant="ghost" onClick={remove}>Remove</Button>}
      </div>
      {test && <p className={`flex items-center gap-2 text-sm ${test.ok ? "text-emerald-600 dark:text-emerald-400" : "text-destructive"}`}>{test.ok ? <CheckCircle2 className="size-4" /> : <XCircle className="size-4" />}{test.message}</p>}
    </CardContent></Card>
  );
}

type WAcc = { id: string; label: string; hint: string | null; own: boolean; brand: string };

/** Further Windsor.ai accounts, each with its own key. Every Connect card lists the accounts attached to any of them. */
function WindsorAccounts({ mainConfigured }: { mainConfigured: boolean }) {
  const state = useApi<{ accounts: WAcc[] }>("/api/settings/windsor");
  const [label, setLabel] = React.useState("");
  const [v, setV] = React.useState("");
  const [busy, setBusy] = React.useState(false);
  const [tests, setTests] = React.useState<Record<string, { ok: boolean; message: string } | "running">>({});
  async function add() {
    setBusy(true);
    try {
      const r = await api.post<{ message: string }>("/api/settings/windsor", { label, value: v });
      toast.success(r.message);
      setLabel("");
      setV("");
      state.reload();
    } catch (e) {
      const err = e as ApiClientError;
      toast.error(err.message, { description: err.hint });
    } finally {
      setBusy(false);
    }
  }
  async function check(id: string) {
    setTests((t) => ({ ...t, [id]: "running" }));
    try {
      const r = await api.put<{ test: { ok: boolean; message: string } }>(`/api/settings/windsor?id=${id}`, {});
      setTests((t) => ({ ...t, [id]: r.test }));
    } catch (e) {
      setTests((t) => ({ ...t, [id]: { ok: false, message: (e as ApiClientError).message } }));
    }
  }
  async function remove(id: string) {
    try {
      await api.del(`/api/settings/windsor?id=${id}`);
      toast.success("Removed. Accounts picked from it stop pulling until they are picked again from another Windsor.ai account.");
      state.reload();
    } catch (e) {
      toast.error((e as ApiClientError).message);
    }
  }
  return (
    <Card className="mt-4"><CardContent className="space-y-4 p-5">
      <div className="flex flex-wrap items-center gap-2">
        <p className="font-display font-bold">More Windsor.ai accounts</p>
        {!!state.data?.accounts.length && <Badge variant="brand">{state.data.accounts.length + (mainConfigured ? 1 : 0)} accounts in use</Badge>}
        <a href="https://onboard.windsor.ai/app/api-key" target="_blank" rel="noreferrer" className="ml-auto inline-flex items-center gap-1 text-xs font-semibold text-primary hover:underline">Get a key <ExternalLink className="size-3" /></a>
      </div>
      <p className="text-sm text-muted-foreground">When some of a brand&apos;s ad accounts, GA4 properties, Search Console sites or pages are attached to a different Windsor.ai login, add that login&apos;s API key here. Every card on Connect then lists the accounts from all of them, and each account&apos;s data is read with the key of the Windsor.ai account it is attached to. The Windsor.ai key above is the main one.</p>
      <Async state={state}>{(d) => d.accounts.length ? (
        <ul className="divide-y rounded-xl border">
          {d.accounts.map((a) => {
            const t = tests[a.id];
            return (
              <li key={a.id} className="space-y-1 px-3 py-2.5">
                <div className="flex flex-wrap items-center gap-2">
                  <p className="min-w-0 truncate font-semibold">{a.label}</p>
                  <Badge variant="success"><CheckCircle2 /> {a.own ? "Saved for this brand" : `Saved while on ${a.brand}`} {a.hint}</Badge>
                  <div className="ml-auto flex gap-1">
                    <Button size="sm" variant="outline" loading={t === "running"} onClick={() => check(a.id)}>Check</Button>
                    {a.own && <Button size="sm" variant="ghost" onClick={() => remove(a.id)}>Remove</Button>}
                  </div>
                </div>
                {t && t !== "running" && <p className={`flex items-center gap-2 text-sm ${t.ok ? "text-emerald-600 dark:text-emerald-400" : "text-destructive"}`}>{t.ok ? <CheckCircle2 className="size-4" /> : <XCircle className="size-4" />}{t.message}</p>}
                {!a.own && <p className="text-xs text-muted-foreground">To remove it, switch to {a.brand} first.</p>}
              </li>
            );
          })}
        </ul>
      ) : <p className="text-sm text-muted-foreground">No other Windsor.ai account added yet.</p>}</Async>
      <div className="flex flex-wrap gap-2">
        <Input className="sm:max-w-[200px]" value={label} onChange={(e) => setLabel(e.target.value)} placeholder="Name, e.g. Client B workspace" maxLength={60} aria-label="Name for this Windsor.ai account" />
        <Input className="max-w-sm flex-1" type="password" autoComplete="off" value={v} onChange={(e) => setV(e.target.value)} placeholder="Paste that Windsor.ai account's API key" aria-label="Windsor.ai API key" />
        <Button onClick={add} loading={busy} disabled={v.trim().length < 16}>Check &amp; add</Button>
      </div>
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
      toast.error((e as ApiClientError).message);
    }
  }
  return (
    <div>
      <PageHeader icon={Settings} accent="var(--m-settings)" title="Settings" description="Keys and the model each agent uses. Keys are sealed in this brand's vault; a workspace-wide key is used when the brand has none." />
      <Async state={state}>{(d) => (
        <div className="space-y-8">
          <section>
            <h2 className="mb-3 flex items-center gap-2 font-display text-lg font-bold"><KeyRound className="size-5 text-[var(--m-settings)]" /> Keys</h2>
            <div className="grid gap-4 lg:grid-cols-2">{d.keys.map((k) => <KeyCard key={k.kind} k={k} onDone={state.reload} />)}</div>
            <WindsorAccounts mainConfigured={!!d.keys.find((k) => k.kind === "windsor")?.configured} />
          </section>
          <section>
            <Card><CardHeader><CardTitle className="flex items-center gap-2"><Cpu className="size-5 text-[var(--c3)]" /> Model per task</CardTitle>
              <CardDescription>Each task has a house model chosen for quality at the lowest cost. Change any of them; the default is one click away. {d.off && <b className="text-destructive">Model calls are currently switched off (PCM_LLM=off).</b>}</CardDescription></CardHeader>
              <CardContent><Table><THead><TR><TH>Task</TH><TH>Provider</TH><TH>Model</TH><TH /></TR></THead><TBody>
                {d.routes.map((r) => {
                  const changed = r.current.provider !== r.default.provider || r.current.model !== r.default.model;
                  const models = r.current.provider === "anthropic" ? d.anthropicModels.map((m) => ({ id: m.id, label: `${m.label} — $${m.inPerM}/$${m.outPerM} per M` }))
                    : (cat.data?.models ?? []).map((m) => ({ id: m.id, label: `${m.id}${m.inPerM != null ? ` — $${m.inPerM.toFixed(2)}/$${(m.outPerM ?? 0).toFixed(2)} per M` : ""}` }));
                  const has = models.some((m) => m.id === r.current.model);
                  return (
                    <TR key={r.task}>
                      <TD><p className="font-semibold">{r.label}</p><p className="text-xs text-muted-foreground">{r.why}</p></TD>
                      <TD className="w-40"><Select value={r.current.provider} onChange={(e) => setRoute(r.task, e.target.value, e.target.value === "anthropic" ? "claude-opus-5-5" : r.default.provider === "openrouter" ? r.default.model : "google/gemini-4-hydrogen")}><option value="openrouter">OpenRouter</option><option value="anthropic">Anthropic</option></Select></TD>
                      <TD className="min-w-[280px]"><Select value={r.current.model} onChange={(e) => setRoute(r.task, r.current.provider, e.target.value)}>{!has && <option value={r.current.model}>{r.current.model}</option>}{models.map((m) => <option key={m.id} value={m.id}>{m.label}</option>)}</Select></TD>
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
