"use client";
import * as React from "react";
import Link from "next/link";
import { toast } from "sonner";
import { CircleCheck, ExternalLink, KeyRound, LogIn, ShieldCheck, Trash2 } from "lucide-react";
import { api, ApiClientError } from "@/lib/api";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Field, Input, Textarea } from "@/components/ui/form";
import { CopyField, Steps, type Overview } from "./bits";

type Creds = Overview["credentials"];
type SaveResult = { ok: boolean; message: string; credentials: Creds };

async function save(payload: Record<string, unknown>, after: () => void) {
  try {
    const r = await api.post<SaveResult>("/api/connect/credentials", payload);
    toast.success(r.message);
    after();
    return true;
  } catch (e) {
    const err = e as ApiClientError;
    toast.error(err.message, { description: err.hint });
    return false;
  }
}
async function remove(kind: string, after: () => void) {
  try {
    await api.del(`/api/connect/credentials?kind=${kind}`);
    toast.success("Removed.");
    after();
  } catch (e) {
    toast.error((e as ApiClientError).message);
  }
}

const Vaulted = () => (
  <p className="flex items-center gap-1.5 text-xs text-muted-foreground"><ShieldCheck className="size-3.5 text-emerald-600" /> Checked with the provider first, then encrypted in this brand&apos;s vault. It is never shown again or sent back to the browser.</p>
);

/** The Windsor.ai key — the recommended route for everything on this page. */
export function WindsorKey({ creds, onChange, disabled }: { creds: Creds; onChange: () => void; disabled?: boolean }) {
  const [open, setOpen] = React.useState(false);
  const [key, setKey] = React.useState("");
  const [busy, setBusy] = React.useState(false);
  const w = creds.windsor;
  return (
    <div className="glow-card rounded-2xl border p-4 sm:p-5" style={{ ["--glow" as string]: "var(--m-connect)" }}>
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex items-start gap-3">
          <span className="grid size-10 shrink-0 place-items-center rounded-xl" style={{ background: "color-mix(in oklab, var(--m-connect) 16%, transparent)" }}>
            <KeyRound className="size-[18px]" style={{ color: "var(--m-connect)" }} />
          </span>
          <div>
            <p className="flex flex-wrap items-center gap-2 font-display font-semibold">
              Windsor.ai workspace
              {w.configured ? <Badge variant="success"><CircleCheck /> Key in place</Badge> : <Badge variant="warning">No key yet</Badge>}
              <Badge variant="brand">Recommended route</Badge>
            </p>
            <p className="mt-0.5 text-sm text-muted-foreground">
              {w.configured
                ? w.source === "brand"
                  ? "This brand has its own Windsor.ai key. One key reaches every source below."
                  : "Using the agency's shared Windsor.ai key. A workspace holds every client's accounts — you pick only this brand's, and only those are ever pulled."
                : "One key reaches Meta, Google Analytics, Search Console and 30+ other sources. Paste it once and pick this brand's accounts on each card."}
            </p>
            {w.configured && (
              <p className="mt-1 text-xs text-muted-foreground">
                {w.accounts > 1 ? <>Reading <span className="font-semibold text-foreground tabular">{w.accounts}</span> Windsor.ai accounts — every card lists the accounts attached to any of them. </> : "Some accounts attached to a different Windsor.ai login? "}
                <Link href="/settings" className="font-semibold text-primary hover:underline">{w.accounts > 1 ? "Manage them in Settings" : "Add that Windsor.ai account in Settings"}</Link>.
              </p>
            )}
          </div>
        </div>
        <div className="flex shrink-0 flex-wrap gap-2">
          <Button asChild size="sm" variant="ghost"><a href="https://onboard.windsor.ai" target="_blank" rel="noreferrer">Open Windsor.ai <ExternalLink /></a></Button>
          {!disabled && <Button size="sm" variant={w.configured ? "outline" : "default"} onClick={() => setOpen((o) => !o)}>{w.configured ? (w.source === "brand" ? "Replace key" : "Use a brand-specific key") : "Add key"}</Button>}
          {!disabled && w.source === "brand" && <Button size="sm" variant="ghost" onClick={() => remove("windsor", onChange)} aria-label="Remove this brand's Windsor key"><Trash2 /></Button>}
        </div>
      </div>
      {open && (
        <form
          className="mt-4 flex flex-col gap-3 border-t pt-4"
          onSubmit={async (e) => {
            e.preventDefault();
            setBusy(true);
            if (await save({ kind: "windsor", api_key: key }, onChange)) {
              setKey("");
              setOpen(false);
            }
            setBusy(false);
          }}
        >
          <Field label="Windsor.ai API key" hint="windsor.ai → Account → API key. Read access is all this app uses — it has no write call.">
            <Input type="password" autoComplete="off" value={key} onChange={(e) => setKey(e.target.value)} placeholder="Paste the API key" />
          </Field>
          <div className="flex flex-wrap items-center justify-between gap-3">
            <Vaulted />
            <Button type="submit" loading={busy} disabled={key.trim().length < 16}>Check &amp; save key</Button>
          </div>
        </form>
      )}
    </div>
  );
}

