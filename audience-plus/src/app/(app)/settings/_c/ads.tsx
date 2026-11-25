"use client";
import * as React from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { toast } from "sonner";
import { AlertTriangle, CheckCircle2, ChevronDown, Copy, Download, ExternalLink, KeyRound, Link2, LogIn, RefreshCw, ShieldCheck, Trash2, XCircle } from "lucide-react";
import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox, Field, Input, Select } from "@/components/ui/form";
import { Async, EmptyState } from "@/components/ui/states";
import { api, useApi, type ApiClientError } from "@/lib/api";
import { ago, cn, compact } from "@/lib/utils";
import { copy } from "./domain";

type Conn = { id: string; provider: "google" | "meta"; label: string; scopes: string | null; expires_at: string | null; status: string; last_error: string | null; updated_at: string };
type Sel = {
  google?: { source?: "oauth" | "manual" | "windsor"; connectionId?: string; customerId?: string; loginCustomerId?: string; accountName?: string; windsorAccount?: string; windsorAck?: { by: string; at: string } };
  meta?: { source?: "oauth" | "manual"; connectionId?: string; adAccountId?: string; accountName?: string };
  windsor?: { google_ads?: string[]; facebook?: string[]; lastPull?: { at: string; rows: number; ok: boolean; message: string } };
};
type Resp = {
  apps: { google: { configured: boolean; clientId?: string | null; developerToken?: boolean; apiVersion?: string | null }; meta: { configured: boolean; appId?: string; graphVersion?: string | null } };
  redirectUris: { google: string; meta: string };
  connections: Conn[];
  selection: Sel;
  manual: Record<string, string>;
  windsor: { keySaved: boolean };
  canManageAgency: boolean;
};
type Account = { id: string; name: string; loginCustomerId?: string; currency?: string; status?: string };
type WAcc = { connected: boolean; error?: string; connectUrl?: string | null; accounts: { id: string; name: string; spend90d: number }[] };
type WResp = { configured: false } | { configured: true; google_ads: WAcc; facebook: WAcc };

function Segmented<T extends string>({ value, onChange, options }: { value: T; onChange: (v: T) => void; options: { value: T; label: string; hint?: string }[] }) {
  return (
    <div className="grid gap-1 rounded-xl bg-muted p-1 sm:grid-flow-col sm:auto-cols-fr" role="radiogroup">
      {options.map((o) => (
        <button key={o.value} role="radio" aria-checked={value === o.value} onClick={() => onChange(o.value)}
          className={cn("rounded-lg px-3 py-2 text-left text-sm font-semibold transition", value === o.value ? "bg-card shadow-sm" : "text-muted-foreground hover:text-foreground")}>
          {o.label}
          {o.hint && <span className="block text-[11px] font-normal text-muted-foreground">{o.hint}</span>}
        </button>
      ))}
    </div>
  );
}

