"use client";
import * as React from "react";
import { toast } from "sonner";
import { Check, ChevronDown, Download, ExternalLink, Globe, KeyRound, Megaphone, Search, TriangleAlert } from "lucide-react";
import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox, Field, Input } from "@/components/ui/form";
import { api, useApi } from "@/lib/api";
import { ago, cn, compact, fmtInt } from "@/lib/utils";

/**
 * Windsor.ai — the primary way into Audience+, and deliberately the first thing on this page.
 *
 * WHY IT LEADS
 *   One API key covers four sources: Google Ads, Meta Ads, GA4 and Search Console. Every other route
 *   in the product costs more effort for less — a Google Cloud project, a developer token Google
 *   sunset in September 2026, an OAuth client, or a snippet on the client's website that in practice
 *   never gets deployed. So this card is the whole setup: paste a key, tick the brand's accounts,
 *   pull. Everything else on the page is an alternative for brands that will not use Windsor.
 *
 * WHAT IT CANNOT DO
 *   GA4 is aggregate. Recordings, heatmaps and attaching behaviour to a named lead need the Audience+
 *   tag, and the card says so rather than letting someone find out later.
 */

type Acc = { id: string; name: string; spend90d: number; size90d: number; sizeUnit: "spend" | "sessions" | "clicks" };
type Conn = { connected: boolean; error?: string; connectUrl?: string | null; accounts: Acc[] };
type ConnKey = "google_ads" | "facebook" | "googleanalytics4" | "searchconsole";
type AccResp = { configured: false } | ({ configured: true } & Record<ConnKey, Conn>);
type Pull = { at: string; rows: number; ok: boolean; message: string } | null;
type Status = {
  keySaved: boolean;
  /** brand = this brand's own credential · shared = the agency-wide store · env = server config */
  keySource: "brand" | "shared" | "env" | null;
  selected: Record<ConnKey, string[]>;
  counts: Record<string, number>;
  lastAdPull: Pull;
  lastSitePull: Pull;
};

const SOURCES: { key: ConnKey; label: string; icon: React.ComponentType<{ className?: string }>; gives: string }[] = [
  { key: "google_ads", label: "Google Ads", icon: Megaphone, gives: "Spend, clicks and campaign names — so cost per qualified lead is real money, not a platform estimate." },
  { key: "facebook", label: "Meta Ads", icon: Megaphone, gives: "The same for Facebook and Instagram campaigns." },
  { key: "googleanalytics4", label: "Google Analytics 4", icon: Globe, gives: "Sessions, channels, landing pages and demand by state — with nothing added to the client's website." },
  { key: "searchconsole", label: "Search Console", icon: Search, gives: "Search queries and positions, and brand demand separated from market demand." },
];
const UNIT: Record<Acc["sizeUnit"], string> = { spend: "spend · 90d", sessions: "sessions · 90d", clicks: "clicks · 90d" };
const EMPTY: Record<ConnKey, string[]> = { google_ads: [], facebook: [], googleanalytics4: [], searchconsole: [] };

function Step({ n, title, done, children }: { n: number; title: string; done?: boolean; children: React.ReactNode }) {
  return (
    <div className="flex gap-3">
      <span className={cn("mt-0.5 grid size-6 shrink-0 place-items-center rounded-full text-xs font-semibold",
        done ? "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300" : "bg-muted text-muted-foreground")}>
        {done ? <Check className="size-3.5" /> : n}
      </span>
      <div className="min-w-0 flex-1 space-y-2">
        <p className="text-sm font-semibold">{title}</p>
        {children}
      </div>
    </div>
  );
}

