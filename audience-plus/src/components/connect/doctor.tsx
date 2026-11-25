"use client";
import * as React from "react";
import {
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
  ChevronDown,
  Copy,
  ExternalLink,
  Link2,
  MinusCircle,
  RefreshCw,
  ShieldCheck,
  Stethoscope,
  XCircle,
} from "lucide-react";
import { toast } from "sonner";
import { api, useApi, type ApiClientError } from "@/lib/api";
import { cn } from "@/lib/utils";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Field, Input } from "@/components/ui/form";
import { Async, EmptyState, ErrorState, LoadingBlock } from "@/components/ui/states";
import type { Check, CheckState, Diagnosis, RedirectDiff } from "@/server/connect/diagnose/types";

/**
 * OAuth doctor. Mounted by the Connection Manager for each platform; safe to render when
 * nothing is configured (the common case), where every check reads "not set up yet" with the
 * first step. No token, secret or key ever reaches this component — the API strips them.
 */

const STATE_UI: Record<CheckState, { icon: React.ComponentType<{ className?: string }>; badge: "success" | "danger" | "warning" | "muted"; tone: string; word: string }> = {
  pass: { icon: CheckCircle2, badge: "success", tone: "text-emerald-600 dark:text-emerald-400", word: "Fine" },
  fail: { icon: XCircle, badge: "danger", tone: "text-rose-600 dark:text-rose-400", word: "Needs fixing" },
  warn: { icon: AlertTriangle, badge: "warning", tone: "text-amber-600 dark:text-amber-400", word: "Check this" },
  skip: { icon: MinusCircle, badge: "muted", tone: "text-muted-foreground", word: "Not set up yet" },
};

async function copy(value: string, what: string) {
  try {
    await navigator.clipboard.writeText(value);
    toast.success(`${what} copied`);
  } catch {
    toast.error("Couldn't copy — select the text and copy it by hand");
  }
}

function CopyRow({ label, value }: { label: string; value: string }) {
  return (
    <div className="mt-3 rounded-xl border bg-muted/40 p-3">
      <p className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">{label}</p>
      <div className="mt-1.5 flex items-start gap-2">
        <code className="min-w-0 flex-1 break-all font-mono text-[12px] leading-relaxed">{value}</code>
        <Button size="sm" variant="outline" onClick={() => copy(value, label)} aria-label={`Copy ${label}`}>
          <Copy /> Copy
        </Button>
      </div>
    </div>
  );
}

function CheckRow({ c, index, defaultOpen }: { c: Check; index: number; defaultOpen: boolean }) {
  const [open, setOpen] = React.useState(defaultOpen);
  const ui = STATE_UI[c.state];
  const Icon = ui.icon;
  const expandable = c.fix.length > 0 || !!c.copy || !!c.docsUrl;
  return (
    <li className="border-b last:border-b-0">
      <div className="flex items-start gap-3 p-4">
        <span className="mt-0.5 flex shrink-0 items-center gap-1.5">
          <span className="tabular w-4 text-right text-xs font-semibold text-muted-foreground">{index}</span>
          <Icon className={cn("size-4.5", ui.tone)} />
        </span>
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <p className="font-display text-sm font-semibold">{c.title}</p>
            <Badge variant={ui.badge}>{ui.word}</Badge>
            {c.evidence && <span className="font-mono text-[11px] text-muted-foreground">{c.evidence}</span>}
          </div>
          <p className="mt-1 text-sm text-muted-foreground">{c.detail}</p>

          {expandable && (
            <button
              type="button"
              onClick={() => setOpen((o) => !o)}
              aria-expanded={open}
              className="mt-2 inline-flex cursor-pointer items-center gap-1 rounded-lg text-[13px] font-semibold text-primary hover:underline"
            >
              {open ? "Hide" : c.state === "pass" ? "Details" : `How to fix${c.fix.length ? ` (${c.fix.length} step${c.fix.length > 1 ? "s" : ""})` : ""}`}
              <ChevronDown className={cn("size-3.5 transition-transform", open && "rotate-180")} />
            </button>
          )}

          {open && (
            <div className="mt-2">
              {c.fix.length > 0 && (
                <ol className="ml-4 list-decimal space-y-1.5 text-sm text-muted-foreground marker:font-semibold marker:text-foreground/70">
                  {c.fix.map((f, i) => (
                    <li key={i} className="pl-1 leading-relaxed">
                      {f}
                    </li>
                  ))}
                </ol>
              )}
              {c.copy && <CopyRow label={c.copy.label} value={c.copy.value} />}
              {c.docsUrl && (
                <a href={c.docsUrl} target="_blank" rel="noreferrer" className="mt-3 inline-flex items-center gap-1.5 text-[13px] font-semibold text-primary hover:underline">
                  Open the official page <ExternalLink className="size-3.5" />
                </a>
              )}
            </div>
          )}
        </div>
      </div>
    </li>
  );
}

