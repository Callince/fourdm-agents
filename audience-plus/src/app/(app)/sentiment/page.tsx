"use client";
import * as React from "react";
import Link from "next/link";
import { toast } from "sonner";
import { AlertTriangle, ExternalLink, FlaskConical, Info, MessageSquareHeart, RefreshCw, Settings2, Sparkles, TrendingDown, TrendingUp } from "lucide-react";
import { PageHeader } from "@/components/page-header";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Async, EmptyState, ErrorState, LoadingBlock, Skeleton } from "@/components/ui/states";
import { Chart } from "@/components/ui/charts";
import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/table";
import { Tip } from "@/components/ui/tooltip";
import { api, useApi, type ApiClientError } from "@/lib/api";
import { cn, compact, fmt, fmtInt } from "@/lib/utils";
import type { SentimentReport, Spike } from "@/server/sentiment/types";

type Report = SentimentReport & { cached: boolean };
const ACCENT = "var(--m-audience)";
const CONF: Record<string, "success" | "warning" | "muted"> = { high: "success", medium: "warning", low: "muted" };
const SOURCE_LABEL: Record<string, string> = {
  dataforseo_content: "DataForSEO Content Analysis",
  apify_news: "Apify — Google News",
  apify_reviews: "Apify — dealer reviews",
  csv: "CSV import",
  manual: "Manual",
  demo: "Demo mentions (synthetic)",
};
const pv = (p: number | null | undefined) => (p == null ? "—" : p < 0.001 ? "<0.001" : fmt(p, 3));
const signed = (n: number | null | undefined, d = 1) => (n == null ? "—" : `${n > 0 ? "+" : ""}${fmt(n, d)}`);

export default function SentimentPage() {
  const state = useApi<Report>("/api/sentiment");
  const [busy, setBusy] = React.useState<"refresh" | "demo" | null>(null);

  async function refresh() {
    setBusy("refresh");
    try {
      state.setData(await api.get<Report>("/api/sentiment?refresh=1"));
      toast.success("Recomputed from the latest mentions and rollups");
    } catch (e) {
      toast.error((e as ApiClientError).message);
    } finally {
      setBusy(null);
    }
  }
  async function loadDemo() {
    setBusy("demo");
    try {
      await api.post("/api/sentiment/demo");
      toast.success("Demo mentions loaded (synthetic)");
      state.reload();
    } catch (e) {
      const x = e as ApiClientError;
      toast.error(x.message, { description: x.hint });
    } finally {
      setBusy(null);
    }
  }

  return (
    <div className="mx-auto max-w-7xl">
      <PageHeader
        title="Sentiment → Demand"
        description="Does what people say about the brand show up in dealer-locator use — and how many weeks later?"
        icon={MessageSquareHeart}
        accent={ACCENT}
        actions={
          <>
            {state.data?.demo && <Badge variant="warning"><FlaskConical /> Demo mentions (synthetic)</Badge>}
            <Button variant="outline" size="sm" asChild><Link href="/settings?tab=data"><Settings2 /> Mention sources</Link></Button>
            <Button variant="outline" size="sm" onClick={refresh} loading={busy === "refresh"} disabled={!state.data}><RefreshCw /> Recompute</Button>
          </>
        }
      />
      <Async
        state={state}
        loading={<PageSkeleton />}
        isEmpty={(d) => d.totals.mentions === 0}
        empty={
          <EmptyState
            icon={MessageSquareHeart}
            title="No brand mentions yet"
            body="Add brand terms and fetch mentions from DataForSEO (52-week backfill), or import a Brandwatch / Talkwalker / Meltwater CSV. The analysis runs as soon as mentions and first-party demand overlap for 6 weeks."
            action={
              <div className="flex flex-wrap justify-center gap-2">
                <Button asChild><Link href="/settings?tab=data">Set up mention sources</Link></Button>
                <Button variant="outline" onClick={loadDemo} loading={busy === "demo"}><FlaskConical /> Load demo mentions</Button>
              </div>
            }
          />
        }
      >
        {(d) => <ReportView d={d} />}
      </Async>
    </div>
  );
}

