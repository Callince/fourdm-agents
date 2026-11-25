"use client";
import * as React from "react";
import { toast } from "sonner";
import {
  AlertTriangle, Check, CircleSlash, Copy, Download, Loader2, Network, ServerCog, ShieldCheck, Tags, Upload, Users, X,
} from "lucide-react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Async, Skeleton } from "@/components/ui/states";
import { api, useApi, type ApiClientError } from "@/lib/api";
import { ago, cn, fmtInt } from "@/lib/utils";
import { ImportDialog } from "./import-dialog";
import { SAMPLE_CUSTOMERS, SAMPLE_LEADS } from "./csv-columns";

/**
 * "No site access" — the section of Settings → Install for brands that cannot (or will not) put a
 * script tag on their own website.
 *
 * It is deliberately arranged worst-effort-last: Google Tag Manager first, because most sites
 * already have it and it needs no developer at all; then imports, which need nothing from the site;
 * then the edge/proxy option; then the honest panel about what stops working.
 */

type Capability = { key: string; label: string; taglessOk: boolean; note: string; href: string };
type Mode = "sdk" | "gtm" | "none";

export type Setup = {
  modes: { key: Mode; label: string; body: string }[];
  state: {
    mode: Mode;
    tagless: boolean;
    works: Capability[];
    missing: Capability[];
    imported: { customers: number; leads: number; events: number; lastImportAt: string | null };
  };
  gtm: {
    tag: { name: string; html: string };
    steps: readonly { n: number; do: string }[];
    consent: {
      summary: string;
      withoutCmp: { title: string; body: string };
      withCmp: { title: string; body: string; types: string[]; optionalTypes: string[] };
      caveat: string;
    };
    container: { available: boolean; filename: string; href: string; importPath: string; basis: string; caveats: string[] };
  };
  edge: {
    proxyHost: string;
    snippet: string;
    worker: string;
    workerWithInject: string;
    nginx: string;
    cloudflare: { step: string; detail: string }[];
    warning: string;
    preferCname: string;
    verificationNote: string;
  };
  serverEvents: { url: string; signatureHeader: string; secretHint: string; maxEvents: number; backfillDays: number; example: unknown };
  csv: { customers: { header: string; maxRows: number }; leads: { header: string; maxRows: number } };
};

function copy(text: string, what = "Copied") {
  navigator.clipboard.writeText(text).then(() => toast.success(what), () => toast.error("Couldn't access the clipboard"));
}

function download(name: string, text: string, type = "text/plain") {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  a.click();
  URL.revokeObjectURL(url);
}

function CodeBlock({ code, label, language }: { code: string; label: string; language?: string }) {
  return (
    <div className="relative rounded-xl bg-[#0d0b1a] p-4 pr-12 font-mono text-[12px] leading-relaxed text-violet-100">
      {language && <span className="absolute right-12 top-3 text-[10px] uppercase tracking-wider text-violet-300/60">{language}</span>}
      <pre className="overflow-x-auto whitespace-pre-wrap break-all scrollbar-thin">{code}</pre>
      <button onClick={() => copy(code, `${label} copied`)} className="absolute right-3 top-3 rounded-lg p-1.5 text-violet-200 hover:bg-white/10" aria-label={`Copy ${label}`}>
        <Copy className="size-4" />
      </button>
    </div>
  );
}

// ───────────── mode ─────────────

export function ModeChooser({ d, reload }: { d: Setup; reload: () => void }) {
  const [busy, setBusy] = React.useState<Mode | null>(null);
  async function pick(mode: Mode) {
    setBusy(mode);
    try {
      await api.post("/api/ingest/import/setup", { mode });
      toast.success(mode === "none" ? "Switched to no-tag mode — setup will stop asking for a tracking domain" : "Collection mode saved");
      reload();
    } catch (e) {
      const err = e as ApiClientError;
      toast.error(err.message, { description: err.hint });
    } finally {
      setBusy(null);
    }
  }
  return (
    <Card>
      <CardHeader>
        <CardTitle>How can you get code onto the site?</CardTitle>
        <CardDescription>This changes what Audience+ asks you for and what it promises — not just the wording.</CardDescription>
      </CardHeader>
      <CardContent>
        <div className="grid gap-3 sm:grid-cols-3">
          {d.modes.map((m) => {
            const active = d.state.mode === m.key;
            return (
              <button
                key={m.key}
                onClick={() => pick(m.key)}
                disabled={!!busy}
                aria-pressed={active}
                className={cn(
                  "flex flex-col items-start gap-1.5 rounded-2xl border p-4 text-left transition",
                  active ? "border-primary bg-secondary shadow-sm" : "hover:bg-muted",
                )}
              >
                <span className="flex w-full items-center gap-2">
                  <span className={cn("grid size-5 shrink-0 place-items-center rounded-full", active ? "bg-primary text-white" : "border")}>
                    {busy === m.key ? <Loader2 className="size-3 animate-spin" /> : active ? <Check className="size-3" /> : null}
                  </span>
                  <span className="text-sm font-semibold">{m.label}</span>
                </span>
                <span className="text-xs text-muted-foreground">{m.body}</span>
              </button>
            );
          })}
        </div>
        {d.state.tagless && (
          <p className="mt-4 flex items-start gap-2 rounded-xl bg-amber-500/10 p-3 text-sm text-amber-800 dark:text-amber-300">
            <AlertTriangle className="mt-0.5 size-4 shrink-0" />
            No-tag mode is on. Setup will no longer ask you to verify a tracking domain, and the reports that need on-site events are marked rather than shown as empty. Everything below still works.
          </p>
        )}
      </CardContent>
    </Card>
  );
}