function AppsCard({ d, reload }: { d: Resp; reload: () => void }) {
  const [open, setOpen] = React.useState(!d.apps.google.configured || !d.apps.meta.configured);
  const [g, setG] = React.useState({ client_id: "", client_secret: "", developer_token: "" });
  const [m, setM] = React.useState({ app_id: d.apps.meta.appId ?? "", app_secret: "" });
  const [err, setErr] = React.useState<Record<string, string>>({});
  const [busy, setBusy] = React.useState<string | null>(null);
  async function save(p: "google" | "meta") {
    setBusy(p);
    setErr({});
    try {
      await api.put(`/api/ads/apps/${p}`, p === "google" ? g : m);
      toast.success(p === "google" ? "Google OAuth client saved" : "Meta app saved");
      reload();
    } catch (e) {
      const x = e as ApiClientError;
      setErr(Object.fromEntries(Object.entries(x.fields ?? {}).map(([k, v]) => [`${p}.${k}`, v])));
      toast.error(x.message);
    } finally {
      setBusy(null);
    }
  }
  const ro = !d.canManageAgency;
  return (
    <Card>
      <button className="flex w-full items-start justify-between gap-3 p-5 text-left" onClick={() => setOpen(!open)} aria-expanded={open}>
        <div>
          <CardTitle className="flex flex-wrap items-center gap-2">
            Agency sign-in apps
            <Badge variant={d.apps.google.configured ? "success" : "muted"}>Google {d.apps.google.configured ? "ready" : "not set"}</Badge>
            <Badge variant={d.apps.meta.configured ? "success" : "muted"}>Meta {d.apps.meta.configured ? "ready" : "not set"}</Badge>
          </CardTitle>
          <CardDescription className="mt-1">One Google Cloud OAuth client and one Meta app, owned by the agency and shared by every brand. Set once; clients then just sign in.</CardDescription>
        </div>
        <ChevronDown className={cn("mt-1 size-4 shrink-0 text-muted-foreground transition", open && "rotate-180")} />
      </button>
      {open && (
        <CardContent className="grid gap-4 lg:grid-cols-2">
          <div className="flex flex-col gap-3 rounded-xl border p-4">
            <p className="font-semibold">Google (Google Ads API)</p>
            <Field label="OAuth client ID" error={err["google.client_id"]} hint={d.apps.google.clientId ? `Saved: ${d.apps.google.clientId}` : undefined}>
              <Input value={g.client_id} onChange={(e) => setG({ ...g, client_id: e.target.value })} placeholder="…apps.googleusercontent.com" disabled={ro} />
            </Field>
            <Field label="OAuth client secret" error={err["google.client_secret"]} hint={d.apps.google.configured ? "Leave blank to keep the saved secret" : undefined}>
              <Input type="password" value={g.client_secret} onChange={(e) => setG({ ...g, client_secret: e.target.value })} disabled={ro} />
            </Field>
            <Field label="Google Ads developer token (legacy · optional)" error={err["google.developer_token"]} hint={d.apps.google.developerToken ? "Saved · leave blank to keep" : "Leave blank unless you already have one — Google retired developer tokens on 9 September 2026, so there is nothing to apply for"}>
              <Input type="password" value={g.developer_token} onChange={(e) => setG({ ...g, developer_token: e.target.value })} disabled={ro} />
            </Field>
            <p className="rounded-lg bg-muted p-3 text-xs text-muted-foreground">
              Customer Match upload through the Google Ads API has been closed to new integrations since <b>1 April 2026</b>, so signing in here reads account names and structure but will not sync audiences for a brand set up after that.
              The routes that do work: <Link href="/connections" className="underline">Connections</Link> → file export, Google Data Manager, or Windsor.ai.
            </p>
            <div className="rounded-lg bg-muted p-3 text-xs text-muted-foreground">
              <p>Authorised redirect URI to add to the OAuth client:</p>
              <button className="mt-1 flex items-center gap-1.5 break-all text-left font-mono text-foreground hover:text-primary" onClick={() => copy(d.redirectUris.google, "Redirect URI copied")}>{d.redirectUris.google}<Copy className="size-3 shrink-0" /></button>
              <p className="mt-2">Consent screen: <b>External</b> and <b>In production</b> (Internal refuses client accounts; Testing expires sign-ins in 7 days). Scope used: Google Ads only.</p>
              {d.apps.google.apiVersion && <p className="mt-1">Google Ads API version in use: {d.apps.google.apiVersion} (auto-detected)</p>}
            </div>
            <Button onClick={() => save("google")} loading={busy === "google"} disabled={ro || !g.client_id}>Save Google client</Button>
          </div>
          <div className="flex flex-col gap-3 rounded-xl border p-4">
            <p className="font-semibold">Meta (Marketing API)</p>
            <Field label="App ID" error={err["meta.app_id"]}><Input value={m.app_id} onChange={(e) => setM({ ...m, app_id: e.target.value })} inputMode="numeric" disabled={ro} /></Field>
            <Field label="App secret" error={err["meta.app_secret"]} hint={d.apps.meta.configured ? "Leave blank to keep the saved secret" : undefined}>
              <Input type="password" value={m.app_secret} onChange={(e) => setM({ ...m, app_secret: e.target.value })} disabled={ro} />
            </Field>
            <div className="rounded-lg bg-muted p-3 text-xs text-muted-foreground">
              <p>Valid OAuth redirect URI (Facebook Login → Settings):</p>
              <button className="mt-1 flex items-center gap-1.5 break-all text-left font-mono text-foreground hover:text-primary" onClick={() => copy(d.redirectUris.meta, "Redirect URI copied")}>{d.redirectUris.meta}<Copy className="size-3 shrink-0" /></button>
              <p className="mt-2">Permissions requested: <b>ads_management</b>, ads_read, business_management. Until the app has Advanced Access, only people with a role on the app can sign in.</p>
              {d.apps.meta.graphVersion && <p className="mt-1">Graph API version in use: {d.apps.meta.graphVersion} (auto-detected)</p>}
            </div>
            <Button onClick={() => save("meta")} loading={busy === "meta"} disabled={ro || !m.app_id}>Save Meta app</Button>
          </div>
          {ro && <p className="text-xs text-muted-foreground lg:col-span-2">Only an agency admin can change these.</p>}
        </CardContent>
      )}
    </Card>
  );
}

