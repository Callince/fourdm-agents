"use client";
import * as React from "react";
import { toast } from "sonner";
import { CheckCircle2, Copy, Globe, RefreshCw, ServerCrash, TriangleAlert, XCircle } from "lucide-react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/table";
import { api } from "@/lib/api";
import { ago } from "@/lib/utils";
import type { SettingsData } from "./types";

export function copy(text: string, what = "Copied") {
  navigator.clipboard.writeText(text).then(() => toast.success(what), () => toast.error("Couldn't access the clipboard"));
}

type VerifyResult = { status: string; detail: string; code?: string; owner?: "you" | "customer"; placeholder?: boolean };

export function DomainPanel({ data, onChange, optional }: { data: SettingsData; onChange: () => void; optional?: boolean }) {
  const t = data.tenant;
  const [busy, setBusy] = React.useState(false);
  const [result, setResult] = React.useState<VerifyResult | null>(null);
  async function verify() {
    setBusy(true);
    try {
      const r = await api.post<VerifyResult>("/api/settings/domain/verify");
      setResult(r);
      if (r.status === "verified") toast.success("Domain verified — the identity cookie is now first-party");
      else if (r.owner === "you") toast.error("Audience+ isn't ready to receive this yet", { description: r.detail });
      else toast.error("Not verified yet", { description: r.detail });
      onChange();
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  async function testMode() {
    try {
      await api.post("/api/settings/domain/test-mode");
      toast.message("Setup can continue", { description: "On-site tracking stays limited to this app's demo site. Imports, webhooks, leads and outcomes all work — come back here whenever DNS access turns up." });
      onChange();
    } catch (e) {
      toast.error((e as Error).message);
    }
  }
  const status = result?.status ?? t.cname_status;
  const detail = result?.detail ?? t.cname_detail;
  const host = t.cname_host ?? (t.domain ? `id.${t.domain}` : null);
  const ourProblem = result?.owner === "you" && status !== "verified";
  const canChooseTestMode = status !== "verified" && !t.settings.test_mode && !t.is_demo;
  return (
    <Card>
      <CardHeader>
        <div className="flex flex-wrap items-center gap-2">
          <CardTitle>First-party tracking domain</CardTitle>
          {status === "verified" ? <Badge variant="success"><CheckCircle2 />Verified</Badge> : status === "failed" ? <Badge variant="danger"><XCircle />Not verified</Badge> : <Badge variant="warning">Pending</Badge>}
          {optional && status !== "verified" && <Badge variant="muted">Optional</Badge>}
          {t.settings.test_mode && status !== "verified" && <Badge variant="warning"><TriangleAlert />Test mode</Badge>}
        </div>
        <CardDescription>
          Audience+ sets the identity cookie from <b>your</b> subdomain with a server-side Set-Cookie header — that is what survives Safari&apos;s cap on script-set cookies.{" "}
          {optional
            ? "It is worth doing eventually, and nothing in setup waits for it."
            : "It is the only step that needs someone with DNS access: if that isn't you, continue in test mode and send the record on."}
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        {!host ? (
          <p className="text-sm text-muted-foreground">
            This brand has no website domain yet, so there is no tracking subdomain to verify. Add the domain in <b>Brand details</b> if
            you want first-party tracking — or continue in test mode and carry on with setup; imported leads, dealer outcomes and
            reports don&apos;t need it.
          </p>
        ) : (
          <>
            <div className="rounded-xl border">
              <Table>
                <THead><TR><TH>Type</TH><TH>Name / host</TH><TH>Value / target</TH><TH>TTL</TH></TR></THead>
                <TBody>
                  <TR>
                    <TD><Badge variant="outline">CNAME</Badge></TD>
                    <TD className="font-mono text-xs"><button className="inline-flex items-center gap-1.5 hover:text-primary" onClick={() => copy(host.split(".")[0], "Host copied")}>{host.split(".")[0]} <Copy className="size-3" /></button><span className="block text-muted-foreground">({host})</span></TD>
                    <TD className="font-mono text-xs"><button className="inline-flex items-center gap-1.5 hover:text-primary" onClick={() => copy(data.cnameTarget, "Target copied")}>{data.cnameTarget} <Copy className="size-3" /></button></TD>
                    <TD className="text-xs">300</TD>
                  </TR>
                </TBody>
              </Table>
            </div>
            <p className="text-xs text-muted-foreground">Add this at your DNS provider (GoDaddy, Cloudflare, Route 53…). With Cloudflare, set the record to <b>DNS only</b> (grey cloud), not proxied.</p>
            {detail && (
              <div className={`flex items-start gap-2 rounded-xl p-3 text-sm ${status === "verified" ? "bg-emerald-500/10" : ourProblem ? "border border-amber-500/30 bg-amber-500/5" : "bg-muted"}`}>
                {ourProblem ? <ServerCrash className="mt-0.5 size-4 shrink-0 text-amber-500" /> : <Globe className="mt-0.5 size-4 shrink-0 text-muted-foreground" />}
                <span>
                  {ourProblem && <b className="block">This one is on the Audience+ deployment, not on your DNS.</b>}
                  {detail}
                  {t.cname_checked_at && !result ? <span className="text-muted-foreground"> · checked {ago(t.cname_checked_at)}</span> : null}
                </span>
              </div>
            )}
          </>
        )}
        {/* The escape hatch lives outside the `host` branch on purpose: a brand with no domain is
            exactly when it is needed, and hiding it there was the wizard's one true dead end. */}
        <div className="flex flex-wrap gap-2">
          {host && <Button onClick={verify} loading={busy} disabled={t.is_demo}><RefreshCw /> Verify DNS now</Button>}
          {canChooseTestMode && (
            <Button variant={host ? "outline" : "brand"} onClick={testMode}>Continue without a tracking domain</Button>
          )}
        </div>
        {t.settings.test_mode && status !== "verified" && (
          <p className="flex items-start gap-2 rounded-xl border border-amber-500/30 bg-amber-500/5 p-3 text-sm">
            <TriangleAlert className="mt-0.5 size-4 shrink-0 text-amber-500" />
            Test mode: on-site events are only accepted from this app&apos;s demo site, so real visitors aren&apos;t tracked until the record
            above verifies. Everything that doesn&apos;t come from the website — imported leads and customers, webhooks, dealer outcomes,
            reports — works normally.
          </p>
        )}
      </CardContent>
    </Card>
  );
}