// ───────────── honest capability panel ─────────────

export function CapabilityPanel({ state }: { state: Setup["state"] }) {
  return (
    <Card>
      <CardHeader>
        <CardTitle>What you get, and what you don&apos;t</CardTitle>
        <CardDescription>With nothing running on your pages. No hedging — this is the whole list.</CardDescription>
      </CardHeader>
      <CardContent className="grid gap-5 lg:grid-cols-2">
        <div>
          <p className="mb-2 flex items-center gap-2 text-sm font-semibold"><Check className="size-4 text-emerald-500" /> Works without a tag</p>
          <ul className="flex flex-col gap-2">
            {state.works.map((c) => (
              <li key={c.key} className="rounded-xl border border-emerald-500/20 bg-emerald-500/5 p-3">
                <a href={c.href} className="text-sm font-semibold hover:text-primary">{c.label}</a>
                <p className="mt-0.5 text-xs text-muted-foreground">{c.note}</p>
              </li>
            ))}
          </ul>
        </div>
        <div>
          <p className="mb-2 flex items-center gap-2 text-sm font-semibold"><X className="size-4 text-rose-500" /> Does not work without a tag</p>
          <ul className="flex flex-col gap-2">
            {state.missing.map((c) => (
              <li key={c.key} className="rounded-xl border border-rose-500/20 bg-rose-500/5 p-3">
                <a href={c.href} className="text-sm font-semibold hover:text-primary">{c.label}</a>
                <p className="mt-0.5 text-xs text-muted-foreground">{c.note}</p>
              </li>
            ))}
          </ul>
        </div>
      </CardContent>
    </Card>
  );
}

// ───────────── GTM ─────────────

export function GtmCard({ gtm }: { gtm: Setup["gtm"] }) {
  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2"><Tags className="size-4 text-primary" /> Google Tag Manager</CardTitle>
        <CardDescription>
          If GTM is already on your site, this is the whole job — no developer, no deploy, and nothing is lost: the tag runs the same SDK, so every report works exactly as it would with the snippet in your <code>&lt;head&gt;</code>.
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        <div>
          <p className="mb-2 text-sm font-semibold">Paste this into a Custom HTML tag</p>
          <CodeBlock code={gtm.tag.html} label="GTM tag" language="html" />
        </div>
        <ol className="flex flex-col gap-1.5">
          {gtm.steps.map((s) => (
            <li key={s.n} className="flex gap-3 text-sm">
              <span className="grid size-5 shrink-0 place-items-center rounded-full bg-secondary text-[11px] font-bold">{s.n}</span>
              <span className="text-muted-foreground">{s.do}</span>
            </li>
          ))}
        </ol>

        <div className="rounded-xl border p-4">
          <p className="flex items-center gap-2 text-sm font-semibold"><Download className="size-4" /> Or import it instead of typing it</p>
          {gtm.container.available ? (
            <>
              <p className="mt-1 text-sm text-muted-foreground">{gtm.container.importPath}</p>
              <Button className="mt-3" variant="outline" asChild><a href={gtm.container.href} download={gtm.container.filename}><Download /> Download container file</a></Button>
              <details className="mt-3">
                <summary className="cursor-pointer text-xs font-semibold text-muted-foreground hover:text-foreground">What is in the file, and what we checked</summary>
                <p className="mt-2 text-xs text-muted-foreground">{gtm.container.basis}</p>
                <ul className="mt-2 flex list-disc flex-col gap-1 pl-4 text-xs text-muted-foreground">
                  {gtm.container.caveats.map((c) => <li key={c}>{c}</li>)}
                </ul>
                <p className="mt-2 text-xs text-muted-foreground">It carries your public site key and the collector host — both of which are visible in your page source once the tag is live — and no secrets.</p>
              </details>
            </>
          ) : (
            <p className="mt-1 flex items-start gap-2 text-sm text-muted-foreground">
              <AlertTriangle className="mt-0.5 size-4 shrink-0 text-amber-500" />
              The import file is unavailable in this build — we would rather ship nothing than a file that fails to import. Use the snippet and the steps above; they do exactly the same thing.
            </p>
          )}
        </div>

        <div className="rounded-xl bg-muted p-4">
          <p className="flex items-center gap-2 text-sm font-semibold"><ShieldCheck className="size-4" /> Consent Mode</p>
          <p className="mt-1 text-sm text-muted-foreground">{gtm.consent.summary}</p>
          <div className="mt-3 grid gap-3 sm:grid-cols-2">
            <div className="rounded-xl border bg-card p-3">
              <p className="text-sm font-semibold">{gtm.consent.withoutCmp.title}</p>
              <p className="mt-1 text-xs text-muted-foreground">{gtm.consent.withoutCmp.body}</p>
            </div>
            <div className="rounded-xl border bg-card p-3">
              <p className="text-sm font-semibold">{gtm.consent.withCmp.title}</p>
              <p className="mt-1 text-xs text-muted-foreground">{gtm.consent.withCmp.body}</p>
              <div className="mt-2 flex flex-wrap gap-1">
                {gtm.consent.withCmp.types.map((t) => <Badge key={t} variant="success">{t}</Badge>)}
                {gtm.consent.withCmp.optionalTypes.map((t) => <Badge key={t} variant="outline">{t} (optional)</Badge>)}
              </div>
            </div>
          </div>
          <p className="mt-3 flex items-start gap-2 text-xs text-muted-foreground">
            <AlertTriangle className="mt-0.5 size-3.5 shrink-0 text-amber-500" />{gtm.consent.caveat}
          </p>
        </div>
      </CardContent>
    </Card>
  );
}