function SignInButtons({ provider, disabled }: { provider: "google" | "meta"; disabled?: boolean }) {
  const [busy, setBusy] = React.useState(false);
  async function go(mode: "open" | "copy") {
    setBusy(true);
    try {
      const r = await api.post<{ url: string }>(`/api/oauth/${provider}/start`);
      if (mode === "open") window.location.assign(r.url);
      else {
        copy(r.url, "Sign-in link copied — open it in a private window (valid 15 min)");
        setBusy(false);
      }
    } catch (e) {
      toast.error((e as Error).message);
      setBusy(false);
    }
  }
  return (
    <div className="flex flex-wrap gap-2">
      <Button onClick={() => go("open")} loading={busy} disabled={disabled} className={provider === "meta" ? "bg-[#1877F2] text-white hover:brightness-110" : ""} variant={provider === "google" ? "outline" : "default"}>
        {provider === "google" ? (
          <svg viewBox="0 0 24 24" className="size-4" aria-hidden><path fill="#4285F4" d="M23.5 12.3c0-.8-.1-1.6-.2-2.3H12v4.4h6.5a5.6 5.6 0 0 1-2.4 3.7v3h3.9c2.3-2.1 3.5-5.2 3.5-8.8z" /><path fill="#34A853" d="M12 24c3.2 0 6-1.1 7.9-2.9l-3.9-3c-1.1.7-2.4 1.2-4 1.2-3.1 0-5.7-2.1-6.6-4.9h-4v3.1A12 12 0 0 0 12 24z" /><path fill="#FBBC05" d="M5.4 14.4a7.2 7.2 0 0 1 0-4.6V6.7h-4a12 12 0 0 0 0 10.8z" /><path fill="#EA4335" d="M12 4.8c1.7 0 3.3.6 4.5 1.8l3.4-3.4A12 12 0 0 0 1.4 6.7l4 3.1C6.3 6.9 8.9 4.8 12 4.8z" /></svg>
        ) : (
          <LogIn />
        )}
        {provider === "google" ? "Sign in with Google" : "Continue with Facebook"}
      </Button>
      <Button variant="ghost" onClick={() => go("copy")} disabled={busy || disabled}><Link2 /> Copy sign-in link</Button>
    </div>
  );
}

function AccountPicker({ platform, conn, sel, onSaved }: { platform: "google" | "meta"; conn: Conn; sel: Sel; onSaved: () => void }) {
  const [accts, setAccts] = React.useState<Account[] | null>(null);
  const [err, setErr] = React.useState<string | null>(null);
  const [loading, setLoading] = React.useState(false);
  const [pick, setPick] = React.useState("");
  const current = platform === "google" ? (sel.google?.connectionId === conn.id ? sel.google?.customerId : undefined) : sel.meta?.connectionId === conn.id ? sel.meta?.adAccountId : undefined;
  async function load() {
    setLoading(true);
    setErr(null);
    try {
      const r = await api.get<{ accounts: Account[] }>(`/api/ads/connections/${conn.id}/accounts`);
      setAccts(r.accounts);
      setPick(current ?? r.accounts[0]?.id ?? "");
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setLoading(false);
    }
  }
  async function save() {
    const a = accts?.find((x) => x.id === pick);
    if (!a) return;
    try {
      await api.put("/api/ads/selection", platform === "google"
        ? { platform, source: "oauth", connectionId: conn.id, customerId: a.id, loginCustomerId: a.loginCustomerId ?? "", accountName: a.name }
        : { platform, source: "oauth", connectionId: conn.id, adAccountId: a.id, accountName: a.name });
      toast.success(`${a.name} is now this brand's ${platform === "google" ? "Google Ads" : "Meta"} account`);
      onSaved();
    } catch (e) {
      toast.error((e as Error).message);
    }
  }
  return (
    <div className="mt-2 flex flex-col gap-2">
      {!accts ? (
        <Button size="sm" variant="outline" onClick={load} loading={loading} className="w-fit"><Download /> {current ? "Change ad account" : "Choose ad account"}</Button>
      ) : accts.length ? (
        <div className="flex flex-wrap items-center gap-2">
          <Select value={pick} onChange={(e) => setPick(e.target.value)} className="h-9 min-w-64 text-sm" aria-label="Ad account">
            {accts.map((a) => <option key={a.id} value={a.id}>{a.name} · {a.id}{a.loginCustomerId ? ` (via MCC ${a.loginCustomerId})` : ""}{a.status === "inactive" ? " · inactive" : ""}</option>)}
          </Select>
          <Button size="sm" onClick={save}>Use this account</Button>
        </div>
      ) : (
        <p className="text-sm text-muted-foreground">This login can&apos;t see any ad accounts.</p>
      )}
      {err && <p className="text-sm text-destructive">{err}</p>}
    </div>
  );
}

