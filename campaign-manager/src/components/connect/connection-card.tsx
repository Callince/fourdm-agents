"use client";
import * as React from "react";
import { toast } from "sonner";
import { CalendarRange, ChevronDown, CircleAlert, CircleCheck, ExternalLink, Loader2, Pencil, RefreshCw, Rows3, Search, Sparkles, Star, Unplug } from "lucide-react";
import { api, useApi, ApiClientError } from "@/lib/api";
import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Checkbox, Input } from "@/components/ui/form";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { ErrorState, LoadingBlock } from "@/components/ui/states";
import { Sparkline } from "@/components/ui/charts";
import { ago, cn, fmtInt } from "@/lib/utils";
import { ROUTE_NAME, SourceChip, StatusBadge, Steps, fmtRange, lookOf, statusOf, type Account, type Connection, type Listing, type Overview, type OverviewItem, type Route } from "./bits";
import { GoogleKeyForm, MetaTokenForm, OAuthPanel } from "./credentials";

type Props = { item: OverviewItem; overview: Overview; brand: string; onChange: () => void; compact?: boolean };

const accKey = (a: Account) => `${a.connector ?? ""}|${a.id}`;
const hash = (s: string) => { let h = 0; for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) | 0; return (h >>> 0).toString(36); };
const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, "");

/** Does this account look like the brand? A hint for ordering only — it is never ticked for the user. */
function looksLike(a: Account, brand: string) {
  const b = norm(brand);
  const first = norm(brand.split(/\s+/)[0] ?? "");
  const hay = norm(`${a.name} ${a.id}`);
  return (b.length >= 3 && hay.includes(b)) || (first.length >= 4 && hay.includes(first));
}

// ───────────── the result of the access check ─────────────

type Sample = {
  totals?: Record<string, number>;
  campaigns?: { campaign: string; spend: number; impressions: number; clicks: number }[];
  daily?: Record<string, number | string>[];
  events?: { name: string; count: number; key_events: number }[];
  facebook?: Record<string, number | string>[];
  instagram?: Record<string, number | string>[];
};

function Metric({ icon: Icon, label, value }: { icon: React.ComponentType<{ className?: string }>; label: string; value: React.ReactNode }) {
  return (
    <div className="min-w-0 rounded-xl border bg-card px-3 py-2">
      <p className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wide text-muted-foreground"><Icon className="size-3.5" /> {label}</p>
      <p className="mt-0.5 truncate font-display text-sm font-semibold tabular">{value}</p>
    </div>
  );
}

