"use client";
import * as React from "react";
import Link from "next/link";
import { toast } from "sonner";
import { CheckCircle2, Download, ExternalLink, KeyRound, Send, Settings, ShieldCheck, Stethoscope, TriangleAlert } from "lucide-react";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Checkbox, Field, Input, Select } from "@/components/ui/form";
import { LoadingBlock } from "@/components/ui/states";
import { api, useApi } from "@/lib/api";
import { compact } from "@/lib/utils";
import { CONN_BY_KEY, META_TOKEN_STEPS, WINDSOR_GOOGLE_STEPS, DATA_MANAGER_SUMMARY } from "@/server/connect/catalog";
import { CREDENTIAL_KINDS, CRED_BY_KIND } from "@/lib/credentials";
import { Note, Optional, Segmented, Steps } from "./bits";
import { SmartPaste } from "./smart-paste";
import type { Card as BoardCard, ConnKey, MetaInspect, RouteKey, StatusResp, WindsorAccounts } from "./types";

/* ─────────────────────────── route 1: a file, no credentials ─────────────────────────── */

function FileRoute({ conn }: { conn: ConnKey }) {
  const platform = conn === "google_audiences" ? "Google Ads" : "Meta Ads Manager";
  return (
    <div className="flex flex-col gap-3">
      <Note>
        <p className="font-semibold">Nothing to connect, and it works today.</p>
        <p className="mt-0.5 text-muted-foreground">
          Download the segment as a file, then upload it in {platform} the way you already upload customer lists. Only people whose consent covers marketing are in the file, and the
          identifiers are SHA-256 hashes — the same thing an automatic sync would send.
        </p>
        <p className="mt-1.5 text-muted-foreground">
          The catch: it isn&apos;t automatic. You repeat it whenever the segment changes, and we can&apos;t show you the match rate or warn you if the upload fails.
        </p>
      </Note>
      <Optional
        dir="exports"
        file="export-panel"
        name="ExportPanel"
        fallback={
          <Note tone="warn">
            <p className="font-semibold">The download panel isn&apos;t available in this build yet.</p>
            <p className="mt-0.5 text-muted-foreground">
              In the meantime, open <Link className="underline" href="/audience">Audience</Link>, choose a segment and use its export action.
            </p>
          </Note>
        }
      />
    </div>
  );
}

/* ─────────────────── route 2: Google Data Manager (the automatic one) ─────────────────── */

function DataManagerRoute({ onAsk }: { onAsk: () => void }) {
  return (
    <div className="flex flex-col gap-3">
      <Note tone="good">
        <p className="font-semibold">This is Google&apos;s current way in, and the easiest automatic one.</p>
        <p className="mt-0.5 text-muted-foreground">{DATA_MANAGER_SUMMARY}</p>
        <p className="mt-1.5 text-muted-foreground">
          One person-shaped step: somebody with edit access on the Google Ads account has to add the service-account email once. If that isn&apos;t you,{" "}
          <button className="underline" onClick={onAsk}>
            ask them for it
          </button>
          .
        </p>
      </Note>
      <Optional
        dir="connect"
        file="datamanager"
        name="DataManagerCard"
        fallback={
          <Note tone="warn">
            <p className="font-semibold">The Data Manager panel isn&apos;t available in this build yet.</p>
            <p className="mt-0.5 text-muted-foreground">
              Use the file download for now, or Windsor.ai. You can already collect what it will need: {DATA_MANAGER_SUMMARY}
            </p>
          </Note>
        }
      />
    </div>
  );
}

/* ─────────────────────────── route 3: Windsor.ai (one API key) ─────────────────────────── */

