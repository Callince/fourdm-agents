"use client";
import * as React from "react";
import { Copy, Globe2, Languages, ListChecks, Map as MapIcon, Tags } from "lucide-react";
import { toast } from "sonner";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/table";

/**
 * Agent 18 — International and multilingual. Markets with first-party clicks, the structure today and recommended,
 * the hreflang audit with the ready tag set, localisation notes and the plan. Runs only when the scope includes it.
 */

type R = Record<string, unknown>;
const rec = (v: unknown): R => (v && typeof v === "object" && !Array.isArray(v) ? (v as R) : {});
const arr = <X = R,>(v: unknown): X[] => (Array.isArray(v) ? (v.filter((x) => x != null) as X[]) : []);
const s = (v: unknown) => (typeof v === "string" ? v : typeof v === "number" ? String(v) : "");
const n = (v: unknown) => (typeof v === "number" && isFinite(v) ? v : null);
const int = (v: unknown) => (n(v) == null ? "—" : Math.round(n(v)!).toLocaleString("en-IN"));
const pct = (v: unknown) => (n(v) == null ? "—" : `${Math.round(n(v)! * 100)}%`);
const path = (u: unknown) => { try { const x = new URL(s(u)); return x.pathname + x.search || "/"; } catch { return s(u); } };

function Tile({ icon: Icon, label, value, sub, color }: { icon: typeof Globe2; label: string; value: React.ReactNode; sub?: React.ReactNode; color: string }) {
  return (
    <Card className="glow-card" style={{ "--glow": color } as React.CSSProperties}>
      <CardContent className="flex items-start gap-3 p-4">
        <span className="grid size-9 shrink-0 place-items-center rounded-xl text-white" style={{ background: color }}><Icon className="size-[18px]" /></span>
        <div className="min-w-0 flex-1"><p className="truncate text-xs text-muted-foreground">{label}</p><p className="font-display text-xl font-bold leading-tight tabular sm:text-2xl">{value}</p>{sub && <p className="truncate text-[11px] text-muted-foreground">{sub}</p>}</div>
      </CardContent>
    </Card>
  );
}

