"use client";
import * as React from "react";
import Link from "next/link";
import { toast } from "sonner";
import { CheckCircle2, CircleAlert, CloudDownload, FileUp, FlaskConical, MessageSquareHeart } from "lucide-react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Field, Input, Select, Switch } from "@/components/ui/form";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import { Async, EmptyState, ErrorState } from "@/components/ui/states";
import { Sparkline } from "@/components/ui/charts";
import { api, useApi, type ApiClientError } from "@/lib/api";
import { ago, cn, compact, fmt, fmtInt } from "@/lib/utils";
import type { ConfigPayload, SentimentConfig } from "@/server/sentiment/types";

/**
 * Settings → Data inputs → Brand mentions. Brand/competitor terms, source toggles with status + last fetch + cost,
 * "Fetch now" behind a dry-run cost estimate, CSV import with preview, and a daily mentions sparkline.
 */

const list = (s: string) => [...new Set(s.split(",").map((x) => x.trim()).filter(Boolean))];

export function MentionsPanel() {
  const state = useApi<ConfigPayload>("/api/sentiment/config");
  return (
    <Async state={state}>
      {(d) => (
        <div className="grid gap-5">
          <Overview d={d} />
          <TermsForm d={d} onSaved={(x) => state.setData(x)} />
          <Sources d={d} reload={state.reload} />
          <CsvImport onDone={state.reload} />
        </div>
      )}
    </Async>
  );
}

function Overview({ d }: { d: ConfigPayload }) {
  const total = d.daily.reduce((s, x) => s + x.mentions, 0);
  const last7 = d.daily.slice(-7);
  const m7 = last7.reduce((s, x) => s + x.mentions, 0);
  return (
    <Card>
      <CardHeader>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <CardTitle className="flex items-center gap-2"><MessageSquareHeart className="size-5 text-m-audience" /> Brand mentions</CardTitle>
          <div className="flex items-center gap-2">
            {d.demo && <Badge variant="warning"><FlaskConical /> Demo mentions (synthetic)</Badge>}
            <Button variant="outline" size="sm" asChild><Link href="/sentiment">Open report</Link></Button>
          </div>
        </div>
        <CardDescription>News, review and social mentions of the brand, compared with dealer-locator demand to find how many weeks sentiment leads it.</CardDescription>
      </CardHeader>
      <CardContent>
        {!total ? (
          <EmptyState title="No mentions in the last 90 days" body="Turn on DataForSEO below and fetch (first run backfills 52 weeks), or import a CSV from your listening tool." />
        ) : (
          <div className="grid gap-3 sm:grid-cols-[auto_1fr] sm:items-end">
            <div>
              <p className="font-display text-2xl font-bold tabular">{compact(m7)}</p>
              <p className="text-xs text-muted-foreground">mentions in the last 7 days · {compact(total)} in 90</p>
            </div>
            <Sparkline data={d.daily.map((x) => x.mentions)} color="var(--m-audience)" height={48} />
          </div>
        )}
      </CardContent>
    </Card>
  );
}