/** Direct route: paste a Meta system-user token. */
export function MetaTokenForm({ creds, onChange }: { creds: Creds; onChange: () => void }) {
  const [token, setToken] = React.useState("");
  const [busy, setBusy] = React.useState(false);
  const [replace, setReplace] = React.useState(false);
  const saved = creds.direct.meta.saved;
  if (saved && !replace)
    return (
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border bg-emerald-500/5 px-3 py-2.5">
        <p className="flex items-center gap-2 text-sm"><CircleCheck className="size-4 text-emerald-600" /> Meta token saved{creds.direct.meta.label ? <> · <span className="font-semibold">{creds.direct.meta.label}</span></> : null}</p>
        <div className="flex gap-1">
          <Button size="sm" variant="ghost" onClick={() => setReplace(true)}>Replace</Button>
          <Button size="sm" variant="ghost" onClick={() => remove("meta", onChange)} aria-label="Remove Meta token"><Trash2 /></Button>
        </div>
      </div>
    );
  return (
    <form
      className="flex flex-col gap-3"
      onSubmit={async (e) => {
        e.preventDefault();
        setBusy(true);
        if (await save({ kind: "meta", access_token: token }, onChange)) {
          setToken("");
          setReplace(false);
        }
        setBusy(false);
      }}
    >
      <Steps
        items={[
          <>In <span className="font-semibold text-foreground">Meta Business settings → Users → System users</span>, add a system user (or pick one) and assign it the brand&apos;s ad account and Page.</>,
          <>Press <span className="font-semibold text-foreground">Generate new token</span> with <code className="rounded bg-muted px-1 font-mono text-xs">ads_read</code>, <code className="rounded bg-muted px-1 font-mono text-xs">pages_read_engagement</code> and <code className="rounded bg-muted px-1 font-mono text-xs">read_insights</code>. No write permission is needed.</>,
          <>Paste the token here. It is checked with Meta before it is saved.</>,
        ]}
      />
      <Field label="System-user access token">
        <Textarea value={token} onChange={(e) => setToken(e.target.value)} placeholder="EAAB…" className="min-h-[64px] font-mono text-xs" autoComplete="off" spellCheck={false} />
      </Field>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <Vaulted />
        <div className="flex gap-2">
          {saved && <Button type="button" variant="ghost" onClick={() => setReplace(false)}>Cancel</Button>}
          <Button type="submit" loading={busy} disabled={token.trim().length < 40}>Check &amp; save token</Button>
        </div>
      </div>
    </form>
  );
}

