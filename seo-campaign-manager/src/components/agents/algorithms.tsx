"use client";
import * as React from "react";
import { BadgeCheck, BookOpenCheck, CalendarClock, CircleHelp, ExternalLink, Globe2, ListChecks, ScrollText, TrendingDown, TrendingUp, Wrench, type LucideIcon } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { BarList } from "@/components/ui/charts";
import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/table";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { cn, fmt, fmtInt, pct } from "@/lib/utils";

/* ───────────── helpers shared by the six Authority + AI views (algorithms, backlinks, ai, local, eeat, media) ───────────── */
export type Rec = Record<string, unknown>;
export const isRec = (v: unknown): v is Rec => !!v && typeof v === "object" && !Array.isArray(v);
export const rec = (v: unknown): Rec => (isRec(v) ? v : {});
export const arr = (v: unknown): Rec[] => (Array.isArray(v) ? v.filter(isRec) : []);
export const strs = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string" && !!x.trim()) : []);
export const n = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);
export const s = (v: unknown): string => (typeof v === "string" ? v : typeof v === "number" || typeof v === "boolean" ? String(v) : "");
export const num = (v: unknown, d = 0) => (n(v) == null ? "—" : fmt(n(v), d));
export const share = (v: unknown, d = 0) => pct(n(v), d);
export const monthLabel = (m: unknown) => {
  const d = new Date(`${s(m)}-01T00:00:00Z`);
  return Number.isNaN(d.getTime()) ? s(m) : d.toLocaleString("en-GB", { month: "short", year: "2-digit", timeZone: "UTC" });
};

export function Kpi({ icon: Icon, label, value, sub, color = "var(--c1)" }: { icon: LucideIcon; label: string; value: React.ReactNode; sub?: React.ReactNode; color?: string }) {
  return (
    <div className="glow-card min-w-0 rounded-2xl border p-4" style={{ "--glow": color } as React.CSSProperties}>
      <div className="flex items-center gap-2.5">
        <span className="grid size-9 shrink-0 place-items-center rounded-xl text-white shadow-sm" style={{ background: `linear-gradient(135deg, ${color}, color-mix(in oklab, ${color} 65%, var(--c2)))` }}>
          <Icon className="size-[18px]" />
        </span>
        <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">{label}</p>
      </div>
      <p className="mt-3 font-display text-2xl font-bold tabular leading-none">{value}</p>
      {sub && <p className="mt-1.5 text-xs text-muted-foreground">{sub}</p>}
    </div>
  );
}

export function Section({ title, description, icon: Icon, color = "var(--m-builder)", children, right, className }: { title: string; description?: React.ReactNode; icon?: LucideIcon; color?: string; children: React.ReactNode; right?: React.ReactNode; className?: string }) {
  return (
    <Card className={cn("min-w-0", className)}>
      <CardHeader className="flex-row items-start gap-3">
        {Icon && (
          <span className="mt-0.5 grid size-8 shrink-0 place-items-center rounded-lg" style={{ background: `color-mix(in oklab, ${color} 16%, transparent)`, color }}>
            <Icon className="size-4" />
          </span>
        )}
        <div className="min-w-0 flex-1">
          <CardTitle>{title}</CardTitle>
          {description && <CardDescription className="mt-1">{description}</CardDescription>}
        </div>
        {right}
      </CardHeader>
      <CardContent className="min-w-0">{children}</CardContent>
    </Card>
  );
}

/** Empty panel that says why — never a placeholder number. */
export const Empty = ({ children }: { children: React.ReactNode }) => <p className="rounded-xl border border-dashed px-4 py-6 text-center text-sm text-muted-foreground">{children}</p>;
export const Scroll = ({ children, className }: { children: React.ReactNode; className?: string }) => <div className={cn("-mx-1 overflow-x-auto px-1 scrollbar-thin", className)}>{children}</div>;