function WindsorRoute({ data, onSaved, forGoogleAudiences }: { data: StatusResp; onSaved: () => void; forGoogleAudiences: boolean }) {
  const keySaved = data.cards.find((c) => c.key === "windsor")?.state !== "none";
  const [key, setKey] = React.useState("");
  const [busy, setBusy] = React.useState<string | null>(null);
  const [test, setTest] = React.useState<{ ok: boolean; message: string } | null>(null);
  const [ack, setAck] = React.useState(false);
  const [account, setAccount] = React.useState("");
  const [alsoPull, setAlsoPull] = React.useState(true);
  const accounts = useApi<WindsorAccounts>(keySaved ? "/api/ads/windsor/accounts" : null);

  async function saveKey() {
    setBusy("key");
    try {
      const r = await api.put<{ test: { ok: boolean; message: string } }>("/api/credentials/windsor", { values: { api_key: key } });
      setTest(r.test);
      if (r.test.ok) toast.success("Windsor.ai answered", { description: r.test.message });
      else toast.error("Windsor didn't accept that key", { description: r.test.message });
      setKey("");
      onSaved();
      accounts.reload();
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy(null);
    }
  }

  async function applyForAudiences() {
    setBusy("sel");
    try {
      await api.put("/api/ads/selection", { platform: "google", source: "windsor", windsorAccount: account, windsorAck: ack });
      if (alsoPull)
        await api
          .put("/api/ads/windsor/selection", {
            google_ads: [...new Set([...(data.ads.windsor?.google_ads ?? []), account])],
            facebook: data.ads.windsor?.facebook ?? [],
          })
          .catch(() => {});
      toast.success("Google audiences will go through Windsor.ai");
      onSaved();
    } catch (e) {
      toast.error((e as Error).message, { description: (e as { hint?: string }).hint });
    } finally {
      setBusy(null);
    }
  }

  const w = accounts.data;
  const google = w && w.configured ? w.google_ads : null;

  return (
    <div className="flex flex-col gap-4">
      <Steps steps={WINDSOR_GOOGLE_STEPS} />
      <div className="flex flex-wrap items-end gap-2">
        <Field label={keySaved ? "Replace the Windsor.ai API key" : "Windsor.ai API key"} className="min-w-56 flex-1" hint={keySaved ? "A key is already saved — leave this empty to keep it." : undefined}>
          <Input type="password" value={key} onChange={(e) => setKey(e.target.value)} placeholder={keySaved ? "••••••••" : "Paste the key"} autoComplete="off" disabled={!data.canSave} />
        </Field>
        <Button onClick={() => void saveKey()} disabled={!key.trim() || !data.canSave} loading={busy === "key"}>
          Save &amp; test
        </Button>
      </div>
      {test && (
        <Note tone={test.ok ? "good" : "warn"}>
          <p className="font-semibold">{test.ok ? "Windsor.ai accepted the key" : "Windsor.ai refused the key"}</p>
          <p className="mt-0.5 text-muted-foreground">
            {test.message}
            {!test.ok && " — copy it again from the API key page; keys are workspace-wide, so make sure you're in the right Windsor workspace."}
          </p>
        </Note>
      )}

      {forGoogleAudiences && (
        <>
          <Note tone="warn">
            <p className="font-semibold">What changes with this route</p>
            <p className="mt-0.5 text-muted-foreground">
              Windsor.ai holds the Google login and does the hashing, so <b>normalised emails and phone numbers of consented people are sent to Windsor</b> over TLS instead of hashes
              only. Same segment, same marketing-consent filter, same run history. Google matches the list in minutes, sometimes up to a day, and the audience can&apos;t be targeted
              until it finishes.
            </p>
          </Note>
          {!keySaved ? (
            <p className="text-sm text-muted-foreground">Save a working key first, then pick the account.</p>
          ) : accounts.loading ? (
            <LoadingBlock rows={2} />
          ) : !google ? (
            <p className="text-sm text-muted-foreground">Couldn&apos;t read the account list from Windsor. Save the key again, or check it on Windsor&apos;s site.</p>
          ) : !google.connected ? (
            <Note tone="warn">
              <p className="font-semibold">Windsor has no Google Ads account connected yet</p>
              <p className="mt-0.5 text-muted-foreground">
                {google.error}
                {google.connectUrl && (
                  <>
                    {" "}
                    <a className="underline" href={google.connectUrl} target="_blank" rel="noreferrer">
                      Connect it in Windsor
                    </a>
                    , then come back and reload.
                  </>
                )}
              </p>
            </Note>
          ) : (
            <Field label="This brand's Google Ads account, as Windsor sees it">
              <Select value={account} onChange={(e) => setAccount(e.target.value)} disabled={!data.canSave}>
                <option value="">Choose…</option>
                {google.accounts.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.name} · {a.id} · {compact(a.spend90d)} spend in 90 days
                  </option>
                ))}
              </Select>
            </Field>
          )}
          <label className="flex items-start gap-2 text-sm">
            <Checkbox checked={ack} onCheckedChange={(v) => setAck(v === true)} className="mt-0.5" disabled={!data.canSave} />
            <span>I confirm this brand&apos;s marketing consent covers sharing consented contact details with Windsor.ai as a processor for this upload.</span>
          </label>
          <label className="flex items-start gap-2 text-sm">
            <Checkbox checked={alsoPull} onCheckedChange={(v) => setAlsoPull(v === true)} className="mt-0.5" disabled={!data.canSave} />
            <span>Also pull this account&apos;s spend, so Campaigns can show cost per real sale.</span>
          </label>
          <Button className="w-fit" onClick={() => void applyForAudiences()} disabled={!ack || !account || !data.canSave} loading={busy === "sel"}>
            <CheckCircle2 /> Use Windsor.ai for Google audiences
          </Button>
        </>
      )}
    </div>
  );
}