function TermsForm({ d, onSaved }: { d: ConfigPayload; onSaved: (x: ConfigPayload) => void }) {
  const c = d.config;
  const [f, setF] = React.useState({ brand: c.brandTerms.join(", "), comp: c.competitorTerms.join(", "), excl: c.excludeTerms.join(", "), country: c.country, sources: c.sources, apify: c.apify });
  const [err, setErr] = React.useState<Record<string, string>>({});
  const [busy, setBusy] = React.useState(false);
  async function save(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setErr({});
    try {
      const body: SentimentConfig = { brandTerms: list(f.brand), competitorTerms: list(f.comp), excludeTerms: list(f.excl), country: f.country, sources: f.sources, apify: f.apify };
      onSaved(await api.put<ConfigPayload>("/api/sentiment/config", body));
      toast.success("Mention settings saved");
    } catch (e) {
      const x = e as ApiClientError;
      setErr(x.fields ?? { _: x.message });
      toast.error(x.message, { description: x.hint });
    } finally {
      setBusy(false);
    }
  }
  const toggle = (k: keyof SentimentConfig["sources"]) => (v: boolean) => setF({ ...f, sources: { ...f.sources, [k]: v } });
  return (
    <Card>
      <CardHeader>
        <CardTitle>Terms & sources</CardTitle>
        <CardDescription>{d.isDefault ? "Using the brand name until you save your own terms. " : ""}Separate terms with commas. Nothing is fetched automatically until you save or fetch once.</CardDescription>
      </CardHeader>
      <CardContent>
        <form onSubmit={save} className="grid gap-4 sm:grid-cols-2">
          <Field label="Brand terms" error={err.brandTerms} hint="Up to 5 — the brand and its main product names"><Input value={f.brand} onChange={(e) => setF({ ...f, brand: e.target.value })} placeholder="Voltra, Voltra S1" /></Field>
          <Field label="Competitor terms" error={err.competitorTerms} hint="Optional, for context (not fetched yet)"><Input value={f.comp} onChange={(e) => setF({ ...f, comp: e.target.value })} /></Field>
          <Field label="Exclude terms" error={err.excludeTerms} hint="Drop snippets that mention these (e.g. a namesake)"><Input value={f.excl} onChange={(e) => setF({ ...f, excl: e.target.value })} /></Field>
          <Field label="Country" error={err.country}><Select value={f.country} onChange={(e) => setF({ ...f, country: e.target.value })}>{["IN", "AE", "SG", "GB", "US"].map((x) => <option key={x}>{x}</option>)}</Select></Field>
          <div className="grid gap-3 rounded-2xl border p-4 sm:col-span-2">
            <SourceToggle label="DataForSEO Content Analysis" body="Daily mention counts + sentiment, and recent citations. Backfills 52 weeks on the first run." checked={f.sources.dataforseo} onChange={toggle("dataforseo")} />
            <SourceToggle label="Apify — Google News" body="Optional. Needs an Apify API token in Credentials." checked={f.sources.apifyNews} onChange={toggle("apifyNews")} />
            {f.sources.apifyNews && <Field label="News actor" error={err["apify.newsActor"]}><Input value={f.apify.newsActor} onChange={(e) => setF({ ...f, apify: { ...f.apify, newsActor: e.target.value } })} /></Field>}
            <SourceToggle label="Apify — dealer reviews" body="Optional. Google Maps reviews of your dealers; star ratings set sentiment." checked={f.sources.apifyReviews} onChange={toggle("apifyReviews")} />
            {f.sources.apifyReviews && (
              <div className="grid gap-3 sm:grid-cols-2">
                <Field label="Reviews actor" error={err["apify.reviewsActor"]}><Input value={f.apify.reviewsActor} onChange={(e) => setF({ ...f, apify: { ...f.apify, reviewsActor: e.target.value } })} /></Field>
                <Field label="Search query" hint="Defaults to “<brand> dealer”"><Input value={f.apify.reviewsQuery ?? ""} onChange={(e) => setF({ ...f, apify: { ...f.apify, reviewsQuery: e.target.value || undefined } })} /></Field>
              </div>
            )}
          </div>
          {err._ && <p className="text-sm text-destructive sm:col-span-2">{err._}</p>}
          <div className="sm:col-span-2"><Button type="submit" loading={busy}>Save mention settings</Button></div>
        </form>
      </CardContent>
    </Card>
  );
}

function SourceToggle({ label, body, checked, onChange }: { label: string; body: string; checked: boolean; onChange: (v: boolean) => void }) {
  return (
    <label className="flex items-start justify-between gap-4">
      <span><span className="block text-sm font-semibold">{label}</span><span className="block text-xs text-muted-foreground">{body}</span></span>
      <Switch checked={checked} onCheckedChange={onChange} aria-label={label} />
    </label>
  );
}

type DryRun = { dataforseo: { configured: boolean; backfill: boolean; from: string; to: string; terms: string[]; calls: number; estimatedCostUsd: number } | null; apify: { configured: boolean; runs: number; note: string } | null; estimatedCostUsd: number };
type FetchOut = { results: { source: string; ok: boolean; rows?: number; costUsd?: number; error?: string; hint?: string }[]; headline: { text: string } | null };