function CheckPanel({ item, conn, onVerify, verifying }: { item: OverviewItem; conn: Connection; onVerify: () => void; verifying: boolean }) {
  const c = conn.check_result;
  const { color } = lookOf(item);
  if (conn.status === "checking" || verifying)
    return (
      <div className="flex items-center gap-3 rounded-xl border border-sky-500/30 bg-sky-500/5 p-4 text-sm">
        <Loader2 className="size-5 animate-spin text-sky-600" />
        <div>
          <p className="font-semibold">Checking access and pulling a small recent window…</p>
          <p className="text-muted-foreground">Only the selected {item.accountNoun}{conn.accounts.length > 1 ? "s are" : " is"} requested.</p>
        </div>
      </div>
    );
  if (!c)
    return (
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-amber-500/30 bg-amber-500/5 p-4 text-sm">
        <p><span className="font-semibold">Saved, but not checked yet.</span> <span className="text-muted-foreground">Run the check to prove access and data retrieval.</span></p>
        <Button size="sm" onClick={onVerify}><RefreshCw /> Check now</Button>
      </div>
    );
  if (!c.ok)
    return (
      <div role="alert" className="rounded-xl border border-destructive/30 bg-destructive/5 p-4">
        <div className="flex items-start gap-3">
          <CircleAlert className="mt-0.5 size-5 shrink-0 text-destructive" />
          <div className="min-w-0 flex-1">
            <p className="text-sm font-semibold">{c.message}</p>
            {c.next && <p className="mt-1 text-sm text-muted-foreground"><span className="font-semibold text-foreground">Next step:</span> {c.next}</p>}
            <p className="mt-1.5 text-xs text-muted-foreground">
              {c.access ? "The credentials reached the account — it just has nothing to analyse." : "Not added: nothing from this source will reach the builder until this is fixed."}
              {c.at ? ` Checked ${ago(c.at)}.` : ""}
            </p>
            <div className="mt-3 flex flex-wrap gap-2">
              {c.connectUrl && <Button asChild size="sm"><a href={c.connectUrl} target="_blank" rel="noreferrer">Attach it in Windsor.ai <ExternalLink /></a></Button>}
              <Button size="sm" variant="outline" onClick={onVerify}><RefreshCw /> Check again</Button>
            </div>
          </div>
        </div>
      </div>
    );
  const s = (c.sample ?? {}) as Sample;
  const series = s.daily?.map((d) => Number(d.sessions ?? d.clicks ?? 0)) ?? s.facebook?.map((d) => Number(d.page_impressions_unique ?? 0)) ?? s.instagram?.map((d) => Number(d.reach ?? 0)) ?? [];
  return (
    <div className="rounded-xl border border-emerald-500/30 bg-emerald-500/5 p-4">
      <div className="flex items-start gap-3">
        <CircleCheck className="mt-0.5 size-5 shrink-0 text-emerald-600" />
        <div className="min-w-0 flex-1">
          <p className="text-sm font-semibold">Added and ready for analysis</p>
          <p className="mt-0.5 text-sm text-muted-foreground">{c.message}</p>
        </div>
      </div>
      <div className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-3">
        <Metric icon={Rows3} label="Rows retrieved" value={fmtInt(c.rows)} />
        <Metric icon={CalendarRange} label="Window checked" value={fmtRange(c.from, c.to)} />
        <Metric icon={RefreshCw} label="Checked" value={ago(c.at)} />
      </div>
      {series.length > 1 && (
        <div className="mt-3 rounded-xl border bg-card px-3 pb-1 pt-2">
          <p className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">{item.feeds === "ga4" ? "Sessions per day" : item.feeds === "gsc" ? "Clicks per day" : "Reach per day"} in the checked window</p>
          <Sparkline data={series} color={color} height={40} />
        </div>
      )}
      {!!s.campaigns?.length && (
        <div className="mt-3 overflow-x-auto rounded-xl border bg-card">
          <table className="w-full text-sm">
            <thead><tr className="text-left text-[11px] uppercase tracking-wide text-muted-foreground"><th className="px-3 py-2 font-semibold">Top campaigns in the window</th><th className="px-3 py-2 text-right font-semibold">Spend</th><th className="px-3 py-2 text-right font-semibold">Clicks</th></tr></thead>
            <tbody>
              {s.campaigns.slice(0, 4).map((x) => (
                <tr key={x.campaign} className="border-t"><td className="max-w-[240px] truncate px-3 py-1.5" title={x.campaign}>{x.campaign || "(no name)"}</td><td className="px-3 py-1.5 text-right tabular">{fmtInt(x.spend)}</td><td className="px-3 py-1.5 text-right tabular">{fmtInt(x.clicks)}</td></tr>
              ))}
            </tbody>
          </table>
          <p className="border-t px-3 py-1.5 text-[11px] text-muted-foreground">Spend is in the ad account&apos;s own currency, summed from the retrieved rows.</p>
        </div>
      )}
    </div>
  );
}