function PageSkeleton() {
  return (
    <div className="grid gap-5">
      <Skeleton className="h-36 rounded-2xl" />
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">{[0, 1, 2, 3].map((i) => <Skeleton key={i} className="h-24 rounded-2xl" />)}</div>
      <Skeleton className="h-80 rounded-2xl" />
    </div>
  );
}

function ReportView({ d }: { d: Report }) {
  const noLag = d.maturity.mode === "none" || !d.best;
  return (
    <div className="grid gap-5">
      <Headline d={d} />
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Stat label="Mentions analysed" value={compact(d.totals.mentions)} hint={`${d.maturity.medianWeeklyMentions} in a typical week`} />
        <Stat label="Net sentiment" value={signed(d.totals.net)} hint="−100 (all negative) to +100" />
        <Stat label="Negative share" value={d.totals.negShare == null ? "—" : `${fmt(d.totals.negShare, 1)}%`} hint="of all mentions" />
        <Stat label="Dealer locator / 1k sessions" value={d.totals.rate == null ? "—" : fmt(d.totals.rate, 1)} hint={`${compact(d.totals.sessions)} sessions`} />
      </div>

      {noLag ? (
        <Card>
          <CardContent className="pt-6">
            <EmptyState icon={Info} title="Not enough overlap for a lag analysis yet" body={d.maturity.notes.join(" ") || "Mentions and first-party demand need to overlap for at least 6 weeks."} action={<Button variant="outline" asChild><Link href="/settings?tab=data">Add or backfill mentions</Link></Button>} />
          </CardContent>
        </Card>
      ) : (
        <div className="grid gap-5 lg:grid-cols-5">
          <Card className="lg:col-span-3">
            <CardHeader>
              <CardTitle>Sentiment vs dealer-locator use, shifted {d.best!.lag} week{d.best!.lag === 1 ? "" : "s"}</CardTitle>
              <CardDescription>Weekly net sentiment and the dealer-locator rate {d.best!.lag} week{d.best!.lag === 1 ? "" : "s"} later, both standardised so they share one axis. Lines that move together mean sentiment leads demand.</CardDescription>
            </CardHeader>
            <CardContent>
              <Chart spec={{ type: "line", data: d.overlay, x: "label", height: 280, series: [{ key: "sentiment", label: "Net sentiment (z)", color: ACCENT }, { key: "demand", label: `Dealer locator ${d.best!.lag} wk later (z)`, color: "var(--c1)" }] }} />
            </CardContent>
          </Card>
          <Card className="lg:col-span-2">
            <CardHeader>
              <CardTitle>Correlation by lag</CardTitle>
              <CardDescription>Week-over-week changes. A bar taller than the grey band beats 95% of {fmtInt(d.totals.perms)} block-shuffled series.</CardDescription>
            </CardHeader>
            <CardContent>
              <Chart spec={{ type: "bar", x: "label", height: 240, data: d.lags.map((l) => ({ label: `${l.lag}w`, r: l.r ?? 0, band: l.band ?? 0 })), series: [{ key: "r", label: "Correlation r", color: ACCENT }, { key: "band", label: "95% chance band (|r|)", color: "var(--muted-foreground)" }] }} />
              <div className="mt-3 overflow-x-auto scrollbar-thin">
                <div className="flex min-w-max gap-1.5 text-[11px]">
                  {d.lags.map((l) => (
                    <span key={l.lag} className={cn("rounded-lg border px-2 py-1 tabular", l.lag === d.best!.lag && "border-transparent bg-secondary font-semibold")}>
                      {l.lag}w · p {pv(l.p)}
                    </span>
                  ))}
                </div>
              </div>
            </CardContent>
          </Card>
        </div>
      )}

      {!noLag && <Evidence d={d} />}
      <Spikes d={d} />
      {!noLag && <Regional d={d} />}
      <WeeklySeries d={d} />
      <Coverage d={d} />
    </div>
  );
}