/* ───────────────── route 4: Meta system-user token (no app review needed) ───────────────── */

function MetaTokenRoute({ data, onSaved }: { data: StatusResp; onSaved: () => void }) {
  const [token, setToken] = React.useState("");
  const [insp, setInsp] = React.useState<MetaInspect | null>(null);
  const [account, setAccount] = React.useState("");
  const [busy, setBusy] = React.useState<string | null>(null);

  async function check() {
    setBusy("check");
    setInsp(null);
    try {
      const r = await api.post<MetaInspect>("/api/connect/meta/inspect", { token });
      setInsp(r);
      if (r.adAccounts.length === 1) setAccount(r.adAccounts[0].id);
      if (!r.ok) toast.error(r.message, { description: r.hint ?? undefined });
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy(null);
    }
  }

  async function save() {
    setBusy("save");
    try {
      const r = await api.put<{ test: { ok: boolean; message: string } }>("/api/credentials/meta_ads", { values: { access_token: token, ad_account_id: account } });
      await api.put("/api/ads/selection", { platform: "meta", source: "manual", adAccountId: account });
      if (r.test.ok) toast.success("Meta is connected", { description: r.test.message });
      else toast.error("Saved, but Meta refused the first call", { description: `${r.test.message} — the usual cause is the Custom Audience terms not being accepted for this ad account.` });
      setToken("");
      onSaved();
    } catch (e) {
      toast.error((e as Error).message, { description: (e as { hint?: string }).hint });
    } finally {
      setBusy(null);
    }
  }

  return (
    <div className="flex flex-col gap-4">
      <Note tone="good">
        <p className="font-semibold">No app review, no redirect URLs, and the token doesn&apos;t expire.</p>
        <p className="mt-0.5 text-muted-foreground">
          A new Meta app already has the access level that creating Custom Audiences needs — app review only raises rate limits far beyond anything we use. Two things do matter: the
          token has to belong to the business that owns the ad account, and the Custom Audience terms must be accepted once for that ad account.
        </p>
      </Note>
      <Steps steps={META_TOKEN_STEPS} />
      <Field label="Paste the token" hint="It starts with EAA. We check it with Meta before anything is saved.">
        <Input type="password" value={token} onChange={(e) => setToken(e.target.value)} placeholder="EAA…" autoComplete="off" spellCheck={false} disabled={!data.canSave} />
      </Field>
      <Button className="w-fit" variant="outline" onClick={() => void check()} disabled={!token.trim() || !data.canSave} loading={busy === "check"}>
        <ShieldCheck /> Check this token with Meta
      </Button>
      {insp && (
        <Note tone={insp.ok ? "good" : "warn"}>
          <p className="font-semibold">{insp.message}</p>
          {insp.hint && <p className="mt-0.5 text-muted-foreground">{insp.hint}</p>}
          <div className="mt-1.5 flex flex-wrap gap-1.5">
            <Badge variant={insp.tokenType === "system_user" ? "success" : "warning"}>
              {insp.tokenType === "system_user" ? "system-user token" : insp.tokenType === "user" ? "personal login token" : insp.tokenType}
            </Badge>
            <Badge variant={insp.neverExpires ? "success" : "muted"}>{insp.neverExpires ? "never expires" : insp.expiresAt ? `expires ${new Date(insp.expiresAt).toLocaleDateString("en-IN")}` : "expiry unknown"}</Badge>
            <Badge variant={insp.hasAdsManagement ? "success" : "danger"}>{insp.hasAdsManagement ? "ads_management granted" : "ads_management missing"}</Badge>
          </div>
        </Note>
      )}
      {insp?.adAccounts.length ? (
        <Field label="Which ad account is this brand's?" hint="Only accounts this token can actually see are listed.">
          <Select value={account} onChange={(e) => setAccount(e.target.value)} disabled={!data.canSave}>
            <option value="">Choose…</option>
            {insp.adAccounts.map((a) => (
              <option key={a.id} value={a.id}>
                {a.name} · {a.id}
                {a.status === "inactive" ? " · inactive" : ""}
              </option>
            ))}
          </Select>
        </Field>
      ) : null}
      <Button className="w-fit" onClick={() => void save()} disabled={!token.trim() || !account || !data.canSave} loading={busy === "save"}>
        <CheckCircle2 /> Save and use this for Meta audiences
      </Button>
      {!data.canSave && <p className="text-xs text-muted-foreground">Saving a credential needs the admin role on this brand.</p>}
    </div>
  );
}

