"use client";
import * as React from "react";
import { Activity, Braces, Bug, CheckCircle2, ChevronDown, Code2, Copy, Cpu, FileSearch, Gauge, Layers, Scale, ShieldAlert, Timer } from "lucide-react";
import { toast } from "sonner";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Select } from "@/components/ui/form";
import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/table";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { cn } from "@/lib/utils";

/**
 * Agent 13 — Technical SEO. Health score by area, the issue register with the exact fix behind each row, the schema
 * build pack (copyable JSON-LD), raw HTML against the rendered page, speed with its source, and the platform.
 * Every number is counted from crawl rows; a check that could not be run is shown as "not assessed", never as a pass.
 */

type R = Record<string, unknown>;
const rec = (v: unknown): R => (v && typeof v === "object" && !Array.isArray(v) ? (v as R) : {});
const arr = <X = R,>(v: unknown): X[] => (Array.isArray(v) ? (v.filter((x) => x != null) as X[]) : []);
const s = (v: unknown) => (typeof v === "string" ? v : typeof v === "number" ? String(v) : "");
const n = (v: unknown) => (typeof v === "number" && isFinite(v) ? v : null);
const int = (v: unknown) => (n(v) == null ? "—" : Math.round(n(v)!).toLocaleString("en-IN"));
const pct = (v: unknown) => (n(v) == null ? "—" : `${Math.round(n(v)! * 100)}%`);
const path = (u: unknown) => { try { const x = new URL(s(u)); return x.pathname + x.search || "/"; } catch { return s(u); } };
const SEV: Record<string, { v: "danger" | "warning" | "info" | "muted"; c: string }> = { critical: { v: "danger", c: "var(--c7)" }, high: { v: "danger", c: "var(--c2)" }, medium: { v: "warning", c: "var(--c4)" }, low: { v: "info", c: "var(--c6)" } };
const scoreColor = (x: number | null) => (x == null ? "var(--muted-foreground)" : x >= 80 ? "var(--c5)" : x >= 60 ? "var(--c4)" : "var(--c7)");
const AREA_ICON: Record<string, typeof Gauge> = { "Crawling & indexing": FileSearch, "Performance & page experience": Timer, JavaScript: Code2, Schema: Braces, "Code & templates": Layers, Platform: Cpu };

function copy(text: string, what: string) {
  navigator.clipboard?.writeText(text).then(() => toast.success(`${what} copied`), () => toast.error("Could not copy — select the text and copy it by hand"));
}
function Tile({ icon: Icon, label, value, sub, color }: { icon: typeof Gauge; label: string; value: React.ReactNode; sub?: React.ReactNode; color: string }) {
  return (
    <Card className="glow-card" style={{ "--glow": color } as React.CSSProperties}>
      <CardContent className="flex items-start gap-3 p-4">
        <span className="grid size-9 shrink-0 place-items-center rounded-xl text-white" style={{ background: color }}><Icon className="size-[18px]" /></span>
        <div className="min-w-0 flex-1">
          <p className="truncate text-xs text-muted-foreground">{label}</p>
          <p className="font-display text-xl font-bold leading-tight tabular sm:text-2xl">{value}</p>
          {sub && <p className="truncate text-[11px] text-muted-foreground">{sub}</p>}
        </div>
      </CardContent>
    </Card>
  );
}
function Ring({ score }: { score: number | null }) {
  const r = 46, c = 2 * Math.PI * r, col = scoreColor(score);
  return (
    <div className="relative grid size-32 shrink-0 place-items-center">
      <svg viewBox="0 0 110 110" className="size-32 -rotate-90"><circle cx="55" cy="55" r={r} fill="none" stroke="var(--muted)" strokeWidth="10" />
        <circle cx="55" cy="55" r={r} fill="none" stroke={col} strokeWidth="10" strokeLinecap="round" strokeDasharray={c} strokeDashoffset={c * (1 - (score ?? 0) / 100)} /></svg>
      <div className="absolute text-center"><p className="font-display text-3xl font-bold tabular" style={{ color: col }}>{score ?? "—"}</p><p className="text-[10px] uppercase tracking-wide text-muted-foreground">of 100</p></div>
    </div>
  );
}
function Fix({ text }: { text: string }) {
  const i = text.indexOf("<script type=\"application/ld+json\">");
  const prose = i >= 0 ? text.slice(0, i).trim() : text, code = i >= 0 ? text.slice(i) : "";
  return (
    <div className="space-y-2">
      <p className="whitespace-pre-wrap text-[13px] leading-relaxed">{prose}</p>
      {code && <pre className="max-h-72 overflow-auto rounded-xl bg-muted p-3 text-[11px] leading-relaxed scrollbar-thin">{code}</pre>}
      <Button size="sm" variant="outline" onClick={() => copy(text, "Fix")}><Copy className="size-3.5" />Copy the fix</Button>
    </div>
  );
}

