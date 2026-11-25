"use client";
import * as React from "react";
import { ArrowRight, Copy, CornerDownRight, GitMerge, Link2, Network, Route, Share2, Unlink, Waypoints } from "lucide-react";
import { toast } from "sonner";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/form";
import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/table";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { BarList, Chart } from "@/components/ui/charts";

/**
 * Agent 14 — Site architecture and internal linking. Click depth, internal authority (PageRank computed in code),
 * orphans, cannibalisation with the decision, topic hubs, the specific link list (from → to → anchor) and the
 * redirect map. Depth and links are from the raw HTML crawl; cannibalisation is first-party Search Console.
 */

type R = Record<string, unknown>;
const rec = (v: unknown): R => (v && typeof v === "object" && !Array.isArray(v) ? (v as R) : {});
const arr = <X = R,>(v: unknown): X[] => (Array.isArray(v) ? (v.filter((x) => x != null) as X[]) : []);
const s = (v: unknown) => (typeof v === "string" ? v : typeof v === "number" ? String(v) : "");
const n = (v: unknown) => (typeof v === "number" && isFinite(v) ? v : null);
const int = (v: unknown) => (n(v) == null ? "—" : Math.round(n(v)!).toLocaleString("en-IN"));
const path = (u: unknown) => { try { const x = new URL(s(u)); return x.pathname + x.search || "/"; } catch { return s(u); } };
const copy = (text: string, what: string) => navigator.clipboard?.writeText(text).then(() => toast.success(`${what} copied`), () => toast.error("Could not copy — select the text and copy it by hand"));
const DEC: Record<string, "info" | "warning" | "brand" | "muted"> = { merge: "info", redirect: "warning", differentiate: "brand" };