function PlatformCard({ platform, d, reload, w }: { platform: "google" | "meta"; d: Resp; reload: () => void; w: WResp | null }) {
  const sel = d.selection;
  const cur = platform === "google" ? sel.google : sel.meta;
  const [source, setSource] = React.useState<"oauth" | "manual" | "windsor">(cur?.source ?? (d.connections.some((c) => c.provider === platform) ? "oauth" : "manual"));
  const [ack, setAck] = React.useState(!!sel.google?.windsorAck);
  const [wAcct, setWAcct] = React.useState(sel.google?.windsorAccount ?? "");
  const [busy, setBusy] = React.useState<string | null>(null);
  const [test, setTest] = React.useState<{ ok: boolean; message: string } | null>(null);
  const conns = d.connections.filter((c) => c.provider === platform);
  const appReady = platform === "google" ? d.apps.google.configured : d.apps.meta.configured;
  const name = platform === "google" ? "Google Ads — Customer Match" : "Meta — Custom Audiences";
  const selectedLabel = platform === "google"
    ? sel.google?.source === "windsor" ? `Windsor.ai fallback · account ${sel.google.windsorAccount ?? "—"}` : sel.google?.source === "oauth" && sel.google.customerId ? `${sel.google.accountName ?? ""} · ${sel.google.customerId}` : sel.google?.source === "manual" || !sel.google?.source ? "Manual token (Credentials tab)" : "Not chosen yet"
    : sel.meta?.source === "oauth" && sel.meta.adAccountId ? `${sel.meta.accountName ?? ""} · ${sel.meta.adAccountId}` : sel.meta?.source === "manual" || !sel.meta?.source ? "Manual token (Credentials tab)" : "Not chosen yet";

  async function applySource(s: "manual" | "windsor") {
    setBusy("source");
    try {
      await api.put("/api/ads/selection", platform === "google" ? { platform, source: s, ...(s === "windsor" ? { windsorAccount: wAcct, windsorAck: ack } : {}) } : { platform, source: s });
      toast.success(s === "windsor" ? "Google Customer Match will go through Windsor.ai" : "Using the manual token credential");
      reload();
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy(null);
    }
  }
  async function runTest() {
    setBusy("test");
    try {
      const r = await api.post<{ ok: boolean; message: string }>(`/api/ads/test/${platform}`);
      setTest(r);
    } catch (e) {
      setTest({ ok: false, message: (e as Error).message });
    } finally {
      setBusy(null);
    }
  }
  async function disconnect(c: Conn) {
    if (!confirm(`Disconnect ${c.label}? Syncs using it will stop until another account is chosen.`)) return;
    try {
      await api.del(`/api/ads/connections/${c.id}`);
      toast.success("Disconnected");
      reload();
    } catch (e) {
      toast.error((e as Error).message);
    }
  }
  const wGoogle = w && w.configured ? w.google_ads : null;
  return (
    <Card>
      <CardHeader>
        <CardTitle>{name}</CardTitle>
        <CardDescription>In use for this brand: <b className="text-foreground">{selectedLabel}</b></CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        <Segmented
          value={source}
          onChange={setSource}
          options={[
            { value: "oauth", label: platform === "google" ? "Sign in with Google" : "Continue with Facebook", hint: "Recommended · hashed-only uploads" },
            { value: "manual", label: "Manual token", hint: "Paste a token in Credentials" },
            ...(platform === "google" ? [{ value: "windsor" as const, label: "Windsor.ai fallback", hint: "Opt-in · Windsor hashes" }] : []),
          ]}
        />
        {source === "oauth" && (
          <div className="flex flex-col gap-3">
            {!appReady && <p className="rounded-xl bg-amber-500/10 p-3 text-sm">Set up the agency&apos;s {platform === "google" ? "Google OAuth client" : "Meta app"} above first.</p>}
            {conns.map((c) => {
              const active = (platform === "google" ? sel.google?.connectionId : sel.meta?.connectionId) === c.id && cur?.source === "oauth";
              return (
                <div key={c.id} className={cn("rounded-xl border p-3", active && "border-primary/40 bg-secondary/30")}>
                  <div className="flex flex-wrap items-center gap-2">
                    {c.status === "ok" ? <CheckCircle2 className="size-4 text-emerald-500" /> : <XCircle className="size-4 text-destructive" />}
                    <span className="font-semibold">{c.label}</span>
                    {active && <Badge variant="success">in use</Badge>}
                    {c.expires_at && <span className="text-xs text-muted-foreground">expires {ago(c.expires_at)}</span>}
                    <button onClick={() => disconnect(c)} className="ml-auto rounded-lg p-1.5 text-muted-foreground hover:bg-muted" aria-label="Disconnect"><Trash2 className="size-4" /></button>
                  </div>
                  {c.last_error && <p className="mt-1 text-sm text-destructive">{c.last_error}</p>}
                  <AccountPicker platform={platform} conn={c} sel={sel} onSaved={reload} />
                </div>
              );
            })}
            <SignInButtons provider={platform} disabled={!appReady} />
            <p className="text-xs text-muted-foreground">The client types their password on {platform === "google" ? "Google" : "Facebook"}&apos;s own page — Audience+ never sees it. For a client&apos;s account, copy the link into a private window so their login doesn&apos;t stay in your browser.</p>
          </div>
        )}
        {source === "manual" && (
          <div className="flex flex-col gap-2 text-sm">
            <p>Uses the {platform === "google" ? "Google Ads" : "Meta Marketing API"} token saved under Credentials ({d.manual[platform === "google" ? "google_ads" : "meta_ads"] ?? "not saved"}).</p>
            <div className="flex flex-wrap gap-2">
              <Button asChild size="sm" variant="outline"><Link href="/settings?tab=credentials"><KeyRound /> Open Credentials</Link></Button>
              {cur?.source !== "manual" && <Button size="sm" onClick={() => applySource("manual")} loading={busy === "source"}>Use manual token for this brand</Button>}
            </div>
          </div>
        )}
        {source === "windsor" && platform === "google" && (
          <div className="flex flex-col gap-3">
            <div className="flex gap-3 rounded-xl border border-amber-500/30 bg-amber-500/5 p-3 text-sm">
              <AlertTriangle className="mt-0.5 size-4 shrink-0 text-amber-500" />
              <div>
                <p className="font-semibold">What changes with this fallback</p>
                <p className="mt-1 text-muted-foreground">Windsor.ai&apos;s Customer Match upload hashes contact data itself, so <b>normalised emails and phone numbers of consented members are sent to Windsor.ai</b> (over TLS) instead of only SHA-256 hashes. The same segment, the same marketing-consent filter, counts, alerts and run history apply. Match rate arrives as Google&apos;s range. Meta is not available through Windsor.</p>
              </div>
            </div>
            {!d.windsor.keySaved ? (
              <p className="text-sm">Save a Windsor.ai API key in the <b>Windsor.ai ad data</b> card below first.</p>
            ) : !wGoogle ? (
              <p className="text-sm text-muted-foreground">Loading Windsor accounts…</p>
            ) : !wGoogle.connected ? (
              <p className="text-sm text-destructive">{wGoogle.error}{wGoogle.connectUrl && <> · <a className="underline" href={wGoogle.connectUrl} target="_blank" rel="noreferrer">connect in Windsor</a></>}</p>
            ) : (
              <Field label="Google Ads account in Windsor.ai">
                <Select value={wAcct} onChange={(e) => setWAcct(e.target.value)}>
                  <option value="">Choose…</option>
                  {wGoogle.accounts.map((a) => <option key={a.id} value={a.id}>{a.name} · {a.id}</option>)}
                </Select>
              </Field>
            )}
            <label className="flex items-start gap-2 text-sm">
              <Checkbox checked={ack} onCheckedChange={(v) => setAck(v === true)} className="mt-0.5" />
              <span>I confirm this brand&apos;s marketing consent covers sharing consented contact data with Windsor.ai as a processor for this upload.</span>
            </label>
            <Button className="w-fit" onClick={() => applySource("windsor")} disabled={!ack || !wAcct} loading={busy === "source"}>Use Windsor.ai for Customer Match</Button>
            {sel.google?.windsorAck && <p className="text-xs text-muted-foreground">Acknowledged by {sel.google.windsorAck.by} {ago(sel.google.windsorAck.at)}.</p>}
          </div>
        )}
      </CardContent>
      <CardFooter className="flex-wrap justify-between gap-2">
        {test ? <span className={cn("text-sm", test.ok ? "text-emerald-600 dark:text-emerald-400" : "text-destructive")}>{test.ok ? "✓ " : "✗ "}{test.message}</span> : <span className="text-xs text-muted-foreground">Test the source this brand is using now.</span>}
        <Button size="sm" variant="outline" onClick={runTest} loading={busy === "test"}><RefreshCw /> Test connection</Button>
      </CardFooter>
    </Card>
  );
}