/* ──────────────────────────── route 5: full OAuth (advanced) ──────────────────────────── */

function OAuthRoute({ conn }: { conn: ConnKey }) {
  const isGoogle = conn === "google_audiences";
  return (
    <div className="flex flex-col gap-3">
      {isGoogle ? (
        <Note tone="warn">
          <p className="font-semibold">Honest warning: this route can no longer sync Google audiences.</p>
          <p className="mt-0.5 text-muted-foreground">
            Google closed Google Ads API Customer Match uploads to new integrations on 1 April 2026, and retired developer tokens on 9 September 2026 — access now belongs to the Google
            Cloud project. Signing in still reads account names and structure, which is useful for checking what you&apos;re looking at, but it will not upload an audience for a brand
            set up after that date, however perfectly it is configured. Use the Data Manager route for automatic sync.
          </p>
        </Note>
      ) : (
        <Note>
          <p className="font-semibold">Works, but it expires.</p>
          <p className="mt-0.5 text-muted-foreground">
            A Facebook login token lasts about 60 days, so every client has to sign in again when it runs out and uploads fail until they do. It also needs a Meta app with this app&apos;s
            redirect URI configured. The system-user token route does the same uploads and doesn&apos;t expire.
          </p>
        </Note>
      )}
      <div className="flex flex-wrap gap-2">
        <Button asChild variant="outline" size="sm">
          <Link href="/settings?tab=ads">
            <Settings /> Open the expert screen (Settings → Ad accounts)
          </Link>
        </Button>
      </div>
      <Optional
        dir="connect"
        file="doctor"
        name="OAuthDoctor"
        props={{ platform: isGoogle ? "google" : "meta" }}
        fallback={
          <Note>
            <p className="flex items-center gap-1.5 font-semibold">
              <Stethoscope className="size-4" /> The OAuth diagnostics panel isn&apos;t available in this build yet.
            </p>
            <p className="mt-0.5 text-muted-foreground">Settings → Ad accounts shows the same sign-in state, the redirect URI to register and each login&apos;s last error.</p>
          </Note>
        }
      />
    </div>
  );
}

/* ─────────────────── route 6: plain API keys (everything else) ─────────────────── */