const BASIS: Record<string, [string, "success" | "info" | "warning" | "muted"]> = { observed: ["Measured", "success"], estimated: ["Third-party estimate", "info"], assumed: ["Assumed", "warning"] };
export function BasisBadge({ basis }: { basis: unknown }) {
  const t = s(basis).toLowerCase();
  const hit = Object.keys(BASIS).find((k) => t.startsWith(k)) ?? (/demo|synthetic/.test(t) ? "demo" : /estimate/.test(t) ? "estimated" : /not measured/.test(t) ? "none" : "");
  if (hit === "demo") return <Badge variant="warning">Synthetic demo data</Badge>;
  if (hit === "none") return <Badge variant="muted">Not measured</Badge>;
  if (!hit) return t ? <Badge variant="muted">{s(basis)}</Badge> : null;
  return <Badge variant={BASIS[hit][1]}>{BASIS[hit][0]}</Badge>;
}
export function StatusBadge({ status }: { status: unknown }) {
  const t = s(status);
  const v = t === "pass" || t === "confirmed" ? "success" : t === "warn" || t === "inferred" ? "warning" : t === "fail" ? "danger" : "muted";
  const label: Record<string, string> = { pass: "Pass", warn: "Check", fail: "Fail", confirmed: "Confirmed", inferred: "Inferred" };
  return <Badge variant={v}>{label[t] ?? (t || "—")}</Badge>;
}
/** 0–100 bar with the value; "—" when the component was not measured. */
export function Meter({ value, color = "var(--c1)", max = 100 }: { value: unknown; color?: string; max?: number }) {
  const v = n(value);
  if (v == null) return <span className="text-xs text-muted-foreground">—</span>;
  return (
    <div className="flex min-w-[72px] items-center gap-2">
      <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-muted"><div className="h-full rounded-full" style={{ width: `${Math.max(2, Math.min(100, (v / max) * 100))}%`, background: color }} /></div>
      <span className="w-8 text-right text-xs font-semibold tabular">{fmt(v, 0)}</span>
    </div>
  );
}

export function NarrativeCard({ o, color = "var(--c1)" }: { o: Rec; color?: string }) {
  const nv = rec(o.narrative);
  if (!s(nv.summary)) return null;
  return (
    <Card className="glow-card" style={{ "--glow": color } as React.CSSProperties}>
      <CardContent className="space-y-3 p-5">
        <p className="text-sm leading-relaxed">{s(nv.summary)}</p>
        {strs(nv.insights).length > 0 && <ul className="grid gap-x-6 gap-y-1.5 text-[13px] leading-relaxed md:grid-cols-2">{strs(nv.insights).slice(0, 8).map((x, i) => <li key={i} className="flex gap-2"><span className="mt-1.5 size-1.5 shrink-0 rounded-full" style={{ background: `var(--c${(i % 8) + 1})` }} />{x}</li>)}</ul>}
      </CardContent>
    </Card>
  );
}

