"use client";
import * as React from "react";
import Link from "next/link";
import { toast } from "sonner";
import { ArrowRight, BarChart3, CheckCircle2, CircleDashed, CloudDownload, ExternalLink, Info, KeyRound, Loader2, Plus, PlugZap, RefreshCw, ShieldCheck, Workflow, XCircle } from "lucide-react";
import { PageHeader } from "@/components/page-header";
import { Card, CardContent } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/form";
import { Async, LoadingBlock } from "@/components/ui/states";
import { Blocks } from "@/components/agents";
import { api, useApi, type ApiClientError } from "@/lib/api";
import { useCampaign } from "@/lib/campaign";
import { ago } from "@/lib/utils";
import type { Overview } from "@/server/connect";

type Src = Overview["sources"][number];
type WAcct = Overview["windsorAccounts"][number];
type Acct = { id: string; name: string; via: string; via_label: string };
type Group = { via: string; label: string; connected: boolean; count: number; error?: string; connectUrl: string };
const pick = (a: { id: string; via: string }) => `${a.via}|${a.id}`;

/** The Windsor.ai accounts (logins) the app reads through: the main key from Settings, plus any added here. */
function WindsorAccounts({ list, canTest, onChange }: { list: WAcct[]; canTest: boolean; onChange: () => void }) {
  const [adding, setAdding] = React.useState(false);
  const [label, setLabel] = React.useState("");
  const [value, setValue] = React.useState("");
  const [busy, setBusy] = React.useState<string | null>(null);
  const [tests, setTests] = React.useState<Record<string, { ok: boolean; message: string }>>({});
  async function add() {
    setBusy("add");
    try {
      const r = await api.post<{ account: WAcct; test: { ok: boolean; message: string } }>("/api/connect/windsor", { label, value });
      setTests((t) => ({ ...t, [r.account.id]: r.test }));
      if (r.test.ok) toast.success(`${r.account.label} added`, { description: r.test.message }); else toast.info(`${r.account.label} added`, { description: r.test.message });
      setLabel(""); setValue(""); setAdding(false);
      onChange();
    } catch (e) {
      toast.error((e as ApiClientError).message, { description: (e as ApiClientError).hint });
    } finally {
      setBusy(null);
    }
  }
  async function test(a: WAcct) {
    setBusy(a.id);
    try {
      const r = await api.put<{ test: { ok: boolean; message: string } }>("/api/connect/windsor", { id: a.id });
      setTests((t) => ({ ...t, [a.id]: r.test }));
    } catch (e) {
      toast.error((e as ApiClientError).message);
    } finally {
      setBusy(null);
    }
  }
  async function remove(a: WAcct) {
    if (!window.confirm(`Remove the Windsor.ai account “${a.label}”? Accounts chosen through it stop being pulled until they are chosen again.`)) return;
    setBusy(a.id);
    try {
      await api.del(`/api/connect/windsor?id=${encodeURIComponent(a.id)}`);
      toast.success(`${a.label} removed`);
      onChange();
    } catch (e) {
      toast.error((e as ApiClientError).message, { description: (e as ApiClientError).hint });
    } finally {
      setBusy(null);
    }
  }
  return (
    <Card><CardContent className="space-y-3 p-5">
      <div className="flex flex-wrap items-center gap-2">
        <KeyRound className="size-5 text-[var(--m-connect)]" />
        <p className="font-display font-bold">Windsor.ai accounts</p>
        <Badge variant="outline">{list.length} added</Badge>
        {!adding && <Button size="sm" variant="outline" className="ml-auto" onClick={() => setAdding(true)}><Plus /> Add a Windsor.ai account</Button>}
      </div>
      <p className="text-sm text-muted-foreground">Every Windsor.ai login you add is searched when you choose a client&apos;s accounts below. Keys are sealed and never shown again, and they serve every client — each client only ever reads the accounts ticked for it.</p>
      {list.length > 0 && (
        <ul className="divide-y rounded-xl border">
          {list.map((a) => (
            <li key={a.id} className="space-y-1 px-3 py-2">
              <div className="flex flex-wrap items-center gap-2 text-sm">
                <span className="font-semibold">{a.label}</span>
                {a.main ? <Badge variant="muted">From Settings</Badge> : a.added_at && <span className="text-xs text-muted-foreground">added {ago(a.added_at)}</span>}
                <span className="ml-auto flex gap-1">
                  <Button size="sm" variant="ghost" onClick={() => test(a)} loading={busy === a.id} disabled={!canTest}>Test</Button>
                  {a.main ? <Button asChild size="sm" variant="ghost"><Link href="/settings">Settings</Link></Button> : <Button size="sm" variant="ghost" onClick={() => remove(a)} disabled={busy === a.id}>Remove</Button>}
                </span>
              </div>
              {tests[a.id] && <p className={`flex items-start gap-2 text-xs ${tests[a.id].ok ? "text-emerald-600 dark:text-emerald-400" : "text-destructive"}`}>{tests[a.id].ok ? <CheckCircle2 className="mt-0.5 size-3.5 shrink-0" /> : <XCircle className="mt-0.5 size-3.5 shrink-0" />}{tests[a.id].message}</p>}
            </li>
          ))}
        </ul>
      )}
      {adding && (
        <div className="flex flex-wrap items-end gap-2 rounded-xl border p-3">
          <label className="flex max-w-[14rem] flex-1 flex-col gap-1 text-xs font-semibold">Name<Input value={label} onChange={(e) => setLabel(e.target.value)} placeholder="e.g. Agency login 2" aria-label="Windsor.ai account name" /></label>
          <label className="flex max-w-sm flex-1 flex-col gap-1 text-xs font-semibold">API key<Input type="password" autoComplete="off" value={value} onChange={(e) => setValue(e.target.value)} placeholder="Windsor.ai → Account → API key" aria-label="Windsor.ai API key" /></label>
          <Button variant="brand" onClick={add} loading={busy === "add"} disabled={!label.trim() || !value.trim()}>Add &amp; test</Button>
          <Button variant="ghost" onClick={() => { setAdding(false); setLabel(""); setValue(""); }} disabled={busy === "add"}>Cancel</Button>
        </div>
      )}
    </CardContent></Card>
  );
}

