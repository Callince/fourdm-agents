"use client";
import * as React from "react";
import { Crown, Eye, EyeOff, FlaskConical, Megaphone, PauseCircle, Radar, Ruler, ShieldCheck, Sparkles, Swords, Tag, TrendingUp } from "lucide-react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/table";
import { EmptyState } from "@/components/ui/states";
import { Heatmap, PALETTE } from "@/components/ui/charts";
import { cn } from "@/lib/utils";
import type { AgentViewProps } from "./index";

/**
 * S8 view, and the building blocks of the Competitors page. Every block renders safely on partial output.
 * Observed figures are exact; every modelled figure carries a "modelled" badge and is only ever a low–high range.
 */
export const ACCENT = "var(--m-aiq)";
type Org = { platform: string; posts: number; posts_per_week: number; engagement_rate: number | null; followers: number | null; engagements?: number };
export type Comp = {
  name: string; key: string; domain?: string; cell?: string; is_brand?: boolean;
  meta?: { active_ads?: number; total_ads?: number; new_per_week?: number | null; run_days_median?: number | null; formats?: Record<string, number>; placements?: Record<string, number>; capped?: boolean };
  google?: { active_ads?: number; total_ads?: number; formats?: Record<string, number>; capped?: boolean };
  organic?: { platforms?: Org[]; basis?: string };
  themes?: { theme: string; label?: string; share: number; ads?: number }[]; offers?: string[]; hooks?: string[]; tone?: string | null;
  spend?: { low: number | null; high: number | null; basis?: string; shown?: boolean; why_not?: string; label?: string };
  rank?: { value: number | null; shown?: boolean; why_not?: string; of?: number };
  traffic?: { low: number | null; high: number | null; basis?: string; shown?: boolean; why_not?: string; corrected?: boolean; source?: string };
  completeness?: number; notes?: string[];
};
type Sov = { name: string; key?: string; share: number | null; is_brand?: boolean; value?: number | null };
type Acc = { target: number | null; measured: number | null; label: string; note?: string };
export type S8 = {
  competitors?: Comp[]; brand?: Comp; sov?: { ad?: Sov[]; search?: Sov[]; social?: Sov[]; basis?: Record<string, string> };
  accuracy?: Record<string, Acc>; model?: { status?: string; n_brands?: number; min_brands?: number; method?: string; validation?: string; pairwise_accuracy?: number | null; band_coverage?: number | null; mape?: number | null; paused?: string[]; basis_points?: string };
  partial?: boolean; notice?: string; reading?: string; as_of?: string; currency?: string; modelled_ok?: boolean | null; is_demo?: boolean; theme_labels?: Record<string, string>;
  tagging?: { new_items?: number; rules?: number; local?: number; model?: number }; white_space?: { theme: string; label: string }[]; coverage?: { sources?: string[]; gaps?: string[] };
};
export type CellMap = Record<string, { display: string; basis?: string; low?: number | null; high?: number | null }>;

const arr = <T,>(v: T[] | undefined | null): T[] => (Array.isArray(v) ? v : []);
const SYM: Record<string, string> = { INR: "₹", USD: "$", EUR: "€", GBP: "£", AED: "AED " };
/** The same formatting the numbers register prints, so the page and the report read alike. */
export const money = (n: number | null | undefined, cur = "INR") => (n == null || !isFinite(n) ? "—" : `${SYM[cur] ?? cur + " "}${new Intl.NumberFormat(cur === "INR" ? "en-IN" : "en", { maximumFractionDigits: Math.abs(n) < 100 ? 2 : 0 }).format(n)}`);
export const count = (n: number | null | undefined, cur = "INR") => (n == null || !isFinite(n) ? "—" : new Intl.NumberFormat(cur === "INR" ? "en-IN" : "en", { maximumFractionDigits: 0 }).format(n));
export const pct = (share: number | null | undefined) => (share == null || !isFinite(share) ? "—" : `${new Intl.NumberFormat("en-IN", { maximumFractionDigits: Math.abs(share * 100) < 10 ? 1 : 0 }).format(share * 100)}%`);