function Tile({ icon: Icon, label, value, sub, color }: { icon: typeof Link2; label: string; value: React.ReactNode; sub?: React.ReactNode; color: string }) {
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
  const [q, setQ] = React.useState("");
  const [all, setAll] = React.useState(false);
  if (!Array.isArray(o.depth) && !o.coverage) return null; // stub or failed run
  const depth = arr(o.depth), deep = arr(o.deep_targets), orphans = arr(o.orphans), auth = arr(o.authority), cann = arr(o.cannibalisation), hubs = arr(o.hubs), links = arr(o.internal_links), redirects = arr(o.redirects),
    fix = arr(o.fix_links), graph = rec(o.graph), nav = rec(o.navigation), urlIssues = arr(o.url_structure), cov = rec(o.coverage);
  const shown = links.filter((l) => !q || `${s(l.from)} ${s(l.to)} ${s(l.anchor)}`.toLowerCase().includes(q.toLowerCase()));
  const csv = (rows: string[][]) => rows.map((r) => r.map((c) => (/[",\n]/.test(c) ? `"${c.replace(/"/g, '""')}"` : c)).join(",")).join("\n");

  return (
    <div className="space-y-5">
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
        <Tile icon={Network} label="Pages in the link graph" value={int(graph.pages)} sub={`${int(graph.links)} internal links`} color="var(--c6)" />
        <Tile icon={Route} label="Deepest page" value={n(graph.max_depth) == null ? "—" : `${int(graph.max_depth)} clicks`} sub={`${deep.length} target page${deep.length === 1 ? "" : "s"} too deep or unlinked`} color="var(--c4)" />
        <Tile icon={Unlink} label="Orphan pages" value={int(orphans.length)} sub="in the sitemap, linked from nowhere" color="var(--c7)" />
        <Tile icon={GitMerge} label="Cannibalised keywords" value={o.has_gsc === false ? "Not assessed" : int(cann.length)} sub={o.has_gsc === false ? "Search Console is not connected" : "two or more pages on one query"} color="var(--c1)" />
        <Tile icon={Link2} label="Links to add" value={int(n(o.internal_links_total) ?? links.length)} sub={`${int(redirects.length)} redirect${redirects.length === 1 ? "" : "s"} in the map`} color="var(--c5)" />
      </div>

      <div className="grid gap-4 lg:grid-cols-2">
        <Card>
          <CardHeader><CardTitle className="flex items-center gap-2"><Route className="size-4" style={{ color: "var(--c4)" }} />Click depth</CardTitle><CardDescription>Indexable pages by clicks from the home page (links in the raw HTML only).</CardDescription></CardHeader>
          <CardContent>
            <Chart spec={{ type: "bar", data: depth.map((d) => ({ label: /^\d+$/.test(s(d.depth)) ? `${s(d.depth)} click${s(d.depth) === "1" ? "" : "s"}` : "unreachable", value: n(d.pages) ?? 0 })), x: "label", series: [{ key: "value", label: "Pages", color: "var(--c4)" }], height: 220 }} />
            {deep.length > 0 && <div className="mt-3"><p className="mb-1.5 text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">Target pages that sit too deep</p>
              <ul className="space-y-1.5">{deep.slice(0, 6).map((d, i) => <li key={i} className="flex items-start gap-2 text-xs"><Badge variant={d.depth == null ? "danger" : "warning"}>{d.depth == null ? "unlinked" : `depth ${s(d.depth)}`}</Badge><span className="min-w-0"><span className="font-mono">{path(d.url)}</span><span className="block text-muted-foreground">{s(d.why)}</span></span></li>)}</ul></div>}
          </CardContent>
        </Card>
        <Card>
          <CardHeader><CardTitle className="flex items-center gap-2"><Share2 className="size-4" style={{ color: "var(--c1)" }} />Internal authority</CardTitle><CardDescription>{s(graph.method) || "Internal PageRank"} — relative to the strongest page (100).</CardDescription></CardHeader>
          <CardContent>
            {auth.length ? <BarList items={auth.slice(0, 12).map((a) => ({ label: path(a.url), value: n(a.internal_rank) ?? 0, sub: `${int(a.inlinks)} inlinks${a.depth != null ? ` · depth ${s(a.depth)}` : ""}${a.is_target ? " · target page" : ""}` }))} color="var(--c1)" max={100} /> : <p className="rounded-xl border border-dashed p-6 text-center text-sm text-muted-foreground">No link graph — the site was not crawled.</p>}
          </CardContent>
        </Card>
      </div>

      <Tabs defaultValue="links">
        <TabsList>
          <TabsTrigger value="links"><Link2 />Internal link list<Badge variant="muted">{links.length}</Badge></TabsTrigger>
          <TabsTrigger value="hubs"><Waypoints />Topic hubs<Badge variant="muted">{hubs.length}</Badge></TabsTrigger>
          <TabsTrigger value="cann"><GitMerge />Cannibalisation</TabsTrigger>
          <TabsTrigger value="redirects"><CornerDownRight />Redirect map<Badge variant="muted">{redirects.length}</Badge></TabsTrigger>
          <TabsTrigger value="nav"><Network />Orphans & navigation</TabsTrigger>
        </TabsList>

        <TabsContent value="links">
          <Card>
            <CardHeader className="gap-3 sm:flex-row sm:items-center sm:justify-between">
              <div><CardTitle>Links to add</CardTitle><CardDescription>From page → to page → anchor text. Add each in the body copy of the source page.</CardDescription></div>
              <div className="flex gap-2"><Input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Filter by page or anchor" className="h-9 w-52 text-xs" />
                <Button size="sm" variant="outline" disabled={!links.length} onClick={() => copy(csv([["from", "to", "anchor", "why"], ...links.map((l) => [s(l.from), s(l.to), s(l.anchor), s(l.why)])]), "Link sheet (CSV)")}><Copy className="size-3.5" />Copy as CSV</Button></div>
            </CardHeader>
            <CardContent>
              {fix.length > 0 && <div className="mb-4 rounded-xl border p-3" style={{ borderColor: "color-mix(in oklab, var(--c4) 50%, transparent)" }}><p className="text-xs font-semibold">Repoint first — links that go through a redirect</p>
                <ul className="mt-1.5 space-y-1">{fix.slice(0, 6).map((f, i) => <li key={i} className="flex flex-wrap items-center gap-1.5 text-xs"><span className="font-mono">{path(f.link_to_now)}</span><ArrowRight className="size-3 text-muted-foreground" /><span className="font-mono">{path(f.change_to)}</span><span className="text-muted-foreground">· {s(f.where)}</span></li>)}</ul></div>}
              {!shown.length ? <p className="rounded-xl border border-dashed p-6 text-center text-sm text-muted-foreground">{links.length ? "No link matches this filter." : "No link to add on the checks run."}</p> : (
                <div className="overflow-x-auto"><Table><THead><TR><TH>From</TH><TH>To</TH><TH>Anchor</TH><TH className="hidden lg:table-cell">Why</TH></TR></THead>
                  <TBody>{(all ? shown : shown.slice(0, 15)).map((l, i) => <TR key={i}><TD className="font-mono text-xs">{path(l.from)}</TD><TD className="font-mono text-xs">{path(l.to)}</TD><TD><Badge variant="outline">{s(l.anchor)}</Badge></TD><TD className="hidden max-w-md text-xs text-muted-foreground lg:table-cell">{s(l.why)}</TD></TR>)}</TBody></Table></div>
              )}
              {shown.length > 15 && <Button variant="ghost" size="sm" className="mt-2" onClick={() => setAll(!all)}>{all ? "Show fewer" : `Show all ${shown.length}`}</Button>}
            </CardContent>
          </Card>
        </TabsContent>

        <TabsContent value="hubs">
          {!hubs.length ? <Card><CardContent className="p-6 text-center text-sm text-muted-foreground">No cluster could be formed — neither a keyword portfolio nor Search Console queries are available.</CardContent></Card> : (
            <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">{hubs.map((h, i) => (
              <Card key={i}>
                <CardHeader><CardTitle className="text-sm">{s(h.cluster)}</CardTitle><CardDescription>{s(h.note) || `${arr(h.supporting).length} supporting page${arr(h.supporting).length === 1 ? "" : "s"}`}</CardDescription></CardHeader>
                <CardContent className="space-y-2.5">
                  <div className="rounded-xl p-2.5 text-white" style={{ background: h.pillar ? "var(--c1)" : "var(--c7)" }}><p className="text-[10px] uppercase tracking-wide opacity-80">Pillar</p><p className="truncate font-mono text-xs">{h.pillar ? path(h.pillar) : "to be created"}</p>
                    {h.pillar != null && <p className="text-[10px] opacity-80">internal rank {n(h.pillar_rank) ?? "—"} · depth {h.pillar_depth == null ? "—" : s(h.pillar_depth)}</p>}</div>
                  {arr<string>(h.supporting).length > 0 && <ul className="space-y-1 border-l-2 pl-3" style={{ borderColor: "var(--c1)" }}>{arr<string>(h.supporting).slice(0, 6).map((u) => <li key={u} className="truncate font-mono text-[11px]">{path(u)}</li>)}{arr(h.supporting).length > 6 && <li className="text-[11px] text-muted-foreground">+{arr(h.supporting).length - 6} more</li>}</ul>}
                  {arr<string>(h.missing).length > 0 ? <ul className="space-y-0.5">{arr<string>(h.missing).slice(0, 5).map((m, k) => <li key={k} className="text-[11px] text-muted-foreground">• {m}</li>)}{arr(h.missing).length > 5 && <li className="text-[11px] text-muted-foreground">+{arr(h.missing).length - 5} more</li>}</ul> : <Badge variant="success">hub links complete</Badge>}
                </CardContent>
              </Card>
            ))}</div>
          )}
        </TabsContent>

        <TabsContent value="cann">
          <Card>
            <CardHeader><CardTitle>Keyword cannibalisation</CardTitle><CardDescription>Queries where two or more of the brand&apos;s pages each take 20% or more of the impressions — Search Console, last 90 days (first-party).</CardDescription></CardHeader>
            <CardContent className="space-y-3">
              {!cann.length && <p className="rounded-xl border border-dashed p-6 text-center text-sm text-muted-foreground">{o.has_gsc === false ? "Not assessed — Search Console is not connected, so pages competing for one query cannot be measured." : "No query is split between pages on the thresholds used."}</p>}
              {cann.slice(0, all ? 60 : 8).map((c, i) => (
                <div key={i} className="rounded-xl border p-3">
                  <div className="flex flex-wrap items-center gap-2"><p className="font-semibold">“{s(c.keyword)}”</p><Badge variant={DEC[s(c.decision)] ?? "muted"}>{s(c.decision)}</Badge><span className="ml-auto text-xs text-muted-foreground tabular">{int(c.impressions)} impressions · {int(c.clicks)} clicks <Badge variant="success">observed</Badge></span></div>
                  <p className="mt-1 text-xs">Keep <span className="font-mono">{path(c.keep)}</span> <span className="text-muted-foreground">— {s(c.keep_why)}</span></p>
                  <ul className="mt-2 space-y-1.5">{arr(c.others).map((x, k) => <li key={k} className="rounded-lg bg-muted/50 p-2 text-xs"><p><Badge variant={DEC[s(x.decision)] ?? "muted"}>{s(x.decision)}</Badge> <span className="font-mono">{path(x.url)}</span> <span className="text-muted-foreground tabular">· {int(x.clicks)} clicks · position {n(x.position) ?? "—"}</span></p><p className="mt-1 text-muted-foreground">{s(x.why)}</p></li>)}</ul>
                </div>
              ))}
              {cann.length > 8 && <Button variant="ghost" size="sm" onClick={() => setAll(!all)}>{all ? "Show fewer" : `Show all ${cann.length}`}</Button>}
            </CardContent>
          </Card>
        </TabsContent>

        <TabsContent value="redirects">
          <Card>
            <CardHeader className="gap-3 sm:flex-row sm:items-center sm:justify-between"><div><CardTitle>Redirect map</CardTitle><CardDescription>One permanent redirect per row, each straight to its final URL.</CardDescription></div>
              <Button size="sm" variant="outline" disabled={!redirects.length} onClick={() => copy(csv([["from", "to", "reason"], ...redirects.map((r) => [s(r.from), s(r.to), s(r.why)])]), "Redirect map (CSV)")}><Copy className="size-3.5" />Copy as CSV</Button></CardHeader>
            <CardContent>
              {!redirects.length ? <p className="rounded-xl border border-dashed p-6 text-center text-sm text-muted-foreground">No redirect is needed on the checks run.</p> : (
                <div className="overflow-x-auto"><Table><THead><TR><TH>From</TH><TH>To</TH><TH>Kind</TH><TH className="hidden lg:table-cell">Reason</TH></TR></THead>
                  <TBody>{redirects.slice(0, all ? 200 : 15).map((r, i) => <TR key={i}><TD className="font-mono text-xs">{path(r.from)}<span className="ml-1 text-[10px] text-muted-foreground">({s(r.status_now) || "—"})</span></TD><TD className="font-mono text-xs">{r.to ? path(r.to) : <Badge variant="danger">no target</Badge>}</TD><TD><Badge variant="outline">{s(r.kind)}</Badge></TD><TD className="hidden max-w-md text-xs text-muted-foreground lg:table-cell">{s(r.why)}</TD></TR>)}</TBody></Table></div>
              )}
              {redirects.length > 15 && <Button variant="ghost" size="sm" className="mt-2" onClick={() => setAll(!all)}>{all ? "Show fewer" : `Show all ${redirects.length}`}</Button>}
            </CardContent>
          </Card>
        </TabsContent>

        <TabsContent value="nav">
          <div className="grid gap-4 lg:grid-cols-2">
            <Card>
              <CardHeader><CardTitle>Orphan pages</CardTitle><CardDescription>Returned by the server and listed in the sitemap, but no crawled page links to them.</CardDescription></CardHeader>
              <CardContent>{!orphans.length ? <p className="rounded-xl border border-dashed p-6 text-center text-sm text-muted-foreground">None found among the crawled pages.</p> : (
                <ul className="space-y-2">{orphans.slice(0, 12).map((x, i) => <li key={i} className="text-xs"><p className="font-mono">{path(x.url)} <span className="font-sans text-muted-foreground">· {s(x.page_type)}{n(x.clicks) != null ? ` · ${int(x.clicks)} clicks in 90 days` : ""}</span></p>
                  {arr<string>(x.link_from).length > 0 && <p className="text-muted-foreground">Link it from: {arr<string>(x.link_from).map(path).join(", ")}</p>}</li>)}</ul>)}</CardContent>
            </Card>
            <Card>
              <CardHeader><CardTitle>Navigation, breadcrumbs and URLs</CardTitle><CardDescription>Links present on at least 60% of pages are treated as navigation or footer.</CardDescription></CardHeader>
              <CardContent className="space-y-3 text-xs">
                <div><p className="mb-1 font-semibold">In the shared navigation ({arr(nav.links).length})</p><div className="flex flex-wrap gap-1">{arr(nav.links).slice(0, 18).map((l, i) => <Badge key={i} variant={l.is_target ? "brand" : "outline"}>{path(l.url)}</Badge>)}</div></div>
                {arr<string>(nav.targets_not_in_nav).length > 0 && <div><p className="mb-1 font-semibold">Target pages not in the navigation ({arr(nav.targets_not_in_nav).length})</p><p className="font-mono text-muted-foreground">{arr<string>(nav.targets_not_in_nav).slice(0, 8).map(path).join(" · ")}</p></div>}
                <p>{int(rec(nav.breadcrumbs).pages_with)} of {int(rec(nav.breadcrumbs).pages)} indexable pages show a breadcrumb.</p>
                {urlIssues.length ? <ul className="space-y-1.5">{urlIssues.map((u, i) => <li key={i}><Badge variant="warning">{int(u.pages)}</Badge> <b>{s(u.issue)}</b> — <span className="text-muted-foreground">{s(u.fix)}</span></li>)}</ul> : <p className="text-muted-foreground">URL paths are lower-case, hyphenated and within four folder levels.</p>}
              </CardContent>
            </Card>
          </div>
        </TabsContent>
      </Tabs>

      {arr<string>(cov.gaps).length > 0 && (
        <Card className="border-dashed"><CardHeader><CardTitle className="text-sm">What could not be assessed</CardTitle></CardHeader>
          <CardContent><ul className="space-y-1">{arr<string>(cov.gaps).slice(0, 8).map((g, i) => <li key={i} className="text-xs text-muted-foreground">• {g}</li>)}</ul></CardContent></Card>
      )}
    </div>
  );
}