function KeyRoute({ conn, data, onSaved }: { conn: ConnKey; data: StatusResp; onSaved: () => void }) {
  const def = CONN_BY_KEY[conn];
  const kinds = def.kinds.filter((k) => CRED_BY_KIND[k]);
  const [kind, setKind] = React.useState(kinds[0] ?? "");
  const [values, setValues] = React.useState<Record<string, string>>({});
  const [fieldErr, setFieldErr] = React.useState<Record<string, string>>({});
  const [busy, setBusy] = React.useState(false);
  const cdef = CRED_BY_KIND[kind];
  const picked = CREDENTIAL_KINDS.find((c) => c.kind === kind);

  async function save() {
    setBusy(true);
    setFieldErr({});
    try {
      const r = await api.put<{ test: { ok: boolean; message: string } }>(`/api/credentials/${kind}`, { values });
      if (r.test.ok) toast.success(`${cdef.name} is connected`, { description: r.test.message });
      else toast.error("Saved, but the test failed", { description: `${r.test.message} — fix it and save again; nothing else in the product uses it until it passes.` });
      setValues({});
      onSaved();
    } catch (e) {
      const x = e as { message: string; fields?: Record<string, string>; hint?: string };
      setFieldErr(x.fields ?? {});
      toast.error(x.message, { description: x.hint });
    } finally {
      setBusy(false);
    }
  }

  if (!kind) return <Note tone="warn">This connection is set up in its own panel — use the button below to open it.</Note>;
  return (
    <div className="flex flex-col gap-3">
      {kinds.length > 1 && (
        <Segmented
          value={kind}
          onChange={(k) => {
            setKind(k);
            setValues({});
          }}
          options={kinds.map((k) => ({ value: k, label: CRED_BY_KIND[k].name, hint: CRED_BY_KIND[k].purpose }))}
        />
      )}
      {picked?.docs && (
        <p className="text-sm text-muted-foreground">
          Where to get it:{" "}
          <a className="underline" href={picked.docs} target="_blank" rel="noreferrer">
            {new URL(picked.docs).host} <ExternalLink className="inline size-3" />
          </a>
        </p>
      )}
      {cdef.fields.map((f) => (
        <Field key={f.key} label={`${f.label}${f.optional ? " (optional)" : ""}`} hint={f.help} error={fieldErr[f.key]}>
          <Input
            type={f.secret ? "password" : "text"}
            value={values[f.key] ?? ""}
            onChange={(e) => setValues({ ...values, [f.key]: e.target.value })}
            placeholder={f.placeholder}
            autoComplete="off"
            spellCheck={false}
            disabled={!data.canSave}
          />
        </Field>
      ))}
      <Button className="w-fit" onClick={() => void save()} loading={busy} disabled={!data.canSave}>
        <KeyRound /> Save &amp; test
      </Button>
      {!data.canSave && <p className="text-xs text-muted-foreground">Saving a credential needs the admin role on this brand.</p>}
      {conn === "windsor" && <WindsorSpend data={data} onSaved={onSaved} />}
    </div>
  );
}