function Sources({ d, reload }: { d: ConfigPayload; reload: () => void }) {
  const [plan, setPlan] = React.useState<DryRun | null>(null);
  const [busy, setBusy] = React.useState<"plan" | "fetch" | null>(null);
  const anyEnabled = d.config.sources.dataforseo || d.config.sources.apifyNews || d.config.sources.apifyReviews;
  async function estimate() {
    setBusy("plan");
    try {
      setPlan(await api.post<DryRun>("/api/sentiment/fetch?dryRun=1"));
    } catch (e) {
      toast.error((e as ApiClientError).message);
    } finally {
      setBusy(null);
    }
  }
  async function run() {
    setBusy("fetch");
    try {
      const r = await api.post<FetchOut>("/api/sentiment/fetch");
      const bad = r.results.filter((x) => !x.ok);
      if (bad.length) toast.error(`${bad.length} source${bad.length > 1 ? "s" : ""} failed`, { description: bad.map((b) => `${b.error}${b.hint ? ` — ${b.hint}` : ""}`).join(" · ") });
      else toast.success(`Fetched ${fmtInt(r.results.reduce((s, x) => s + (x.rows ?? 0), 0))} day rows`, { description: r.headline?.text });
      setPlan(null);
      reload();
    } catch (e) {
      const x = e as ApiClientError;
      toast.error(x.message, { description: x.hint });
    } finally {
      setBusy(null);
    }
  }
  return (
    <Card>
      <CardHeader>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <CardTitle>Source status</CardTitle>
          <Button size="sm" onClick={estimate} loading={busy === "plan"} disabled={!anyEnabled}><CloudDownload /> Fetch now</Button>
        </div>
        <CardDescription>{anyEnabled ? "Enabled sources refresh nightly once configured. Fetch now shows the estimated cost first." : "Turn on a source above to fetch mentions."}</CardDescription>
      </CardHeader>
      <CardContent>
        <ul className="grid gap-2">
          {d.sources.map((s) => (
            <li key={s.source} className="flex flex-col gap-1 rounded-xl border p-3 text-sm sm:flex-row sm:items-center sm:justify-between">
              <div className="min-w-0">
                <p className="flex flex-wrap items-center gap-2 font-medium">
                  {s.label}
                  {!s.enabled ? <Badge variant="muted">Off</Badge> : !s.configured ? <Badge variant="warning"><CircleAlert /> Not connected</Badge> : <Badge variant="success"><CheckCircle2 /> On</Badge>}
                  {s.lastRun && s.lastRun.status !== "ok" && <Badge variant={s.lastRun.status === "failed" ? "danger" : "warning"}>{s.lastRun.status}</Badge>}
                </p>
                <p className="text-xs text-muted-foreground">
                  {s.days ? `${fmtInt(s.mentions)} mentions · ${s.days} days (${s.first} → ${s.last})` : "No data yet"}
                  {s.lastRun && ` · last run ${ago(s.lastRun.at)}`}
                  {s.enabled && !s.configured && s.hint && ` · ${s.hint}`}
                </p>
                {s.lastRun?.error && <p className="mt-0.5 line-clamp-2 text-xs text-destructive">{s.lastRun.error}</p>}
              </div>
              <span className="shrink-0 text-xs text-muted-foreground tabular">${fmt(s.costUsd30d, 3)} / 30 days</span>
            </li>
          ))}
        </ul>
      </CardContent>
      <Dialog open={!!plan} onOpenChange={(o) => !o && setPlan(null)}>
        <DialogContent title="Fetch mentions now?" description="Estimated from list prices — the billed cost is recorded after the run.">
          {plan && (
            <div className="grid gap-3 text-sm">
              {plan.dataforseo && (
                <div className="rounded-xl border p-3">
                  <p className="font-semibold">DataForSEO Content Analysis</p>
                  {plan.dataforseo.configured ? (
                    <p className="text-muted-foreground">{plan.dataforseo.backfill ? "Backfill" : "Incremental"} {plan.dataforseo.from} → {plan.dataforseo.to} · {plan.dataforseo.terms.length} term{plan.dataforseo.terms.length > 1 ? "s" : ""} · {plan.dataforseo.calls} calls · ≈ <b className="text-foreground tabular">${fmt(plan.dataforseo.estimatedCostUsd, 3)}</b></p>
                  ) : (
                    <p className="text-destructive">Not connected — add DataForSEO in Settings → Credentials.</p>
                  )}
                </div>
              )}
              {plan.apify && (
                <div className="rounded-xl border p-3">
                  <p className="font-semibold">Apify</p>
                  <p className={cn(plan.apify.configured ? "text-muted-foreground" : "text-destructive")}>{plan.apify.configured ? `${plan.apify.runs} actor run${plan.apify.runs > 1 ? "s" : ""}. ${plan.apify.note}` : "No Apify token — add one in Settings → Credentials."}</p>
                </div>
              )}
              <div className="flex justify-end gap-2 pt-1">
                <Button variant="outline" onClick={() => setPlan(null)}>Cancel</Button>
                <Button onClick={run} loading={busy === "fetch"}>Fetch · ≈ ${fmt(plan.estimatedCostUsd, 3)}</Button>
              </div>
            </div>
          )}
        </DialogContent>
      </Dialog>
    </Card>
  );
}