function VerdictBanner({ d, platform }: { d: Diagnosis; platform: "google" | "meta" }) {
  const v = d.verdict;
  const tone = v.readyToSync
    ? "border-emerald-500/30 bg-emerald-500/[0.07]"
    : v.blocked
      ? "border-rose-500/30 bg-rose-500/[0.07]"
      : "border-amber-500/30 bg-amber-500/[0.07]";
  const Icon = v.readyToSync ? ShieldCheck : v.blocked ? XCircle : AlertTriangle;
  const iconTone = v.readyToSync ? "text-emerald-600 dark:text-emerald-400" : v.blocked ? "text-rose-600 dark:text-rose-400" : "text-amber-600 dark:text-amber-400";
  return (
    <div className={cn("rounded-2xl border p-4 sm:p-5", tone)} role={v.blocked ? "alert" : undefined}>
      <div className="flex items-start gap-3">
        <Icon className={cn("mt-0.5 size-5 shrink-0", iconTone)} />
        <div className="min-w-0 flex-1">
          <p className="font-display text-base font-semibold">{v.headline}</p>
          <p className="mt-1 text-sm text-muted-foreground">{v.nextAction}</p>
          <div className="mt-3 flex flex-wrap items-center gap-1.5">
            <Badge variant="success">{v.counts.pass} fine</Badge>
            {v.counts.fail > 0 && <Badge variant="danger">{v.counts.fail} to fix</Badge>}
            {v.counts.warn > 0 && <Badge variant="warning">{v.counts.warn} to check</Badge>}
            {v.counts.skip > 0 && <Badge variant="muted">{v.counts.skip} not set up</Badge>}
            <Badge variant="outline">{platform === "google" ? "Google Ads" : "Meta"}</Badge>
          </div>
          {v.easierRoute && (
            <div className="mt-4 rounded-xl border border-border bg-card p-3">
              <p className="text-sm font-semibold">There is an easier route</p>
              <p className="mt-0.5 text-sm text-muted-foreground">{v.easierRoute.why}</p>
              <Button asChild size="sm" className="mt-2.5">
                <a href={v.easierRoute.href}>
                  {v.easierRoute.label} <ArrowRight />
                </a>
              </Button>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

function RedirectTool({ platform, expected }: { platform: "google" | "meta"; expected: string }) {
  const [value, setValue] = React.useState("");
  const [busy, setBusy] = React.useState(false);
  const [result, setResult] = React.useState<RedirectDiff | null>(null);
  const [error, setError] = React.useState<ApiClientError | null>(null);

  const run = async () => {
    setBusy(true);
    setError(null);
    try {
      setResult(await api.post<RedirectDiff>("/api/connect/diagnose/redirect-uri", { platform, registered: value }));
    } catch (e) {
      setError(e as ApiClientError);
      setResult(null);
    } finally {
      setBusy(false);
    }
  };

  const real = result?.issues.filter((i) => !i.equivalent) ?? [];

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <Link2 className="size-4 text-muted-foreground" /> Compare the redirect URI
        </CardTitle>
        <p className="text-sm text-muted-foreground">
          The number-one reason an OAuth setup fails. Paste what the{" "}
          {platform === "google" ? "Google Cloud console has under Authorised redirect URIs" : "Meta app has under Valid OAuth Redirect URIs"} and this compares it character by character.
        </p>
      </CardHeader>
      <CardContent className="space-y-3">
        <CopyRow label="What Audience+ sends" value={expected} />
        <Field label="What you registered">
          <Input
            value={value}
            onChange={(e) => setValue(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && value.trim() && !busy) void run();
            }}
            placeholder="https://…/api/oauth/google/callback"
            spellCheck={false}
            autoCapitalize="off"
            autoCorrect="off"
            inputMode="url"
          />
        </Field>
        <Button onClick={run} loading={busy} disabled={!value.trim()} className="w-full sm:w-auto">
          Compare
        </Button>

        {error && <ErrorState error={error} onRetry={run} compact />}

        {result && (
          <div className="space-y-3">
            <div className="flex flex-wrap items-center gap-2">
              {result.match === "exact" ? (
                <Badge variant="success">Identical</Badge>
              ) : result.match === "equivalent" ? (
                <Badge variant="info">Treated as the same</Badge>
              ) : (
                <Badge variant="danger">{real.length} real difference{real.length === 1 ? "" : "s"}</Badge>
              )}
              <span className="text-sm text-muted-foreground">{result.note}</span>
            </div>

            <div className="overflow-x-auto rounded-xl border bg-muted/40 p-3">
              <p className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">Character diff</p>
              <p className="mt-1.5 whitespace-pre-wrap break-all font-mono text-[12px] leading-relaxed">
                {result.diff.map((op, i) => (
                  <span
                    key={i}
                    className={cn(
                      op.op === "same" && "text-foreground",
                      op.op === "del" && "rounded bg-emerald-500/20 text-emerald-700 dark:text-emerald-300",
                      op.op === "add" && "rounded bg-rose-500/20 text-rose-700 line-through dark:text-rose-300",
                    )}
                  >
                    {op.text}
                  </span>
                ))}
              </p>
              <p className="mt-2 text-[11px] text-muted-foreground">
                <span className="rounded bg-emerald-500/20 px-1 text-emerald-700 dark:text-emerald-300">green</span> = only in what Audience+ sends (add it) ·{" "}
                <span className="rounded bg-rose-500/20 px-1 text-rose-700 line-through dark:text-rose-300">red</span> = only in what you registered (remove it)
              </p>
            </div>

            {result.issues.length > 0 && (
              <ul className="space-y-2">
                {result.issues.map((i) => (
                  <li key={i.code} className="flex items-start gap-2 text-sm">
                    {i.equivalent ? <CheckCircle2 className="mt-0.5 size-4 shrink-0 text-muted-foreground" /> : <XCircle className="mt-0.5 size-4 shrink-0 text-rose-600 dark:text-rose-400" />}
                    <span>
                      <span className="font-semibold">{i.label}</span>
                      {i.equivalent && <span className="ml-1.5 text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">accepted</span>}
                      <span className="block text-muted-foreground">{i.detail}</span>
                    </span>
                  </li>
                ))}
              </ul>
            )}

            {result.match !== "exact" && <CopyRow label="Paste this into the console" value={result.corrected} />}
            <p className="text-xs text-muted-foreground">Where: {result.where}</p>

            <details className="rounded-xl border p-3">
              <summary className="cursor-pointer text-[13px] font-semibold">What counts as the same, and what doesn&apos;t</summary>
              <div className="mt-2 grid gap-3 sm:grid-cols-2">
                <div>
                  <p className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">Accepted as the same</p>
                  <ul className="mt-1 list-disc space-y-1 pl-4 text-sm text-muted-foreground">
                    {result.acceptedVariants.map((v) => (
                      <li key={v}>{v}</li>
                    ))}
                  </ul>
                </div>
                <div>
                  <p className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">Genuinely different</p>
                  <ul className="mt-1 list-disc space-y-1 pl-4 text-sm text-muted-foreground">
                    {result.genuineDifferences.map((v) => (
                      <li key={v}>{v}</li>
                    ))}
                  </ul>
                </div>
              </div>
            </details>
          </div>
        )}
      </CardContent>
    </Card>
  );
}

export function OAuthDoctor({ platform }: { platform: "google" | "meta" }) {
  const state = useApi<Diagnosis>(`/api/connect/diagnose?platform=${platform}`);
  const label = platform === "google" ? "Google Ads" : "Meta";

  return (
    <div className="space-y-4">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex items-start gap-2.5">
          <Stethoscope className="mt-0.5 size-5 shrink-0 text-muted-foreground" />
          <div>
            <p className="font-display text-base font-semibold">{label} connection doctor</p>
            <p className="text-sm text-muted-foreground">
              Every step of the setup, checked in order, in plain English. Nothing here changes your settings
              {state.data ? ` · last run ${new Date(state.data.generatedAt).toLocaleTimeString()}` : ""}.
            </p>
          </div>
        </div>
        <Button variant="outline" onClick={state.reload} loading={state.loading && !!state.data} className="w-full shrink-0 sm:w-auto">
          <RefreshCw /> Re-run checks
        </Button>
      </div>

      <Async
        state={state}
        loading={
          <div className="space-y-3">
            <LoadingBlock rows={2} />
            <LoadingBlock rows={6} />
          </div>
        }
        isEmpty={(d) => d.checks.length === 0}
        empty={
          <EmptyState
            icon={Stethoscope}
            title="Nothing to check yet"
            body={`This brand has no ${label} setup at all. Start the connection and the doctor will follow along step by step.`}
            action={
              <Button asChild variant="outline">
                <a href="/settings?tab=ads">Open Settings → Ad accounts</a>
              </Button>
            }
          />
        }
      >
        {(d) => (
          <div className="space-y-4">
            <VerdictBanner d={d} platform={platform} />

            <Card>
              <CardHeader>
                <CardTitle>Setup checklist</CardTitle>
                <p className="text-sm text-muted-foreground">In order — each step depends on the ones above it.</p>
              </CardHeader>
              <CardContent className="p-0">
                <ol className="border-t">
                  {d.checks.map((c, i) => (
                    <CheckRow key={c.id} c={c} index={i + 1} defaultOpen={c.state === "fail" && c.id === d.verdict.blockedBy} />
                  ))}
                </ol>
              </CardContent>
            </Card>

            <RedirectTool platform={platform} expected={d.redirectUri} />
          </div>
        )}
      </Async>
    </div>
  );
}

export default OAuthDoctor;