/** Direct route: paste a Google service-account JSON key (GA4 Data API + Search Console API). */
export function GoogleKeyForm({ creds, onChange, forWhat }: { creds: Creds; onChange: () => void; forWhat: "ga4" | "gsc" }) {
  const [raw, setRaw] = React.useState("");
  const [busy, setBusy] = React.useState(false);
  const [replace, setReplace] = React.useState(false);
  const g = creds.direct.google;
  const grant =
    forWhat === "ga4" ? <>in <span className="font-semibold text-foreground">GA4 → Admin → Property access management</span> as a <span className="font-semibold text-foreground">Viewer</span></> : <>in <span className="font-semibold text-foreground">Search Console → Settings → Users and permissions</span> (Restricted is enough)</>;
  if (g.saved && !replace)
    return (
      <div className="flex flex-col gap-3">
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border bg-emerald-500/5 px-3 py-2.5">
          <p className="flex items-center gap-2 text-sm"><CircleCheck className="size-4 text-emerald-600" /> Service-account key saved{g.project ? <> · project <span className="font-semibold">{g.project}</span></> : null}</p>
          <div className="flex gap-1">
            <Button size="sm" variant="ghost" onClick={() => setReplace(true)}>Replace</Button>
            <Button size="sm" variant="ghost" onClick={() => remove("google", onChange)} aria-label="Remove Google key"><Trash2 /></Button>
          </div>
        </div>
        {g.email && (
          <div>
            <p className="mb-1.5 text-sm text-muted-foreground">Add this address {grant}, then load the list below:</p>
            <CopyField value={g.email} label="service-account address" />
          </div>
        )}
      </div>
    );
  return (
    <form
      className="flex flex-col gap-3"
      onSubmit={async (e) => {
        e.preventDefault();
        setBusy(true);
        if (await save({ kind: "google", service_account_json: raw }, onChange)) {
          setRaw("");
          setReplace(false);
        }
        setBusy(false);
      }}
    >
      <Steps
        items={[
          <>In <span className="font-semibold text-foreground">Google Cloud → IAM &amp; Admin → Service accounts</span>, create a service account and enable the <span className="font-semibold text-foreground">Google Analytics Data API</span>, <span className="font-semibold text-foreground">Analytics Admin API</span> and <span className="font-semibold text-foreground">Search Console API</span> in that project.</>,
          <>Open the service account → <span className="font-semibold text-foreground">Keys → Add key → JSON</span> and paste the whole downloaded file here.</>,
          <>Add the service account&apos;s address {grant}. One key serves both GA4 and Search Console.</>,
        ]}
      />
      <Field label="Service-account JSON key">
        <Textarea value={raw} onChange={(e) => setRaw(e.target.value)} placeholder={'{ "type": "service_account", … }'} className="min-h-[96px] font-mono text-xs" autoComplete="off" spellCheck={false} />
      </Field>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <Vaulted />
        <div className="flex gap-2">
          {g.saved && <Button type="button" variant="ghost" onClick={() => setReplace(false)}>Cancel</Button>}
          <Button type="submit" loading={busy} disabled={raw.trim().length < 50}>Check &amp; save key</Button>
        </div>
      </div>
    </form>
  );
}