function Headline({ d }: { d: Report }) {
  const h = d.headline;
  const down = (h?.effectPct ?? 0) < 0;
  return (
    <Card className="relative overflow-hidden">
      <div className="absolute inset-x-0 top-0 h-1" style={{ background: ACCENT }} />
      <CardContent className="flex flex-col gap-3 pt-6">
        <div className="flex flex-wrap items-center gap-2">
          <Badge variant={CONF[d.confidence]}>Confidence: {d.confidence}</Badge>
          <Badge variant="outline">Data maturity: {d.maturity.level}</Badge>
          {d.demo && <Badge variant="warning"><FlaskConical /> Demo mentions (synthetic)</Badge>}
          {d.deseasonalized.applied && <Tip content={d.deseasonalized.source}><Badge variant="info">Festival-adjusted</Badge></Tip>}
          {d.cached && <span className="text-xs text-muted-foreground">Computed {new Date(d.computedAt).toLocaleString("en-IN", { dateStyle: "medium", timeStyle: "short" })}</span>}
        </div>
        <p className="font-display text-xl font-semibold leading-snug sm:text-2xl">
          {h ? h.text : "Mentions are loaded, but there isn't enough overlap with first-party demand to test a lag yet."}
        </p>
        {h && d.effect && (
          <div className="flex flex-wrap gap-x-6 gap-y-2 text-sm text-muted-foreground">
            <span className="inline-flex items-center gap-1.5">{down ? <TrendingDown className="size-4" /> : <TrendingUp className="size-4" />} −10 pts → <b className="tabular text-foreground">{signed(d.effect.pctPer10Down)}%</b> dealer-locator rate{d.effect.ci && <> (95% CI <span className="tabular">{signed(d.effect.ci[0])}% to {signed(d.effect.ci[1])}%</span>)</>}</span>
            <span>Lag <b className="tabular text-foreground">{h.lagWeeks} wk</b></span>
            <span>r <b className="tabular text-foreground">{fmt(h.r, 2)}</b></span>
            <span>p <b className="tabular text-foreground">{pv(h.p)}</b> <span className="text-xs">(family-wise, all lags)</span></span>
          </div>
        )}
        <p className="text-xs text-muted-foreground">Observational: a lead is consistent with sentiment affecting demand, not proof of it. Mentions scope: {d.regional.scope === "regional" ? "state-level" : d.regional.scope === "mixed" ? "partly state-level" : "national mentions vs state-level demand"}.</p>
      </CardContent>
    </Card>
  );
}

function Stat({ label, value, hint }: { label: string; value: string; hint?: string }) {
  return (
    <Card className="p-4">
      <p className="text-[13px] font-semibold text-muted-foreground">{label}</p>
      <p className="mt-1.5 font-display text-2xl font-bold tabular tracking-tight">{value}</p>
      {hint && <p className="mt-0.5 truncate text-xs text-muted-foreground">{hint}</p>}
    </Card>
  );
}