function StatusBadge({ s }: { s: Src }) {
  const c = s.connection;
  if (!c) return <Badge variant="muted"><CircleDashed /> Not connected</Badge>;
  if (c.status === "checking") return <Badge variant="info"><Loader2 className="animate-spin" /> Checking</Badge>;
  if (c.status === "ready") return <Badge variant="success"><CheckCircle2 /> Ready</Badge>;
  if (c.status === "error") return <Badge variant="danger"><XCircle /> Check failed</Badge>;
  return <Badge variant="warning">Not checked</Badge>;
}

function Picker({ src, onDone, onCancel }: { src: Src; onDone: () => void; onCancel: () => void }) {
  const [list, setList] = React.useState<{ connected: boolean; accounts: Acct[]; groups: Group[]; error?: string; connectUrl: string } | null>(null);
  const [failed, setFailed] = React.useState<string | null>(null);
  const [picked, setPicked] = React.useState<Map<string, Acct>>(() => new Map((src.connection?.accounts ?? []).map((a) => [pick(a), a])));
  const [filter, setFilter] = React.useState("");
  const [saving, setSaving] = React.useState(false);
  React.useEffect(() => {
    api.post<NonNullable<typeof list>>("/api/connect/accounts", { key: src.key }).then(setList).catch((e) => setFailed((e as ApiClientError).message));
  }, [src.key]);
  async function save() {
    setSaving(true);
    try {
      const r = await api.put<{ connection: { status: string; check_result: { message: string } | null } | null }>("/api/connect", { key: src.key, accounts: [...picked.values()].map(({ id, name, via }) => ({ id, name, via })) });
      if (!r.connection) toast.success(`${src.label} removed`);
      else if (r.connection.status === "ready") toast.success(`${src.label} is ready`, { description: r.connection.check_result?.message });
      else toast.error(`${src.label}: the check failed`, { description: r.connection.check_result?.message, duration: 12000 });
      onDone();
    } catch (e) {
      toast.error((e as ApiClientError).message, { description: (e as ApiClientError).hint });
    } finally {
      setSaving(false);
    }
  }
  if (failed) return <p className="text-sm text-destructive">{failed}</p>;
  if (!list) return <div className="flex items-center gap-2 text-sm text-muted-foreground"><Loader2 className="size-4 animate-spin" /> Reading the {src.accountNoun}s attached on every Windsor.ai account…</div>;
  if (!list.connected) return (
    <div className="space-y-2 rounded-xl border border-amber-500/30 bg-amber-500/10 p-3 text-sm">
      <p>{list.error ?? "Nothing is attached to Windsor.ai for this source yet."}</p>
      <div className="flex flex-wrap gap-2">
        <Button asChild size="sm" variant="outline"><a href={list.connectUrl} target="_blank" rel="noreferrer">Attach it in Windsor.ai <ExternalLink /></a></Button>
        <Button size="sm" variant="ghost" onClick={onCancel}>Close</Button>
      </div>
    </div>
  );
  const shown = list.accounts.filter((a) => !filter || `${a.name} ${a.id} ${a.via_label}`.toLowerCase().includes(filter.toLowerCase()));
  const several = list.groups.length > 1;
  const row = (a: Acct) => (
    <label key={pick(a)} className="flex cursor-pointer items-center gap-2 rounded-lg px-2 py-1.5 text-sm hover:bg-muted">
      <input type="checkbox" className="size-4 accent-[var(--m-connect)]" checked={picked.has(pick(a))} onChange={(e) => setPicked((m) => { const n = new Map(m); if (e.target.checked) n.set(pick(a), a); else n.delete(pick(a)); return n; })} />
      <span className="min-w-0 flex-1 truncate font-medium">{a.name}</span>
      <span className="truncate text-[11px] text-muted-foreground">{a.id}</span>
    </label>
  );
  return (
    <div className="space-y-2 rounded-xl border p-3">
      <p className="text-xs text-muted-foreground">Tick this client&apos;s {src.accountNoun}{list.accounts.length === 1 ? "" : "s"} — only these are ever read. For a group brief, tick one per brand (up to 10).{several ? ` Listed from all ${list.groups.length} Windsor.ai accounts.` : ""}</p>
      {list.accounts.length > 8 && <Input value={filter} onChange={(e) => setFilter(e.target.value)} placeholder={`Search ${list.accounts.length} ${src.accountNoun}s`} aria-label="Search accounts" />}
      <div className="max-h-72 space-y-1 overflow-y-auto scrollbar-thin">
        {several ? list.groups.map((g) => {
          const mine = shown.filter((a) => a.via === g.via);
          return (
            <div key={g.via} className="space-y-0.5 pb-1">
              <p className="sticky top-0 flex items-center gap-2 bg-card px-2 pt-1 text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">{g.label}<span className="font-normal normal-case">{g.connected ? `${g.count} ${src.accountNoun}${g.count === 1 ? "" : "s"}` : ""}</span></p>
              {mine.map(row)}
              {!g.connected && <p className="px-2 py-1 text-xs text-muted-foreground">{g.error} <a href={g.connectUrl} target="_blank" rel="noreferrer" className="font-semibold text-primary hover:underline">Attach it in Windsor.ai</a></p>}
              {g.connected && !mine.length && filter && <p className="px-2 py-1 text-xs text-muted-foreground">No {src.accountNoun} matches.</p>}
            </div>
          );
        }) : shown.map(row)}
        {!several && !shown.length && <p className="px-2 py-1.5 text-sm text-muted-foreground">No {src.accountNoun} matches.</p>}
      </div>
      <div className="flex flex-wrap items-center gap-2 pt-1">
        <Button size="sm" variant="brand" onClick={save} loading={saving} disabled={!picked.size && !src.connection}>{picked.size ? `Save & check ${picked.size}` : "Remove the connection"}</Button>
        <Button size="sm" variant="ghost" onClick={onCancel} disabled={saving}>Cancel</Button>
        <a href={list.connectUrl} target="_blank" rel="noreferrer" className="ml-auto inline-flex items-center gap-1 text-xs font-semibold text-primary hover:underline">Not listed? Attach it in Windsor.ai <ExternalLink className="size-3" /></a>
      </div>
    </div>
  );
}