export function ModelledBadge({ label, className }: { label?: string; className?: string }) {
  return <Badge variant={label === "directional" ? "warning" : "info"} className={className} title="Modelled from public data — never a measured figure. Shown as a range."><FlaskConical /> modelled{label === "directional" ? " · directional" : ""}</Badge>;
}
const LABEL_VARIANT: Record<string, "success" | "info" | "warning" | "muted" | "danger"> = { exact: "success", validated: "success", range: "info", directional: "warning", not_calibrated: "muted", paused: "danger" };
export const AccuracyBadge = ({ label }: { label: string }) => <Badge variant={LABEL_VARIANT[label] ?? "muted"}>{label.replace(/_/g, " ")}</Badge>;

function Tile({ icon: Icon, color, label, value, sub }: { icon: React.ComponentType<{ className?: string }>; color: string; label: string; value: React.ReactNode; sub?: React.ReactNode }) {
  return (
    <Card className="glow-card" style={{ "--glow": color } as React.CSSProperties}>
      <CardContent className="flex items-start gap-3 p-4">
        <span className="grid size-10 shrink-0 place-items-center rounded-xl text-white shadow-sm" style={{ background: color }}><Icon className="size-5" /></span>
        <div className="min-w-0">
          <p className="text-[11px] font-bold uppercase tracking-wider text-muted-foreground">{label}</p>
          <p className="truncate font-display text-xl font-bold tabular">{value}</p>
          {sub && <p className="text-xs text-muted-foreground">{sub}</p>}
        </div>
      </CardContent>
    </Card>
  );
}

export function Tiles({ o }: { o: S8 }) {
  const comps = arr(o.competitors), all = [...(o.brand ? [o.brand] : []), ...comps];
  const ads = (c: Comp) => (c.meta?.active_ads ?? 0) + (c.google?.active_ads ?? 0);
  const lead = [...comps].sort((a, b) => ads(b) - ads(a))[0];
  const brandSov = arr(o.sov?.ad).find((x) => x.is_brand)?.share ?? null;
  const m = o.model ?? {};
  const statusLabel = m.status === "ready" ? "Calibrated" : m.status === "paused" ? "Paused" : m.status === "not_calibrated" ? "Not calibrated" : "—";
  return (
    <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
      <Tile icon={Swords} color="var(--c1)" label="Competitors read" value={comps.length} sub={`${count(all.reduce((s, c) => s + ads(c), 0))} active ads across the set${o.as_of ? ` · as of ${o.as_of}` : ""}`} />
      <Tile icon={Megaphone} color="var(--c2)" label="Heaviest advertiser" value={lead ? lead.name : "—"} sub={lead ? `${count(ads(lead))} active ads (observed)` : "No ads stored"} />
      <Tile icon={Radar} color="var(--c5)" label="Brand's ad share of voice" value={pct(brandSov)} sub="Share of active ads in the public libraries — presence, not money" />
      <Tile icon={m.status === "paused" ? PauseCircle : ShieldCheck} color={m.status === "ready" ? "var(--c3)" : "var(--c4)"} label="Spend model" value={statusLabel}
        sub={m.status === "not_calibrated" ? `${m.n_brands ?? 0} of ${m.min_brands ?? 8} client brands needed` : m.pairwise_accuracy != null ? `Ranking ${pct(m.pairwise_accuracy)} · band covers ${pct(m.band_coverage)} on held-out brands` : "No validation yet"} />
    </div>
  );
}

export function Notice({ o }: { o: S8 }) {
  if (!o.notice) return null;
  const hidden = o.modelled_ok !== true || o.model?.status !== "ready";
  return (
    <div className={cn("flex items-start gap-3 rounded-2xl border p-4 text-sm", hidden ? "border-amber-500/40 bg-amber-500/5" : "border-sky-500/30 bg-sky-500/5")}>
      {hidden ? <EyeOff className="mt-0.5 size-5 shrink-0 text-amber-600 dark:text-amber-400" /> : <Eye className="mt-0.5 size-5 shrink-0 text-sky-600 dark:text-sky-400" />}
      <p className="min-w-0">{o.notice}{o.is_demo ? " This is the demo brand: competitors and the calibration panel are synthetic." : ""}</p>
    </div>
  );
}

