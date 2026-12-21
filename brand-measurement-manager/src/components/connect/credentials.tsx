"use client";
import * as React from "react";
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
                  ? "This brand has its own Windsor.ai key. It reaches the ad accounts, GA4, Search Console and organic social below."
                  : "Using the agency's shared Windsor.ai key. A workspace holds every client's accounts — you pick only this brand's, and only those are ever pulled."
                : "The route to the brand's ad accounts, GA4, Search Console and organic social: attach each source once inside Windsor.ai, paste the key here, then pick this brand's account on each card."}
            </p>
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

/** Direct route: paste a Google service-account JSON key (GA4 Data API + Search Console API). */
export function GoogleKeyForm({ creds, onChange, forWhat }: { creds: Creds; onChange: () => void; forWhat: "ga4" | "gsc" }) {
  const [raw, setRaw] = React.useState("");
  const [busy, setBusy] = React.useState(false);
  const [replace, setReplace] = React.useState(false);
  const g = creds.direct.google;
  const grant =
    forWhat === "ga4" ? <>in <span className="font-semibold text-foreground">GA4 → Admin → Property access management</span> as a <span className="font-semibold text-foreground">Viewer</span></> : <>in <span className="font-semibold text-foreground">Search Console → Settings → Users and permissions</span> on the brand&apos;s <span className="font-semibold text-foreground">domain property</span> (Restricted is enough)</>;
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
          <>Add the service account&apos;s address {grant}. One key serves both GA4 and Search Console. For exact audience flow, also give it <span className="font-semibold text-foreground">BigQuery Data Viewer</span> and <span className="font-semibold text-foreground">BigQuery Job User</span> on the project that holds the GA4 export — then the export is found and used by itself.</>,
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

/** OAuth route — the last resort. Needs the agency's own Google OAuth client; says so plainly. */
export function OAuthPanel({ creds, redirect, onChange }: { creds: Creds; redirect: string; onChange: () => void }) {
  const st = creds.oauth.google;
  const [id, setId] = React.useState("");
  const [secret, setSecret] = React.useState("");
  const [busy, setBusy] = React.useState(false);
  const [edit, setEdit] = React.useState(false);
  return (
    <div className="flex flex-col gap-4">
      <div className="rounded-xl border border-amber-500/30 bg-amber-500/5 p-3 text-sm">
        <p className="font-semibold">Last resort — this route needs your agency&apos;s own Google Cloud OAuth client.</p>
        <p className="mt-0.5 text-muted-foreground">
          Use it only when Windsor.ai and the service-account key are not possible. The sign-in happens on Google&apos;s own page; this app never sees a password. The permissions asked for are read-only: Analytics, Search Console and BigQuery (so the GA4 export can be found without anything more from you). Until Google verifies the client, its consent screen shows an “unverified app” warning and only test users can sign in. This route has not been exercised end-to-end in this build because no OAuth client exists yet.
        </p>
      </div>
      <Steps
        items={[
          <>In <span className="font-semibold text-foreground">Google Cloud → APIs &amp; Services → Credentials</span>, create an <span className="font-semibold text-foreground">OAuth client ID → Web application</span>, and enable the Analytics Data, Analytics Admin, Search Console and BigQuery APIs.</>,
          <div key="redirect" className="flex flex-col gap-1.5">
            <span>Register this exact redirect URI on it (Authorised redirect URIs):</span>
            <CopyField value={redirect} label="redirect URI" />
          </div>,
          <>Paste the client id and secret below, then sign in.</>,
        ]}
      />
      {st.app && !edit ? (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border bg-muted/40 px-3 py-2.5">
          <p className="flex items-center gap-2 text-sm"><CircleCheck className="size-4 text-emerald-600" /> OAuth client saved for this brand</p>
          <div className="flex gap-1">
            <Button size="sm" variant="ghost" onClick={() => setEdit(true)}>Replace</Button>
            <Button size="sm" variant="ghost" onClick={() => remove("oauth_app_google", onChange)} aria-label="Remove OAuth client"><Trash2 /></Button>
          </div>
        </div>
      ) : (
        <form
          className="grid gap-3 sm:grid-cols-2"
          onSubmit={async (e) => {
            e.preventDefault();
            setBusy(true);
            if (await save({ kind: "oauth_app", provider: "google", client_id: id, client_secret: secret }, onChange)) {
              setId("");
              setSecret("");
              setEdit(false);
            }
            setBusy(false);
          }}
        >
          <Field label="Client ID"><Input value={id} onChange={(e) => setId(e.target.value)} placeholder="…apps.googleusercontent.com" autoComplete="off" /></Field>
          <Field label="Client secret"><Input type="password" value={secret} onChange={(e) => setSecret(e.target.value)} autoComplete="off" /></Field>
          <div className="flex justify-end gap-2 sm:col-span-2">
            {st.app && <Button type="button" variant="ghost" onClick={() => setEdit(false)}>Cancel</Button>}
            <Button type="submit" loading={busy} disabled={!id.trim() || !secret.trim()}>Save to vault</Button>
          </div>
        </form>
      )}
      {st.app && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border px-3 py-2.5">
          <p className="text-sm">
            {st.connected ? <>Signed in as <span className="font-semibold">{st.account ?? "an account"}</span>{st.bigquery ? null : <span className="text-amber-600 dark:text-amber-400"> · signed in before BigQuery access was asked for — sign in again to let the GA4 export be used</span>}</> : <span className="text-muted-foreground">Not signed in yet.</span>}
          </p>
          <div className="flex gap-1">
            <Button asChild size="sm" variant={st.connected ? "outline" : "default"}><a href="/api/oauth/google/start"><LogIn /> {st.connected ? "Sign in again" : "Sign in with Google"}</a></Button>
            {st.connected && <Button size="sm" variant="ghost" onClick={() => remove("oauth_google", onChange)} aria-label="Remove sign-in"><Trash2 /></Button>}
          </div>
        </div>
      )}
    </div>
  );
}

