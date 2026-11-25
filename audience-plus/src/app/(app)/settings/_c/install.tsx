"use client";
import * as React from "react";
import Link from "next/link";
import { Activity, Copy, ExternalLink, Radio } from "lucide-react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { EmptyState, ErrorState, LoadingBlock } from "@/components/ui/states";
import { useApi } from "@/lib/api";
import { ago } from "@/lib/utils";
import { copy } from "./domain";
import { NoTagPanel } from "@/components/install/no-tag-panel";
import type { SettingsData } from "./types";

type LiveApi = { events: { eventType: string; category: string; anonId: string; path: string | null; receivedAt: string }[]; counts: { last5m: number; last24h: number; visitors5m: number }; dropped?: Record<string, number> };

/** The snippet card on its own, so the setup wizard's "Put the tag live" step can show it too. */
export function SnippetCard({ data }: { data: SettingsData }) {
  const t = data.tenant;
  const [origin, setOrigin] = React.useState("");
  React.useEffect(() => setOrigin(window.location.origin), []);
  const base = t.cname_status === "verified" && t.cname_host ? `https://${t.cname_host}` : origin;
  const official = useApi<{ snippet: string }>("/api/ingest/snippet");
  const snippet = official.data?.snippet ?? `<script async src="${base}/s/${t.public_key}/sdk.js"></script>`;
  const webhook = `${origin}/api/ingest/webhook/{source}?key=${t.public_key}`;
  return (
    <Card>
      <CardHeader>
        <CardTitle>Install the SDK</CardTitle>
        <CardDescription>Paste once into the <code>&lt;head&gt;</code> of every page. It shows your consent banner and only tracks the categories you enabled — no redeploy needed to track something new.</CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        {official.loading && !official.data && <LoadingBlock rows={2} />}
        {official.error && !official.data && (
          <p className="rounded-xl bg-muted p-3 text-sm text-muted-foreground">
            Couldn&apos;t load the official snippet ({official.error.message}) — the one below is built from this brand&apos;s public key and works the same. Reload the page to try again.
          </p>
        )}
        <div className="relative rounded-xl bg-[#0d0b1a] p-4 pr-12 font-mono text-[12.5px] leading-relaxed text-violet-100">
          <code className="break-all">{snippet}</code>
          <button onClick={() => copy(snippet, "Snippet copied")} className="absolute right-3 top-3 rounded-lg p-1.5 text-violet-200 hover:bg-white/10" aria-label="Copy snippet"><Copy className="size-4" /></button>
        </div>
        {t.cname_status !== "verified" && (
          <p className="text-xs text-muted-foreground">
            The snippet points at this app until the tracking domain verifies. It still collects — the identity cookie is just not first-party yet.
          </p>
        )}
        <div className="text-sm text-muted-foreground">
          <p className="font-semibold text-foreground">Track anything declaratively</p>
          <pre className="mt-2 overflow-x-auto rounded-xl bg-muted p-3 text-xs">{`<button data-audience-event="callback_request">Call me back</button>
<form data-audience-lead-form> … </form>`}</pre>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button asChild variant="brand"><Link href={`/demo/${t.slug}`} target="_blank"><ExternalLink /> Open demo site</Link></Button>
          <Button variant="outline" onClick={() => copy(webhook, "Webhook URL copied")}><Copy /> Copy webhook URL</Button>
        </div>
        <p className="text-xs text-muted-foreground">Webhooks (WhatsApp, IVR, lead ads) are signed with <span className="font-mono">x-audience-signature: sha256=HMAC(body, secret)</span>. Secret: <button className="font-mono hover:text-primary" onClick={() => copy(t.webhook_secret, "Secret copied")}>{t.webhook_secret.slice(0, 10)}…</button></p>
      </CardContent>
    </Card>
  );
}

/** Live event feed — reused by the wizard to confirm the tag is actually reporting. */
export function LiveEventsCard() {
  const live = useApi<LiveApi>("/api/ingest/live", { poll: 5000 });
  return (
      <Card>
        <CardHeader className="flex-row items-start justify-between">
          <div>
            <CardTitle className="flex items-center gap-2"><Radio className="size-4 text-emerald-500" /> Live events</CardTitle>
            <CardDescription>Arrives within seconds of a page view on your site or the demo site.</CardDescription>
          </div>
          {live.data && <Badge variant={live.data.counts.last5m ? "success" : "muted"}><Activity />{live.data.counts.last5m} in 5 min</Badge>}
        </CardHeader>
        <CardContent>
          {live.loading && !live.data ? <LoadingBlock rows={5} /> : live.error && !live.data ? (
            live.error.status === 404 ? <EmptyState title="Live feed not available" body="The ingestion module isn't loaded in this build." /> : <ErrorState error={live.error} onRetry={live.reload} />
          ) : !live.data?.events.length ? (
            <EmptyState icon={Radio} title="Waiting for the first event" body="Open the demo site in another tab, accept the banner, and click around." />
          ) : (
            <>
              <ul className="max-h-[360px] divide-y overflow-y-auto scrollbar-thin">
                {live.data.events.map((e, i) => (
                  <li key={i} className="flex items-center gap-3 py-2 text-sm">
                    <Badge variant="outline" className="shrink-0">{e.category}</Badge>
                    <span className="font-mono text-xs font-semibold">{e.eventType}</span>
                    <span className="truncate text-xs text-muted-foreground">{e.path ?? ""}</span>
                    <span className="ml-auto shrink-0 text-xs text-muted-foreground">{ago(e.receivedAt)}</span>
                  </li>
                ))}
              </ul>
              {live.data.dropped && Object.keys(live.data.dropped).length > 0 && (
                <p className="mt-3 text-xs text-muted-foreground">Dropped by policy: {Object.entries(live.data.dropped).map(([k, v]) => `${k.replace(/_/g, " ")} ${v}`).join(" · ")}</p>
              )}
            </>
          )}
        </CardContent>
      </Card>
  );
}

export function InstallPanel({ data }: { data: SettingsData }) {
  return (
    <>
      <div className="grid gap-4 lg:grid-cols-2">
        <SnippetCard data={data} />
        <LiveEventsCard />
      </div>
      <section className="mt-6">
        <h2 className="font-display text-lg font-semibold">Can&apos;t add a script to the site?</h2>
        <p className="mb-3 max-w-3xl text-sm text-muted-foreground">
          Three ways round it, best first: deliver the same snippet through Google Tag Manager, import the customers and leads you already hold, or collect through your own edge. The last card is the honest list of what each one costs you.
        </p>
        <NoTagPanel />
      </section>
    </>
  );
}