export default function View({ output: o }: { output: Record<string, unknown>; campaignId: string }) {
  if (!Array.isArray(o.markets) && !o.coverage) return null; // stub, skipped or failed run
  const markets = arr(o.markets), st = rec(o.structure), hl = rec(o.hreflang), issues = arr(hl.issues), plan = arr(o.plan), local = arr(o.localisation), engines = arr(o.engines), cov = rec(o.coverage), other = arr(o.other_countries);
  const maxClicks = Math.max(1, ...markets.map((m) => n(m.clicks) ?? 0));
  return (
    <div className="space-y-5">
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <Tile icon={Globe2} label="Markets in the brief" value={int(markets.length)} sub={`${int(st.languages)} language${n(st.languages) === 1 ? "" : "s"}`} color="var(--c6)" />
        <Tile icon={MapIcon} label="Markets with their own section" value={`${markets.filter((m) => m.has_section).length} / ${markets.length}`} sub={s(st.current)} color="var(--c1)" />
        <Tile icon={Tags} label="Pages with hreflang" value={`${int(hl.found)} / ${int(hl.pages)}`} sub={`${issues.length} issue type${issues.length === 1 ? "" : "s"}`} color={issues.some((i) => s(i.severity) === "high") ? "var(--c7)" : "var(--c5)"} />
        <Tile icon={ListChecks} label="Steps in the plan" value={int(plan.length)} sub={`${int(plan.reduce((a, p) => a + (n(p.effort_hours) ?? 0), 0))} hours in all`} color="var(--c4)" />
      </div>

      <div className="grid gap-4 lg:grid-cols-[1.4fr_1fr]">
        <Card>
          <CardHeader><CardTitle className="flex items-center gap-2"><Globe2 className="size-4" style={{ color: "var(--c6)" }} />Markets</CardTitle><CardDescription>Clicks are the brand&apos;s own Search Console rows, last 90 days. A market with no rows sends no measured demand to the site yet.</CardDescription></CardHeader>
          <CardContent>
            {!markets.length ? <p className="rounded-xl border border-dashed p-6 text-center text-sm text-muted-foreground">No market could be read from the brief.</p> : (
              <div className="overflow-x-auto"><Table><THead><TR><TH>Market</TH><TH>hreflang</TH><TH>Clicks 90d</TH><TH className="text-right">Avg position</TH><TH>Own section</TH></TR></THead>
                <TBody>{markets.map((m, i) => (
                  <TR key={i}><TD><p className="font-medium">{s(m.market)}</p><p className="text-[11px] text-muted-foreground">{s(m.language)}</p></TD><TD><Badge variant="outline">{s(m.hreflang_code)}</Badge></TD>
                    <TD className="min-w-40">{n(m.clicks) == null ? <span className="text-xs text-muted-foreground">no rows</span> : <div className="flex items-center gap-2"><div className="h-2 rounded-full" style={{ width: `${Math.max(3, ((n(m.clicks) ?? 0) / maxClicks) * 100)}%`, background: "var(--c6)" }} /><span className="text-xs tabular">{int(m.clicks)} · {pct(m.share)}</span></div>}</TD>
                    <TD className="text-right tabular">{n(m.position) ?? "—"}</TD><TD>{m.has_section ? <Badge variant="success">{s(m.section)}</Badge> : <Badge variant="warning">none</Badge>}</TD></TR>
                ))}</TBody></Table></div>
            )}
            {other.length > 0 && <p className="mt-3 text-xs text-muted-foreground">Other countries sending clicks, not in the brief: {other.slice(0, 6).map((x) => `${s(x.country)} (${int(x.clicks)})`).join(", ")}.</p>}
          </CardContent>
        </Card>
        <Card>
          <CardHeader><CardTitle className="flex items-center gap-2"><MapIcon className="size-4" style={{ color: "var(--c1)" }} />Structure</CardTitle><CardDescription>Read from the crawl: folders, sub-domains, hreflang targets.</CardDescription></CardHeader>
          <CardContent className="space-y-3 text-[13px]">
            <div className="rounded-xl bg-muted/60 p-3"><p className="text-[10px] uppercase tracking-wide text-muted-foreground">Today</p><p className="font-medium">{s(st.current) || "—"}</p></div>
            <div className="rounded-xl p-3 text-white brand-gradient"><p className="text-[10px] uppercase tracking-wide opacity-80">Recommended</p><p className="font-semibold">{s(st.recommended) || "—"}</p></div>
            <p className="leading-relaxed text-muted-foreground">{s(st.why)}</p>
          </CardContent>
        </Card>
      </div>

      <div className="grid gap-4 lg:grid-cols-2">
        <Card>
          <CardHeader><CardTitle className="flex items-center gap-2"><Tags className="size-4" style={{ color: "var(--c7)" }} />hreflang audit</CardTitle><CardDescription>{arr(hl.languages).length ? `Codes found: ${arr(hl.languages).slice(0, 8).map((l) => `${s(l.code)} (${int(l.pages)})`).join(", ")}` : "No hreflang tag was found on the crawled pages."}</CardDescription></CardHeader>
          <CardContent className="space-y-2.5">
            {!issues.length && <p className="rounded-xl border border-dashed p-6 text-center text-sm text-muted-foreground">No hreflang issue on the checks run.</p>}
            {issues.map((i, k) => <div key={k} className="rounded-xl border p-3"><div className="flex flex-wrap items-center gap-2"><Badge variant={s(i.severity) === "high" ? "danger" : s(i.severity) === "medium" ? "warning" : "info"}>{s(i.severity)}</Badge><p className="font-medium">{s(i.issue)}</p><span className="ml-auto text-xs text-muted-foreground tabular">{int(i.pages)} page{n(i.pages) === 1 ? "" : "s"}</span></div>
              <p className="mt-1.5 text-xs leading-relaxed">{s(i.fix)}</p>{arr<string>(i.sample_urls).length > 0 && <p className="mt-1 truncate font-mono text-[11px] text-muted-foreground">{arr<string>(i.sample_urls).slice(0, 4).map(path).join(" · ")}</p>}</div>)}
          </CardContent>
        </Card>
        <Card>
          <CardHeader className="flex-row items-start justify-between gap-3"><div><CardTitle>hreflang set to build</CardTitle><CardDescription>For the home page of every version. URLs of sections that do not exist yet are proposals.</CardDescription></div>
            <Button size="sm" variant="outline" disabled={!s(hl.snippet)} onClick={() => navigator.clipboard?.writeText(s(hl.snippet)).then(() => toast.success("hreflang tags copied"), () => toast.error("Could not copy"))}><Copy className="size-3.5" />Copy</Button></CardHeader>
          <CardContent className="space-y-3">
            {s(hl.snippet) ? <pre className="max-h-64 overflow-auto rounded-xl bg-muted p-3 text-[11px] leading-relaxed scrollbar-thin">{s(hl.snippet)}</pre> : <p className="text-sm text-muted-foreground">No market to build a set for.</p>}
            {engines.length > 0 && <div><p className="mb-1.5 text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">Engines beyond Google</p>
              <ul className="space-y-1.5">{engines.map((e, i) => <li key={i} className="text-xs"><b className="capitalize">{s(e.engine)}</b> <Badge variant="danger">{pct(e.weight)} · {s(e.basis)}</Badge> <span className="text-muted-foreground">{s(e.note)}</span></li>)}</ul></div>}
          </CardContent>
        </Card>
      </div>

      <div className="grid gap-4 lg:grid-cols-2">
        <Card>
          <CardHeader><CardTitle className="flex items-center gap-2"><Languages className="size-4" style={{ color: "var(--c3)" }} />Localisation by market</CardTitle><CardDescription>Localise the keyword portfolio per market — do not translate it.</CardDescription></CardHeader>
          <CardContent className="space-y-3">{local.length ? local.map((l, i) => <div key={i}><p className="text-sm font-semibold">{s(l.market)}</p><ul className="mt-1 space-y-1">{arr<string>(l.notes).map((x, k) => <li key={k} className="text-xs leading-relaxed text-muted-foreground">• {x}</li>)}</ul></div>) : <p className="text-sm text-muted-foreground">No market notes.</p>}</CardContent>
        </Card>
        <Card>
          <CardHeader><CardTitle className="flex items-center gap-2"><ListChecks className="size-4" style={{ color: "var(--c4)" }} />Plan</CardTitle><CardDescription>Each step is written out in full in the change document. Nothing is changed on the site by this application.</CardDescription></CardHeader>
          <CardContent>{plan.length ? <ol className="space-y-2.5">{plan.map((p, i) => <li key={i} className="flex gap-3"><span className="grid size-6 shrink-0 place-items-center rounded-full text-[11px] font-bold text-white" style={{ background: s(p.kind) === "structure" ? "var(--c1)" : s(p.kind) === "hreflang" ? "var(--c7)" : "var(--c3)" }}>{i + 1}</span>
            <span className="min-w-0"><span className="block text-[13px] font-medium">{s(p.title)}</span><span className="block text-xs text-muted-foreground">{s(p.detail)}</span><span className="text-[11px] text-muted-foreground tabular">{s(p.kind)} · {int(p.effort_hours)} h</span></span></li>)}</ol> : <p className="text-sm text-muted-foreground">Nothing to do on the checks run.</p>}</CardContent>
        </Card>
      </div>

      {arr<string>(cov.gaps).length > 0 && (
        <Card className="border-dashed"><CardHeader><CardTitle className="text-sm">What could not be assessed</CardTitle></CardHeader>
          <CardContent><ul className="space-y-1">{arr<string>(cov.gaps).slice(0, 8).map((g, i) => <li key={i} className="text-xs text-muted-foreground">• {g}</li>)}</ul></CardContent></Card>
      )}
    </div>
  );
}