function WindsorCard({ d, reload, w, reloadW }: { d: Resp; reload: () => void; w: ReturnType<typeof useApi<WResp>>; reloadW: () => void }) {
  const sel = d.selection.windsor ?? {};
  const [picked, setPicked] = React.useState<{ google_ads: string[]; facebook: string[] }>({ google_ads: sel.google_ads ?? [], facebook: sel.facebook ?? [] });
  const [key, setKey] = React.useState("");
  const [busy, setBusy] = React.useState<string | null>(null);
  async function saveKey() {
    setBusy("key");
    try {
      const r = await api.put<{ test: { ok: boolean; message: string } }>("/api/credentials/windsor", { values: { api_key: key } });
      r.test.ok ? toast.success("Windsor.ai connected", { description: r.test.message }) : toast.error("Saved, but the test failed", { description: r.test.message });
      setKey("");
      reload();
      reloadW();
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy(null);
    }
  }
  async function saveSel() {
    setBusy("sel");
    try {
      await api.put("/api/ads/windsor/selection", picked);
      toast.success("Accounts for this brand saved");
      reload();
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy(null);
    }
  }
  async function pull() {
    setBusy("pull");
    try {
      const r = await api.post<{ ok: boolean; rows: number; messages: string[] }>("/api/ads/windsor/pull");
      r.ok ? toast.success(`Pulled ${r.rows.toLocaleString("en-IN")} campaign-days`, { description: r.messages.join(" · ") }) : toast.error("Pull finished with errors", { description: r.messages.join(" · ") });
      reload();
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy(null);
    }
  }
  const toggle = (c: "google_ads" | "facebook", id: string, on: boolean) => setPicked((p) => ({ ...p, [c]: on ? [...new Set([...p[c], id])] : p[c].filter((x) => x !== id) }));
  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex flex-wrap items-center gap-2">Windsor.ai ad data {d.windsor.keySaved ? <Badge variant="success">key saved</Badge> : <Badge variant="muted">not connected</Badge>}</CardTitle>
        <CardDescription>Adds spend, clicks and platform conversions per campaign, so Audience+ can show cost per <b>real</b> lead and sale. Only the accounts you tick for this brand are ever pulled.</CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        <div className="flex flex-wrap items-end gap-2">
          <Field label={d.windsor.keySaved ? "Replace API key" : "Windsor.ai API key"} className="min-w-64 flex-1">
            <Input type="password" value={key} onChange={(e) => setKey(e.target.value)} placeholder={d.windsor.keySaved ? "••••••••" : "Paste your API key"} autoComplete="off" />
          </Field>
          <Button onClick={saveKey} disabled={!key.trim()} loading={busy === "key"}>Save & test</Button>
        </div>
        {d.windsor.keySaved && (
          <Async state={w} empty={null}>
            {(wd) =>
              !wd.configured ? null : (
                <div className="grid gap-3 md:grid-cols-2">
                  {(["google_ads", "facebook"] as const).map((c) => {
                    const acc = wd[c];
                    return (
                      <div key={c} className="rounded-xl border p-3">
                        <p className="mb-2 text-sm font-semibold">{c === "google_ads" ? "Google Ads" : "Meta Ads"} accounts</p>
                        {!acc.connected ? (
                          <p className="text-sm text-muted-foreground">{acc.error}{acc.connectUrl && <> · <a className="underline" href={acc.connectUrl} target="_blank" rel="noreferrer">connect <ExternalLink className="inline size-3" /></a></>}</p>
                        ) : acc.accounts.length ? (
                          <ul className="max-h-56 space-y-1.5 overflow-y-auto scrollbar-thin">
                            {acc.accounts.map((a) => (
                              <li key={a.id}>
                                <label className="flex items-center gap-2 rounded-lg px-1 py-1 text-sm hover:bg-muted">
                                  <Checkbox checked={picked[c].includes(a.id)} onCheckedChange={(v) => toggle(c, a.id, v === true)} />
                                  <span className="min-w-0 flex-1 truncate">{a.name}</span>
                                  <span className="text-xs text-muted-foreground tabular">{compact(a.spend90d)} · 90d</span>
                                </label>
                              </li>
                            ))}
                          </ul>
                        ) : (
                          <EmptyState title="No accounts" />
                        )}
                      </div>
                    );
                  })}
                </div>
              )
            }
          </Async>
        )}
        {sel.lastPull && <p className={cn("text-xs", sel.lastPull.ok ? "text-muted-foreground" : "text-destructive")}>Last pull {ago(sel.lastPull.at)} · {sel.lastPull.message}</p>}
      </CardContent>
      {d.windsor.keySaved && (
        <CardFooter className="flex-wrap justify-end gap-2">
          <Button variant="outline" onClick={saveSel} loading={busy === "sel"}>Save account selection</Button>
          <Button onClick={pull} loading={busy === "pull"} disabled={!(sel.google_ads?.length || sel.facebook?.length)}><Download /> Pull ad data now</Button>
        </CardFooter>
      )}
    </Card>
  );
}