function SourceCard({ src, canConnect, several, pulling, onChange }: { src: Src; canConnect: boolean; several: boolean; pulling: boolean; onChange: () => void }) {
  const [picking, setPicking] = React.useState(false);
  const [showData, setShowData] = React.useState(false);
  const [refreshing, setRefreshing] = React.useState(false);
  const c = src.connection;
  async function refresh() {
    setRefreshing(true);
    try {
      const r = await api.post<{ started: boolean; message: string }>("/api/connect/pull", { key: src.key });
      if (r.started) toast.success(r.message); else toast.info(r.message);
      onChange();
    } catch (e) {
      toast.error((e as ApiClientError).message, { description: (e as ApiClientError).hint });
    } finally {
      setRefreshing(false);
    }
  }
  return (
    <Card><CardContent className="space-y-3 p-5">
      <div className="flex flex-wrap items-center gap-2">
        <p className="font-display font-bold">{src.label}</p>
        <StatusBadge s={src} />
        {c?.pull && <Badge variant={c.pull.ok ? (c.pull.stale ? "warning" : "outline") : "danger"}>{c.pull.ok ? `Pulled ${ago(c.pull.at)}${c.pull.stale ? " — due again" : ""}` : "Last pull failed"}</Badge>}
      </div>
      <p className="text-sm text-muted-foreground">{src.use}</p>
      {c && c.accounts.length > 0 && <div className="flex flex-wrap gap-1.5">{c.accounts.map((a) => <Badge key={pick(a)} variant="default" title={`${a.id} — through ${a.via_label}`}>{a.name}{several && <span className="font-normal opacity-70"> · {a.via_label}</span>}</Badge>)}</div>}
      {c?.check && <p className={`flex items-start gap-2 text-sm ${c.check.ok ? "text-emerald-600 dark:text-emerald-400" : "text-destructive"}`}>{c.check.ok ? <CheckCircle2 className="mt-0.5 size-4 shrink-0" /> : <XCircle className="mt-0.5 size-4 shrink-0" />}<span>{c.check.message}{c.check.connect_url && <> <a className="font-semibold underline" href={c.check.connect_url} target="_blank" rel="noreferrer">Open Windsor.ai</a></>}</span></p>}
      {c?.pull && !c.pull.ok && <p className="text-sm text-destructive">{c.pull.message}</p>}
      {picking ? <Picker src={src} onCancel={() => setPicking(false)} onDone={() => { setPicking(false); onChange(); }} /> : (
        <div className="flex flex-wrap gap-2">
          <Button size="sm" variant={c ? "outline" : "brand"} onClick={() => setPicking(true)} disabled={!canConnect}>{c ? "Change accounts" : `Choose the ${src.accountNoun}`}</Button>
          {c?.status === "ready" && <Button size="sm" variant="outline" onClick={refresh} loading={refreshing} disabled={pulling || !canConnect}><RefreshCw /> {c.pull ? "Refresh data" : "Pull data"}</Button>}
          {c && c.status !== "checking" && <Button size="sm" variant="ghost" onClick={async () => { try { await api.del(`/api/connect?key=${src.key}`); toast.success(`${src.label} removed`); onChange(); } catch (e) { toast.error((e as Error).message); } }}>Remove</Button>}
          {src.blocks.length > 0 && <Button size="sm" variant="ghost" onClick={() => setShowData((v) => !v)}><BarChart3 /> {showData ? "Hide the pulled data" : "Show the pulled data"}</Button>}
        </div>
      )}
      {showData && src.blocks.length > 0 && <div className="space-y-4 border-t pt-4"><Blocks blocks={src.blocks} /></div>}
    </CardContent></Card>
  );
}

