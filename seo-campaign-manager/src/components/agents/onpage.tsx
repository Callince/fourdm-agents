"use client";
import * as React from "react";
import { ArrowRight, CalendarRange, ChevronDown, Copy, FileText, ImageOff, ListChecks, PenLine, SearchX, Tags } from "lucide-react";
import { toast } from "sonner";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Select } from "@/components/ui/form";
import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/table";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { BarList, Donut } from "@/components/ui/charts";
import { cn } from "@/lib/utils";

/**
 * Agent 12 — On-page content. Page decisions (keep / improve / merge / redirect / remove), metadata before → after,
 * alt text, briefs and the content calendar. Traffic figures are the brand's own Search Console and GA4 rows; search
 * volumes and expected clicks are estimates and are labelled so.
 */

type R = Record<string, unknown>;
const rec = (v: unknown): R => (v && typeof v === "object" && !Array.isArray(v) ? (v as R) : {});
const arr = <X = R,>(v: unknown): X[] => (Array.isArray(v) ? (v.filter((x) => x != null) as X[]) : []);
const s = (v: unknown) => (typeof v === "string" ? v : typeof v === "number" ? String(v) : "");
const n = (v: unknown) => (typeof v === "number" && isFinite(v) ? v : null);
const int = (v: unknown) => (n(v) == null ? "—" : Math.round(n(v)!).toLocaleString("en-IN"));
const path = (u: unknown) => { try { const x = new URL(s(u)); return x.pathname + x.search || "/"; } catch { return s(u); } };
const DEC: Record<string, { c: string; v: "success" | "warning" | "danger" | "info" | "muted"; what: string }> = {
  improve: { c: "var(--c4)", v: "warning", what: "Rewrite or extend" }, merge: { c: "var(--c1)", v: "info", what: "Fold into the stronger page, then 301" }, redirect: { c: "var(--c6)", v: "info", what: "301 to the stronger page" },
  remove: { c: "var(--c7)", v: "danger", what: "No traffic, links or target keyword" }, keep: { c: "var(--c5)", v: "success", what: "Leave the copy as it is" },
};
const copy = (text: string, what: string) => navigator.clipboard?.writeText(text).then(() => toast.success(`${what} copied`), () => toast.error("Could not copy — select the text and copy it by hand"));

function Tile({ icon: Icon, label, value, sub, color }: { icon: typeof Tags; label: string; value: React.ReactNode; sub?: React.ReactNode; color: string }) {
  return (
    <Card className="glow-card" style={{ "--glow": color } as React.CSSProperties}>
      <CardContent className="flex items-start gap-3 p-4">
        <span className="grid size-9 shrink-0 place-items-center rounded-xl text-white" style={{ background: color }}><Icon className="size-[18px]" /></span>
        <div className="min-w-0 flex-1"><p className="truncate text-xs text-muted-foreground">{label}</p><p className="font-display text-xl font-bold leading-tight tabular sm:text-2xl">{value}</p>{sub && <p className="truncate text-[11px] text-muted-foreground">{sub}</p>}</div>
      </CardContent>
    </Card>
  );
}
function Len({ text, min, max }: { text: string; min: number; max: number }) {
  const ok = text.length >= min && text.length <= max;
  return <span className={cn("ml-1.5 rounded px-1 text-[10px] tabular", ok ? "bg-emerald-500/12 text-emerald-700 dark:text-emerald-300" : "bg-rose-500/12 text-rose-700 dark:text-rose-300")}>{text.length}</span>;
}
function BeforeAfter({ label, now, next, min, max }: { label: string; now: string; next: string; min: number; max: number }) {
  return (
    <div className="grid gap-1.5 sm:grid-cols-[84px_1fr_auto_1fr] sm:items-start">
      <p className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground sm:pt-1">{label}</p>
      <p className="rounded-lg bg-muted/60 px-2.5 py-1.5 text-[13px] text-muted-foreground">{now || <i>none</i>}{now && <Len text={now} min={min} max={max} />}</p>
      <ArrowRight className="hidden size-4 text-muted-foreground sm:mt-2 sm:block" />
      <p className="rounded-lg border px-2.5 py-1.5 text-[13px] font-medium" style={{ borderColor: "color-mix(in oklab, var(--c5) 45%, transparent)" }}>{next}<Len text={next} min={min} max={max} /></p>
    </div>
  );
}

