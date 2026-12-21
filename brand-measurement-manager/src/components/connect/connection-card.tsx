"use client";
import * as React from "react";
import Link from "next/link";
import { toast } from "sonner";
import { ArrowRight, CalendarRange, ChevronDown, ExternalLink, History, KeyRound, Loader2, Pencil, RefreshCw, Rows3, Search, Sparkles, Unplug, Upload, Wallet } from "lucide-react";
import { api, useApi, ApiClientError } from "@/lib/api";
import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Checkbox, Input, Select } from "@/components/ui/form";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { ErrorState, LoadingBlock } from "@/components/ui/states";
import { Sparkline } from "@/components/ui/charts";
import { ago, cn, fmtInt } from "@/lib/utils";
import { Facts, ROUTE_NAME, STATE, SourceChip, StateBadge, Steps, fmtRange, lookOf, usd, type Account, type Connection, type Listing, type Overview, type OverviewItem, type Route } from "./bits";
import { GoogleKeyForm, OAuthPanel, ProviderKeyForm } from "./credentials";

type Props = { item: OverviewItem; overview: Overview; brand: string; onChange: () => void; compact?: boolean };

const accKey = (a: Account) => `${a.connector ?? ""}|${a.id}`;
const hash = (s: string) => { let h = 0; for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) | 0; return (h >>> 0).toString(36); };
const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, "");