export function AdsPanel() {
  const state = useApi<Resp>("/api/ads");
  const w = useApi<WResp>(state.data?.windsor.keySaved ? "/api/ads/windsor/accounts" : null);
  const sp = useSearchParams();
  const router = useRouter();
  React.useEffect(() => {
    const connected = sp.get("connected"), err = sp.get("oauth_error");
    if (connected) toast.success(`${connected === "google" ? "Google" : "Facebook"} account connected${sp.get("label") ? `: ${sp.get("label")}` : ""}`, { description: "Now choose the ad account for this brand." });
    if (err) toast.error("Sign-in didn't complete", { description: err });
    if (connected || err) router.replace("/settings?tab=ads", { scroll: false });
  }, [sp, router]);
  return (
    <Async state={state}>
      {(d) => (
        <div className="flex flex-col gap-4">
          <div className="flex items-start gap-3 rounded-2xl border bg-card p-4 text-sm">
            <ShieldCheck className="mt-0.5 size-5 shrink-0 text-primary" />
            <p className="text-muted-foreground">
              Audience sync to Google and Meta works the same whichever way you connect: same segments, same marketing-consent filter, same run history and alerts. Signing in or pasting a token sends <b className="text-foreground">only SHA-256 hashes</b>; the Windsor.ai fallback is the one exception and is labelled as such.
            </p>
          </div>
          <AppsCard d={d} reload={state.reload} />
          <div className="grid gap-4 xl:grid-cols-2">
            <PlatformCard platform="google" d={d} reload={state.reload} w={w.data} />
            <PlatformCard platform="meta" d={d} reload={state.reload} w={w.data} />
          </div>
          <WindsorCard d={d} reload={state.reload} w={w} reloadW={w.reload} />
        </div>
      )}
    </Async>
  );
}