function Evidence({ d }: { d: Report }) {
  return (
    <Card>
      <CardHeader>
        <CardTitle>How strong is the evidence?</CardTitle>
        <CardDescription>Each test uses week-over-week changes{d.deseasonalized.applied ? " with festival timing removed" : ""}; p-values come from {fmtInt(d.totals.perms)} block permutations{d.maturity.mode === "rolling" ? " (short history: overlapping windows, so no parametric p)" : ""}.</CardDescription>
      </CardHeader>
      <CardContent>
        <Table>
          <THead><TR><TH>Signal</TH><TH>Outcome</TH><TH className="text-right">Best lag</TH><TH className="text-right">r</TH><TH className="text-right">p</TH><TH className="text-right">n</TH></TR></THead>
          <TBody>
            {d.drivers.map((x) => (
              <TR key={x.key}>
                <TD className="font-medium">{x.label}</TD><TD className="text-muted-foreground">Dealer-locator rate</TD>
                <TD className="text-right tabular">{x.bestLag} wk</TD><TD className="text-right tabular">{x.r == null ? "—" : fmt(x.r, 2)}</TD>
                <TD className="text-right tabular"><PBadge p={x.p} /></TD><TD className="text-right tabular text-muted-foreground">{x.n}</TD>
              </TR>
            ))}
            {d.leads && (
              <TR>
                <TD className="font-medium">Net sentiment</TD><TD className="text-muted-foreground">Leads / 1k sessions</TD>
                <TD className="text-right tabular">{d.leads.lag} wk</TD><TD className="text-right tabular">{d.leads.r == null ? "—" : fmt(d.leads.r, 2)}</TD>
                <TD className="text-right tabular"><PBadge p={d.leads.p} /></TD><TD className="text-right tabular text-muted-foreground">{d.leads.n}</TD>
              </TR>
            )}
          </TBody>
        </Table>
        {d.granger && (
          <p className="mt-3 text-sm text-muted-foreground">
            <b className="text-foreground">Granger-style test:</b> adding sentiment at a {d.granger.lag}-week lag to a model of demand&apos;s own momentum gives F = <span className="tabular">{fmt(d.granger.F, 2)}</span>, permutation p = <span className="tabular">{pv(d.granger.pPerm)}</span>
            {d.granger.parametricValid && d.granger.p != null && <>, parametric p = <span className="tabular">{pv(d.granger.p)}</span></>} (n = {d.granger.n}).{" "}
            {d.granger.pPerm < 0.05 ? "Sentiment adds predictive information beyond demand's own history." : "Not enough to say sentiment adds information beyond demand's own history."}
          </p>
        )}
      </CardContent>
    </Card>
  );
}

function PBadge({ p }: { p: number | null }) {
  if (p == null) return <span>—</span>;
  return <Badge variant={p < 0.01 ? "success" : p < 0.05 ? "info" : "muted"}>{pv(p)}</Badge>;
}

function Spikes({ d }: { d: Report }) {
  return (
    <Card>
      <CardHeader>
        <CardTitle>Spike timeline</CardTitle>
        <CardDescription>Days when negative or positive mentions jumped far above their trailing 4-week norm (robust z ≥ 4), and what dealer-locator use did over the next 6 weeks vs the 4 weeks before.</CardDescription>
      </CardHeader>
      <CardContent>
        {!d.spikes.length ? (
          <EmptyState icon={Sparkles} title="No spikes detected" body="No day had negative or positive mentions far above the trailing four-week norm. Spikes appear here automatically as coverage comes in." />
        ) : (
          <ol className="grid gap-4">{d.spikes.map((s) => <SpikeCard key={`${s.kind}-${s.start}`} s={s} />)}</ol>
        )}
      </CardContent>
    </Card>
  );
}

