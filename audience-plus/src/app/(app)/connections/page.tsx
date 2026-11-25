"use client";
import * as React from "react";
import { toast } from "sonner";
import { ChevronDown, PlugZap, RefreshCw } from "lucide-react";
import { PageHeader } from "@/components/page-header";
import { Async, EmptyState, Skeleton } from "@/components/ui/states";
import { Button } from "@/components/ui/button";
import { api, useApi } from "@/lib/api";
import { cn } from "@/lib/utils";
import { useShell } from "@/components/shell/app-shell";
import { ConnectionCard, NextBest } from "./_c/board";
import { SmartPaste } from "./_c/smart-paste";
import { WindsorHub } from "./_c/windsor-hub";
import { SetupDialog } from "./_c/setup";
import { HandoffDialog } from "./_c/handoff";
import type { Card as BoardCard, RetestResp, StatusResp } from "./_c/types";

/**
 * Connection Manager — the friendly front door to everything Audience+ can connect to.
 *
 * SHAPE OF THIS PAGE (deliberate): Windsor.ai first and alone, then everything else folded away.
 * One Windsor key covers Google Ads, Meta, GA4 and Search Console, needs nothing on the client's
 * website and no Google Cloud project. Every other route costs more effort for less, and two of
 * them (the Google Ads developer token, legacy Customer Match) are closed to new integrations
 * altogether. Showing a dozen equal-looking cards made people pick a hard route first, so the hard
 * routes are now alternatives you open on purpose.
 *
 * Nothing here is a second source of truth: the board is composed from the same rows
 * Settings → Ad accounts and Settings → Credentials use, and every save goes to those same
 * APIs. What this screen adds is a route per platform that needs no developer account, a paste
 * box that identifies whatever someone was handed, a request you can send to whoever holds the
 * access, and one named next step.
 */
export default function ConnectionsPage() {
  const shell = useShell();
  const state = useApi<StatusResp>(shell.tenantId ? "/api/connect/status" : null);
  const [setup, setSetup] = React.useState<BoardCard | null>(null);
  const [ask, setAsk] = React.useState<BoardCard | null>(null);
  const [testing, setTesting] = React.useState(false);
  const [showAlts, setShowAlts] = React.useState(false);

  // Deep link: /connections?open=<connection>&route=<route> — how the OAuth doctor hands someone
  // over to the route that actually works. Read from the URL rather than useSearchParams so the
  // page needs no Suspense boundary; opened once, when the board first arrives.
  const [link, setLink] = React.useState<{ open: string | null; route: string | null }>({ open: null, route: null });
  React.useEffect(() => {
    const p = new URLSearchParams(window.location.search);
    setLink({ open: p.get("open"), route: p.get("route") });
  }, []);
  const opened = React.useRef(false);
  React.useEffect(() => {
    if (opened.current || !link.open || !state.data) return;
    const card = state.data.cards.find((c) => c.key === link.open);
    if (card) {
      opened.current = true;
      setSetup(card);
    }
  }, [link.open, state.data]);

  async function retest() {
    setTesting(true);
    try {
      const r = await api.post<RetestResp>("/api/connect/retest");
      state.setData(r);
      const failed = r.results.filter((x) => !x.ok);
      if (!r.results.length) toast.message("Nothing to test yet", { description: "Connect something first — start with the next step at the top." });
      else if (!failed.length) toast.success(`All ${r.results.length} tested and working`);
      else
        toast.error(`${failed.length} of ${r.results.length} failed`, {
          description: `${failed[0].title}: ${failed[0].message}`,
        });
    } catch (e) {
      toast.error((e as Error).message, { description: (e as { hint?: string }).hint });
    } finally {
      setTesting(false);
    }
  }

  if (!shell.tenantId)
    return <PageHeader title="Connections" description="Add a brand first, then connect its accounts." icon={PlugZap} accent="var(--m-settings)" />;

  return (
    <>
      <PageHeader
        title="Connections"
        description="Start with Windsor.ai: one API key brings in Google Ads, Meta, GA4 and Search Console, with nothing installed on the client's website. Everything else is an alternative for brands that won't use it."
        icon={PlugZap}
        accent="var(--m-settings)"
        actions={
          <Button variant="outline" onClick={() => void retest()} loading={testing} disabled={!state.data?.canSave}>
            <RefreshCw /> Re-test everything
          </Button>
        }
      />
      <Async state={state} loading={<Skeleton className="h-96 rounded-2xl" />}>
        {(d) => {
          // Windsor's own two cards are covered in full by the hub above; showing them again in the
          // alternatives list would offer the same job twice with different words.
          const alts = d.cards.filter((c) => c.key !== "windsor" && c.key !== "ga4_gsc");
          const altsWorking = alts.filter((c) => c.state === "connected").length;
          return (
          <div className="flex flex-col gap-5">
            {!d.canSave && (
              <p className="rounded-xl bg-muted p-3 text-sm text-muted-foreground">
                You can see every connection and check pasted values here. Saving one needs the admin role on this brand — the people who have it are on Settings → Team.
              </p>
            )}

            <WindsorHub canSave={d.canSave} />

            <div className="rounded-2xl border bg-card">
              <button type="button" onClick={() => setShowAlts((o) => !o)}
                className="flex w-full items-center justify-between gap-3 p-4 text-left">
                <span className="min-w-0">
                  <span className="flex items-center gap-2 font-display text-base">
                    Other ways to connect
                    <ChevronDown className={cn("size-4 transition-transform", showAlts && "rotate-180")} />
                  </span>
                  <span className="mt-0.5 block text-sm text-muted-foreground">
                    {altsWorking} of {alts.length} working · audience sync, AI models, market data, WhatsApp, the site tag and imports.
                    Only needed for things Windsor does not carry.
                  </span>
                </span>
              </button>
              {showAlts && (
                <div className="flex flex-col gap-5 border-t p-4">
                  <NextBest data={d} onOpen={setSetup} />
                  <SmartPaste data={d} onSaved={state.reload} />
                  {alts.length ? (
                    <div className="grid gap-4 xl:grid-cols-2">
                      {alts.map((c) => (
                        <ConnectionCard key={c.key} card={c} onOpen={setSetup} onAsk={setAsk} />
                      ))}
                    </div>
                  ) : (
                    <EmptyState title="No other connections to show" body="That shouldn't happen — reload the page." action={<Button onClick={state.reload}>Reload</Button>} />
                  )}
                </div>
              )}
            </div>
            {setup && (
              <SetupDialog
                key={setup.key}
                card={setup}
                data={d}
                initialRoute={setup.key === link.open ? link.route : null}
                open={!!setup}
                onOpenChange={(o) => !o && setSetup(null)}
                onSaved={state.reload}
                onAsk={() => {
                  setAsk(setup);
                  setSetup(null);
                }}
              />
            )}
            {ask && (
              <HandoffDialog
                key={ask.key}
                conn={ask.key}
                title={ask.title}
                open={!!ask}
                onOpenChange={(o) => !o && setAsk(null)}
                adAccountId={d.ads.meta?.adAccountId}
                customerId={d.ads.google?.customerId}
              />
            )}
          </div>
          );
        }}
      </Async>
    </>
  );
}
