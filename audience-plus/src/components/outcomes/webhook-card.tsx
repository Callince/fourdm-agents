"use client";
import * as React from "react";
import { Copy, Eye, Webhook } from "lucide-react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Async, LoadingBlock } from "@/components/ui/states";
import { useApi } from "@/lib/api";
import { copyText } from "./dealer-links";

type WebhookInfo = {
  url: string; publicKey: string; signatureHeader: string; secret: string | null; secretHint: string; canReveal: boolean; maxBatch: number;
  fields: { name: string; required: boolean; note: string }[]; sample: unknown[]; curl: string; response: unknown;
};

function Code({ children, copy }: { children: string; copy?: string }) {
  return (
    <div className="relative">
      <pre className="max-h-72 overflow-auto rounded-xl border bg-muted/40 p-3 pr-12 font-mono text-[12px] leading-relaxed whitespace-pre-wrap break-all">{children}</pre>
      <Button size="icon" variant="ghost" className="absolute right-1.5 top-1.5" aria-label="Copy" onClick={() => copyText(copy ?? children, "Copied text")}><Copy /></Button>
    </div>
  );
}

/** DMS / CRM webhook setup: URL, signing, sample payload, curl. */
export function WebhookCard() {
  const [reveal, setReveal] = React.useState(false);
  const s = useApi<WebhookInfo>(`/api/outcomes/webhook${reveal ? "?reveal=1" : ""}`);
  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2"><Webhook className="size-4 text-m-leads" />DMS / CRM webhook</CardTitle>
        <CardDescription>Push invoices, bookings and lost enquiries from your DMS. Each row is matched to a lead by lead id, then phone, then email; unmatched rows wait in the inbox.</CardDescription>
      </CardHeader>
      <CardContent>
        <Async state={s} loading={<LoadingBlock rows={5} />}>
          {(d) => (
            <div className="flex flex-col gap-4 text-sm">
              <div>
                <p className="mb-1 font-semibold">Endpoint <span className="font-normal text-muted-foreground">— POST, JSON, up to {d.maxBatch} rows per call</span></p>
                <Code>{d.url}</Code>
              </div>
              <div>
                <p className="mb-1 font-semibold">Signature</p>
                <p className="text-muted-foreground">Send <code className="rounded bg-muted px-1 font-mono text-[12px]">x-audience-signature: sha256=&lt;hex&gt;</code> — the HMAC-SHA256 of the exact raw body, keyed with the brand&apos;s webhook secret.</p>
                <div className="mt-2 flex flex-wrap items-center gap-2">
                  <code className="rounded-lg border bg-muted/40 px-2 py-1 font-mono text-[12px]">{d.secret ?? d.secretHint}</code>
                  {d.secret ? (
                    <Button size="sm" variant="ghost" onClick={() => copyText(d.secret!, "Secret")}><Copy />Copy secret</Button>
                  ) : d.canReveal ? (
                    <Button size="sm" variant="outline" onClick={() => setReveal(true)}><Eye />Reveal (logged)</Button>
                  ) : (
                    <span className="text-xs text-muted-foreground">Ask a brand admin for the secret.</span>
                  )}
                </div>
              </div>
              <div>
                <p className="mb-1 font-semibold">Fields</p>
                <ul className="grid gap-1 sm:grid-cols-2">
                  {d.fields.map((f) => (
                    <li key={f.name} className="rounded-lg border px-2.5 py-1.5">
                      <code className="font-mono text-[12px] font-semibold">{f.name}</code>{f.required && <span className="ml-1 text-[11px] text-rose-600">required</span>}
                      <p className="text-xs text-muted-foreground">{f.note}</p>
                    </li>
                  ))}
                </ul>
              </div>
              <div>
                <p className="mb-1 font-semibold">Sample body</p>
                <Code>{JSON.stringify({ outcomes: d.sample }, null, 2)}</Code>
              </div>
              <div>
                <p className="mb-1 font-semibold">Try it with curl</p>
                <Code>{d.curl}</Code>
              </div>
              <div>
                <p className="mb-1 font-semibold">Response</p>
                <p className="mb-1 text-muted-foreground">One result per row: <b>matched</b>, <b>unmatched</b> (kept in the inbox), <b>duplicate</b> (same external_id seen before — safe to retry) or <b>invalid</b> (with a message).</p>
                <Code>{JSON.stringify(d.response, null, 2)}</Code>
              </div>
            </div>
          )}
        </Async>
      </CardContent>
    </Card>
  );
}