/** One share-of-voice list: the brand is picked out; a brand with nothing to measure says so. */
export function ShareBars({ title, basis, rows, modelled }: { title: string; basis?: string; rows: Sov[]; modelled?: boolean }) {
  const have = rows.filter((r) => r.share != null);
  const max = Math.max(0.0001, ...have.map((r) => r.share!));
  return (
    <Card>
      <CardHeader><CardTitle className="flex flex-wrap items-center gap-2">{title} {modelled && <ModelledBadge />}</CardTitle>{basis && <CardDescription className="text-xs">{basis}</CardDescription>}</CardHeader>
      <CardContent>
        {!have.length ? <p className="rounded-xl border border-dashed p-4 text-center text-sm text-muted-foreground">Nothing could be read for this share yet.</p> : (
          <ul className="space-y-2">
            {[...rows].sort((a, b) => (b.share ?? -1) - (a.share ?? -1)).map((r, i) => (
              <li key={r.name} className="text-sm">
                <div className="flex items-center gap-2">
                  <span className={cn("min-w-0 flex-1 truncate", r.is_brand && "font-bold")}>{r.name}{r.is_brand && <Badge variant="brand" className="ml-2">the brand</Badge>}</span>
                  <span className="tabular font-semibold">{pct(r.share)}</span>
                </div>
                <div className="mt-1 h-2 overflow-hidden rounded-full bg-muted"><div className="h-full rounded-full" style={{ width: `${r.share != null ? Math.max(2, (r.share / max) * 100) : 0}%`, background: r.is_brand ? "var(--c2)" : PALETTE[(i + 2) % PALETTE.length] }} /></div>
              </li>
            ))}
          </ul>
        )}
      </CardContent>
    </Card>
  );
}
export function ShareOfVoice({ o }: { o: S8 }) {
  return (
    <div className="grid gap-4 lg:grid-cols-3">
      <ShareBars title="Ad share of voice" basis={o.sov?.basis?.ad ?? "Active ads in the public libraries (observed)"} rows={arr(o.sov?.ad)} />
      <ShareBars title="Search share of voice" basis={o.sov?.basis?.search ?? "Third-party traffic estimates"} rows={arr(o.sov?.search)} modelled />
      <ShareBars title="Social share of voice" basis={o.sov?.basis?.social ?? "Engagement on posts (observed)"} rows={arr(o.sov?.social)} />
    </div>
  );
}

const FORMAT_COLOR: Record<string, string> = { video: "var(--c1)", image: "var(--c3)", carousel: "var(--c4)", text: "var(--c6)", unknown: "var(--c8)" };
function MixBar({ mix }: { mix?: Record<string, number> }) {
  const e = Object.entries(mix ?? {}).filter(([, v]) => v > 0).sort((a, b) => b[1] - a[1]);
  if (!e.length) return <span className="text-muted-foreground">—</span>;
  return (
    <div className="min-w-28">
      <div className="flex h-2 overflow-hidden rounded-full bg-muted">{e.map(([k, v]) => <div key={k} title={`${k} ${pct(v)}`} style={{ width: `${v * 100}%`, background: FORMAT_COLOR[k] ?? "var(--c8)" }} />)}</div>
      <p className="mt-1 truncate text-[11px] text-muted-foreground">{e.slice(0, 3).map(([k, v]) => `${k} ${pct(v)}`).join(" · ")}</p>
    </div>
  );
}

export function ActivityTable({ o }: { o: S8 }) {
  const all = [...(o.brand ? [o.brand] : []), ...arr(o.competitors)];
  if (!all.length) return null;
  return (
    <Card>
      <CardHeader><CardTitle>Who ran what, and how heavily</CardTitle><CardDescription>Observed in the Meta Ad Library and the Google Ads Transparency Center{o.as_of ? `, as of ${o.as_of}` : ""}. Exact counts; a “+” means the pull reached this run&apos;s cap, so the count is a floor.</CardDescription></CardHeader>
      <CardContent className="overflow-x-auto px-2 sm:px-5">
        <Table>
          <THead><TR><TH>Brand</TH><TH className="text-right">Active Meta ads</TH><TH className="text-right">Active Google ads</TH><TH className="text-right">New creatives / week</TH><TH className="text-right">Median run</TH><TH>Meta formats</TH><TH>Posting</TH></TR></THead>
          <TBody>
            {all.map((c) => (
              <TR key={c.key} className={cn(c.is_brand && "bg-[color-mix(in_oklab,var(--c2)_7%,transparent)]")}>
                <TD className="whitespace-nowrap font-semibold">{c.name}{c.is_brand && <Badge variant="brand" className="ml-2">the brand</Badge>}</TD>
                <TD className="text-right tabular">{count(c.meta?.active_ads ?? 0)}{c.meta?.capped ? "+" : ""}</TD>
                <TD className="text-right tabular">{count(c.google?.active_ads ?? 0)}{c.google?.capped ? "+" : ""}</TD>
                <TD className="text-right tabular">{c.meta?.new_per_week ?? "—"}</TD>
                <TD className="whitespace-nowrap text-right tabular">{c.meta?.run_days_median != null ? `${Math.round(c.meta.run_days_median)} days` : "—"}</TD>
                <TD><MixBar mix={c.meta?.formats} /></TD>
                <TD className="text-xs text-muted-foreground">{arr(c.organic?.platforms).length ? arr(c.organic?.platforms).map((p) => `${p.platform} ${p.posts_per_week}/wk`).join(" · ") : "no posts read"}</TD>
              </TR>
            ))}
          </TBody>
        </Table>
      </CardContent>
    </Card>
  );
}