/** Which Windsor accounts belong to this brand. Nothing outside this list is ever read. */
function WindsorSpend({ data, onSaved }: { data: StatusResp; onSaved: () => void }) {
  const has = data.cards.find((c) => c.key === "windsor")?.state !== "none";
  const accounts = useApi<WindsorAccounts>(has ? "/api/ads/windsor/accounts" : null);
  const [picked, setPicked] = React.useState<{ google_ads: string[]; facebook: string[] }>({
    google_ads: data.ads.windsor?.google_ads ?? [],
    facebook: data.ads.windsor?.facebook ?? [],
  });
  const [busy, setBusy] = React.useState(false);
  if (!has) return null;
  const w = accounts.data;
  async function save() {
    setBusy(true);
    try {
      await api.put("/api/ads/windsor/selection", picked);
      toast.success("Saved — only these accounts are ever read for this brand");
      onSaved();
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="mt-2 flex flex-col gap-2 rounded-xl border p-3">
      <p className="text-sm font-semibold">Which accounts belong to this brand?</p>
      {accounts.loading ? (
        <LoadingBlock rows={2} />
      ) : !w || !w.configured ? (
        <p className="text-sm text-muted-foreground">Save a working key first.</p>
      ) : (
        (["google_ads", "facebook"] as const).map((c) => {
          const acc = w[c];
          return (
            <div key={c}>
              <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">{c === "google_ads" ? "Google Ads" : "Meta Ads"}</p>
              {!acc.connected ? (
                <p className="text-sm text-muted-foreground">{acc.error}</p>
              ) : (
                <ul className="mt-1 flex max-h-40 flex-col gap-1 overflow-y-auto scrollbar-thin">
                  {acc.accounts.map((a) => (
                    <li key={a.id}>
                      <label className="flex items-center gap-2 rounded-lg px-1 py-1 text-sm hover:bg-muted">
                        <Checkbox
                          checked={picked[c].includes(a.id)}
                          onCheckedChange={(v) => setPicked((p) => ({ ...p, [c]: v === true ? [...new Set([...p[c], a.id])] : p[c].filter((x) => x !== a.id) }))}
                          disabled={!data.canSave}
                        />
                        <span className="min-w-0 flex-1 truncate">{a.name}</span>
                        <span className="tabular text-xs text-muted-foreground">{compact(a.spend90d)} · 90d</span>
                      </label>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          );
        })
      )}
      <Button size="sm" variant="outline" className="w-fit" onClick={() => void save()} loading={busy} disabled={!data.canSave}>
        <Download /> Save account selection
      </Button>
    </div>
  );
}

/* ──────────────────────────────── the dialog itself ──────────────────────────────── */

export function SetupDialog({
  card,
  data,
  open,
  onOpenChange,
  onSaved,
  onAsk,
  initialRoute,
}: {
  card: BoardCard;
  data: StatusResp;
  open: boolean;
  onOpenChange: (o: boolean) => void;
  onSaved: () => void;
  onAsk: () => void;
  /** Deep link target (e.g. the OAuth doctor sending someone to "the file export instead"). */
  initialRoute?: string | null;
}) {
  const routes = card.routes;
  // The parent remounts this dialog per connection (key={card.key}), so the default route is
  // picked once, on mount — no effect needed.
  const [route, setRoute] = React.useState<RouteKey>(
    routes.find((r) => r.key === initialRoute)?.key ?? routes.find((r) => r.best)?.key ?? routes[0].key,
  );
  const active = routes.find((r) => r.key === route) ?? routes[0];

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent wide title={`Set up ${card.title}`} description={`${card.what} ${card.unlocks}`}>
        <div className="flex flex-col gap-4">
          {card.fix && (
            <Note tone={card.state === "attention" ? "warn" : "info"}>
              <p className="font-semibold">{card.detail}</p>
              <p className="mt-0.5 text-muted-foreground">{card.fix}</p>
            </Note>
          )}
          {routes.length > 1 && (
            <div>
              <p className="mb-1.5 text-[11px] font-bold uppercase tracking-wider text-muted-foreground">Choose how you want to do it</p>
              <Segmented
                value={route}
                onChange={setRoute}
                options={routes.map((r) => ({ value: r.key, label: r.title, hint: r.effort, badge: r.best ? "recommended" : undefined }))}
              />
            </div>
          )}
          <div className="rounded-xl bg-muted/50 p-3 text-sm">
            <p>
              <b>What you need:</b> {active.needs}
            </p>
            <p className="mt-1 text-muted-foreground">
              <TriangleAlert className="mr-1 inline size-3.5" />
              <b>The catch:</b> {active.limits}
            </p>
          </div>

          {route === "file" && <FileRoute conn={card.key} />}
          {route === "datamanager" && <DataManagerRoute onAsk={onAsk} />}
          {route === "windsor" && <WindsorRoute data={data} onSaved={onSaved} forGoogleAudiences={card.key === "google_audiences"} />}
          {route === "meta_token" && (
            // The guided card (paste one token → pick the account → terms checked before the first
            // sync). Mounted through the same optional seam as the other siblings, so an older
            // build without the file falls back to the inline form rather than failing.
            <Optional
              dir="connect"
              file="meta-setup"
              name="MetaSetupCard"
              props={{ canSave: data.canSave, onSaved }}
              fallback={<MetaTokenRoute data={data} onSaved={onSaved} />}
            />
          )}
          {route === "oauth" && <OAuthRoute conn={card.key} />}
          {route === "key" && <KeyRoute conn={card.key} data={data} onSaved={onSaved} />}

          {route !== "file" && (
            <details className="rounded-xl border p-3">
              <summary className="cursor-pointer text-sm font-semibold">Already have the values? Paste them here instead</summary>
              <div className="mt-3">
                <SmartPaste data={data} focus={card.key} onSaved={onSaved} compact />
              </div>
            </details>
          )}

          <div className="flex flex-wrap items-center gap-2 border-t pt-3">
            <Button variant="outline" size="sm" onClick={onAsk}>
              <Send /> Ask someone else to do this
            </Button>
            {card.settingsHref && (
              <Button asChild variant="ghost" size="sm">
                <Link href={card.settingsHref}>
                  <Settings /> Expert screen
                </Link>
              </Button>
            )}
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