const KEY_HELP: Record<string, { field: string; hint: React.ReactNode; placeholder: string; docs: string; docsLabel: string }> = {
  dataforseo: {
    field: "API password", placeholder: "API password", docs: "https://app.dataforseo.com/api-access", docsLabel: "DataForSEO → API Access",
    hint: <>The API login is the account e-mail; the API password is shown under API Access (it is not the password used to sign in to the website). If you copy the long encoded value from DataForSEO&apos;s cURL example instead, paste it here alone — it is recognised and never encoded twice.</>,
  },
  apify: { field: "API token", placeholder: "apify_api_…", docs: "https://console.apify.com/account/integrations", docsLabel: "Apify Console → Settings → API & Integrations", hint: <>The personal API token. The check reads the account and what is left of this month&apos;s usage limit; it runs nothing.</> },
  instagram: { field: "access token", placeholder: "IGAA… or EAA…", docs: "https://developers.facebook.com/documentation/instagram-platform/instagram-api-with-instagram-login/get-started", docsLabel: "Meta for Developers → Instagram API setup", hint: <>A long-lived access token from the Meta App Dashboard (Instagram → API setup → Generate token). An Instagram Login token reads the brand&apos;s own account — reach, views, interactions and every post. A Facebook Login token of a user who manages the linked Page does the same and also reads competitors&apos; public posts. The token is stored encrypted and never shown again.</> },
  youtube: { field: "API key", placeholder: "AIza…", docs: "https://console.cloud.google.com/apis/credentials", docsLabel: "Google Cloud → APIs & Services → Credentials", hint: <>An API key from a Google Cloud project with YouTube Data API v3 enabled. It reads public channel and video statistics only; the check costs one unit of the daily quota.</> },
};

/** A tool key: saved to the vault, then checked — accepted? for paid tools, what is left and does it cover a run? */
export function ProviderKeyForm({ provider, label, onChange, onCancel }: { provider: "dataforseo" | "apify" | "instagram" | "youtube"; label: string; onChange: () => void; onCancel?: () => void }) {
  const [login, setLogin] = React.useState("");
  const [value, setValue] = React.useState("");
  const [busy, setBusy] = React.useState(false);
  const h = KEY_HELP[provider];
  return (
    <form
      className="flex flex-col gap-3"
      onSubmit={async (e) => {
        e.preventDefault();
        setBusy(true);
        try {
          const r = await api.post<SaveResult & { next?: string | null }>("/api/connect/credentials", { kind: "key", provider, login: login || undefined, value });
          if (r.ok) toast.success(r.message);
          else toast.error(r.message, { description: r.next ?? undefined, duration: 10000 });
          setLogin("");
          setValue("");
          onChange();
        } catch (err) {
          const x = err as ApiClientError;
          toast.error(x.message, { description: x.hint });
        }
        setBusy(false);
      }}
    >
      <div className={provider === "dataforseo" ? "grid gap-3 sm:grid-cols-2" : ""}>
        {provider === "dataforseo" && <Field label="API login"><Input value={login} onChange={(e) => setLogin(e.target.value)} placeholder="you@agency.com" autoComplete="off" /></Field>}
        <Field label={`${label} ${h.field}`}><Input type="password" value={value} onChange={(e) => setValue(e.target.value)} placeholder={h.placeholder} autoComplete="off" /></Field>
      </div>
      <p className="text-xs leading-relaxed text-muted-foreground">{h.hint} <a href={h.docs} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 font-semibold text-primary hover:underline">{h.docsLabel} <ExternalLink className="size-3" /></a></p>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="flex items-center gap-1.5 text-xs text-muted-foreground"><ShieldCheck className="size-3.5 text-emerald-600" /> Encrypted in this brand&apos;s vault, then checked with {label}. It is never shown again — not even its last characters.</p>
        <div className="flex gap-2">
          {onCancel && <Button type="button" variant="ghost" onClick={onCancel}>Cancel</Button>}
          <Button type="submit" loading={busy} disabled={value.trim().length < 4}>Save &amp; check</Button>
        </div>
      </div>
    </form>
  );
}