export default function View({ output: o }: { output: Record<string, unknown>; campaignId: string }) {
  const [open, setOpen] = React.useState<string | null>(null);
  const [area, setArea] = React.useState("all");
  const [sev, setSev] = React.useState("all");
  const [all, setAll] = React.useState(false);
  if (!Array.isArray(o.areas) && !o.coverage) return null; // stub or failed run
  const areas = arr(o.areas), issues = arr(o.issues), wins = arr(o.wins), schema = rec(o.schema), js = rec(o.js), cwv = rec(o.cwv), plat = rec(o.platform), crawl = rec(o.crawl), counts = rec(o.counts), cov = rec(o.coverage);
  const missing = arr(schema.missing), found = arr(schema.found), errors = arr(schema.errors), jsT = arr(js.templates), lab = arr(cwv.lab), vs = arr(o.vs_competitors), dirs = arr(o.directives), na = arr(o.not_assessed);
  const score = n(o.score);
  const shown = issues.filter((i) => (area === "all" || s(i.area) === area) && (sev === "all" || s(i.severity) === sev));
  const maxW = Math.max(1, ...jsT.map((t) => Math.max(n(t.words_raw) ?? 0, n(t.words_rendered) ?? 0)));
  const field = rec(cwv.field);

  return (
    <div className="space-y-5">
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <Tile icon={Gauge} label="Technical health" value={score == null ? "Not assessed" : `${score}/100`} sub={score == null ? "no page could be read" : "weighted by area, assessed checks only"} color={scoreColor(score)} />
        <Tile icon={FileSearch} label="URLs crawled" value={int(crawl.pages)} sub={`${int(crawl.indexable)} indexable · ${int(crawl.redirects)} redirects${crawl.capped ? " · stopped at the cap" : ""}`} color="var(--c6)" />
        <Tile icon={Bug} label="Open issues" value={int(issues.length)} sub={`${int(counts.critical)} critical · ${int(counts.high)} high · about ${int(counts.effort_hours)} h`} color="var(--c2)" />
        <Tile icon={Code2} label="Templates rendered" value={int(js.rendered)} sub={s(js.note) || `${jsT.filter((t) => s(t.risk) === "high").length} with content only after JavaScript`} color="var(--c1)" />
      </div>

      <Card>
        <CardHeader><CardTitle className="flex items-center gap-2"><Activity className="size-4" style={{ color: "var(--m-builder)" }} />Health by area</CardTitle>
          <CardDescription>{s(crawl.method) || "Crawl"}{s(crawl.crawled_at) ? ` · ${s(crawl.crawled_at).slice(0, 10)}` : ""}. A check that could not be run is left out of the score.</CardDescription></CardHeader>
        <CardContent className="flex flex-col items-center gap-6 md:flex-row">
          <Ring score={score} />
          <div className="grid w-full flex-1 gap-3 sm:grid-cols-2">
            {areas.map((a) => {
              const Icon = AREA_ICON[s(a.area)] ?? Gauge, sc = n(a.score);
              return (
                <button key={s(a.area)} type="button" onClick={() => setArea(area === s(a.area) ? "all" : s(a.area))} className={cn("rounded-xl border p-3 text-left transition-colors hover:bg-muted/50 cursor-pointer", area === s(a.area) && "ring-2 ring-[var(--m-builder)]")}>
                  <div className="flex items-center gap-2 text-sm font-semibold"><Icon className="size-4 shrink-0" style={{ color: scoreColor(sc) }} /><span className="min-w-0 flex-1 truncate">{s(a.area)}</span><span className="tabular" style={{ color: scoreColor(sc) }}>{sc ?? "—"}</span></div>
                  <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-muted"><div className="h-full rounded-full" style={{ width: `${sc ?? 0}%`, background: scoreColor(sc) }} /></div>
                  <p className="mt-1.5 text-[11px] text-muted-foreground tabular">{int(a.pass)} pass · {int(a.warn)} warning · {int(a.fail)} fail{n(a.not_assessed) ? ` · ${int(a.not_assessed)} not assessed` : ""}</p>
                </button>
              );
            })}
          </div>
        </CardContent>
      </Card>

      <Tabs defaultValue="issues">
        <TabsList>
          <TabsTrigger value="issues"><ShieldAlert />Issue register<Badge variant="muted">{issues.length}</Badge></TabsTrigger>
          <TabsTrigger value="schema"><Braces />Schema<Badge variant="muted">{missing.length} missing</Badge></TabsTrigger>
          <TabsTrigger value="js"><Code2 />JavaScript</TabsTrigger>
          <TabsTrigger value="speed"><Timer />Speed</TabsTrigger>
          <TabsTrigger value="platform"><Cpu />Platform</TabsTrigger>
          <TabsTrigger value="compare"><Scale />Wins & competitors</TabsTrigger>
        </TabsList>

        <TabsContent value="issues">
          <Card>
            <CardHeader className="gap-3 sm:flex-row sm:items-center sm:justify-between">
              <div><CardTitle>Issue register</CardTitle><CardDescription>Open a row for why it matters and the exact change. Nothing is changed on the site — a person applies each fix.</CardDescription></div>
              <div className="flex gap-2">
                <Select value={area} onChange={(e) => setArea(e.target.value)} className="h-9 w-44 text-xs"><option value="all">All areas</option>{areas.map((a) => <option key={s(a.area)}>{s(a.area)}</option>)}</Select>
                <Select value={sev} onChange={(e) => setSev(e.target.value)} className="h-9 w-32 text-xs"><option value="all">All severities</option>{["critical", "high", "medium", "low"].map((x) => <option key={x}>{x}</option>)}</Select>
              </div>
            </CardHeader>
            <CardContent>
              {!shown.length ? <p className="rounded-xl border border-dashed p-6 text-center text-sm text-muted-foreground">{issues.length ? "No issue matches this filter." : score == null ? "No page could be read, so no check was run." : "No failing check on the pages crawled."}</p> : (
                <div className="overflow-x-auto"><Table>
                  <THead><TR><TH>Id</TH><TH>Check</TH><TH>Severity</TH><TH className="text-right">URLs</TH><TH className="hidden md:table-cell">Template</TH><TH className="text-right">Hours</TH><TH /></TR></THead>
                  <TBody>
                    {(all ? shown : shown.slice(0, 14)).map((i) => {
                      const id = s(i.id), on = open === id, sv = SEV[s(i.severity)] ?? SEV.low;
                      return (
                        <React.Fragment key={id}>
                          <TR className="cursor-pointer" onClick={() => setOpen(on ? null : id)}>
                            <TD className="font-mono text-xs text-muted-foreground">{id}</TD>
                            <TD><p className="font-medium">{s(i.check)}</p><p className="text-[11px] text-muted-foreground">{s(i.area)} · {s(i.status) === "fail" ? "fails" : "warning"}</p></TD>
                            <TD><Badge variant={sv.v}>{s(i.severity)}</Badge></TD>
                            <TD className="text-right tabular">{int(i.urls_affected)}</TD>
                            <TD className="hidden max-w-56 truncate text-xs text-muted-foreground md:table-cell">{s(i.template) || "—"}</TD>
                            <TD className="text-right tabular">{n(i.effort_hours) ?? "—"}</TD>
                            <TD><ChevronDown className={cn("size-4 text-muted-foreground transition-transform", on && "rotate-180")} /></TD>
                          </TR>
                          {on && (
                            <TR className="hover:bg-transparent"><TD colSpan={7} className="bg-muted/40">
                              <div className="grid gap-4 py-2 lg:grid-cols-[1fr_1.4fr]">
                                <div className="space-y-3">
                                  <div><p className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">Why it matters</p><p className="text-[13px] leading-relaxed">{s(i.why)}</p></div>
                                  <div><p className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">Where ({int(i.urls_affected)} URL{n(i.urls_affected) === 1 ? "" : "s"})</p>
                                    <ul className="mt-1 space-y-0.5">{arr<string>(i.sample_urls).map((u) => <li key={u} className="truncate font-mono text-[11px]">{path(u)}</li>)}</ul></div>
                                  <p className="text-[11px] text-muted-foreground">Risk of the change: <b>{s(i.risk) || "—"}</b> · basis: {s(i.basis) || "crawl"}</p>
                                </div>
                                <div><p className="mb-1 text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">Exactly how to change it</p><Fix text={s(i.fix)} /></div>
                              </div>
                            </TD></TR>
                          )}
                        </React.Fragment>
                      );
                    })}
                  </TBody>
                </Table></div>
              )}
              {shown.length > 14 && <Button variant="ghost" size="sm" className="mt-2" onClick={() => setAll(!all)}>{all ? "Show fewer" : `Show all ${shown.length}`}</Button>}
            </CardContent>
          </Card>
        </TabsContent>

        <TabsContent value="schema">
          <div className="grid gap-4 lg:grid-cols-[1fr_2fr]">
            <Card>
              <CardHeader><CardTitle>Found on the site</CardTitle><CardDescription>Schema types and the number of pages carrying each.</CardDescription></CardHeader>
              <CardContent className="space-y-3">
                {found.length ? <div className="flex flex-wrap gap-1.5">{found.map((f) => <Badge key={s(f.type)} variant="success">{s(f.type)} · {int(f.pages)}</Badge>)}</div> : <p className="text-sm text-muted-foreground">No structured data was found on the crawled pages.</p>}
                {errors.length > 0 && <div><p className="mb-1 text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">Validation</p>
                  <ul className="space-y-1.5">{errors.slice(0, 10).map((e, i) => <li key={i} className="text-xs"><Badge variant={s(e.severity) === "error" ? "danger" : "warning"}>{s(e.severity)}</Badge> <span className="font-mono">{path(e.url)}</span> — {s(e.error)}</li>)}</ul></div>}
              </CardContent>
            </Card>
            <Card>
              <CardHeader><CardTitle>Schema build pack</CardTitle><CardDescription>Ready JSON-LD for each missing type, filled from the page&apos;s own crawled values. Values marked “REPLACE:” must be replaced with the true value or the property removed.</CardDescription></CardHeader>
              <CardContent className="space-y-3">
                {!missing.length && <p className="rounded-xl border border-dashed p-6 text-center text-sm text-muted-foreground">{found.length ? "Every page type carries the schema it should." : "Nothing to build — no page was assessed."}</p>}
                {missing.map((m, i) => {
                  const key = `m${i}`, on = open === key, sv = SEV[s(m.severity)] ?? SEV.low;
                  return (
                    <div key={key} className="rounded-xl border">
                      <button type="button" className="flex w-full items-center gap-3 p-3 text-left cursor-pointer" onClick={() => setOpen(on ? null : key)}>
                        <span className="grid size-8 shrink-0 place-items-center rounded-lg text-white" style={{ background: sv.c }}><Braces className="size-4" /></span>
                        <span className="min-w-0 flex-1"><span className="block font-semibold">{s(m.type)}</span><span className="block truncate text-xs text-muted-foreground">{s(m.page_type)} · {int(m.pages)} page{n(m.pages) === 1 ? "" : "s"} · {int(m.placeholders)} value{n(m.placeholders) === 1 ? "" : "s"} to fill</span></span>
                        <ChevronDown className={cn("size-4 text-muted-foreground transition-transform", on && "rotate-180")} />
                      </button>
                      {on && <div className="space-y-2 border-t p-3">
                        <p className="text-[13px] leading-relaxed">{s(m.why)}</p>
                        <p className="text-[11px] text-muted-foreground">Shown for <span className="font-mono">{path(m.sample_url)}</span>{s(m.template) ? ` · template ${s(m.template)}` : ""}</p>
                        <pre className="max-h-80 overflow-auto rounded-xl bg-muted p-3 text-[11px] leading-relaxed scrollbar-thin">{s(m.jsonld)}</pre>
                        <Button size="sm" variant="outline" onClick={() => copy(s(m.jsonld), "JSON-LD")}><Copy className="size-3.5" />Copy JSON-LD</Button>
                      </div>}
                    </div>
                  );
                })}
              </CardContent>
            </Card>
          </div>
        </TabsContent>

        <TabsContent value="js">
          <Card>
            <CardHeader><CardTitle>Raw HTML against the rendered page</CardTitle><CardDescription>One sample URL per template. Copy and links that appear only after JavaScript are invisible to crawlers that do not render — including the crawlers of AI assistants.</CardDescription></CardHeader>
            <CardContent>
              {!jsT.length ? <p className="rounded-xl border border-dashed p-6 text-center text-sm text-muted-foreground">{s(js.note) || "No template was rendered in a browser in this crawl."}</p> : (
                <div className="overflow-x-auto"><Table>
                  <THead><TR><TH>Template</TH><TH>Words: raw → rendered</TH><TH className="text-right">Links raw</TH><TH className="text-right">Links rendered</TH><TH>Risk</TH></TR></THead>
                  <TBody>{jsT.map((t, i) => {
                    const risk = s(t.risk), col = risk === "high" ? "var(--c7)" : risk === "medium" ? "var(--c4)" : "var(--c5)";
                    return (
                      <TR key={i}>
                        <TD><p className="font-medium">{s(t.template)}</p><p className="font-mono text-[11px] text-muted-foreground">{path(t.sample_url)} · {int(t.pages)} page{n(t.pages) === 1 ? "" : "s"}</p></TD>
                        <TD className="min-w-52"><div className="space-y-1">
                          <div className="flex items-center gap-2"><div className="h-2 rounded-full" style={{ width: `${Math.max(2, ((n(t.words_raw) ?? 0) / maxW) * 100)}%`, background: "var(--c6)" }} /><span className="text-[11px] tabular">{int(t.words_raw)}</span></div>
                          <div className="flex items-center gap-2"><div className="h-2 rounded-full" style={{ width: `${Math.max(2, ((n(t.words_rendered) ?? 0) / maxW) * 100)}%`, background: col }} /><span className="text-[11px] tabular">{int(t.words_rendered)}</span></div>
                        </div></TD>
                        <TD className="text-right tabular">{int(t.links_raw)}</TD><TD className="text-right tabular">{int(t.links_rendered)}</TD>
                        <TD><Badge variant={risk === "high" ? "danger" : risk === "medium" ? "warning" : "success"}>{risk || "—"}</Badge>{arr(t.schema_only_rendered).length > 0 && <p className="mt-1 text-[11px] text-muted-foreground">schema only after JS</p>}</TD>
                      </TR>
                    );
                  })}</TBody>
                </Table></div>
              )}
            </CardContent>
          </Card>
        </TabsContent>

        <TabsContent value="speed">
          <Card>
            <CardHeader><CardTitle>Speed and page experience</CardTitle><CardDescription>{s(cwv.source) ? `${s(cwv.source)} — ${s(cwv.note)}` : s(cwv.note) || "No speed data in this run."}</CardDescription></CardHeader>
            <CardContent className="space-y-4">
              {Object.keys(field).length > 0 && <div className="grid gap-2 sm:grid-cols-4">{(["lcp", "inp", "cls", "ttfb"] as const).map((k) => <div key={k} className="rounded-xl border p-3"><p className="text-[11px] uppercase text-muted-foreground">{k} · field</p><p className="font-display text-lg font-bold tabular">{n(field[k]) == null ? "—" : k === "cls" ? n(field[k]) : `${int(field[k])} ms`}</p></div>)}</div>}
              {!lab.length ? <p className="rounded-xl border border-dashed p-6 text-center text-sm text-muted-foreground">Core Web Vitals are not assessed in this run.</p> : (
                <div className="overflow-x-auto"><Table>
                  <THead><TR><TH>Template</TH><TH className="text-right">LCP</TH><TH className="text-right">INP</TH><TH className="text-right">CLS</TH><TH className="text-right">TTFB</TH></TR></THead>
                  <TBody>{lab.map((r, i) => {
                    const cell = (v: unknown, good: number, poor: number, unit = " ms") => <TD className="text-right tabular" style={{ color: n(v) == null ? undefined : n(v)! <= good ? "var(--c5)" : n(v)! <= poor ? "var(--c4)" : "var(--c7)" }}>{n(v) == null ? "not measured" : unit ? `${int(v)}${unit}` : n(v)}</TD>;
                    return <TR key={i}><TD><p className="font-medium">{s(r.template)}</p><p className="font-mono text-[11px] text-muted-foreground">{path(r.url)}</p></TD>{cell(r.lcp, 2500, 4000)}{cell(r.inp, 200, 500)}{cell(r.cls, 0.1, 0.25, "")}{cell(r.ttfb, 800, 1800)}</TR>;
                  })}</TBody>
                </Table></div>
              )}
              <p className="text-[11px] text-muted-foreground">Thresholds: LCP ≤ 2.5 s, INP ≤ 200 ms, CLS ≤ 0.1, TTFB ≤ 0.8 s. Basis: {s(cwv.basis) || "—"}.</p>
            </CardContent>
          </Card>
        </TabsContent>

        <TabsContent value="platform">
          <Card>
            <CardHeader><CardTitle className="flex items-center gap-2"><Cpu className="size-4" style={{ color: "var(--c1)" }} />{s(plat.cms) || "Platform not identified"}</CardTitle>
              <CardDescription>Detected by: {s(plat.detected_by) || "—"}{plat.matches_brief === false ? ` · the brief says “${s(plat.brief_cms)}”` : ""}</CardDescription></CardHeader>
            <CardContent className="grid gap-5 md:grid-cols-2">
              <div><p className="mb-2 text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">What the platform limits</p><ul className="space-y-1.5">{arr<string>(plat.limits).map((t, i) => <li key={i} className="flex gap-2 text-[13px] leading-relaxed"><span className="mt-[7px] size-1.5 shrink-0 rounded-full" style={{ background: "var(--c4)" }} />{t}</li>)}</ul></div>
              <div><p className="mb-2 text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">Where the fixes live on this platform</p>
                {arr<string>(plat.suggestions).length ? <ul className="space-y-1.5">{arr<string>(plat.suggestions).map((t, i) => <li key={i} className="flex gap-2 text-[13px] leading-relaxed"><span className="mt-[7px] size-1.5 shrink-0 rounded-full" style={{ background: "var(--c5)" }} />{t}</li>)}</ul> : <p className="text-sm text-muted-foreground">No platform-specific change is needed on the checks run.</p>}</div>
            </CardContent>
          </Card>
        </TabsContent>

        <TabsContent value="compare">
          <div className="grid gap-4 lg:grid-cols-2">
            <Card>
              <CardHeader><CardTitle className="flex items-center gap-2"><CheckCircle2 className="size-4" style={{ color: "var(--c5)" }} />Where the site wins</CardTitle><CardDescription>{wins.length} check{wins.length === 1 ? "" : "s"} passed.</CardDescription></CardHeader>
              <CardContent>{wins.length ? <ul className="space-y-1.5">{wins.slice(0, 30).map((w, i) => <li key={i} className="flex gap-2 text-[13px]"><CheckCircle2 className="mt-0.5 size-3.5 shrink-0" style={{ color: "var(--c5)" }} /><span><b className="font-medium">{s(w.title)}</b>{s(w.note) ? <span className="text-muted-foreground"> — {s(w.note)}</span> : null}</span></li>)}</ul> : <p className="text-sm text-muted-foreground">No check passed on the pages that could be read.</p>}</CardContent>
            </Card>
            <Card>
              <CardHeader><CardTitle>Against the competitor pages that rank</CardTitle><CardDescription>Same checks, from the crawl of the public pages that rank for target keywords.</CardDescription></CardHeader>
              <CardContent>
                {!vs.length ? <p className="rounded-xl border border-dashed p-6 text-center text-sm text-muted-foreground">No competitor page was crawled for this campaign.</p> : (
                  <Table><THead><TR><TH>Check</TH><TH className="text-right">Brand</TH><TH className="text-right">Competitor median</TH><TH /></TR></THead>
                    <TBody>{vs.map((v, i) => { const f = (x: unknown) => (s(v.unit) === "%" ? pct(x) : int(x)); return <TR key={i}><TD>{s(v.check)}</TD><TD className="text-right tabular">{f(v.brand)}</TD><TD className="text-right tabular">{f(v.competitor_median)}</TD><TD><Badge variant={s(v.verdict) === "ahead" ? "success" : s(v.verdict) === "behind" ? "danger" : "muted"}>{s(v.verdict) || "—"}</Badge></TD></TR>; })}</TBody></Table>
                )}
                {dirs.length > 0 && <div className="mt-4"><p className="mb-1.5 text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">Against the algorithm directives</p>
                  <ul className="space-y-1">{dirs.slice(0, 10).map((d, i) => <li key={i} className="flex items-start gap-2 text-xs"><Badge variant={s(d.status) === "pass" ? "success" : s(d.status) === "fail" ? "danger" : s(d.status) === "warn" ? "warning" : "muted"}>{s(d.status)}</Badge><span>{s(d.directive)}</span></li>)}</ul></div>}
              </CardContent>
            </Card>
          </div>
        </TabsContent>
      </Tabs>

      {(arr<string>(cov.gaps).length > 0 || na.length > 0) && (
        <Card className="border-dashed"><CardHeader><CardTitle className="text-sm">What could not be assessed</CardTitle></CardHeader>
          <CardContent><ul className="space-y-1">{arr<string>(cov.gaps).slice(0, 10).map((g, i) => <li key={i} className="text-xs text-muted-foreground">• {g}</li>)}</ul></CardContent></Card>
      )}
    </div>
  );
}