export function ThemeMap({ o }: { o: S8 }) {
  const all = [...(o.brand ? [o.brand] : []), ...arr(o.competitors)].filter((c) => arr(c.themes).length);
  if (!all.length) return <EmptyState icon={Tag} title="No creatives tagged yet" body="Themes, offers and hooks appear once the ad libraries have been read for these brands." />;
  const totals = new Map<string, number>();
  for (const c of all) for (const t of arr(c.themes)) totals.set(t.theme, (totals.get(t.theme) ?? 0) + t.share);
  const themes = [...totals.entries()].sort((a, b) => b[1] - a[1]).slice(0, 9).map(([t]) => t);
  const label = (t: string) => o.theme_labels?.[t] ?? all.flatMap((c) => arr(c.themes)).find((x) => x.theme === t)?.label ?? t.replace(/_/g, " ");
  const data = all.flatMap((c) => themes.map((t) => ({ row: c.name, col: label(t), value: Math.round((arr(c.themes).find((x) => x.theme === t)?.share ?? 0) * 100) })));
  return (
    <Card>
      <CardHeader>
        <CardTitle>Creative themes</CardTitle>
        <CardDescription>Share of each brand&apos;s active ads on a theme, from the tagging ladder{o.tagging ? ` — rules and a local model tag first; ${o.tagging.model ?? 0} creative(s) in this run needed a model` : ""}. What competitors run, not proof that it works.</CardDescription>
      </CardHeader>
      <CardContent>
        <Heatmap data={data} rows={all.map((c) => c.name)} cols={themes.map(label)} rowKey="row" colKey="col" valueKey="value" unit="%" />
        {arr(o.white_space).length > 0 && <p className="mt-3 flex items-start gap-2 text-sm"><Sparkles className="mt-0.5 size-4 shrink-0 text-[var(--c4)]" /><span>Competitors lean on <b>{arr(o.white_space).map((w) => w.label).join(", ")}</b>; the brand runs little or nothing there.</span></p>}
      </CardContent>
    </Card>
  );
}

export function OffersHooks({ o }: { o: S8 }) {
  const all = [...(o.brand ? [o.brand] : []), ...arr(o.competitors)];
  if (!all.some((c) => arr(c.offers).length || arr(c.hooks).length)) return null;
  return (
    <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
      {all.map((c, i) => (
        <Card key={c.key}>
          <CardContent className="space-y-2.5 p-4">
            <p className="flex items-center gap-2 font-display font-semibold"><span className="size-2.5 rounded-full" style={{ background: c.is_brand ? "var(--c2)" : PALETTE[(i + 2) % PALETTE.length] }} />{c.name}{c.tone && <Badge variant="outline" className="ml-auto">{c.tone} tone</Badge>}</p>
            <div><p className="text-[11px] font-bold uppercase tracking-wider text-muted-foreground">Offers seen</p>
              {arr(c.offers).length ? <div className="mt-1 flex flex-wrap gap-1.5">{arr(c.offers).slice(0, 5).map((x) => <Badge key={x} variant="warning">{x}</Badge>)}</div> : <p className="text-sm text-muted-foreground">None found in its ads</p>}</div>
            <div><p className="text-[11px] font-bold uppercase tracking-wider text-muted-foreground">Hooks</p>
              {arr(c.hooks).length ? <div className="mt-1 flex flex-wrap gap-1.5">{arr(c.hooks).slice(0, 4).map((x) => <Badge key={x}>{x.replace(/_/g, " ")}</Badge>)}</div> : <p className="text-sm text-muted-foreground">—</p>}</div>
          </CardContent>
        </Card>
      ))}
    </div>
  );
}