// ── CSV import ─────────────────────────────────────────────
/** Minimal RFC-4180 CSV parser (quotes, escaped quotes, CRLF). */
function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [], cell = "", q = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (q) {
      if (ch === '"') { if (text[i + 1] === '"') { cell += '"'; i++; } else q = false; }
      else cell += ch;
    } else if (ch === '"') q = true;
    else if (ch === "," || ch === ";" || ch === "\t") { row.push(cell); cell = ""; }
    else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && text[i + 1] === "\n") i++;
      row.push(cell); cell = "";
      if (row.some((c) => c.trim())) rows.push(row);
      row = [];
    } else cell += ch;
  }
  row.push(cell);
  if (row.some((c) => c.trim())) rows.push(row);
  return rows;
}

const COLS: [string, RegExp][] = [
  ["date", /^(date|published|published ?(at|date)|created|created ?(at|time)|timestamp|time|day)$/i],
  ["text", /^(text|content|snippet|message|full ?text|body|mention|post)$/i],
  ["title", /^(title|headline)$/i],
  ["sentiment", /^(sentiment|tone|polarity|sentiment ?(label|score))$/i],
  ["region", /^(region|state|location|city|province)$/i],
  ["source", /^(source|site|domain|platform|channel|page ?type)$/i],
  ["reach", /^(reach|impressions|followers|audience|potential ?reach)$/i],
  ["url", /^(url|link|permalink)$/i],
];

type Preview = { rows: number; valid: number; invalid: number; invalidSample: { row: number; reason: string }[]; from: string | null; to: string | null; days: number; regions: string[]; needsScoring: number; withSentiment: number; labels?: Record<string, number>; sample?: { date: string; region: string; sentiment: string; scored: boolean; text: string }[] };