// ───────────── imports ─────────────

export function ImportCard({ d, reload }: { d: Setup; reload: () => void }) {
  const [open, setOpen] = React.useState<null | "customers" | "leads">(null);
  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2"><Users className="size-4 text-primary" /> Import what you already have</CardTitle>
        <CardDescription>No tag, no DNS, no waiting. Contacts become visitors with consent records; enquiries go through the same scoring and routing as a web form.</CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        <div className="grid gap-3 sm:grid-cols-2">
          {([
            { k: "customers" as const, title: "Customers & contacts", body: "Segments and audience activation (file, Google, Meta) start working immediately.", header: d.csv.customers.header, sample: SAMPLE_CUSTOMERS, max: d.csv.customers.maxRows, n: d.state.imported.customers },
            { k: "leads" as const, title: "Leads", body: "Scored, deduped and routed to a dealer, exactly like a form submission.", header: d.csv.leads.header, sample: SAMPLE_LEADS, max: d.csv.leads.maxRows, n: d.state.imported.leads },
          ]).map((c) => (
            <div key={c.k} className="flex flex-col rounded-xl border p-4">
              <p className="text-sm font-semibold">{c.title}</p>
              <p className="mt-1 flex-1 text-xs text-muted-foreground">{c.body}</p>
              {c.n > 0 && <p className="mt-2 text-xs text-muted-foreground">{fmtInt(c.n)} imported so far{d.state.imported.lastImportAt ? ` · ${ago(d.state.imported.lastImportAt)}` : ""}</p>}
              <p className="mt-2 break-all font-mono text-[10px] text-muted-foreground">{c.header}</p>
              <div className="mt-3 flex flex-wrap gap-2">
                <Button size="sm" variant="brand" onClick={() => setOpen(c.k)}><Upload /> Import CSV</Button>
                <Button size="sm" variant="ghost" onClick={() => download(`audience-plus-${c.k}-template.csv`, c.sample, "text/csv")}>Template</Button>
              </div>
            </div>
          ))}
        </div>
        <p className="flex items-start gap-2 rounded-xl bg-muted p-3 text-xs text-muted-foreground">
          <ShieldCheck className="mt-0.5 size-3.5 shrink-0" />
          A marketing-consent column is required for customers, and a follow-up-consent column for leads. Rows that say no — or say nothing — still import and are still segmentable; they are simply never included in an ad upload, which is the same rule the live sync applies. Imported people are covered by erasure and retention exactly like collected ones.
        </p>
      </CardContent>
      {open && <ImportDialog kind={open} open onOpenChange={(o) => !o && setOpen(null)} onDone={reload} />}
    </Card>
  );
}

// ───────────── server-to-server ─────────────