function SpikeCard({ s }: { s: Spike }) {
  const neg = s.kind === "negative";
  const [more, setMore] = React.useState<{ items: { date: string; text: string; url: string | null; domain: string | null; sentiment: string }[] } | null>(null);
  const [loading, setLoading] = React.useState(false);
  const [err, setErr] = React.useState<ApiClientError | null>(null);
  async function loadMore() {
    setLoading(true);
    setErr(null);
    try {
      setMore(await api.get(`/api/sentiment/samples?date=${s.start}&to=${s.end}&sentiment=${neg ? "negative" : "positive"}`));
    } catch (e) {
      setErr(e as ApiClientError);
    } finally {
      setLoading(false);
    }
  }
  const samples = more?.items ?? s.samples;
  return (
    <li className={cn("rounded-2xl border p-4", neg ? "border-rose-500/30 bg-rose-500/5" : "border-emerald-500/30 bg-emerald-500/5")}>
      <div className="flex flex-wrap items-center gap-2">
        <Badge variant={neg ? "danger" : "success"}>{neg ? <AlertTriangle /> : <Sparkles />} {neg ? "Negative spike" : "Positive spike"}</Badge>
        <span className="font-semibold tabular">{new Date(`${s.start}T00:00:00Z`).toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" })}{s.end !== s.start && ` – ${new Date(`${s.end}T00:00:00Z`).toLocaleDateString("en-IN", { day: "numeric", month: "short", timeZone: "UTC" })}`}</span>
        <span className="text-sm text-muted-foreground tabular">z {fmt(s.z, 1)} · {fmtInt(s.mentions)} mentions (norm {fmt(s.baselineMentions, 0)}/day) · net {signed(s.net)}</span>
        {s.themes.map((t) => <Badge key={t} variant="outline">{t}</Badge>)}
      </div>
      <div className="mt-3 grid gap-4 lg:grid-cols-2">
        <div>
          {s.study ? (
            <>
              <p className="mb-1 text-xs font-semibold text-muted-foreground">Dealer-locator rate vs the 4 weeks before (%) — shaded range is what ordinary weeks do</p>
              <Chart spec={{ type: "line", unit: "%", height: 170, x: "label", data: s.study.map((w) => ({ label: `wk ${w.week}`, change: w.relPct, typicalLow: w.placeboLo, typicalHigh: w.placeboHi })), series: [{ key: "change", label: "After spike", color: neg ? "var(--c5)" : "var(--c3)" }, { key: "typicalLow", label: "Typical low", color: "var(--muted-foreground)" }, { key: "typicalHigh", label: "Typical high", color: "var(--muted-foreground)" }] }} />
              {s.minRelPct != null && <p className="mt-1 text-xs text-muted-foreground">Lowest week: <b className="tabular text-foreground">{signed(s.minRelPct)}%</b> vs a baseline of {fmt(s.baselineRate, 1)} per 1k sessions.</p>}
            </>
          ) : (
            <p className="rounded-xl border border-dashed p-3 text-sm text-muted-foreground">{s.studyNote ?? "No event study for this spike."}</p>
          )}
        </div>
        <div className="flex flex-col gap-2">
          <p className="text-xs font-semibold text-muted-foreground">Example coverage</p>
          {err && <ErrorState compact error={err} onRetry={loadMore} />}
          {loading && <LoadingBlock rows={2} />}
          {!samples.length && !loading ? (
            <p className="text-sm text-muted-foreground">No example snippets stored for these days.</p>
          ) : (
            <ul className="grid gap-2">
              {samples.slice(0, 6).map((x, i) => (
                <li key={i} className="rounded-xl border bg-card p-2.5 text-sm">
                  <p className="line-clamp-3">{x.text}</p>
                  {x.url && (
                    <a href={x.url} target="_blank" rel="noopener noreferrer nofollow" className="mt-1 inline-flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground">
                      {x.domain ?? "source"} <ExternalLink className="size-3" />
                    </a>
                  )}
                </li>
              ))}
            </ul>
          )}
          {!more && <Button variant="ghost" size="sm" className="self-start" onClick={loadMore} loading={loading}>More examples</Button>}
        </div>
      </div>
    </li>
  );
}

function Regional({ d }: { d: Report }) {
  return (
    <Card>
      <CardHeader>
        <CardTitle>By state</CardTitle>
        <CardDescription>{d.regional.note}</CardDescription>
      </CardHeader>
      <CardContent>
        {!d.regional.rows.length ? (
          <EmptyState title="No state has enough sessions yet" body="States need a few hundred sessions over the period before their dealer-locator rate is stable enough to correlate." />
        ) : (
          <div className="grid gap-5 lg:grid-cols-2">
            <Chart spec={{ type: "hbar", x: "label", height: Math.max(180, d.regional.rows.length * 30), data: d.regional.rows.map((r) => ({ label: r.region, value: r.r ?? 0 })), series: [{ key: "value", label: `r at ${d.best?.lag ?? 0}-wk lag`, color: ACCENT }] }} />
            <Table>
              <THead><TR><TH>State</TH><TH>Mentions</TH><TH className="text-right">Locator / 1k</TH><TH className="text-right">r</TH><TH className="text-right">p</TH></TR></THead>
              <TBody>
                {d.regional.rows.map((r) => (
                  <TR key={r.region}>
                    <TD className="font-medium">{r.region}</TD>
                    <TD><Badge variant={r.scope === "regional" ? "info" : "muted"}>{r.scope === "regional" ? `state · ${compact(r.mentions)}` : "national"}</Badge></TD>
                    <TD className="text-right tabular">{fmt(r.rate, 1)}</TD>
                    <TD className="text-right tabular">{r.r == null ? "—" : fmt(r.r, 2)}</TD>
                    <TD className="text-right"><PBadge p={r.p} /></TD>
                  </TR>
                ))}
              </TBody>
            </Table>
          </div>
        )}
      </CardContent>
    </Card>
  );
}

function WeeklySeries({ d }: { d: Report }) {
  const data = d.weekly.filter((w) => w.mentions > 0 || w.rate != null).map((w) => ({ label: w.label, mentions: w.mentions, net: w.net, rate: w.rate }));
  return (
    <div className="grid gap-5 lg:grid-cols-2">
      <Card>
        <CardHeader><CardTitle>Weekly mentions</CardTitle><CardDescription>All connected sources{d.demo ? " (synthetic demo data)" : ""}.</CardDescription></CardHeader>
        <CardContent><Chart spec={{ type: "bar", x: "label", height: 220, data, series: [{ key: "mentions", label: "Mentions", color: ACCENT }] }} /></CardContent>
      </Card>
      <Card>
        <CardHeader><CardTitle>Net sentiment and dealer-locator rate</CardTitle><CardDescription>Raw weekly values: net sentiment (−100…+100) and actions per 1,000 sessions.</CardDescription></CardHeader>
        <CardContent><Chart spec={{ type: "line", x: "label", height: 220, data, series: [{ key: "net", label: "Net sentiment", color: ACCENT }, { key: "rate", label: "Locator / 1k sessions", color: "var(--c1)" }] }} /></CardContent>
      </Card>
    </div>
  );
}

function Coverage({ d }: { d: Report }) {
  return (
    <div className="grid gap-5 lg:grid-cols-2">
      <Card>
        <CardHeader><CardTitle>Source coverage</CardTitle><CardDescription>Which mention sources feed this analysis. Real sources replace demo data automatically.</CardDescription></CardHeader>
        <CardContent>
          {!d.coverage.length ? (
            <EmptyState title="No sources" body="Connect a source in Settings → Data inputs." />
          ) : (
            <ul className="grid gap-2">
              {d.coverage.map((c) => (
                <li key={c.source} className="flex flex-wrap items-center justify-between gap-2 rounded-xl border p-3 text-sm">
                  <span className="font-medium">{SOURCE_LABEL[c.source] ?? c.source}</span>
                  <span className="text-muted-foreground tabular">{fmtInt(c.mentions)} mentions · {c.days} days · {c.first} → {c.last}</span>
                </li>
              ))}
            </ul>
          )}
          <p className="mt-3 text-xs text-muted-foreground">Brand terms: {d.brandTerms.join(", ")}</p>
        </CardContent>
      </Card>
      <Card>
        <CardHeader><CardTitle>Data maturity & caveats</CardTitle><CardDescription>{d.maturity.overlapWeeks} weeks of overlap between mentions and first-party demand · analysis mode: {d.maturity.mode === "weekly" ? "weekly windows" : d.maturity.mode === "rolling" ? "rolling 7-day windows (short history)" : "none yet"}.</CardDescription></CardHeader>
        <CardContent>
          <ul className="grid gap-1.5 text-sm text-muted-foreground">
            {[...d.maturity.notes, ...d.caveats].map((c, i) => (
              <li key={i} className="flex gap-2"><Info className="mt-0.5 size-4 shrink-0" /><span>{c}</span></li>
            ))}
          </ul>
        </CardContent>
      </Card>
    </div>
  );
}