export function WindsorHub({ canSave }: { canSave: boolean }) {
  const accounts = useApi<AccResp>("/api/ads/windsor/accounts");
  const status = useApi<Status>("/api/windsor/status");
  const [key, setKey] = React.useState("");
  const [draft, setDraft] = React.useState<Record<ConnKey, string[]> | null>(null);
  const [busy, setBusy] = React.useState<"key" | "save" | "pull" | null>(null);
  const [showGives, setShowGives] = React.useState(false);

  // The ticks show the brand's saved selection until someone edits them, then the local draft.
  // Derived, not synced through an effect, so a slow /status response can never overwrite a choice
  // already made, and a card that rendered before /status arrived cannot save an empty selection.
  const selected = status.data?.selected;
  const picked = draft ?? selected ?? null;
  const nSel = picked ? Object.values(picked).reduce((a, b) => a + b.length, 0) : 0;
  const d = accounts.data;

  const toggle = (c: ConnKey, id: string, on: boolean) => {
    const cur = picked ?? EMPTY;
    setDraft({ ...cur, [c]: on ? [...new Set([...cur[c], id])] : cur[c].filter((x) => x !== id) });
  };

  const saveKey = async () => {
    setBusy("key");
    try {
      const r = await api.put<{ test: { ok: boolean; message: string } }>("/api/credentials/windsor", { values: { api_key: key.trim() } });
      if (r.test.ok) toast.success("Windsor.ai key saved", { description: r.test.message });
      else toast.error("Windsor rejected the key", { description: r.test.message });
      setKey("");
      status.reload();
      accounts.reload();
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy(null);
    }
  };

  const save = async () => {
    if (!picked) return;
    setBusy("save");
    try {
      await api.put("/api/windsor/selection", picked);
      toast.success(`${nSel} account(s) saved for this brand`);
      setDraft(null); // the server's answer becomes the source of truth again
      status.reload();
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy(null);
    }
  };

  const pull = async () => {
    setBusy("pull");
    try {
      const r = await api.post<{ ok: boolean; rows: number; messages: string[] }>("/api/windsor/pull", {});
      if (r.ok) toast.success(`${fmtInt(r.rows)} rows pulled`, { description: r.messages.slice(0, 3).join(" · ") });
      else toast.error("The pull had errors", { description: r.messages.join(" · ") });
      status.reload();
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy(null);
    }
  };

  const keySaved = !!status.data?.keySaved;
  const keySource = status.data?.keySource ?? null;
  const KEY_NOTE: Record<"brand" | "shared" | "env", string> = {
    brand: "Saved for this brand and encrypted. Audience+ tests it against Windsor before accepting it.",
    shared: "Using the shared agency key from this machine's connector store — nothing to paste. Pasting one above would override it for this brand only.",
    env: "Using the key from the server's own configuration. Pasting one above would override it for this brand only.",
  };
  const adRows = status.data?.counts.ad_rows ?? 0;
  const siteRows = status.data?.counts.site_rows ?? 0;
  const pulled = adRows + siteRows > 0;

  return (
    <Card className="border-primary/40">
      <CardHeader>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <CardTitle className="flex flex-wrap items-center gap-2">
            Start here — Windsor.ai
            {pulled ? <Badge variant="success">{compact(adRows + siteRows)} rows</Badge>
              : nSel > 0 ? <Badge variant="warning">ready to pull</Badge>
              : keySaved ? <Badge variant="info">key saved</Badge>
              : <Badge variant="muted">not set up</Badge>}
          </CardTitle>
          <a className="text-xs underline text-muted-foreground" href="https://onboard.windsor.ai/app/api-key" target="_blank" rel="noreferrer">
            Where to find the key <ExternalLink className="inline size-3" />
          </a>
        </div>
        <CardDescription>
          One API key covers <b>Google Ads, Meta Ads, Google Analytics 4 and Search Console</b>. It needs nothing installed
          on the client&apos;s website and no Google Cloud project — which is why it is the first thing to set up. Everything
          further down this page is an alternative for brands that won&apos;t use Windsor.
        </CardDescription>
      </CardHeader>

      <CardContent className="space-y-5">
        <Step n={1} title="Paste the Windsor.ai API key" done={keySaved}>
          <div className="flex flex-wrap items-end gap-2">
            <Field label={keySaved ? "Use a different key for this brand" : "API key"} className="min-w-64 flex-1">
              <Input type="password" value={key} onChange={(e) => setKey(e.target.value)} autoComplete="off"
                placeholder={keySaved ? "••••••••  (a key is already in use)" : "Paste the key from Windsor.ai"} />
            </Field>
            <Button variant="outline" onClick={saveKey} loading={busy === "key"} disabled={!canSave || !key.trim()}>
              <KeyRound /> {keySaved ? "Override" : "Save & test"}
            </Button>
          </div>
          {keySource && (
            <p className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
              <Badge variant={keySource === "brand" ? "success" : "info"}>
                {keySource === "brand" ? "this brand's key" : keySource === "shared" ? "shared agency key" : "server key"}
              </Badge>
              {KEY_NOTE[keySource]}
            </p>
          )}
        </Step>

        <Step n={2} title="Tick this brand's accounts" done={nSel > 0}>
          {!keySaved ? (
            <p className="text-sm text-muted-foreground">Add the key above and this brand&apos;s accounts appear here.</p>
          ) : accounts.error ? (
            // Listing the workspace's accounts needs the admin role. Without this branch a viewer or
            // analyst would sit on "Asking Windsor…" for ever with no idea why.
            <p className="flex items-start gap-2 rounded-xl border border-amber-500/30 bg-amber-500/5 p-3 text-sm">
              <TriangleAlert className="mt-0.5 size-4 shrink-0 text-amber-600" />
              <span>
                Couldn&apos;t list the Windsor accounts: {accounts.error.message}
                {" "}
                <button type="button" className="underline" onClick={accounts.reload}>Try again</button>
              </span>
            </p>
          ) : !d ? (
            <p className="text-sm text-muted-foreground">Asking Windsor what it can see…</p>
          ) : !d.configured ? (
            <p className="flex items-start gap-2 rounded-xl border border-amber-500/30 bg-amber-500/5 p-3 text-sm">
              <TriangleAlert className="mt-0.5 size-4 shrink-0 text-amber-600" />
              <span>Windsor has no key for this brand yet.</span>
            </p>
          ) : (
            <>
              <div className="grid gap-3 md:grid-cols-2">
                {SOURCES.map(({ key: k, label, icon: Icon }) => {
                  const conn = d[k];
                  const sel = picked?.[k] ?? [];
                  return (
                    <div key={k} className={cn("rounded-xl border p-3", sel.length && "border-primary/40 bg-primary/[0.03]")}>
                      <p className="mb-2 flex items-center gap-2 text-sm font-semibold">
                        <Icon className="size-3.5" /> {label}
                        {sel.length > 0 && <Badge variant="default">{sel.length}</Badge>}
                      </p>
                      {!conn.connected ? (
                        <p className="text-sm text-muted-foreground">
                          {conn.error}
                          {conn.connectUrl && <> · <a className="underline" href={conn.connectUrl} target="_blank" rel="noreferrer">connect it in Windsor <ExternalLink className="inline size-3" /></a></>}
                        </p>
                      ) : conn.accounts.length ? (
                        <ul className="max-h-48 space-y-1 overflow-y-auto scrollbar-thin">
                          {conn.accounts.map((a) => (
                            <li key={a.id}>
                              <label className="flex items-center gap-2 rounded-lg px-1 py-1 text-sm hover:bg-muted">
                                <Checkbox checked={sel.includes(a.id)} onCheckedChange={(v) => toggle(k, a.id, v === true)} disabled={!canSave} />
                                <span className="min-w-0 flex-1 truncate">{a.name}</span>
                                <span className="shrink-0 text-xs text-muted-foreground tabular">{compact(a.size90d)} {UNIT[a.sizeUnit]}</span>
                              </label>
                            </li>
                          ))}
                        </ul>
                      ) : (
                        <p className="text-sm text-muted-foreground">Nothing connected in Windsor for this source.</p>
                      )}
                    </div>
                  );
                })}
              </div>
              <p className="text-xs text-muted-foreground">
                <b>Tick only this brand&apos;s accounts.</b> Windsor returns every client in the workspace, and Audience+ reads
                only what is ticked here. If a brand has several GA4 properties for one website — one per product is common —
                tick just one: Audience+ detects the duplication and warns, but one property is cleaner than a warning.
              </p>
            </>
          )}
        </Step>

        <Step n={3} title="Pull the data" done={pulled}>
          <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted-foreground">
            <span>Ad performance: <b className="text-foreground tabular">{fmtInt(adRows)}</b> rows{status.data?.lastAdPull && <> · {ago(status.data.lastAdPull.at)}</>}</span>
            <span>Website &amp; search: <b className="text-foreground tabular">{fmtInt(siteRows)}</b> rows{status.data?.lastSitePull && <> · {ago(status.data.lastSitePull.at)}</>}</span>
          </div>
          {[status.data?.lastAdPull, status.data?.lastSitePull].map((p, i) =>
            p && !p.ok ? <p key={i} className="text-xs text-destructive">{p.message}</p> : null,
          )}
          <p className="text-xs text-muted-foreground">
            After the first pull this refreshes itself — nightly, and on start-up whenever what we hold is more than
            20 hours old.
          </p>
        </Step>

        <div>
          <button type="button" className="flex items-center gap-1 text-xs text-muted-foreground underline" onClick={() => setShowGives((o) => !o)}>
            <ChevronDown className={cn("size-3 transition-transform", showGives && "rotate-180")} />
            What each source gives you
          </button>
          {showGives && (
            <ul className="mt-2 space-y-1.5 rounded-xl border bg-muted/30 p-3 text-xs">
              {SOURCES.map(({ key: k, label, gives }) => (
                <li key={k}><b>{label}</b> — {gives}</li>
              ))}
              <li className="pt-1 text-muted-foreground">
                <b>What Windsor can&apos;t give you:</b> recordings, heatmaps and tying behaviour to a named lead. Those need the
                Audience+ tag on the brand&apos;s site — everything else in the product works without it.
              </li>
            </ul>
          )}
        </div>
      </CardContent>

      <CardFooter className="flex-wrap justify-end gap-2">
        <Button variant="outline" onClick={save} loading={busy === "save"} disabled={!canSave || !keySaved || !draft}>
          <Check /> Save selection
        </Button>
        <Button onClick={pull} loading={busy === "pull"} disabled={!canSave || nSel === 0}>
          <Download /> {pulled ? "Pull again" : "Pull the data"}
        </Button>
      </CardFooter>
    </Card>
  );
}