function ServerEventsCard({ s }: { s: Setup["serverEvents"] }) {
  const example = JSON.stringify(s.example, null, 2);
  const curl = `curl -X POST '${s.url}' \\\n  -H 'content-type: application/json' \\\n  -H "x-audience-signature: sha256=$(printf '%s' \"$BODY\" | openssl dgst -sha256 -hmac \"$AUDIENCE_SECRET\" -r | cut -d' ' -f1)" \\\n  --data-raw \"$BODY\"`;
  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2"><ServerCog className="size-4 text-primary" /> Send events from your own backend</CardTitle>
        <CardDescription>
          Your CRM or server-rendered site posts what it already knows. Same category gate, same consent gate, same rollups as the browser path — plus idempotency keys, because a backend retries differently from a browser.
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-3">
        <CodeBlock code={`POST ${s.url}\n${s.signatureHeader}`} label="Endpoint" />
        <CodeBlock code={example} label="Example body" language="json" />
        <CodeBlock code={curl} label="curl" language="bash" />
        <ul className="flex list-disc flex-col gap-1 pl-4 text-xs text-muted-foreground">
          <li>Up to {fmtInt(s.maxEvents)} events per request; events may be backdated up to {s.backfillDays} days.</li>
          <li>A repeated <code>idempotency_key</code> returns <code>duplicate</code> and changes nothing.</li>
          <li>An event for someone with no analytics consent is <strong>dropped, not stored</strong>. Send <code>consent.analytics: true</code> with the event to record the grant, or record it first — and <code>false</code> always wins over an older grant.</li>
          <li>Signed with this brand&apos;s webhook secret ({s.secretHint}) — the same secret the WhatsApp, IVR and lead-ads webhooks use. Find it in Settings → Install.</li>
        </ul>
      </CardContent>
    </Card>
  );
}

// ───────────── edge / proxy ─────────────

function EdgeCard({ e }: { e: Setup["edge"] }) {
  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2"><Network className="size-4 text-primary" /> Collect through your own edge</CardTitle>
        <CardDescription>For teams who control DNS or a CDN but not the page.</CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        <p className="flex items-start gap-2 rounded-xl bg-amber-500/10 p-3 text-sm text-amber-800 dark:text-amber-300">
          <CircleSlash className="mt-0.5 size-4 shrink-0" />{e.warning}
        </p>
        <p className="rounded-xl bg-muted p-3 text-sm text-muted-foreground">{e.preferCname}</p>
        <Tabs defaultValue="worker">
          <TabsList>
            <TabsTrigger value="worker">Worker (collector only)</TabsTrigger>
            <TabsTrigger value="inject">Worker + edge include</TabsTrigger>
            <TabsTrigger value="nginx">nginx</TabsTrigger>
            <TabsTrigger value="rules">Cloudflare steps</TabsTrigger>
          </TabsList>
          <TabsContent value="worker">
            <p className="mb-2 text-sm text-muted-foreground">Serves the collector on <code>{e.proxyHost}</code> so the identity cookie is first-party. You still need the tag (or GTM) on the page — use this snippet, which points at your proxy:</p>
            <CodeBlock code={e.snippet} label="Proxy snippet" language="html" />
            <div className="mt-3"><CodeBlock code={e.worker} label="Worker" language="javascript" /></div>
          </TabsContent>
          <TabsContent value="inject">
            <p className="mb-2 text-sm text-muted-foreground">Sits in front of the website itself and injects the snippet into every HTML response. This is the only variant that truly needs nothing from your site&apos;s code — and it means your pages route through this Worker.</p>
            <CodeBlock code={e.workerWithInject} label="Worker" language="javascript" />
          </TabsContent>
          <TabsContent value="nginx"><CodeBlock code={e.nginx} label="nginx config" language="nginx" /></TabsContent>
          <TabsContent value="rules">
            <ol className="flex flex-col gap-2">
              {e.cloudflare.map((r, i) => (
                <li key={r.step} className="flex gap-3 text-sm">
                  <span className="grid size-5 shrink-0 place-items-center rounded-full bg-secondary text-[11px] font-bold">{i + 1}</span>
                  <span><span className="font-semibold">{r.step}</span> — <span className="text-muted-foreground">{r.detail}</span></span>
                </li>
              ))}
            </ol>
          </TabsContent>
        </Tabs>
        <p className="text-xs text-muted-foreground">{e.verificationNote}</p>
      </CardContent>
    </Card>
  );
}

// ───────────── section ─────────────

export function NoTagPanel() {
  const state = useApi<Setup>("/api/ingest/import/setup");
  return (
    <Async state={state} loading={<Skeleton className="h-96 rounded-2xl" />}>
      {(d) => (
        <div className="flex flex-col gap-4">
          <ModeChooser d={d} reload={state.reload} />
          <GtmCard gtm={d.gtm} />
          <ImportCard d={d} reload={state.reload} />
          <ServerEventsCard s={d.serverEvents} />
          <EdgeCard e={d.edge} />
          <CapabilityPanel state={d.state} />
        </div>
      )}
    </Async>
  );
}