export default function ConnectPage() {
  const { campaignId } = useCampaign();
  const [fast, setFast] = React.useState(false);
  const state = useApi<Overview>("/api/connect", { poll: fast ? 2000 : 0 });
  const o = state.data;
  // Poll while a pull or a check is running (state adjusted during render — no effect needed).
  const busy = !!o?.pulling.running || !!o?.sources.some((s) => s.connection?.status === "checking");
  if (busy !== fast) setFast(busy);
  const ready = o?.sources.filter((s) => s.connection?.status === "ready").length ?? 0;
  const [starting, setStarting] = React.useState(false);
  async function pullNow() {
    setStarting(true);
    try {
      const r = await api.post<{ started: boolean; message: string }>("/api/connect/pull", {});
      if (r.started) toast.success(r.message); else toast.info(r.message);
      state.reload();
    } catch (e) {
      toast.error((e as ApiClientError).message, { description: (e as ApiClientError).hint });
    } finally {
      setStarting(false);
    }
  }
  return (
    <div>
      <PageHeader icon={PlugZap} accent="var(--m-connect)" title="First-party data"
        description="This client's own accounts — GA4, Search Console, its ad accounts and its social pages — read through one or more Windsor.ai accounts. Refresh any of them whenever you want; the builder also pulls them before the first agent starts, and every strategy builder and the overall strategy work from these measured numbers alongside the research."
        actions={<>
          {ready > 0 && <Button variant="brand" onClick={pullNow} loading={starting || !!o?.pulling.running}><CloudDownload /> {o?.pulling.running ? "Pulling…" : "Refresh all data"}</Button>}
          <Button asChild variant="outline"><Link href={campaignId ? `/builder?c=${campaignId}` : "/builder"}><Workflow /> Strategy builder <ArrowRight /></Link></Button>
        </>} />
      <Async state={state} loading={<LoadingBlock rows={6} />}>{(d) => (
        <div className="space-y-5">
          {!d.windsor && (
            <div className="flex flex-wrap items-center gap-3 rounded-2xl border border-amber-500/30 bg-amber-500/10 p-4 text-sm">
              <Info className="size-5 shrink-0 text-amber-600" />
              <p className="min-w-0 flex-1"><b>No Windsor.ai account is added.</b> Every first-party source here is read through Windsor.ai. Add one below (in Windsor.ai: Account → API key) — or the main key in Settings — then choose this client&apos;s accounts.</p>
              <Button asChild variant="outline" size="sm"><Link href="/settings">Settings</Link></Button>
            </div>
          )}
          <WindsorAccounts list={d.windsorAccounts} canTest={!d.providersOff} onChange={state.reload} />
          {d.providersOff && <p className="rounded-xl border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs">Data-tool calls are switched off on this server (SB_PROVIDERS=off): accounts cannot be listed, checked or pulled.</p>}
          {d.pulling.running && (
            <Card><CardContent className="p-0">
              <div className="max-h-56 overflow-y-auto rounded-2xl bg-[#0b0b16] p-4 font-mono text-[12px] leading-relaxed text-slate-300 scrollbar-thin">
                {d.pulling.log.length === 0 && <p className="text-slate-500">Starting the pull…</p>}
                {d.pulling.log.map((l, i) => <p key={i} className={/FAILED/.test(l) ? "text-rose-300" : undefined}>{l}</p>)}
                <p className="mt-1 text-sky-300"><span className="pulse-dot mr-2 inline-block size-1.5 rounded-full bg-sky-300" />pulling…</p>
              </div>
            </CardContent></Card>
          )}
          <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
            <Badge variant="outline"><ShieldCheck /> Read-only — nothing is ever changed in an account</Badge>
            <span>Each pull reads about 13 months by month and the last 90 days in detail. Use “Refresh data” on a source (or “Refresh all data”) whenever you want new figures; a build also pulls again first when the last pull is older than {d.freshHours} hours or the accounts were changed.</span>
          </div>
          {([["Website, search and ads", d.sources.filter((s) => s.kind !== "social")], ["Social pages", d.sources.filter((s) => s.kind === "social")]] as const).map(([title, list]) => (
            <section key={title} className="space-y-3">
              <h2 className="font-display text-lg font-bold">{title}</h2>
              <div className="grid items-start gap-4 lg:grid-cols-2">
                {list.map((s) => <SourceCard key={s.key} src={s} canConnect={d.windsor && !d.providersOff} several={d.windsorAccounts.length > 1} pulling={d.pulling.running} onChange={state.reload} />)}
              </div>
            </section>
          ))}
          <p className="rounded-2xl border bg-card p-4 text-sm text-muted-foreground"><b className="text-foreground">The brand&apos;s own Instagram, Facebook and YouTube</b> are read by Brand understanding from Windsor.ai first — the page chosen above for this client, otherwise the one matching the profile links in the brief on any Windsor.ai account — and from the public crawl only when neither is found.</p>
        </div>
      )}</Async>
    </div>
  );
}
