"use client";
import * as React from "react";
import { Mail, MessageCircle, ShieldAlert } from "lucide-react";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/form";
import { LoadingBlock, ErrorState } from "@/components/ui/states";
import { api } from "@/lib/api";
import { CopyButton, Note } from "./bits";
import type { ConnKey, Handoff } from "./types";

/**
 * Most brands don't hold their own ad access — an agency or an ad-ops person does. This writes
 * the request for them in plain language, including a line telling them not to send passwords,
 * and hands it to the user's own email or WhatsApp. Audience+ never sends the message itself.
 */
export function HandoffDialog({
  conn,
  title,
  open,
  onOpenChange,
  adAccountId,
  customerId,
}: {
  conn: ConnKey;
  title: string;
  open: boolean;
  onOpenChange: (o: boolean) => void;
  adAccountId?: string;
  customerId?: string;
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent wide title={`Ask someone else to set up ${title}`} description="Send this to whoever holds the access — your agency, the brand's ad-ops person or your WhatsApp provider. Nothing is emailed by Audience+; you send it yourself.">
        {open && <HandoffBody conn={conn} adAccountId={adAccountId} customerId={customerId} />}
      </DialogContent>
    </Dialog>
  );
}

/** Mounted only while the dialog is open, so the request is fetched once, on mount. */
function HandoffBody({ conn, adAccountId, customerId }: { conn: ConnKey; adAccountId?: string; customerId?: string }) {
  const [data, setData] = React.useState<Handoff | null>(null);
  const [error, setError] = React.useState<string | null>(null);
  React.useEffect(() => {
    let alive = true;
    api
      .post<Handoff>("/api/connect/handoff", { conn, adAccountId, customerId })
      .then((d) => alive && setData(d))
      .catch((e) => alive && setError((e as Error).message));
    return () => {
      alive = false;
    };
  }, [conn, adAccountId, customerId]);
  return (
    <>
      {error ? (
          <ErrorState error={error} />
        ) : !data ? (
          <LoadingBlock rows={4} />
        ) : (
          <div className="flex flex-col gap-4">
            <div>
              <p className="text-[11px] font-bold uppercase tracking-wider text-muted-foreground">Subject</p>
              <p className="mt-0.5 text-sm font-semibold">{data.subject}</p>
            </div>
            <div>
              <p className="text-[11px] font-bold uppercase tracking-wider text-muted-foreground">What you&apos;re asking for</p>
              <ol className="mt-1 flex flex-col gap-1 text-sm">
                {data.asks.map((a, i) => (
                  <li key={i} className="flex gap-2">
                    <span className="font-semibold text-muted-foreground">{i + 1}.</span>
                    <span>{a}</span>
                  </li>
                ))}
              </ol>
            </div>
            <Note tone="warn">
              <p className="flex items-center gap-1.5 font-semibold">
                <ShieldAlert className="size-4" /> The safety line included in the message
              </p>
              <p className="mt-0.5 text-muted-foreground">{data.safetyLine}</p>
            </Note>
            <div>
              <p className="text-[11px] font-bold uppercase tracking-wider text-muted-foreground">The whole message</p>
              <Textarea readOnly value={data.body} className="mt-1 min-h-[220px] font-mono text-xs" aria-label="Request message" />
            </div>
            <div className="flex flex-wrap gap-2">
              <CopyButton text={`${data.subject}\n\n${data.body}`} label="Copy subject and message" what="Message copied" />
              <Button asChild variant="outline" size="sm">
                <a href={data.mailto}>
                  <Mail /> Open in email
                </a>
              </Button>
              <Button asChild variant="outline" size="sm">
                <a href={data.whatsappUrl} target="_blank" rel="noreferrer">
                  <MessageCircle /> Send on WhatsApp
                </a>
              </Button>
            </div>
            <p className="text-xs text-muted-foreground">
              When they reply, paste whatever they send into <b>Paste anything you were given</b> — it sorts the values out for you, whichever order they arrive in.
            </p>
          </div>
        )}
    </>
  );
}