export default function View({ output: o }: { output: Record<string, unknown>; campaignId: string }) {
  const [open, setOpen] = React.useState<string | null>(null);
  const [filter, setFilter] = React.useState("action");
  const [all, setAll] = React.useState(false);
  if (!Array.isArray(o.pages) && !o.coverage) return null; // stub or failed run
  const inv = rec(o.inventory), pages = arr(o.pages), gaps = arr(o.gaps), meta = rec(o.metadata), counts = rec(meta.counts), rewrites = arr(meta.rewrites), alt = rec(o.alt), altRw = arr(alt.rewrites), briefs = arr(o.briefs),
    cal = arr(o.calendar), other = rec(o.other), cov = rec(o.coverage), cap = rec(o.capacity);
  const decisions = rec(inv.decisions);
  const shown = pages.filter((p) => (filter === "all" ? true : filter === "action" ? s(p.decision) !== "keep" : s(p.decision) === filter));
  const hasGsc = o.has_gsc === true;
  const countRows = [["No meta description", counts.missing_desc], ["Duplicate title", counts.dup_title], ["Title over 60 characters", counts.long_title], ["No title", counts.missing_title], ["Duplicate description", counts.dup_desc],
    ["No H1", counts.missing_h1], ["More than one H1", counts.multi_h1], ["Keyword in neither title nor H1", counts.keyword_not_in_title]].filter(([, v]) => (n(v) ?? 0) > 0).map(([label, v]) => ({ label: s(label), value: n(v) ?? 0 }));

  return (
    <div className="space-y-5">
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
        <Tile icon={FileText} label="Pages audited" value={int(inv.pages)} sub={`${int(inv.indexable)} indexable · ${int(inv.words_total)} words`} color="var(--c6)" />
        <Tile icon={PenLine} label="Pages needing work" value={int((n(decisions.improve) ?? 0) + (n(decisions.merge) ?? 0) + (n(decisions.redirect) ?? 0) + (n(decisions.remove) ?? 0))} sub={`${int(decisions.improve)} improve · ${int((n(decisions.merge) ?? 0) + (n(decisions.redirect) ?? 0))} merge / redirect`} color="var(--c4)" />
        <Tile icon={SearchX} label="Content gaps" value={int(gaps.length)} sub={gaps.length ? "keyword groups with no page" : o.coverage && !briefs.length && !gaps.length ? "needs the keyword portfolio" : "every keyword has a page"} color="var(--c2)" />
        <Tile icon={Tags} label="Metadata rewrites" value={int(rewrites.length)} sub={`of ${int(counts.pages_checked)} indexable pages`} color="var(--c1)" />
        <Tile icon={ImageOff} label="Images without alt" value={int(alt.missing)} sub={`of ${int(alt.images)} images`} color="var(--c7)" />
      </div>

      <Tabs defaultValue="pages">
        <TabsList>
          <TabsTrigger value="pages"><ListChecks />Page decisions</TabsTrigger>
          <TabsTrigger value="meta"><Tags />Metadata<Badge variant="muted">{rewrites.length}</Badge></TabsTrigger>
          <TabsTrigger value="alt"><ImageOff />Alt text & other</TabsTrigger>
          <TabsTrigger value="briefs"><PenLine />Briefs<Badge variant="muted">{briefs.length}</Badge></TabsTrigger>
          <TabsTrigger value="calendar"><CalendarRange />Calendar</TabsTrigger>
        </TabsList>

        <TabsContent value="pages">
          <div className="grid gap-4 lg:grid-cols-[280px_1fr]">
            <Card>
              <CardHeader><CardTitle>Decisions</CardTitle><CardDescription>One per page, from the checks below.</CardDescription></CardHeader>
              <CardContent className="space-y-3">
                {pages.length ? <Donut data={Object.keys(DEC).filter((k) => n(decisions[k])).map((k) => ({ label: k, value: n(decisions[k]) ?? 0 }))} height={180} /> : <p className="text-sm text-muted-foreground">No page was read.</p>}
                <ul className="space-y-1.5">{Object.entries(DEC).map(([k, d]) => <li key={k} className="flex items-start gap-2 text-xs"><Badge variant={d.v}>{k}</Badge><span className="text-muted-foreground">{d.what}</span><span className="ml-auto font-semibold tabular">{int(decisions[k] ?? 0)}</span></li>)}</ul>
                {gaps.length > 0 && <div className="border-t pt-3"><p className="mb-1.5 text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">Content gaps</p>
                  <ul className="space-y-2">{gaps.slice(0, 6).map((g, i) => <li key={i} className="text-xs"><p className="font-medium">{s(g.cluster) || "Unclustered"}{n(g.volume) != null && <span className="ml-1 font-normal text-muted-foreground">· {int(g.volume)} searches / mo <Badge variant="warning">estimated</Badge></span>}</p>
                    <p className="text-muted-foreground">{arr<string>(g.keywords).slice(0, 3).join(", ")}</p><p className="font-mono text-[11px]">{s(g.page_to_create) ? `create ${path(g.page_to_create)}` : "page to be decided"}</p></li>)}</ul></div>}
              </CardContent>
            </Card>
            <Card>
              <CardHeader className="gap-3 sm:flex-row sm:items-center sm:justify-between">
                <div><CardTitle>Page-wise action sheet</CardTitle><CardDescription>{hasGsc ? "Clicks are Search Console, last 90 days (first-party)." : "Search Console is not connected — decisions rest on the crawl alone."}</CardDescription></div>
                <Select value={filter} onChange={(e) => setFilter(e.target.value)} className="h-9 w-44 text-xs"><option value="action">Needs action</option><option value="all">All pages</option>{Object.keys(DEC).map((k) => <option key={k} value={k}>{k}</option>)}</Select>
              </CardHeader>
              <CardContent>
                {!shown.length ? <p className="rounded-xl border border-dashed p-6 text-center text-sm text-muted-foreground">{pages.length ? "No page matches this filter." : "No page of the site is stored, so nothing could be audited."}</p> : (
                  <div className="overflow-x-auto"><Table>
                    <THead><TR><TH>Page</TH><TH className="hidden md:table-cell">Cluster</TH><TH className="text-right">Words</TH><TH className="text-right">Clicks</TH><TH>Decision</TH><TH /></TR></THead>
                    <TBody>{(all ? shown : shown.slice(0, 15)).map((p) => {
                      const key = s(p.url), on = open === key, t = rec(p.traffic), vs = rec(p.vs_top), d = DEC[s(p.decision)] ?? DEC.keep;
                      return (
                        <React.Fragment key={key}>
                          <TR className="cursor-pointer" onClick={() => setOpen(on ? null : key)}>
                            <TD><p className="max-w-64 truncate font-mono text-xs">{path(p.url)}</p><p className="text-[11px] text-muted-foreground">{s(p.page_type)}{arr(p.issues).length ? ` · ${arr(p.issues).length} issue${arr(p.issues).length === 1 ? "" : "s"}` : ""}</p></TD>
                            <TD className="hidden max-w-40 truncate text-xs text-muted-foreground md:table-cell">{s(p.cluster) || "—"}</TD>
                            <TD className="text-right tabular">{int(p.words)}</TD>
                            <TD className="text-right tabular">{p.traffic ? int(t.clicks) : "—"}{n(t.change) != null && <span className="ml-1 text-[10px]" style={{ color: n(t.change)! < 0 ? "var(--c7)" : "var(--c5)" }}>{n(t.change)! > 0 ? "+" : ""}{Math.round(n(t.change)! * 100)}%</span>}</TD>
                            <TD><Badge variant={d.v}>{s(p.decision)}</Badge></TD>
                            <TD><ChevronDown className={cn("size-4 text-muted-foreground transition-transform", on && "rotate-180")} /></TD>
                          </TR>
                          {on && <TR className="hover:bg-transparent"><TD colSpan={6} className="bg-muted/40"><div className="grid gap-4 py-2 md:grid-cols-2">
                            <div className="space-y-2"><p className="text-[13px] leading-relaxed">{s(p.reason)}</p>
                              {arr<string>(p.issues).length > 0 && <ul className="space-y-1">{arr<string>(p.issues).map((i, k) => <li key={k} className="text-xs text-muted-foreground">• {i}</li>)}</ul>}
                              {s(p.merge_into) && <p className="text-xs">Into: <span className="font-mono">{s(p.merge_into)}</span></p>}
                              {s(p.target_keyword) && <p className="text-xs text-muted-foreground">Target keyword: <b className="text-foreground">{s(p.target_keyword)}</b></p>}</div>
                            <div className="space-y-2 text-xs">
                              {p.traffic ? <p className="rounded-lg border p-2.5 tabular">{int(t.clicks)} clicks · {int(t.impressions)} impressions · position {n(t.position) ?? "—"}{n(t.sessions) != null ? ` · ${int(t.sessions)} organic sessions · ${int(t.key_events)} key events` : ""} <Badge variant="success">observed</Badge></p> : <p className="text-muted-foreground">No first-party traffic data for this page.</p>}
                              {p.vs_top ? <div className="rounded-lg border p-2.5"><p className="font-semibold">Against <span className="font-mono">{s(vs.domain)}</span>{n(vs.competitor_rank) != null ? ` (rank ${vs.competitor_rank} for “${s(vs.keyword)}”)` : ""} <Badge variant="info">crawl</Badge></p>
                                <p className="mt-1 tabular">{int(vs.words)} words here · {int(vs.competitor_words)} there · verdict: <b>{s(vs.verdict)}</b></p>
                                {arr<string>(vs.headings_missing).length > 0 && <p className="mt-1 text-muted-foreground">Sections it has that this page lacks: {arr<string>(vs.headings_missing).slice(0, 5).join(" · ")}</p>}
                                {arr<string>(vs.schema_gap).length > 0 && <p className="mt-1 text-muted-foreground">Schema it has: {arr<string>(vs.schema_gap).join(", ")}</p>}</div> : <p className="text-muted-foreground">No competitor page crawled for this page&apos;s cluster.</p>}
                            </div>
                          </div></TD></TR>}
                        </React.Fragment>
                      );
                    })}</TBody>
                  </Table></div>
                )}
                {shown.length > 15 && <Button variant="ghost" size="sm" className="mt-2" onClick={() => setAll(!all)}>{all ? "Show fewer" : `Show all ${shown.length}`}</Button>}
              </CardContent>
            </Card>
          </div>
        </TabsContent>

        <TabsContent value="meta">
          <div className="grid gap-4 lg:grid-cols-[280px_1fr]">
            <Card><CardHeader><CardTitle>Metadata audit</CardTitle><CardDescription>Indexable pages failing each check.</CardDescription></CardHeader>
              <CardContent>{countRows.length ? <BarList items={countRows} color="var(--c1)" /> : <p className="text-sm text-muted-foreground">{n(counts.pages_checked) ? "No metadata problem found." : "No page was assessed."}</p>}</CardContent></Card>
            <Card>
              <CardHeader><CardTitle>Before → after</CardTitle><CardDescription>Ready to apply. The length badge is checked in code: title up to 60 characters, description 70–160.</CardDescription></CardHeader>
              <CardContent className="space-y-3">
                {!rewrites.length && <p className="rounded-xl border border-dashed p-6 text-center text-sm text-muted-foreground">No rewrite is needed on the pages audited.</p>}
                {(all ? rewrites : rewrites.slice(0, 8)).map((r, i) => (
                  <div key={i} className="space-y-2 rounded-xl border p-3">
                    <div className="flex flex-wrap items-center gap-2"><span className="font-mono text-xs">{path(r.url)}</span>{s(r.keyword) && <Badge variant="outline">{s(r.keyword)}</Badge>}<Badge variant={s(r.source).startsWith("model") ? "brand" : "muted"}>{s(r.source) || "rules"}</Badge>
                      <Button size="sm" variant="ghost" className="ml-auto h-7" onClick={() => copy([s(r.title_new) && `Title: ${s(r.title_new)}`, s(r.desc_new) && `Description: ${s(r.desc_new)}`, s(r.h1_new) && `H1: ${s(r.h1_new)}`].filter(Boolean).join("\n"), "Rewrite")}><Copy className="size-3.5" />Copy</Button></div>
                    {s(r.title_new) && <BeforeAfter label="Title" now={s(r.title_now)} next={s(r.title_new)} min={25} max={60} />}
                    {s(r.desc_new) && <BeforeAfter label="Description" now={s(r.desc_now)} next={s(r.desc_new)} min={70} max={160} />}
                    {s(r.h1_new) && <BeforeAfter label="H1" now={s(r.h1_now)} next={s(r.h1_new)} min={5} max={90} />}
                  </div>
                ))}
                {rewrites.length > 8 && <Button variant="ghost" size="sm" onClick={() => setAll(!all)}>{all ? "Show fewer" : `Show all ${rewrites.length}`}</Button>}
              </CardContent>
            </Card>
          </div>
        </TabsContent>

        <TabsContent value="alt">
          <div className="grid gap-4 lg:grid-cols-[1.6fr_1fr]">
            <Card>
              <CardHeader><CardTitle>Alt text</CardTitle><CardDescription>{s(alt.note) || "Images without alt text."}</CardDescription></CardHeader>
              <CardContent>
                {!altRw.length ? <p className="rounded-xl border border-dashed p-6 text-center text-sm text-muted-foreground">{n(alt.images) ? "Every image has alt text." : "No image was found on the crawled pages."}</p> : (
                  <div className="overflow-x-auto"><Table><THead><TR><TH>Page</TH><TH>Image</TH><TH>Alt text to set</TH></TR></THead>
                    <TBody>{altRw.slice(0, all ? 200 : 12).map((a, i) => <TR key={i}><TD className="font-mono text-xs">{path(a.url)}</TD><TD className="max-w-44 truncate font-mono text-[11px] text-muted-foreground">{s(a.src).split("/").pop()}</TD>
                      <TD><p className="text-[13px]">{s(a.alt_new)}</p><p className="text-[11px] text-muted-foreground">{s(a.basis)} · confirm against the picture</p></TD></TR>)}</TBody></Table></div>
                )}
                {altRw.length > 12 && <Button variant="ghost" size="sm" className="mt-2" onClick={() => setAll(!all)}>{all ? "Show fewer" : `Show all ${altRw.length}`}</Button>}
              </CardContent>
            </Card>
            <Card>
              <CardHeader><CardTitle>Other content</CardTitle><CardDescription>FAQs, product and category copy, PDFs, video, anchors.</CardDescription></CardHeader>
              <CardContent className="space-y-3 text-[13px]">
                {([["Pages answering questions without FAQ markup", arr(other.faq_candidates).map((f) => path(f.url))], ["Portfolio questions no heading answers", arr(other.questions_unanswered).map((q) => s(q.keyword))],
                  ["Product / category pages under 300 words", arr(other.thin_product_category_copy).map((p) => `${path(p.url)} (${int(p.words)})`)], ["PDFs linked from the site", arr(other.pdfs).map((p) => path(p.url))],
                  ["Pages with embedded video", arr(other.videos).map((p) => path(p.url))], ["Pages using “click here” anchors", arr(other.generic_anchor_pages).map((p) => `${path(p.url)} (${int(p.generic_anchors)})`)]] as [string, string[]][]).map(([label, items]) => (
                  <div key={label}><p className="flex items-center justify-between text-xs font-semibold"><span>{label}</span><Badge variant={items.length ? "warning" : "muted"}>{items.length}</Badge></p>
                    {items.length > 0 && <p className="mt-0.5 text-xs text-muted-foreground">{items.slice(0, 5).join(" · ")}{items.length > 5 ? ` · +${items.length - 5}` : ""}</p>}</div>
                ))}
                {s(other.video_note) && <p className="text-[11px] text-muted-foreground">{s(other.video_note)}</p>}
              </CardContent>
            </Card>
          </div>
        </TabsContent>

        <TabsContent value="briefs">
          <div className="space-y-3">
            {!briefs.length && <Card><CardContent className="p-6 text-center text-sm text-muted-foreground">No brief was written — no page needs a rewrite and no content gap is known.</CardContent></Card>}
            {briefs.map((b) => {
              const key = `b${s(b.id)}`, on = open === key, imp = rec(b.impact);
              return (
                <Card key={key}>
                  <button type="button" className="flex w-full items-center gap-3 p-4 text-left cursor-pointer" onClick={() => setOpen(on ? null : key)}>
                    <span className="grid size-9 shrink-0 place-items-center rounded-xl font-mono text-[11px] font-bold text-white" style={{ background: s(b.page_action) === "create" ? "var(--c2)" : "var(--c4)" }}>{s(b.id).replace("B-", "")}</span>
                    <span className="min-w-0 flex-1"><span className="block truncate font-semibold">{s(b.keyword)}</span><span className="block truncate text-xs text-muted-foreground">{s(b.page_action) === "create" ? "new page" : "rewrite"} · {s(b.page) ? path(b.page) : "URL to be decided"} · {s(b.cluster) || "no cluster"}</span></span>
                    {n(imp.value) != null && <span className="hidden text-right text-xs sm:block"><span className="block font-semibold tabular">{int(imp.value)} clicks / mo</span><Badge variant="warning">estimated</Badge></span>}
                    <ChevronDown className={cn("size-4 text-muted-foreground transition-transform", on && "rotate-180")} />
                  </button>
                  {on && <CardContent className="grid gap-4 border-t pt-4 md:grid-cols-2">
                    <div className="space-y-3">
                      <div><p className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">Structure</p><ul className="mt-1 space-y-0.5">{arr<string>(b.outline).map((x, i) => <li key={i} className={cn("text-[13px]", x.startsWith("H1") && "font-semibold")}>{x}</li>)}</ul></div>
                      {arr<string>(b.questions).length > 0 && <div><p className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">Questions to answer</p><ul className="mt-1 space-y-0.5">{arr<string>(b.questions).map((x, i) => <li key={i} className="text-[13px]">• {x}</li>)}</ul></div>}
                    </div>
                    <div className="space-y-3">
                      <div><p className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">Proof to include</p><ul className="mt-1 space-y-0.5">{arr<string>(b.proof).map((x, i) => <li key={i} className="text-[13px]">• {x}</li>)}</ul></div>
                      {arr(b.internal_links).length > 0 && <div><p className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">Internal links</p><ul className="mt-1 space-y-0.5">{arr(b.internal_links).map((l, i) => <li key={i} className="text-xs">{s(l.direction)} <span className="font-mono">{path(l.url)}</span> · anchor “{s(l.anchor)}”</li>)}</ul></div>}
                      <div className="rounded-lg border p-2.5 text-xs"><p><b>Title:</b> {s(b.title)}</p><p className="mt-1"><b>Description:</b> {s(b.description)}</p><p className="mt-1"><b>Schema:</b> {arr<string>(b.schema).join(", ") || "none beyond the template's"}</p>
                        {n(b.word_target) != null && <p className="mt-1 text-muted-foreground">Length guide {int(b.word_target)} words — {s(b.word_target_basis)}{n(b.words_now) != null ? `; now ${int(b.words_now)}` : ""}.</p>}</div>
                      {arr<string>(b.secondary_keywords).length > 0 && <div className="flex flex-wrap gap-1">{arr<string>(b.secondary_keywords).map((k) => <Badge key={k} variant="outline">{k}</Badge>)}</div>}
                    </div>
                  </CardContent>}
                </Card>
              );
            })}
          </div>
        </TabsContent>

        <TabsContent value="calendar">
          <Card>
            <CardHeader><CardTitle>Content calendar</CardTitle><CardDescription>{int(cap.content_per_month)} pieces a month{s(cap.basis) === "assumed" ? " (assumed — the brief gives no capacity)" : " from the brief"}, highest expected impact first. Metadata and alt batches do not use writing capacity.{n(o.backlog_total) ? ` ${int(o.backlog_total)} item(s) do not fit the period.` : ""}</CardDescription></CardHeader>
            <CardContent>
              {!cal.length ? <p className="rounded-xl border border-dashed p-6 text-center text-sm text-muted-foreground">No calendar — there is nothing to schedule.</p> : (
                <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">{cal.map((m) => (
                  <div key={s(m.month)} className="rounded-xl border p-3">
                    <div className="flex items-center justify-between"><p className="font-display font-semibold">{s(m.month)}</p><Badge variant={(n(m.pieces) ?? 0) >= (n(m.capacity) ?? 0) ? "brand" : "muted"}>{int(m.pieces)} / {int(m.capacity)}</Badge></div>
                    <div className="mt-1.5 h-1.5 overflow-hidden rounded-full bg-muted"><div className="h-full rounded-full" style={{ width: `${Math.min(100, ((n(m.pieces) ?? 0) / Math.max(1, n(m.capacity) ?? 1)) * 100)}%`, background: "var(--c5)" }} /></div>
                    <ul className="mt-2.5 space-y-1.5">{arr(m.items).slice(0, 14).map((it, i) => {
                      const t = s(it.type), col = t === "new page" ? "var(--c2)" : t === "rewrite" ? "var(--c4)" : t.includes("batch") ? "var(--c6)" : "var(--c1)";
                      return <li key={i} className="flex items-start gap-2 text-xs"><span className="mt-1 size-2 shrink-0 rounded-full" style={{ background: col }} /><span className="min-w-0"><span className="font-medium">{t}</span> <span className="font-mono text-[11px] text-muted-foreground">{path(it.page)}</span>{s(it.keyword) && <span className="block truncate text-muted-foreground">{s(it.keyword)}{s(it.brief_id) ? ` · ${s(it.brief_id)}` : ""}</span>}</span></li>;
                    })}{arr(m.items).length > 14 && <li className="text-[11px] text-muted-foreground">+{arr(m.items).length - 14} more</li>}</ul>
                  </div>
                ))}</div>
              )}
            </CardContent>
          </Card>
        </TabsContent>
      </Tabs>

      {arr<string>(cov.gaps).length > 0 && (
        <Card className="border-dashed"><CardHeader><CardTitle className="text-sm">What could not be assessed</CardTitle></CardHeader>
          <CardContent><ul className="space-y-1">{arr<string>(cov.gaps).slice(0, 10).map((g, i) => <li key={i} className="text-xs text-muted-foreground">• {g}</li>)}</ul></CardContent></Card>
      )}
    </div>
  );
}