const OWNER: Record<string, string> = { developer: "Developer", writer: "Writer", seo: "SEO", pr: "PR / outreach", designer: "Designer / video" };
/** The recommended changes. The app only recommends — each one is for a person to carry out. */
export function ActionsCard({ o, color = "var(--c5)" }: { o: Rec; color?: string }) {
  const actions = arr(o.actions).sort((a, b) => (n(a.priority) ?? 9) - (n(b.priority) ?? 9));
  if (!actions.length) return null;
  return (
    <Section title={`Recommended changes (${actions.length})`} description="The app only recommends. Open a row for the exact steps a person follows; they also go into the work plan and the change document." icon={Wrench} color={color}>
      <ul className="divide-y">
        {actions.map((a) => {
          const imp = rec(a.impact);
          return (
            <li key={s(a.id)}>
              <details className="group py-2.5">
                <summary className="flex cursor-pointer list-none flex-wrap items-center gap-2 text-sm">
                  <span className={cn("grid size-6 shrink-0 place-items-center rounded-full text-[11px] font-bold text-white", n(a.priority) === 1 ? "bg-rose-500" : n(a.priority) === 2 ? "bg-amber-500" : "bg-slate-400")}>P{num(a.priority)}</span>
                  <span className="min-w-0 flex-1 font-semibold">{s(a.title)}</span>
                  <Badge variant="outline">{OWNER[s(a.owner)] ?? s(a.owner)}</Badge>
                  {n(a.effort_hours) != null && <Badge variant="muted">{num(a.effort_hours, 1)} h</Badge>}
                  <span className="text-xs text-muted-foreground group-open:hidden">steps ▾</span>
                </summary>
                <div className="mt-2 space-y-2 pl-8 text-[13px] leading-relaxed">
                  <p className="text-muted-foreground">{s(a.detail)}</p>
                  <pre className="overflow-x-auto whitespace-pre-wrap rounded-xl bg-muted/60 p-3 font-sans text-[13px] leading-relaxed">{s(a.how_to)}</pre>
                  {s(imp.metric) && <p className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">Impact: {s(imp.metric)}{n(imp.value) != null && <b className="tabular text-foreground">{Math.abs(n(imp.value)!) < 1 && n(imp.value) !== 0 ? share(imp.value, 0) : num(imp.value, 1)}</b>}<BasisBadge basis={imp.basis} /></p>}
                </div>
              </details>
            </li>
          );
        })}
      </ul>
    </Section>
  );
}
/** What was read and what could not be — shown on every view. */
export function CoverageCard({ o }: { o: Rec }) {
  const c = rec(o.coverage), gaps = strs(c.gaps), sources = strs(c.sources);
  if (!gaps.length && !sources.length) return null;
  return (
    <Section title="What this rests on" description="Sources read in this run, and what could not be read. Nothing missing is filled in." icon={CircleHelp} color="var(--c6)">
      <div className="grid gap-4 md:grid-cols-2">
        <div><p className="mb-1.5 text-xs font-bold uppercase tracking-wider text-muted-foreground">Read</p><ul className="space-y-1 text-[13px]">{sources.map((x, i) => <li key={i} className="flex gap-2"><BadgeCheck className="mt-0.5 size-4 shrink-0 text-emerald-500" />{x}</li>)}{!sources.length && <li className="text-muted-foreground">Nothing could be read.</li>}</ul></div>
        <div><p className="mb-1.5 text-xs font-bold uppercase tracking-wider text-muted-foreground">Not read / not measured</p><ul className="space-y-1 text-[13px]">{gaps.map((x, i) => <li key={i} className="flex gap-2"><CircleHelp className="mt-0.5 size-4 shrink-0 text-amber-500" />{x}</li>)}{!gaps.length && <li className="text-muted-foreground">Nothing — every source was read.</li>}</ul></div>
      </div>
    </Section>
  );
}

/* ───────────── Agent 5 — Algorithm intelligence ───────────── */
const KIND: Record<string, "brand" | "danger" | "info" | "muted" | "default"> = { core: "brand", spam: "danger", documentation: "info", feature: "default", other: "muted" };
const AGENT_LABEL: Record<string, string> = { keywords: "Keywords", content: "Content", technical: "Technical", backlinks: "Backlinks", ai: "AI visibility", local: "Location", architecture: "Architecture", eeat: "E-E-A-T" };

export default function View({ output: o }: { output: Record<string, unknown>; campaignId: string }) {
  const engines = arr(o.engines);
  const changelog = arr(o.changelog);
  const details = rec(o.directive_details), directives = rec(o.directives);
  const [kind, setKind] = React.useState("ranking");
  if (!engines.length) return <Empty>The algorithm document has not been written yet.</Empty>;
  const sys = engines.flatMap((e) => arr(e.systems));
  const confirmed = sys.filter((x) => x.status === "confirmed").length;
  const ov = rec(o.overlay), base = rec(o.baseline);
  const shown = changelog.filter((x) => (kind === "ranking" ? x.kind === "core" || x.kind === "spam" : kind === "all" ? true : x.kind === kind));
  const withSystems = engines.filter((e) => arr(e.systems).length);
  const agents = Object.keys(AGENT_LABEL).filter((a) => arr(details[a]).length || strs(directives[a]).length);
  return (
    <div className="space-y-4">
      <div className="grid grid-cols-2 gap-3 xl:grid-cols-4">
        <Kpi icon={Globe2} label="Engines in play" value={engines.filter((e) => (n(e.weight) ?? 0) > 0).length} sub="weighted by the campaign geography" color="var(--c6)" />
        <Kpi icon={BookOpenCheck} label="Systems set out" value={sys.length} sub={`${confirmed} confirmed by the engine · ${sys.length - confirmed} inferred`} color="var(--c1)" />
        <Kpi icon={ScrollText} label="Change log" value={fmtInt(changelog.length)} sub={`${changelog.filter((x) => x.official === true).length} official · ${changelog.filter((x) => x.official === false).length} unofficial`} color="var(--c3)" />
        <Kpi icon={CalendarClock} label="Sources last read" value={s(o.last_checked) ? new Date(s(o.last_checked)).toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric" }) : "never"} sub={s(base.as_of) ? `baseline of documented systems dated ${s(base.as_of)}` : undefined} color="var(--c4)" />
      </div>
      <NarrativeCard o={o} color="var(--c1)" />
      <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,2fr)]">
        <Section title="Engine weights" description="Planning weights for this geography — an assumption about search share, not a measurement." icon={Globe2} color="var(--c6)" right={<BasisBadge basis="assumed" />}>
          <BarList unit="%" color="var(--c6)" items={engines.map((e) => ({ label: s(e.label) || s(e.engine), value: (n(e.weight) ?? 0) * 100, sub: s(e.covered_by) ? `covered through ${s(e.covered_by)}` : e.in_geography === false && e.engine !== "google" ? "outside this geography — not researched" : `${arr(e.systems).length} systems set out` }))} />
        </Section>
        <Section title="What each engine rewards" description="Confirmed = stated by the engine at the linked source. Inferred = held by the industry, not stated by the engine." icon={BookOpenCheck} color="var(--c1)">
          <Tabs defaultValue={s(withSystems[0]?.engine)}>
            <TabsList>{withSystems.map((e) => <TabsTrigger key={s(e.engine)} value={s(e.engine)}>{s(e.label)}</TabsTrigger>)}</TabsList>
            {withSystems.map((e) => (
              <TabsContent key={s(e.engine)} value={s(e.engine)}>
                {s(e.note) && <p className="mb-3 rounded-xl bg-muted/60 px-3 py-2 text-xs text-muted-foreground">{s(e.note)}</p>}
                <ul className="max-h-[420px] space-y-2.5 overflow-y-auto pr-1 scrollbar-thin">
                  {arr(e.systems).map((x, i) => (
                    <li key={i} className="rounded-xl border p-3">
                      <div className="flex flex-wrap items-center gap-2"><p className="min-w-0 flex-1 text-sm font-semibold">{s(x.name)}</p><StatusBadge status={x.status} /></div>
                      <p className="mt-1 text-[13px] leading-relaxed text-muted-foreground">{s(x.what)}</p>
                      {/^https?:\/\//.test(s(x.source)) ? <a href={s(x.source)} target="_blank" rel="noreferrer" className="mt-1.5 inline-flex max-w-full items-center gap-1 truncate text-xs font-medium text-primary hover:underline"><ExternalLink className="size-3 shrink-0" />{s(x.source).replace(/^https?:\/\//, "")}</a> : <p className="mt-1.5 text-xs italic text-muted-foreground">{s(x.source)}</p>}
                    </li>
                  ))}
                </ul>
              </TabsContent>
            ))}
          </Tabs>
        </Section>
      </div>
      <Section title="Change log and the effect on the brand" icon={ScrollText} color="var(--c3)"
        description={ov.has_gsc ? `Search Console clicks in the ${num(ov.window_days) === "—" ? 14 : num(ov.window_days)} days before each ranking update against the same number of days from it. A before/after reading, not proof of cause.` : "Search Console is not connected, so the effect on the brand cannot be read — dates and sources only."}
        right={<select value={kind} onChange={(e) => setKind(e.target.value)} className="rounded-lg border bg-card px-2 py-1 text-xs font-semibold"><option value="ranking">Core + spam updates</option><option value="documentation">Documentation</option><option value="feature">Features</option><option value="other">Other</option><option value="all">Everything</option></select>}>
        {shown.length ? (
          <Scroll className="max-h-[440px] overflow-y-auto">
            <Table>
              <THead><TR><TH>Date</TH><TH>Engine</TH><TH>Update</TH><TH>Source</TH><TH className="text-right">Brand clicks before → after</TH><TH className="text-right">Change</TH></TR></THead>
              <TBody>{shown.slice(0, 80).map((x, i) => {
                const im = rec(x.brand_impact), ch = n(im.change_pct);
                return (
                  <TR key={i}>
                    <TD className="whitespace-nowrap tabular text-xs">{s(x.date) || "undated"}</TD>
                    <TD className="capitalize">{s(x.engine)}</TD>
                    <TD className="min-w-[220px]"><span className="flex flex-wrap items-center gap-1.5"><Badge variant={KIND[s(x.kind)] ?? "muted"}>{s(x.kind) || "other"}</Badge>{s(x.url) ? <a href={s(x.url)} target="_blank" rel="noreferrer" className="font-medium hover:underline">{s(x.title)}</a> : s(x.title)}</span></TD>
                    <TD>{x.official === true ? <Badge variant="success">Official</Badge> : <Badge variant="warning">Unofficial</Badge>}</TD>
                    <TD className="whitespace-nowrap text-right tabular text-xs">{n(im.before_clicks) != null ? `${fmtInt(n(im.before_clicks))} → ${fmtInt(n(im.after_clicks))}` : <span className="text-muted-foreground" title={s(im.note)}>{isRec(x.brand_impact) ? "not measured" : "n/a"}</span>}</TD>
                    <TD className="text-right">{ch == null ? "—" : <span className={cn("inline-flex items-center gap-1 font-semibold tabular", ch >= 0.05 ? "text-emerald-600 dark:text-emerald-400" : ch <= -0.05 ? "text-rose-600 dark:text-rose-400" : "text-muted-foreground")}>{ch >= 0.05 ? <TrendingUp className="size-3.5" /> : ch <= -0.05 ? <TrendingDown className="size-3.5" /> : null}{ch > 0 ? "+" : ""}{(ch * 100).toFixed(1)}%</span>}</TD>
                  </TR>
                );
              })}</TBody>
            </Table>
          </Scroll>
        ) : <Empty>{changelog.length ? "No item of this kind is stored for these engines." : "No dated update item is stored yet. The systems above come from the bundled baseline."}</Empty>}
      </Section>
      {agents.length > 0 && (
        <Section title="Directives for the other agents" description="Rules every content, link and technical change is checked against." icon={ListChecks} color="var(--c5)">
          <Tabs defaultValue={agents[0]}>
            <TabsList>{agents.map((a) => <TabsTrigger key={a} value={a}>{AGENT_LABEL[a]}</TabsTrigger>)}</TabsList>
            {agents.map((a) => (
              <TabsContent key={a} value={a}>
                <ol className="space-y-2">
                  {(arr(details[a]).length ? arr(details[a]) : strs(directives[a]).map((t) => ({ text: t }) as Rec)).map((d, i) => (
                    <li key={i} className="flex gap-3 text-sm"><span className="grid size-6 shrink-0 place-items-center rounded-full bg-emerald-500/15 text-[11px] font-bold text-emerald-600 dark:text-emerald-300">{i + 1}</span>
                      <span className="min-w-0 flex-1">{s(d.text)} {s(d.status) && <StatusBadge status={d.status} />}{/^https?:\/\//.test(s(d.source)) && <a href={s(d.source)} target="_blank" rel="noreferrer" className="ml-1.5 inline-flex items-center gap-1 text-xs text-primary hover:underline"><ExternalLink className="size-3" />source</a>}</span>
                    </li>
                  ))}
                </ol>
              </TabsContent>
            ))}
          </Tabs>
        </Section>
      )}
      <ActionsCard o={o} />
      <CoverageCard o={o} />
    </div>
  );
}