function CsvImport({ onDone }: { onDone: () => void }) {
  const [rows, setRows] = React.useState<Record<string, string>[] | null>(null);
  const [mapping, setMapping] = React.useState<Record<string, string>>({});
  const [file, setFile] = React.useState<string | null>(null);
  const [preview, setPreview] = React.useState<Preview | null>(null);
  const [error, setError] = React.useState<ApiClientError | Error | null>(null);
  const [busy, setBusy] = React.useState<"preview" | "import" | null>(null);

  async function onFile(f: File | undefined) {
    setError(null);
    setPreview(null);
    if (!f) return;
    if (f.size > 25 * 1024 * 1024) return setError(new Error("That file is over 25 MB — split it into smaller exports."));
    const grid = parseCsv(await f.text());
    if (grid.length < 2) return setError(new Error("The file needs a header row and at least one data row."));
    const header = grid[0].map((h) => h.trim());
    const m: Record<string, string> = {};
    for (const [k, re] of COLS) { const h = header.find((x) => re.test(x)); if (h) m[k] = h; }
    if (!m.date) return setError(new Error(`No date column found (headers: ${header.slice(0, 8).join(", ")}). Name it "date".`));
    if (grid.length - 1 > 50000) return setError(new Error("Import at most 50,000 rows at a time."));
    const objs = grid.slice(1).map((r) => Object.fromEntries(header.map((h, i) => [h, r[i] ?? ""])));
    setFile(f.name);
    setMapping(m);
    setRows(objs);
    await send(objs, m, true);
  }

  function payload(objs: Record<string, string>[], m: Record<string, string>) {
    return objs.map((o) => {
      const v = (k: string) => (m[k] ? o[m[k]]?.trim() || undefined : undefined);
      return { date: v("date") ?? "", text: v("text"), title: v("title"), sentiment: v("sentiment"), region: v("region"), source: v("source"), reach: v("reach"), url: v("url") };
    });
  }

  async function send(objs: Record<string, string>[], m: Record<string, string>, isPreview: boolean) {
    setBusy(isPreview ? "preview" : "import");
    setError(null);
    try {
      const r = await api.post<Preview & { scoredBy?: string; dayRows?: number }>("/api/sentiment/import", { rows: payload(objs, m), preview: isPreview, mode: "replace" });
      if (isPreview) setPreview(r);
      else {
        toast.success(`Imported ${fmtInt(r.valid)} mentions into ${fmtInt(r.dayRows ?? 0)} day rows`, { description: r.scoredBy && r.scoredBy !== "provided" ? `Unlabelled rows scored by ${r.scoredBy === "llm" ? "the model" : r.scoredBy === "mixed" ? "the model + lexicon" : "the built-in lexicon"}.` : undefined });
        setRows(null); setPreview(null); setFile(null);
        onDone();
      }
    } catch (e) {
      setError(e as ApiClientError);
    } finally {
      setBusy(null);
    }
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle>Import from a listening tool</CardTitle>
        <CardDescription>CSV from Brandwatch, Talkwalker, Meltwater or similar. Columns: date (required), text, sentiment, region, source, reach, url. Rows without a sentiment are labelled for you; re-importing the same dates replaces them.</CardDescription>
      </CardHeader>
      <CardContent className="grid gap-4">
        <label className="flex cursor-pointer flex-col items-center gap-2 rounded-2xl border border-dashed p-6 text-center hover:bg-muted/50">
          <FileUp className="size-6 text-muted-foreground" />
          <span className="text-sm font-semibold">{file ?? "Choose a CSV file"}</span>
          <span className="text-xs text-muted-foreground">Up to 50,000 rows · parsed in your browser</span>
          <input type="file" accept=".csv,text/csv,.tsv,text/tab-separated-values" className="sr-only" onChange={(e) => void onFile(e.target.files?.[0])} />
        </label>
        {error && <ErrorState error={error} />}
        {busy === "preview" && <p className="text-sm text-muted-foreground">Checking the file…</p>}
        {preview && rows && (
          <div className="grid gap-3 rounded-2xl border p-4 text-sm">
            <div className="flex flex-wrap gap-2">
              <Badge variant="success">{fmtInt(preview.valid)} valid</Badge>
              {preview.invalid > 0 && <Badge variant="danger">{fmtInt(preview.invalid)} skipped</Badge>}
              <Badge variant="outline">{preview.from} → {preview.to} · {preview.days} days</Badge>
              <Badge variant="outline">{preview.regions.length} region{preview.regions.length === 1 ? "" : "s"}</Badge>
              {preview.needsScoring > 0 && <Badge variant="info">{fmtInt(preview.needsScoring)} to label</Badge>}
            </div>
            <p className="text-xs text-muted-foreground">Columns: {Object.entries(mapping).map(([k, v]) => `${k} ← “${v}”`).join(" · ")}</p>
            {preview.labels && <p className="text-xs text-muted-foreground">Preview labels (lexicon): {preview.labels.positive} positive · {preview.labels.neutral} neutral · {preview.labels.negative} negative{preview.labels.unscored ? ` · ${preview.labels.unscored} without text (counted neutral)` : ""}. The import uses the model when a key is set.</p>}
            {preview.invalidSample.length > 0 && (
              <ul className="text-xs text-destructive">{preview.invalidSample.slice(0, 4).map((x) => <li key={x.row}>Row {x.row}: {x.reason}</li>)}</ul>
            )}
            {preview.sample && (
              <ul className="grid gap-1.5">
                {preview.sample.map((s, i) => (
                  <li key={i} className="flex gap-2 text-xs"><Badge variant={s.sentiment === "negative" ? "danger" : s.sentiment === "positive" ? "success" : "muted"}>{s.sentiment}</Badge><span className="tabular text-muted-foreground">{s.date}</span><span className="truncate">{s.text || "—"}</span></li>
                ))}
              </ul>
            )}
            <div className="flex flex-wrap gap-2">
              <Button onClick={() => send(rows, mapping, false)} loading={busy === "import"} disabled={!preview.valid}>Import {fmtInt(preview.valid)} mentions</Button>
              <Button variant="outline" onClick={() => { setRows(null); setPreview(null); setFile(null); }}>Cancel</Button>
            </div>
          </div>
        )}
      </CardContent>
    </Card>
  );
}