/** Does this account look like the brand? A hint for ordering only — it is never ticked for the user. */
function looksLike(a: Account, brand: string, url: string) {
  const hay = norm(`${a.name} ${a.id}`);
  const host = norm(url.replace(/^https?:\/\//, "").replace(/^www\./, "").split("/")[0].split(".")[0] ?? "");
  const b = norm(brand);
  const first = norm(brand.split(/\s+/)[0] ?? "");
  return (host.length >= 3 && hay.includes(host)) || (b.length >= 3 && hay.includes(b)) || (first.length >= 4 && hay.includes(first));
}

function Metric({ icon: Icon, label, value }: { icon: React.ComponentType<{ className?: string }>; label: string; value: React.ReactNode }) {
  return (
    <div className="min-w-0 rounded-xl border bg-card px-3 py-2">
      <p className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wide text-muted-foreground"><Icon className="size-3.5" /> {label}</p>
      <p className="mt-0.5 truncate font-display text-sm font-semibold tabular">{value}</p>
    </div>
  );
}

type Sample = { totals?: Record<string, number>; daily?: Record<string, number | string>[] };

/** The result of the check, in one of the three states: connected and ready / connected with limits / failed. */
export function CheckPanel({ item, conn, onVerify, verifying, noun }: { item: OverviewItem; conn: Connection; onVerify?: () => void; verifying?: boolean; noun?: string }) {
  const c = conn.check_result;
  const { color } = lookOf(item);
  const state = verifying || conn.status === "checking" ? "checking" : item.state;
  const s = STATE[state];
  if (state === "checking")
    return (
      <div className={cn("flex items-center gap-3 rounded-xl border p-4 text-sm", s.tone)}>
        <Loader2 className={cn("size-5 animate-spin", s.text)} />
        <div>
          <p className="font-semibold">{item.kind === "key" ? "Checking the key, what is left on it and what a run needs…" : "Checking access, the account and a small test pull…"}</p>
          {item.kind === "account" && <p className="text-muted-foreground">Only the selected {noun ?? item.accountNoun} is requested.</p>}
        </div>
      </div>
    );
  if (!c)
    return (
      <div className={cn("flex flex-wrap items-center justify-between gap-3 rounded-xl border p-4 text-sm", STATE.pending.tone)}>
        <p><span className="font-semibold">Saved, but not checked yet.</span> <span className="text-muted-foreground">Run the check to prove access and data retrieval.</span></p>
        {onVerify && <Button size="sm" onClick={onVerify}><RefreshCw /> Check now</Button>}
      </div>
    );
  const sample = (c.sample ?? {}) as Sample;
  const series = sample.daily?.map((d) => Number((item.feeds === "ads" ? d.spend : undefined) ?? d.sessions ?? d.clicks ?? 0)) ?? [];
  return (
    <div className={cn("flex flex-col gap-3 rounded-xl border p-4", s.tone)} role={state === "failed" ? "alert" : undefined}>
      <div className="flex items-start gap-3">
        <s.icon className={cn("mt-0.5 size-5 shrink-0", s.text)} />
        <div className="min-w-0 flex-1">
          <p className="text-sm font-semibold">{s.label}</p>
          <p className="mt-0.5 text-sm text-muted-foreground">{c.message}</p>
          {state === "failed" && c.next && <p className="mt-1.5 text-sm"><span className="font-semibold">The fix:</span> <span className="text-muted-foreground">{c.next}</span></p>}
          {state === "failed" && <p className="mt-1.5 text-xs text-muted-foreground">{c.access ? "The credentials reached the account, but it cannot be used as it is." : "Nothing from this source will reach the build until this is fixed."}{c.at ? ` Checked ${ago(c.at)}.` : ""}</p>}
        </div>
      </div>
      {!!c.limits?.length && (
        <ul className="flex flex-col gap-1.5 rounded-xl border border-amber-500/30 bg-card px-3 py-2.5">
          <li className="text-[11px] font-bold uppercase tracking-wider text-amber-700 dark:text-amber-300">The limits</li>
          {c.limits.map((l, i) => <li key={i} className="flex gap-2 text-sm"><span className="mt-2 size-1.5 shrink-0 rounded-full bg-amber-500" /><span className="text-muted-foreground">{l}</span></li>)}
        </ul>
      )}
      {!!c.facts?.length && <Facts facts={c.facts} />}
      {c.ok && item.kind === "account" && item.feeds !== "none" && (
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
          <Metric icon={Rows3} label="Test pull" value={`${fmtInt(c.rows)} rows`} />
          <Metric icon={CalendarRange} label="Window checked" value={fmtRange(c.from, c.to)} />
          <Metric icon={History} label="History" value={c.historyMonths == null ? "Not measured" : `${c.historyMonths >= 15.5 ? "16" : c.historyMonths} months`} />
        </div>
      )}
      {c.ok && item.kind === "key" && c.balance != null && (
        <div className="grid grid-cols-2 gap-2">
          <Metric icon={Wallet} label={c.unit === "API units" ? "Units remaining" : "Remaining"} value={c.unit === "API units" ? fmtInt(c.balance) : usd(c.balance)} />
          <Metric icon={RefreshCw} label="Checked" value={ago(c.at)} />
        </div>
      )}
      {series.length > 1 && (
        <div className="rounded-xl border bg-card px-3 pb-1 pt-2">
          <p className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">{item.feeds === "ga4" ? "Sessions per day" : item.feeds === "ads" ? "Spend per day" : "Clicks per day"} in the checked window</p>
          <Sparkline data={series} color={color} height={40} />
        </div>
      )}
      {(c.connectUrl || (state === "failed" && onVerify)) && (
        <div className="flex flex-wrap gap-2">
          {c.connectUrl && <Button asChild size="sm"><a href={c.connectUrl} target="_blank" rel="noreferrer">Attach it in Windsor.ai <ExternalLink /></a></Button>}
          {state === "failed" && onVerify && <Button size="sm" variant="outline" onClick={onVerify}><RefreshCw /> Check again</Button>}
        </div>
      )}
    </div>
  );
}

// ───────────── the account picker for one route ─────────────

function Picker({ item, route, brand, brandUrl, initial, onSaved, onCancel, creds, reloadKey }: { item: OverviewItem; route: Route; brand: string; brandUrl: string; initial: Account[]; onSaved: () => void; onCancel?: () => void; creds: Overview["credentials"]; reloadKey: string }) {
  const state = useApi<{ listings: Listing[] }>(`/api/connect/${item.key}?route=${route}&_=${reloadKey}`);
  const [sel, setSel] = React.useState<Map<string, Account>>(() => new Map(initial.map((a) => [accKey(a), a])));
  const [q, setQ] = React.useState("");
  const [busy, setBusy] = React.useState(false);

  if (state.loading && !state.data) return <LoadingBlock rows={4} />;
  if (state.error && !state.data) return <ErrorState error={state.error} onRetry={state.reload} compact />;
  const listings = state.data?.listings ?? [];
  const total = listings.reduce((t, l) => t + l.accounts.length, 0);

  const save = async () => {
    setBusy(true);
    try {
      const c = await api.put<Connection>(`/api/connect/${item.key}`, { route, accounts: [...sel.values()] });
      if (c.status === "ready") toast.success(c.check_result?.limits?.length ? `${item.label} connected with limits` : `${item.label} connected and ready`, { description: c.check_result?.message });
      else toast.error(`${item.label} is not ready`, { description: c.check_result?.message, duration: 10000 });
      onSaved();
    } catch (e) {
      const err = e as ApiClientError;
      toast.error(err.message, { description: err.hint });
    }
    setBusy(false);
  };

  return (
    <div className="flex flex-col gap-4">
      {listings.map((l) => {
        const filtered = l.accounts.filter((a) => !q || `${a.name} ${a.id}`.toLowerCase().includes(q.toLowerCase()));
        const sorted = [...filtered].sort((a, b) => Number(sel.has(accKey(b))) - Number(sel.has(accKey(a))) || Number(looksLike(b, brand, brandUrl)) - Number(looksLike(a, brand, brandUrl)) || a.name.localeCompare(b.name));
        return (
          <div key={l.connector}>
            {!l.connected ? (
              <div className="rounded-xl border border-dashed p-4">
                <p className="text-sm font-semibold">{route === "windsor" ? `${l.label} isn't attached to Windsor.ai yet` : `Nothing visible for ${l.label}`}</p>
                {l.error && <p className="mt-0.5 text-sm text-muted-foreground">{l.error}</p>}
                {route === "windsor" && (
                  <>
                    <Steps className="mt-3" items={[<>Open Windsor.ai with the button below and sign in to the source there — on the platform&apos;s own page; no password is entered in this app.</>, <>Tick this brand&apos;s {item.accountNoun} in Windsor&apos;s list and save.</>, <>Come back and press <span className="font-semibold text-foreground">Reload list</span>.</>]} />
                    <div className="mt-3 flex flex-wrap gap-2">
                      {l.connectUrl && <Button asChild size="sm"><a href={l.connectUrl} target="_blank" rel="noreferrer">Attach in Windsor.ai <ExternalLink /></a></Button>}
                      <Button size="sm" variant="outline" onClick={state.reload}><RefreshCw /> Reload list</Button>
                    </div>
                  </>
                )}
              </div>
            ) : !l.accounts.length ? (
              <div className="rounded-xl border border-dashed p-4 text-sm text-muted-foreground">
                {route === "windsor" ? "Windsor.ai has this source attached but lists no account." : `These credentials can't see any ${item.accountNoun} yet${creds.direct.google.email && route === "direct" ? ` — add ${creds.direct.google.email} to the ${item.key === "ga4" ? "GA4 property" : "Search Console property"} first` : ""}.`}
                <Button size="sm" variant="outline" className="ml-2" onClick={state.reload}><RefreshCw /> Reload</Button>
              </div>
            ) : (
              <div className="overflow-hidden rounded-xl border">
                <ul className="max-h-64 divide-y overflow-y-auto scrollbar-thin">
                  {sorted.map((a) => {
                    const k = accKey(a);
                    const on = sel.has(k);
                    const domainProp = item.key === "gsc" && /^sc-domain:/i.test(a.id);
                    return (
                      <li key={k}>
                        <label className={cn("flex cursor-pointer items-center gap-3 px-3 py-2.5 text-sm transition-colors hover:bg-muted/60", on && "bg-secondary/60")}>
                          <Checkbox checked={on} onCheckedChange={(v) => setSel((m) => { const n = new Map(m); if (v) n.set(k, a); else n.delete(k); return n; })} aria-label={`Select ${a.name}`} />
                          <span className="min-w-0 flex-1">
                            <span className="block truncate font-semibold">{a.name && a.name !== a.id ? a.name : a.id}</span>
                            <span className="block truncate font-mono text-[11px] text-muted-foreground">{a.id}</span>
                          </span>
                          {a.workspace && <Badge variant="muted" title="The Windsor.ai account that holds this account">{a.workspace}</Badge>}
                          {domainProp && <Badge variant="success">Domain property</Badge>}
                          {item.key === "gsc" && !domainProp && /^https?:/i.test(a.id) && <Badge variant="muted">URL prefix</Badge>}
                          {looksLike(a, brand, brandUrl) && <Badge variant="info"><Sparkles /> Looks like {brand}</Badge>}
                        </label>
                      </li>
                    );
                  })}
                  {!sorted.length && <li className="px-3 py-4 text-center text-sm text-muted-foreground">No {item.accountNoun} matches “{q}”.</li>}
                </ul>
              </div>
            )}
          </div>
        );
      })}
      {total > 0 && (
        <>
          {total > 6 && (
            <div className="relative">
              <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
              <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder={`Search ${fmtInt(total)} by name or id`} className="pl-9" aria-label="Search accounts" />
            </div>
          )}
          <p className="text-xs text-muted-foreground">
            {route === "windsor" && total > 1 ? `A Windsor.ai workspace holds every client's accounts. Tick only ${brand}'s — only what you tick is ever requested, and anything else is discarded before storage. ` : ""}
            {item.key === "gsc" ? "Prefer the domain property: it covers every protocol and subdomain. The check compares the property with the brief's brand URL." : item.key === "ga4" ? "The check confirms that this property records sessions on the brief's domain." : ""}
          </p>
          <div className="flex flex-wrap items-center justify-between gap-3">
            <p className="text-sm text-muted-foreground">{sel.size ? <><span className="font-semibold text-foreground tabular">{sel.size}</span> selected</> : `Pick the brand's ${item.accountNoun}`}</p>
            <div className="flex gap-2">
              {onCancel && <Button variant="ghost" onClick={onCancel}>Cancel</Button>}
              <Button loading={busy} disabled={!sel.size} onClick={save}>{busy ? "Checking…" : "Save & check"}</Button>
            </div>
          </div>
        </>
      )}
    </div>
  );
}

// ───────────── the lead sheet (uploaded with the brief) ─────────────

type LeadLoad = { rows: number; columns_mapped: Record<string, string>; unmapped: string[]; source: string; filename: string | null; from: string | null; to: string | null; notes: string[] };

/** The sheet is added on the measurement brief; here it is read into the lead table and the matched columns are shown. */
function LeadSheet({ item, overview, onChange }: { item: OverviewItem; overview: Overview; onChange: () => void }) {
  const conn = item.connection;
  const [busy, setBusy] = React.useState(false);
  const [last, setLast] = React.useState<LeadLoad | null>(null);
  const stored = overview.stored.leads;
  const read = async () => {
    setBusy(true);
    try {
      const r = await api.post<LeadLoad>(`/api/connect/leads${overview.campaign ? `?c=${overview.campaign.id}` : ""}`);
      setLast(r);
      if (r.rows) toast.success(`${fmtInt(r.rows)} leads read from ${r.filename ?? "the sheet"}`, { description: r.notes[0] });
      else toast.error("No leads could be read", { description: r.notes[0], duration: 10000 });
      onChange();
    } catch (e) {
      const err = e as ApiClientError;
      toast.error(err.message, { description: err.hint });
    }
    setBusy(false);
  };
  const mapped = last ? Object.entries(last.columns_mapped) : [];
  return (
    <div className="flex flex-col gap-3">
      {conn ? <CheckPanel item={item} conn={conn} /> : (
        <p className="rounded-xl border border-dashed p-3 text-sm text-muted-foreground">{stored?.rows ? `${fmtInt(stored.rows)} leads are stored, ${fmtRange(stored.from, stored.to)}.` : "No lead sheet has been read yet — lead quality is then not part of the measurement."}</p>
      )}
      {last && (
        <div className="rounded-xl border bg-card p-3 text-sm">
          <p className="font-semibold">Columns matched{last.filename ? ` in ${last.filename}` : ""}</p>
          {mapped.length ? <p className="mt-1 flex flex-wrap gap-1.5">{mapped.map(([k, v]) => <Badge key={k} variant="outline">{v} → {k.replace(/_/g, " ")}</Badge>)}</p> : <p className="mt-1 text-muted-foreground">None.</p>}
          {last.unmapped.length > 0 && <p className="mt-2 text-xs text-muted-foreground">Not used: {last.unmapped.slice(0, 12).join(", ")}{last.unmapped.length > 12 ? "…" : ""}</p>}
          {last.notes.map((n, i) => <p key={i} className="mt-1.5 text-xs text-amber-700 dark:text-amber-300">{n}</p>)}
        </div>
      )}
      <div className="flex flex-wrap gap-2">
        {item.link && <Button asChild size="sm" variant="outline"><Link href={overview.campaign ? `${item.link.href}?c=${overview.campaign.id}` : item.link.href}><Upload /> {item.link.label} <ArrowRight /></Link></Button>}
        {!overview.demo && <Button size="sm" variant="ghost" onClick={read} loading={busy}><RefreshCw /> Read the sheet again</Button>}
      </div>
    </div>
  );
}

// ───────────── the card ─────────────

export function ConnectionCard({ item, overview, brand, onChange, compact }: Props) {
  const conn = item.connection;
  const state = item.state;
  const { color } = lookOf(item);
  const demo = overview.demo;
  const [open, setOpen] = React.useState(!compact);
  const [editing, setEditing] = React.useState(false);
  const [route, setRoute] = React.useState<Route>(conn?.route && item.routes.includes(conn.route) ? conn.route : item.routes[0] ?? "windsor");
  const [verifying, setVerifying] = React.useState(false);
  const creds = overview.credentials;
  const brandUrl = overview.campaign?.brand_url ?? "";

  const verify = async () => {
    setVerifying(true);
    try {
      const c = await api.post<Connection>(`/api/connect/${item.key}`);
      if (c.status === "ready") toast.success(c.check_result?.limits?.length ? `${item.label}: connected with limits` : `${item.label}: connected and ready`, { description: c.check_result?.message });
      else toast.error(`${item.label} is not ready`, { description: c.check_result?.message, duration: 10000 });
    } catch (e) {
      const err = e as ApiClientError;
      toast.error(err.message, { description: err.hint });
    }
    setVerifying(false);
    onChange();
  };
  const disconnect = async () => {
    const what = item.kind === "key" ? `Remove this brand's ${item.label} key? A workspace-wide key, if there is one, is used instead.` : `Disconnect ${item.label}? Rows already pulled stay in this brand's data; no new ones will be pulled.`;
    if (!window.confirm(what)) return;
    try {
      await api.del(`/api/connect/${item.key}`);
      toast.success(item.kind === "key" ? `${item.label} key removed` : `${item.label} disconnected`);
      setEditing(false);
      onChange();
    } catch (e) {
      toast.error((e as ApiClientError).message);
    }
  };

  // Changes whenever a credential changes, so the picker re-lists. Hashed: no address ends up in a URL.
  const reloadKey = hash(`${creds.windsor.configured}|${creds.direct.google.saved}|${creds.direct.google.email}|${creds.oauth.google.account}`);
  const need = item.need === "required" ? <Badge variant="outline">Required</Badge> : item.need === "recommended" ? <Badge variant="brand">Recommended</Badge> : <Badge variant="muted">Optional</Badge>;
  const quiet = item.kind === "auto" && !conn;
  const stateLabel = item.kind === "auto" ? (state === "ready" || state === "limited" ? "In use — user-level data" : state === "failed" ? "Not used — aggregate depth" : "Looked for automatically") : item.kind === "upload" && !conn ? "Uploaded with the brief" : undefined;

  const header = (
    <div className="flex items-start gap-3">
      <SourceChip item={item} size={compact ? "sm" : "md"} />
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
          <h3 className={cn("font-display font-semibold leading-tight", compact ? "text-[15px]" : "text-base")}>{item.label}</h3>
          {need}
          {stateLabel ? <Badge variant={item.kind === "auto" && (state === "ready" || state === "limited") ? "success" : "muted"}>{stateLabel}</Badge> : <StateBadge state={verifying ? "checking" : state} />}
        </div>
        <p className={cn("mt-1 text-sm text-muted-foreground", compact && !open && "line-clamp-2")}>{item.use}</p>
      </div>
      {compact && (
        <Button size="sm" variant={open ? "ghost" : "secondary"} onClick={() => setOpen((o) => !o)} aria-expanded={open} className="shrink-0">
          {open ? "Close" : quiet ? "Details" : conn ? "View" : item.kind === "upload" ? "Upload" : "Connect"} <ChevronDown className={cn("transition-transform", open && "rotate-180")} />
        </Button>
      )}
    </div>
  );

  let bodyEl: React.ReactNode = null;
  if (item.kind === "auto") {
    bodyEl = (
      <>
        <p className="rounded-xl bg-muted/60 p-3 text-sm text-muted-foreground">{item.note}</p>
        {conn?.check_result ? (
          <div className={cn("rounded-xl border p-4", conn.status === "ready" ? STATE.ready.tone : STATE.none.tone)}>
            <p className="text-sm">{conn.check_result.message}</p>
            {conn.check_result.next && <p className="mt-1.5 text-sm text-muted-foreground">{conn.check_result.next}</p>}
            {!!conn.check_result.limits?.length && <p className="mt-1.5 text-sm text-amber-700 dark:text-amber-300">{conn.check_result.limits.join(" ")}</p>}
            <p className="mt-1.5 text-xs text-muted-foreground">Looked up {ago(conn.check_result.at)}. Checked again on every pull.</p>
          </div>
        ) : (
          <p className="rounded-xl border border-dashed p-3 text-sm text-muted-foreground">{demo ? "Demo data stands in for the export." : "Not looked for yet — it is checked as soon as GA4 is connected, and again on every pull."}</p>
        )}
      </>
    );
  } else if (item.kind === "upload") {
    bodyEl = (
      <>
        <p className="rounded-xl bg-muted/60 p-3 text-xs text-muted-foreground">{item.note}</p>
        <LeadSheet item={item} overview={overview} onChange={onChange} />
      </>
    );
  } else if (item.kind === "key") {
    const k = creds.keys[item.key as keyof typeof creds.keys];
    const provider = item.key as "dataforseo" | "apify" | "instagram" | "youtube";
    bodyEl = (
      <>
        {item.note && <p className="rounded-xl bg-muted/60 p-3 text-xs text-muted-foreground">{item.note}</p>}
        {demo && <p className="rounded-xl border border-dashed p-3 text-sm text-muted-foreground">You can add and test the {item.label} key here. The demo brand itself keeps running on bundled demo data and never spends on {item.label}; the key is saved for the workspace and used by your real brands.</p>}
        {(
          <>
            {k?.configured && !editing && (
              <p className="flex flex-wrap items-center gap-2 text-sm">
                <KeyRound className="size-4 text-muted-foreground" />
                <span>{k.source === "brand" ? "A key saved for this brand" : k.source === "workspace" ? `The workspace key (saved while on ${k.from})` : "The agency's shared key"} is in use{k.login ? <> · login <span className="font-mono text-xs">{k.login}</span></> : null}.</span>
              </p>
            )}
            {overview.providersOff && <p className="rounded-xl border border-amber-500/30 bg-amber-500/5 p-3 text-sm text-muted-foreground">Provider calls are switched off on this server (BMM_PROVIDERS=off), so a key can be saved but is not checked or used.</p>}
            {conn && !editing && <CheckPanel item={item} conn={conn} onVerify={verify} verifying={verifying} />}
            {k?.configured && !conn && !editing && <CheckPanel item={{ ...item, state: "pending" }} conn={{ key: item.key, route: "direct", accounts: [], status: "pending", check_result: null, config: {}, updated_at: "" }} onVerify={verify} verifying={verifying} />}
            {provider === "instagram" && k?.configured && !editing && !overview.providersOff && <IgAccountPicker reloadKey={conn?.updated_at ?? ""} onChange={onChange} />}
            {(!k?.configured || editing) && <ProviderKeyForm provider={provider} label={item.label} onChange={() => { setEditing(false); onChange(); }} onCancel={editing ? () => setEditing(false) : undefined} />}
            {k?.configured && !editing && (
              <div className="flex flex-wrap gap-2">
                <Button size="sm" variant="outline" onClick={verify} loading={verifying}><RefreshCw /> Check again</Button>
                <Button size="sm" variant="ghost" onClick={() => setEditing(true)}><Pencil /> {k.source === "brand" ? "Replace the key" : "Use a brand-specific key"}</Button>
                {k.source === "brand" && <Button size="sm" variant="ghost" onClick={disconnect}><Unplug /> Remove</Button>}
              </div>
            )}
          </>
        )}
      </>
    );
  } else {
    const showEditor = !demo && item.routes.length > 0 && (!conn || editing);
    const picker = (r: Route) => (
      <Picker item={item} route={r} brand={brand} brandUrl={brandUrl} initial={conn?.route === r ? conn.accounts : []} creds={creds} reloadKey={reloadKey} onSaved={() => { setEditing(false); onChange(); }} onCancel={conn ? () => setEditing(false) : undefined} />
    );
    bodyEl = (
      <>
        {item.appliesNote && <p className="rounded-xl bg-muted/60 p-3 text-xs text-muted-foreground">{item.appliesNote}</p>}
        {item.note && <p className="rounded-xl bg-muted/60 p-3 text-xs text-muted-foreground">{item.note}</p>}
        {conn && !editing && (
          <>
            <div className="flex flex-wrap items-center gap-2 text-sm">
              <Badge variant={conn.route === "windsor" ? "brand" : "default"}>{demo ? "demo data" : `via ${ROUTE_NAME[conn.route]}`}</Badge>
              {conn.accounts.map((a) => (
                <span key={accKey(a)} className="inline-flex max-w-full items-center gap-1.5 rounded-full border bg-card px-2.5 py-1 text-xs font-semibold" title={a.id}>
                  <span className="size-1.5 shrink-0 rounded-full" style={{ background: color }} /> <span className="truncate">{a.name || a.id}</span>
                </span>
              ))}
            </div>
            <CheckPanel item={item} conn={conn} onVerify={demo ? undefined : verify} verifying={verifying} />
            {conn.config?.last_pull && (
              <p className="text-xs text-muted-foreground">
                <span className="font-semibold text-foreground">Last pull {ago(conn.config.last_pull.at)}:</span> {fmtInt(conn.config.last_pull.rows)} rows for {fmtRange(conn.config.last_pull.from, conn.config.last_pull.to)}{conn.config.last_pull.ok ? "" : " — with gaps, see the pull panel"}.
              </p>
            )}
            {!demo && (
              <div className="flex flex-wrap gap-2">
                {conn.check_result?.ok && <Button size="sm" variant="outline" onClick={verify} loading={verifying}><RefreshCw /> Check again</Button>}
                <Button size="sm" variant="ghost" onClick={() => { setRoute(conn.route); setEditing(true); }}><Pencil /> Change {item.accountNoun} or route</Button>
                <Button size="sm" variant="ghost" onClick={disconnect}><Unplug /> Disconnect</Button>
              </div>
            )}
          </>
        )}
        {demo && !conn && <p className="rounded-xl border border-dashed p-3 text-sm text-muted-foreground">The demo brand runs on bundled demo data — real accounts can&apos;t be connected to it. Create a brand from the brief to connect real ones.</p>}
        {showEditor && (
          <Tabs value={route} onValueChange={(v) => setRoute(v as Route)}>
            {item.routes.length > 1 && (
              <TabsList>
                {item.routes.map((r, i) => (
                  <TabsTrigger key={r} value={r}>
                    <span className="grid size-4 place-items-center rounded-full bg-foreground/10 text-[10px] font-bold tabular">{i + 1}</span>
                    {ROUTE_NAME[r]}
                    {r === "windsor" && <Badge variant="brand" className="ml-0.5">Primary</Badge>}
                    {r === "oauth" && <span className="text-[11px] font-medium opacity-70">last resort</span>}
                  </TabsTrigger>
                ))}
              </TabsList>
            )}
            {item.routes.includes("windsor") && (
              <TabsContent value="windsor">
                {creds.windsor.configured ? picker("windsor") : (
                  <div className="rounded-xl border border-dashed p-4 text-sm">
                    <p className="font-semibold">Add the Windsor.ai key first</p>
                    <p className="mt-0.5 text-muted-foreground">Paste it in the Windsor.ai bar near the top of this page. Then this tab lists the {item.accountNoun}s to pick from.</p>
                  </div>
                )}
              </TabsContent>
            )}
            {item.routes.includes("direct") && (
              <TabsContent value="direct" className="flex flex-col gap-4">
                <GoogleKeyForm creds={creds} onChange={onChange} forWhat={item.key === "gsc" ? "gsc" : "ga4"} />
                {creds.direct.google.saved && picker("direct")}
              </TabsContent>
            )}
            {item.routes.includes("oauth") && (
              <TabsContent value="oauth" className="flex flex-col gap-4">
                <OAuthPanel creds={creds} redirect={overview.redirect.google} onChange={onChange} />
                {creds.oauth.google.connected && picker("oauth")}
              </TabsContent>
            )}
          </Tabs>
        )}
        {editing && conn && route === "windsor" && !creds.windsor.configured && <Button variant="ghost" size="sm" className="self-start" onClick={() => setEditing(false)}>Cancel</Button>}
      </>
    );
  }

  return (
    <Card className={cn("glow-card animate-fade-up", state === "ready" && "ring-1 ring-emerald-500/20", state === "limited" && "ring-1 ring-amber-500/25", state === "failed" && "ring-1 ring-destructive/25")} style={{ ["--glow" as string]: color }}>
      <div className={cn("flex flex-col gap-4", compact ? "p-4" : "p-5")}>
        {header}
        {(!compact || open) && bodyEl}
      </div>
    </Card>
  );
}

type IgListed = { id: string; username: string; name: string; followers: number | null; media_count: number | null; page: string };

/** When the saved token can read several Instagram accounts, choose the one this brand measures. Hidden when there is only one. */
function IgAccountPicker({ reloadKey, onChange }: { reloadKey: string; onChange: () => void }) {
  const state = useApi<{ accounts: IgListed[]; selected: string }>(`/api/connect/instagram/accounts?_=${encodeURIComponent(reloadKey)}`);
  const [busy, setBusy] = React.useState(false);
  const d = state.data;
  if (!d || d.accounts.length < 2) return null;
  const label = (a: IgListed) => `@${a.username || a.id}${a.followers != null ? ` · ${fmtInt(a.followers)} followers` : ""}${a.page ? ` · Page “${a.page}”` : ""}`;
  return (
    <div className="rounded-xl border p-3">
      <label htmlFor="ig-account" className="text-sm font-semibold">Instagram account to measure</label>
      <p className="mb-2 text-xs text-muted-foreground">This token can read {d.accounts.length} accounts. The one chosen here is read on every data pull; figures already stored for another account stay until the next pull replaces those days.</p>
      <div className="flex flex-wrap items-center gap-2">
        <Select id="ig-account" className="max-w-md" value={d.selected} disabled={busy}
          onChange={async (e) => {
            const id = e.target.value;
            setBusy(true);
            try {
              await api.put("/api/connect/instagram/accounts", { id });
              toast.success(`${label(d.accounts.find((a) => a.id === id)!).split(" · ")[0]} will be read from the next data pull`);
              state.reload();
              onChange();
            } catch (err) {
              const x = err as ApiClientError;
              toast.error(x.message, { description: x.hint });
            }
            setBusy(false);
          }}>
          {d.accounts.map((a) => <option key={a.id} value={a.id}>{label(a)}</option>)}
        </Select>
        {busy && <Loader2 className="size-4 animate-spin text-muted-foreground" />}
      </div>
    </div>
  );
}