/** OAuth route — the last resort. Needs the agency's own OAuth app; says so plainly. */
export function OAuthPanel({ provider, creds, redirect, onChange }: { provider: "google" | "meta"; creds: Creds; redirect: string; onChange: () => void }) {
  const st = creds.oauth[provider];
  const [id, setId] = React.useState("");
  const [secret, setSecret] = React.useState("");
  const [busy, setBusy] = React.useState(false);
  const [edit, setEdit] = React.useState(false);
  const name = provider === "google" ? "Google" : "Facebook";
  return (
    <div className="flex flex-col gap-4">
      <div className="rounded-xl border border-amber-500/30 bg-amber-500/5 p-3 text-sm">
        <p className="font-semibold">Last resort — this route needs your agency&apos;s own {provider === "google" ? "Google Cloud OAuth client" : "Meta app"}.</p>
        <p className="mt-0.5 text-muted-foreground">
          Use it only when Windsor.ai and the direct route are not possible. The sign-in happens on {name}&apos;s own page; this app never sees a password. {provider === "google" ? "Until Google verifies the app, its consent screen shows an “unverified app” warning and only test users can sign in." : "Until Meta approves the app's permissions, only people with a role on the app can sign in."} This route has not been exercised end-to-end in this build because no OAuth app exists yet.
        </p>
      </div>
      <Steps
        items={[
          provider === "google"
            ? <>In <span className="font-semibold text-foreground">Google Cloud → APIs &amp; Services → Credentials</span>, create an <span className="font-semibold text-foreground">OAuth client ID → Web application</span>, and enable the Analytics Data, Analytics Admin and Search Console APIs.</>
            : <>At <span className="font-semibold text-foreground">developers.facebook.com</span>, create a Business app and add <span className="font-semibold text-foreground">Facebook Login</span>.</>,
          <div key="redirect" className="flex flex-col gap-1.5">
            <span>Register this exact redirect URI on it{provider === "meta" ? " (Facebook Login → Settings → Valid OAuth Redirect URIs)" : " (Authorised redirect URIs)"}:</span>
            <CopyField value={redirect} label="redirect URI" />
          </div>,
          <>Paste the client id and secret below, then sign in.</>,
        ]}
      />
      {st.app && !edit ? (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border bg-muted/40 px-3 py-2.5">
          <p className="flex items-center gap-2 text-sm"><CircleCheck className="size-4 text-emerald-600" /> {provider === "google" ? "OAuth client" : "Meta app"} saved for this brand</p>
          <div className="flex gap-1">
            <Button size="sm" variant="ghost" onClick={() => setEdit(true)}>Replace</Button>
            <Button size="sm" variant="ghost" onClick={() => remove(`oauth_app_${provider}`, onChange)} aria-label="Remove OAuth app"><Trash2 /></Button>
          </div>
        </div>
      ) : (
        <form
          className="grid gap-3 sm:grid-cols-2"
          onSubmit={async (e) => {
            e.preventDefault();
            setBusy(true);
            if (await save({ kind: "oauth_app", provider, client_id: id, client_secret: secret }, onChange)) {
              setId("");
              setSecret("");
              setEdit(false);
            }
            setBusy(false);
          }}
        >
          <Field label={provider === "google" ? "Client ID" : "App ID"}><Input value={id} onChange={(e) => setId(e.target.value)} placeholder={provider === "google" ? "…apps.googleusercontent.com" : "1234567890"} autoComplete="off" /></Field>
          <Field label={provider === "google" ? "Client secret" : "App secret"}><Input type="password" value={secret} onChange={(e) => setSecret(e.target.value)} autoComplete="off" /></Field>
          <div className="flex justify-end gap-2 sm:col-span-2">
            {st.app && <Button type="button" variant="ghost" onClick={() => setEdit(false)}>Cancel</Button>}
            <Button type="submit" loading={busy} disabled={!id.trim() || !secret.trim()}>Save to vault</Button>
          </div>
        </form>
      )}
      {st.app && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border px-3 py-2.5">
          <p className="text-sm">
            {st.connected ? <>Signed in as <span className="font-semibold">{st.account ?? "an account"}</span>{st.expiresAt ? <span className="text-muted-foreground"> · expires {new Date(st.expiresAt).toLocaleDateString("en-IN", { day: "numeric", month: "short" })}</span> : null}</> : <span className="text-muted-foreground">Not signed in yet.</span>}
          </p>
          <div className="flex gap-1">
            <Button asChild size="sm" variant={st.connected ? "outline" : "default"}><a href={`/api/oauth/${provider}/start`}><LogIn /> {st.connected ? "Sign in again" : provider === "google" ? "Sign in with Google" : "Continue with Facebook"}</a></Button>
            {st.connected && <Button size="sm" variant="ghost" onClick={() => remove(`oauth_${provider}`, onChange)} aria-label="Remove sign-in"><Trash2 /></Button>}
          </div>
        </div>
      )}
    </div>
  );
}