/** Spend: only ever a low–high bar on a common scale, with its badge — or the plain reason nothing is shown. */
export function SpendRanges({ o, cells }: { o: S8; cells?: CellMap }) {
  const cur = o.currency ?? "INR";
  const comps = arr(o.competitors), brand = o.brand;
  const shown = comps.filter((c) => c.spend?.shown && c.spend.low != null && c.spend.high != null);
  const max = Math.max(1, ...shown.map((c) => c.spend!.high!), brand?.spend?.shown && brand.spend.high != null ? brand.spend.high : 0);
  const disp = (c: Comp, end: "low" | "high") => cells?.[`S8.spend.${c.cell}.${end}`]?.display ?? money(c.spend?.[end], cur);
  const hiddenWhy = comps.find((c) => !c.spend?.shown)?.spend?.why_not;
  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex flex-wrap items-center gap-2"><TrendingUp className="size-4 text-[var(--c1)]" /> Monthly ad spend {shown.length > 0 && <ModelledBadge label={shown[0].spend?.label} />}</CardTitle>
        <CardDescription>A competitor&apos;s spend is never a single figure: each bar is the model&apos;s 80% band, in {cur} per month. The brand&apos;s own figure is first-party.</CardDescription>
      </CardHeader>
      <CardContent className="space-y-3">
        {brand?.spend?.shown && brand.spend.low != null && (
          <Row name={brand.name} badge={<Badge variant="success">observed</Badge>} text={cells?.[`S8.spend.${brand.cell}`]?.display ?? money(brand.spend.low, cur)} rank={brand.rank}>
            <div className="absolute inset-y-0 w-1.5 rounded-full bg-[var(--c2)]" style={{ left: `calc(${(brand.spend.low / max) * 100}% - 3px)` }} />
          </Row>
        )}
        {comps.map((c, i) => c.spend?.shown && c.spend.low != null && c.spend.high != null ? (
          <Row key={c.key} name={c.name} badge={<ModelledBadge label={c.spend.label} />} text={`${disp(c, "low")} – ${disp(c, "high")}`} rank={c.rank}>
            <div className="absolute inset-y-0 rounded-full opacity-80" style={{ left: `${(c.spend.low / max) * 100}%`, width: `${Math.max(1.5, ((c.spend.high - c.spend.low) / max) * 100)}%`, background: PALETTE[(i + 2) % PALETTE.length] }} />
          </Row>
        ) : (
          <div key={c.key} className="flex flex-wrap items-center gap-2 text-sm"><span className="w-32 shrink-0 truncate font-semibold">{c.name}</span><Badge variant="muted">not shown</Badge></div>
        ))}
        {!comps.length && <p className="text-sm text-muted-foreground">The brief names no competitors.</p>}
        {hiddenWhy && <p className="rounded-xl bg-muted/60 p-3 text-xs text-muted-foreground">{hiddenWhy}</p>}
      </CardContent>
    </Card>
  );
}
function Row({ name, badge, text, rank, children }: { name: string; badge: React.ReactNode; text: string; rank?: Comp["rank"]; children: React.ReactNode }) {
  return (
    <div className="text-sm">
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <span className="min-w-0 max-w-[45%] truncate font-semibold">{name}</span>{badge}
        {rank?.shown && rank.value != null && <Badge variant="outline" title="Who outspends whom — shown because pairwise accuracy met its target on held-out brands"><Crown /> #{rank.value}{rank.of ? ` of ${rank.of}` : ""}</Badge>}
        <span className="ml-auto whitespace-nowrap tabular font-semibold">{text}</span>
      </div>
      <div className="relative mt-1.5 h-2.5 rounded-full bg-muted">{children}</div>
    </div>
  );
}

export function TrafficRanges({ o, cells }: { o: S8; cells?: CellMap }) {
  const all = [...(o.brand ? [o.brand] : []), ...arr(o.competitors)].filter((c) => c.traffic);
  if (!all.length) return null;
  const cur = o.currency ?? "INR";
  return (
    <Card>
      <CardHeader><CardTitle>Monthly organic search visits</CardTitle><CardDescription>Competitors: the median of the available third-party estimates, as a range. The brand: its own Search Console clicks where connected.</CardDescription></CardHeader>
      <CardContent>
        <ul className="divide-y">
          {all.map((c) => {
            const t = c.traffic!;
            const obs = t.basis === "observed";
            const text = !t.shown || t.low == null ? null : obs ? (cells?.[`S8.traffic.${c.cell}`]?.display ?? count(t.low, cur)) : `${cells?.[`S8.traffic.${c.cell}.low`]?.display ?? count(t.low, cur)} – ${cells?.[`S8.traffic.${c.cell}.high`]?.display ?? count(t.high, cur)}`;
            return (
              <li key={c.key} className="flex flex-wrap items-center gap-2 py-2 text-sm">
                <span className={cn("min-w-0 flex-1 truncate", c.is_brand && "font-bold")}>{c.name}</span>
                {text ? <>{obs ? <Badge variant="success">observed</Badge> : <ModelledBadge label={t.corrected ? undefined : "directional"} />}<span className="tabular font-semibold">{text}</span></> : <span className="text-xs text-muted-foreground" title={t.why_not}>not shown</span>}
              </li>
            );
          })}
        </ul>
      </CardContent>
    </Card>
  );
}

const ACC_ROWS: [string, string, string][] = [
  ["activity", "Active ads, formats, run dates, posting rate", "Observed directly"],
  ["themes", "Creative themes, hooks, offers, tone", "Tagging ladder vs a labelled check set"],
  ["pairwise", "Who outspends whom", "Pairwise ranking from the spend model"],
  ["spend_band", "Absolute monthly spend", "True values inside the stated 80% band"],
  ["traffic", "Organic search traffic", "Error per category against client truth"],
];
export function AccuracyTable({ o }: { o: S8 }) {
  const a = o.accuracy ?? {};
  if (!Object.keys(a).length) return null;
  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2"><Ruler className="size-4 text-[var(--c3)]" /> Accuracy: target, measured, shown as</CardTitle>
        <CardDescription>Accuracy is measured on brands the model never trained on — never promised. A metric below its target is shown as directional; one that drifts is paused.</CardDescription>
      </CardHeader>
      <CardContent className="overflow-x-auto px-2 sm:px-5">
        <Table>
          <THead><TR><TH>Metric</TH><TH className="text-right">Target</TH><TH className="text-right">Measured</TH><TH>Shown as</TH></TR></THead>
          <TBody>
            {ACC_ROWS.filter(([k]) => a[k]).map(([k, label, how]) => (
              <TR key={k}>
                <TD><p className="font-semibold">{label}</p><p className="text-xs text-muted-foreground">{a[k].note ?? how}</p></TD>
                <TD className="whitespace-nowrap text-right tabular">{a[k].target != null ? `≥ ${pct(a[k].target)}` : "per category"}</TD>
                <TD className={cn("whitespace-nowrap text-right tabular font-semibold", a[k].measured == null && "font-normal text-muted-foreground")}>{a[k].measured != null ? pct(a[k].measured) : "not measured"}</TD>
                <TD>{o.model?.paused?.includes(k) ? <AccuracyBadge label="paused" /> : <AccuracyBadge label={a[k].label} />}</TD>
              </TR>
            ))}
          </TBody>
        </Table>
        {o.model?.method && <p className="mt-3 px-3 text-xs text-muted-foreground"><b>Method.</b> {o.model.method}. Validation: {o.model.validation ?? "leave-one-brand-out"}; {o.model.n_brands ?? 0} calibration brand(s){o.model.basis_points ? ` (${o.model.basis_points})` : ""}.</p>}
      </CardContent>
    </Card>
  );
}

export default function View({ output }: AgentViewProps) {
  const o = (output ?? {}) as S8;
  if (!o.competitors && !o.brand) return null;
  return (
    <div className="space-y-4">
      <Tiles o={o} />
      <Notice o={o} />
      <ShareOfVoice o={o} />
      <ActivityTable o={o} />
      <div className="grid gap-4 xl:grid-cols-2"><SpendRanges o={o} /><ThemeMap o={o} /></div>
      <AccuracyTable o={o} />
    </div>
  );
}