/** GA4: which event names count as a lead. Applied from the next pull. */
function LeadEvents({ conn, onChange }: { conn: Connection; onChange: () => void }) {
  const events = ((conn.check_result?.sample ?? {}) as Sample).events ?? [];
  const saved = conn.config?.lead_events?.length ? conn.config.lead_events : ["generate_lead"];
  const [sel, setSel] = React.useState<string[]>(saved);
  const [busy, setBusy] = React.useState(false);
  if (!events.length) return null;
  const dirty = [...sel].sort().join("|") !== [...saved].sort().join("|");
  const shown = events.filter((e) => !["page_view", "session_start", "first_visit", "user_engagement", "scroll"].includes(e.name) || sel.includes(e.name)).slice(0, 18);
  return (
    <div className="rounded-xl border p-4">
      <p className="text-sm font-semibold">Which GA4 events are leads?</p>
      <p className="mt-0.5 text-sm text-muted-foreground">Only the events ticked here are counted as leads. Counts are from the checked window; a star marks events GA4 itself treats as key events.</p>
      <div className="mt-3 flex flex-wrap gap-1.5">
        {shown.map((e) => {
          const on = sel.includes(e.name);
          return (
            <button key={e.name} type="button" aria-pressed={on} onClick={() => setSel((s) => (on ? s.filter((x) => x !== e.name) : s.length >= 8 ? s : [...s, e.name]))}
              className={cn("inline-flex cursor-pointer items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs font-semibold transition-colors", on ? "border-transparent bg-primary text-primary-foreground" : "bg-card text-muted-foreground hover:text-foreground")}>
              {e.key_events > 0 && <Star className="size-3" />} {e.name} <span className={cn("tabular", on ? "opacity-80" : "opacity-60")}>{fmtInt(e.count)}</span>
            </button>
          );
        })}
      </div>
      {!events.some((e) => e.name === "generate_lead") && <p className="mt-2 text-xs text-muted-foreground">This property sent no <code className="font-mono">generate_lead</code> event in the window, so with the default setting GA4 leads would be empty. Tick the event that marks an enquiry on this site.</p>}
      {dirty && (
        <div className="mt-3 flex items-center justify-end gap-2">
          <Button size="sm" variant="ghost" onClick={() => setSel(saved)}>Reset</Button>
          <Button size="sm" loading={busy} disabled={!sel.length} onClick={async () => {
            setBusy(true);
            try {
              await api.patch(`/api/connect/ga4`, { lead_events: sel });
              toast.success("Lead events saved — they apply from the next pull.");
              onChange();
            } catch (e) {
              toast.error((e as ApiClientError).message);
            }
            setBusy(false);
          }}>Save lead events</Button>
        </div>
      )}
    </div>
  );
}

// ───────────── the account picker for one route ─────────────

function Picker({ item, route, brand, initial, onSaved, onCancel, creds, reloadKey }: { item: OverviewItem; route: Route; brand: string; initial: Account[]; onSaved: () => void; onCancel?: () => void; creds: Overview["credentials"]; reloadKey: string }) {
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
      if (c.status === "ready") toast.success(`${item.label} added and ready for analysis`, { description: c.check_result?.message });
      else toast.error(`${item.label} is not ready`, { description: c.check_result?.message });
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
        const sorted = [...filtered].sort((a, b) => Number(sel.has(accKey(b))) - Number(sel.has(accKey(a))) || Number(looksLike(b, brand)) - Number(looksLike(a, brand)) || a.name.localeCompare(b.name));
        return (
          <div key={l.connector}>
            {listings.length > 1 && <p className="mb-2 text-xs font-bold uppercase tracking-wider text-muted-foreground">{l.label}</p>}
            {l.warnings?.map((w) => <p key={w} className="mb-2 flex items-start gap-1.5 text-xs text-amber-700 dark:text-amber-400"><CircleAlert className="mt-px size-3.5 shrink-0" /> {w}</p>)}
            {!l.connected ? (
              <div className="rounded-xl border border-dashed p-4">
                <p className="text-sm font-semibold">{route === "windsor" ? `${l.label} isn't attached to Windsor.ai yet` : `Nothing visible for ${l.label}`}</p>
                {l.error && <p className="mt-0.5 text-sm text-muted-foreground">{l.error}</p>}
                {route === "windsor" && (
                  <>
                    <Steps className="mt-3" items={[<>Open Windsor.ai with the button below and sign in to {l.label} there.</>, <>Tick this brand&apos;s {item.accountNoun} in Windsor&apos;s list and save.</>, <>Come back and press <span className="font-semibold text-foreground">Reload list</span>.</>]} />
                    <div className="mt-3 flex flex-wrap gap-2">
                      {l.connectUrl && <Button asChild size="sm"><a href={l.connectUrl} target="_blank" rel="noreferrer">Attach in Windsor.ai <ExternalLink /></a></Button>}
                      <Button size="sm" variant="outline" onClick={state.reload}><RefreshCw /> Reload list</Button>
                    </div>
                  </>
                )}
              </div>
            ) : !l.accounts.length ? (
              <div className="rounded-xl border border-dashed p-4 text-sm text-muted-foreground">
                {route === "windsor" ? "Windsor.ai has this source attached but lists no account." : `These credentials can't see any ${item.accountNoun} yet${creds.direct.google.email && item.provider === "google" && route === "direct" ? ` — add ${creds.direct.google.email} to the ${item.key === "ga4" ? "GA4 property" : "Search Console site"} first` : ""}.`}
                <Button size="sm" variant="outline" className="ml-2" onClick={state.reload}><RefreshCw /> Reload</Button>
              </div>
            ) : (
              <div className="overflow-hidden rounded-xl border">
                <ul className="max-h-64 divide-y overflow-y-auto scrollbar-thin">
                  {sorted.map((a) => {
                    const k = accKey(a);
                    const on = sel.has(k);
                    return (
                      <li key={k}>
                        <label className={cn("flex cursor-pointer items-center gap-3 px-3 py-2.5 text-sm transition-colors hover:bg-muted/60", on && "bg-secondary/60")}>
                          <Checkbox checked={on} onCheckedChange={(v) => setSel((m) => { const n = new Map(m); if (v) n.set(k, a); else n.delete(k); return n; })} aria-label={`Select ${a.name}`} />
                          <span className="min-w-0 flex-1">
                            <span className="block truncate font-semibold">{a.name && a.name !== a.id ? a.name : `Unnamed ${item.accountNoun} ${a.id}`}</span>
                            <span className="block truncate font-mono text-[11px] text-muted-foreground">{a.name && a.name !== a.id ? a.id : "Name not available — the login behind this route has no access to read it, so its data can't be pulled either"}{a.via && <span className="font-sans sm:hidden"> · {a.via}</span>}</span>
                          </span>
                          {looksLike(a, brand) && <Badge variant="info"><Sparkles /> Looks like {brand}</Badge>}
                          {a.via && <Badge variant="muted" className="hidden max-w-[40%] truncate sm:inline-flex" title={`Attached in Windsor.ai account “${a.via}”`}>{a.via}</Badge>}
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
              <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder={`Search ${fmtInt(total)} ${item.accountNoun}s by name or id`} className="pl-9" aria-label="Search accounts" />
            </div>
          )}
          {route === "windsor" && total > 1 && <p className="text-xs text-muted-foreground">A Windsor.ai workspace holds every client&apos;s accounts. Tick only {brand}&apos;s — only what you tick is ever requested, and anything else is discarded before storage.</p>}
          <div className="flex flex-wrap items-center justify-between gap-3">
            <p className="text-sm text-muted-foreground">{sel.size ? <><span className="font-semibold text-foreground tabular">{sel.size}</span> selected</> : `Pick the brand's ${item.accountNoun}`}</p>
            <div className="flex gap-2">
              {onCancel && <Button variant="ghost" onClick={onCancel}>Cancel</Button>}
              <Button loading={busy} disabled={!sel.size} onClick={save}>{busy ? "Checking access…" : "Save & check access"}</Button>
            </div>
          </div>
        </>
      )}
    </div>
  );
}

// ───────────── the card ─────────────

export function ConnectionCard({ item, overview, brand, onChange, compact }: Props) {
  const conn = item.connection;
  const status = statusOf(conn);
  const { color } = lookOf(item);
  const demo = overview.demo;
  const [open, setOpen] = React.useState(!compact && !conn);
  const [editing, setEditing] = React.useState(false);
  const [route, setRoute] = React.useState<Route>(conn?.route ?? item.routes[0] ?? "windsor");
  const [verifying, setVerifying] = React.useState(false);
  const creds = overview.credentials;
  const showEditor = !demo && item.routes.length > 0 && (!conn || editing);

  const verify = async () => {
    setVerifying(true);
    try {
      const c = await api.post<Connection>(`/api/connect/${item.key}`);
      if (c.status === "ready") toast.success(`${item.label} added and ready for analysis`, { description: c.check_result?.message });
      else toast.error(`${item.label} is not ready`, { description: c.check_result?.message });
    } catch (e) {
      const err = e as ApiClientError;
      toast.error(err.message, { description: err.hint });
    }
    setVerifying(false);
    onChange();
  };
  const disconnect = async () => {
    if (!window.confirm(`Disconnect ${item.label}? Rows already pulled stay in this brand's data; no new ones will be pulled.`)) return;
    try {
      await api.del(`/api/connect/${item.key}`);
      toast.success(`${item.label} disconnected`);
      setEditing(false);
      onChange();
    } catch (e) {
      toast.error((e as ApiClientError).message);
    }
  };

  // What the route needs before it can list accounts.
  const provider = item.provider;
  const directReady = provider === "meta" ? creds.direct.meta.saved : creds.direct.google.saved;
  const oauthReady = provider ? creds.oauth[provider].connected : false;
  // Changes whenever a credential changes, so the picker re-lists. Hashed: no address ends up in a URL.
  const reloadKey = hash(`${creds.windsor.configured}|${creds.direct.meta.saved}|${creds.direct.google.saved}|${creds.direct.google.email}|${creds.oauth.google.account}|${creds.oauth.meta.account}`);

  const header = (
    <div className="flex items-start gap-3">
      <SourceChip item={item} size={compact ? "sm" : "md"} />
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
          <h3 className={cn("font-display font-semibold leading-tight", compact ? "text-[15px]" : "text-base")}>{item.label}</h3>
          {item.group === "required" && <Badge variant="outline">Required</Badge>}
          <StatusBadge status={status} />
        </div>
        <p className={cn("mt-1 text-sm text-muted-foreground", compact && !open && "line-clamp-2")}>{item.use}</p>
      </div>
      {compact && (item.routes.length > 0 || conn) && (
        <Button size="sm" variant={open ? "ghost" : conn ? "outline" : "secondary"} onClick={() => setOpen((o) => !o)} aria-expanded={open} className="shrink-0">
          {open ? "Close" : conn ? "View" : "Connect"} <ChevronDown className={cn("transition-transform", open && "rotate-180")} />
        </Button>
      )}
    </div>
  );

  return (
    <Card className={cn("glow-card animate-fade-up", status === "ready" && "ring-1 ring-emerald-500/20")} style={{ ["--glow" as string]: color }}>
      <div className={cn("flex flex-col gap-4", compact ? "p-4" : "p-5")}>
        {header}
        {compact && !open ? (
          item.note && item.routes.length === 0 ? <p className="rounded-xl bg-muted/60 p-3 text-xs text-muted-foreground">{item.note}</p> : null
        ) : (
          <>
            {item.note && <p className="rounded-xl bg-muted/60 p-3 text-xs text-muted-foreground">{item.note}</p>}

            {conn && !editing && (
              <>
                <div className="flex flex-wrap items-center gap-2 text-sm">
                  <Badge variant={conn.route === "windsor" ? "brand" : "default"}>via {ROUTE_NAME[conn.route]}</Badge>
                  {conn.accounts.map((a) => (
                    <span key={accKey(a)} className="inline-flex max-w-full items-center gap-1.5 rounded-full border bg-card px-2.5 py-1 text-xs font-semibold" title={a.id}>
                      <span className="size-1.5 shrink-0 rounded-full" style={{ background: color }} /> <span className="truncate">{a.name || a.id}</span>
                    </span>
                  ))}
                </div>
                <CheckPanel item={item} conn={conn} onVerify={verify} verifying={verifying} />
                {item.key === "ga4" && conn.status === "ready" && !demo && <LeadEvents key={(conn.config?.lead_events ?? []).join("|")} conn={conn} onChange={onChange} />}
                {conn.config?.last_pull && (
                  <p className="text-xs text-muted-foreground">
                    <span className="font-semibold text-foreground">Last pull {ago(conn.config.last_pull.at)}:</span> {fmtInt(conn.config.last_pull.rows)} rows for {fmtRange(conn.config.last_pull.from, conn.config.last_pull.to)}{conn.config.last_pull.ok ? "" : " — with failures, see the pull panel"}.
                  </p>
                )}
                {!demo && (
                  <div className="flex flex-wrap gap-2">
                    {conn.check_result?.ok && <Button size="sm" variant="outline" onClick={verify} loading={verifying}><RefreshCw /> Check again</Button>}
                    <Button size="sm" variant="ghost" onClick={() => { setRoute(conn.route); setEditing(true); }}><Pencil /> Change accounts or route</Button>
                    <Button size="sm" variant="ghost" onClick={disconnect}><Unplug /> Disconnect</Button>
                  </div>
                )}
              </>
            )}

            {demo && !conn && <p className="rounded-xl border border-dashed p-3 text-sm text-muted-foreground">The demo brand runs on bundled demo data — real accounts can&apos;t be connected to it. Create a brand from the brief to connect real ones.</p>}

            {showEditor && (
              <Tabs value={route} onValueChange={(v) => setRoute(v as Route)}>
                <TabsList>
                  {item.routes.map((r, i) => (
                    <TabsTrigger key={r} value={r}>
                      <span className="grid size-4 place-items-center rounded-full bg-foreground/10 text-[10px] font-bold tabular">{i + 1}</span>
                      {ROUTE_NAME[r]}
                      {r === "windsor" && <Badge variant="brand" className="ml-0.5">Recommended</Badge>}
                      {r === "oauth" && <span className="text-[11px] font-medium opacity-70">last resort</span>}
                    </TabsTrigger>
                  ))}
                </TabsList>

                {item.routes.includes("windsor") && (
                  <TabsContent value="windsor">
                    {creds.windsor.configured ? (
                      <Picker item={item} route="windsor" brand={brand} initial={conn?.route === "windsor" ? conn.accounts : []} creds={creds} reloadKey={reloadKey} onSaved={() => { setEditing(false); onChange(); }} onCancel={conn ? () => setEditing(false) : undefined} />
                    ) : (
                      <div className="rounded-xl border border-dashed p-4 text-sm">
                        <p className="font-semibold">Add the Windsor.ai key first</p>
                        <p className="mt-0.5 text-muted-foreground">Paste it in the Windsor.ai workspace bar at the top of this page. Then this tab lists the accounts to pick from.</p>
                      </div>
                    )}
                  </TabsContent>
                )}

                {item.routes.includes("direct") && provider && (
                  <TabsContent value="direct" className="flex flex-col gap-4">
                    {provider === "meta" ? <MetaTokenForm creds={creds} onChange={onChange} /> : <GoogleKeyForm creds={creds} onChange={onChange} forWhat={item.key === "gsc" ? "gsc" : "ga4"} />}
                    {directReady && <Picker item={item} route="direct" brand={brand} initial={conn?.route === "direct" ? conn.accounts : []} creds={creds} reloadKey={reloadKey} onSaved={() => { setEditing(false); onChange(); }} onCancel={conn ? () => setEditing(false) : undefined} />}
                  </TabsContent>
                )}

                {item.routes.includes("oauth") && provider && (
                  <TabsContent value="oauth" className="flex flex-col gap-4">
                    <OAuthPanel provider={provider} creds={creds} redirect={overview.redirect[provider]} onChange={onChange} />
                    {oauthReady && <Picker item={item} route="oauth" brand={brand} initial={conn?.route === "oauth" ? conn.accounts : []} creds={creds} reloadKey={reloadKey} onSaved={() => { setEditing(false); onChange(); }} onCancel={conn ? () => setEditing(false) : undefined} />}
                  </TabsContent>
                )}
              </Tabs>
            )}
            {editing && conn && route === "windsor" && !creds.windsor.configured && <Button variant="ghost" size="sm" className="self-start" onClick={() => setEditing(false)}>Cancel</Button>}
          </>
        )}
      </div>
    </Card>
  );
}
