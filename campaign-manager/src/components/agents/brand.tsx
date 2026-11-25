"use client";
import * as React from "react";
import { AlertTriangle, ArrowRight, BadgeCheck, CheckCircle2, CircleDashed, ClipboardList, FileSearch, Globe, Layers, MessageCircle, MousePointerClick, Package, Phone, Quote, Radar, Route, ShieldAlert, Sparkles, Tag, Target, Users } from "lucide-react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { BarList, Donut } from "@/components/ui/charts";
import { money } from "@/lib/utils";

/** Agent 1 — Brand & category: a visual reading of the crawl fact pack. Renders safely on partial output. */

type R = Record<string, unknown>;
const rec = (v: unknown): R => (v && typeof v === "object" && !Array.isArray(v) ? (v as R) : {});
const arr = <X = R,>(v: unknown): X[] => (Array.isArray(v) ? (v.filter((x) => x != null) as X[]) : []);
const s = (v: unknown) => (typeof v === "string" ? v : typeof v === "number" ? String(v) : "");
const n = (v: unknown) => (typeof v === "number" && isFinite(v) ? v : null);
const strs = (v: unknown) => arr<unknown>(v).map(s).filter(Boolean);

const TAGS: { key: string; label: string; why: string }[] = [
  { key: "ga4", label: "Google Analytics 4", why: "measurement + audiences" },
  { key: "gtm", label: "Google Tag Manager", why: "tag container" },
  { key: "meta_pixel", label: "Meta Pixel", why: "Meta conversions + retargeting" },
  { key: "google_ads", label: "Google Ads tag", why: "conversions + remarketing" },
];
const KIND_LABEL: Record<string, string> = { home: "Home", product: "Product", pricing: "Pricing & offers", lead: "Lead capture", store_locator: "Store locator", contact: "Contact", blog: "Content", about: "About", legal: "Legal", careers: "Careers", checkout: "Checkout", other: "Other" };
const PATH_ICON: Record<string, typeof Route> = { form: ClipboardList, page: ClipboardList, whatsapp: MessageCircle, call: Phone, store_locator: Globe, checkout: MousePointerClick };

function Tile({ icon: Icon, label, value, sub, color }: { icon: typeof Route; label: string; value: React.ReactNode; sub?: React.ReactNode; color: string }) {
  return (
    <Card className="glow-card" style={{ "--glow": color } as React.CSSProperties}>
      <CardContent className="flex items-start gap-3 p-4">
        <span className="grid size-9 shrink-0 place-items-center rounded-xl text-white" style={{ background: color }}><Icon className="size-[18px]" /></span>
        <div className="min-w-0">
          <p className="truncate text-xs text-muted-foreground">{label}</p>
          <p className="font-display text-2xl font-bold leading-tight tabular">{value}</p>
          {sub && <p className="truncate text-[11px] text-muted-foreground">{sub}</p>}
        </div>
      </CardContent>
    </Card>
  );
}
const Dot = ({ color }: { color: string }) => <span className="mt-[7px] size-1.5 shrink-0 rounded-full" style={{ background: color }} />;
function List({ items, color, empty }: { items: string[]; color: string; empty: string }) {
  if (!items.length) return <p className="text-sm text-muted-foreground">{empty}</p>;
  return <ul className="space-y-1.5">{items.map((t, i) => <li key={i} className="flex gap-2 text-[13px] leading-relaxed"><Dot color={color} /><span>{t}</span></li>)}</ul>;
}

export default function View({ output: o }: { output: Record<string, unknown>; campaignId: string }) {
  const site = rec(o.site), cat = rec(o.category), lp = rec(site.landing_page), tr = rec(site.tracking), ids = rec(site.tracking_ids), tp = rec(site.tracking_pages);
  const pages = n(site.pages_crawled);
  if (pages == null && !o.summary) return null; // nothing structured yet (stub / failed run)
  const products = arr(o.products), audiences = arr(o.audiences), peers = arr(cat.peers);
  const paths = arr(site.conversion_path_rows).length ? arr(site.conversion_path_rows) : strs(site.conversion_paths).map((p) => ({ path: p, type: "form" }) as R);
  const issues = strs(lp.issues), other = strs(tr.other), forms = rec(site.forms), band = arr(site.price_band)[0];
  const kinds = Object.entries(rec(site.page_kinds)).map(([k, v]) => ({ label: KIND_LABEL[k] ?? k, value: n(v) ?? 0 })).filter((x) => x.value > 0).sort((a, b) => b.value - a.value);
  const ctas = arr(site.top_ctas).map((c) => ({ label: s(c.text), value: n(c.pages) ?? 0 })).filter((c) => c.label).slice(0, 8);
  const tagsFound = TAGS.filter((t) => tr[t.key] === true).length;
  const demo = site.is_demo_fixture === true;
  const noSite = !pages;
  const cur = s(band?.currency) || "INR";

  return (
    <div className="space-y-4">
      {/* hero */}
      <Card className="overflow-hidden">
        <div className="hero-gradient p-6 text-white">
          <p className="flex flex-wrap items-center gap-2 text-xs font-bold uppercase tracking-widest text-white/75">
            <Sparkles className="size-4" /> Brand in one paragraph
            {demo && <span className="rounded-full bg-white/20 px-2 py-0.5 text-[10px] tracking-wide">Demo · synthetic site</span>}
          </p>
          <p className="mt-2 max-w-4xl text-[15px] leading-relaxed sm:text-base">{s(o.summary) || "No summary was written."}</p>
          <div className="mt-3 flex flex-wrap gap-2 text-xs">
            {s(cat.name) && <span className="rounded-full bg-white/15 px-2.5 py-1 font-semibold">{s(cat.name)}</span>}
            <span className="rounded-full bg-white/15 px-2.5 py-1 font-semibold">{pages ?? 0} pages read · {s(site.method) || "none"}</span>
            {s(site.url) && <span className="max-w-full truncate rounded-full bg-white/15 px-2.5 py-1 font-semibold">{s(site.url).replace(/^https?:\/\//, "")}</span>}
          </div>
        </div>
      </Card>

      {noSite && (
        <Card className="border-amber-500/40 bg-amber-500/5"><CardContent className="flex gap-3 p-4 text-sm">
          <ShieldAlert className="mt-0.5 size-5 shrink-0 text-amber-600" />
          <div><p className="font-semibold">The brand site could not be read.</p><p className="text-muted-foreground">{strs(o.gaps)[0] ?? "No reason was recorded."} Nothing below is filled in.</p></div>
        </CardContent></Card>
      )}

      {/* KPI tiles */}
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-3 xl:grid-cols-6">
        <Tile icon={FileSearch} label="Pages read" value={pages ?? 0} sub={n(site.words_total) != null ? `${n(site.words_total)!.toLocaleString("en-IN")} words of copy` : undefined} color="var(--c1)" />
        <Tile icon={Package} label="Products found" value={products.length} sub={band ? `${money(n(band.min), cur)} – ${money(n(band.max), cur)}` : "no price found"} color="var(--c2)" />
        <Tile icon={ClipboardList} label="Lead forms" value={n(forms.lead) ?? 0} sub={n(forms.max_lead_fields) != null ? `largest asks ${n(forms.max_lead_fields)} fields` : "none in the HTML"} color="var(--c3)" />
        <Tile icon={Route} label="Conversion paths" value={paths.length} sub={paths.length ? s(paths[0].type).replace("_", " ") + " first" : "none found"} color="var(--c4)" />
        <Tile icon={Radar} label="Core tags found" value={`${tagsFound}/4`} sub={strs(site.ad_platforms_tagged).join(", ") || "no ad platform tagged"} color="var(--c5)" />
        <Tile icon={AlertTriangle} label="Landing-page issues" value={lp.found === false ? "—" : issues.length} sub={lp.found === false ? "page not read" : issues.length ? "from automated checks" : "all checks passed"} color="var(--c7)" />
      </div>

      {/* tracking */}
      <Card>
        <CardHeader><CardTitle className="flex items-center gap-2"><Radar className="size-5 text-[var(--c5)]" /> Measurement readiness</CardTitle>
          <CardDescription>Tag signatures found in the page HTML. A tag fired from inside Tag Manager is invisible to a crawl.</CardDescription></CardHeader>
        <CardContent className="space-y-3">
          <div className="grid gap-2 sm:grid-cols-2 xl:grid-cols-4">
            {TAGS.map((t) => {
              const on = tr[t.key] === true;
              const id = strs(ids[t.key])[0];
              return (
                <div key={t.key} className="flex items-center gap-3 rounded-xl border p-3" style={{ borderColor: on ? "color-mix(in oklab, var(--c5) 45%, var(--border))" : undefined, background: on ? "color-mix(in oklab, var(--c5) 7%, transparent)" : undefined }}>
                  {on ? <CheckCircle2 className="size-5 shrink-0 text-emerald-500" /> : <CircleDashed className="size-5 shrink-0 text-muted-foreground" />}
                  <div className="min-w-0">
                    <p className="truncate text-sm font-semibold">{t.label}</p>
                    <p className="truncate text-[11px] text-muted-foreground">{on ? `${id ?? "id not exposed"}${n(tp[t.key]) != null && pages ? ` · ${n(tp[t.key])}/${pages} pages` : ""}` : noSite ? "unknown" : `not found · ${t.why}`}</p>
                  </div>
                </div>
              );
            })}
          </div>
          {other.length > 0 && <div className="flex flex-wrap gap-1.5"><span className="text-xs text-muted-foreground">Also found:</span>{other.map((x) => <Badge key={x} variant="info">{x.replace(/_/g, " ")}</Badge>)}</div>}
          {strs(site.tracking_notes).map((t, i) => <p key={i} className="rounded-lg bg-muted/60 px-3 py-2 text-xs text-muted-foreground">{t}</p>)}
        </CardContent>
      </Card>

      {/* positioning + products */}
      <div className="grid gap-4 lg:grid-cols-5">
        <Card className="lg:col-span-3">
          <CardHeader><CardTitle className="flex items-center gap-2"><Quote className="size-5 text-[var(--c1)]" /> Positioning & what the brand leads with</CardTitle>
            {s(o.usps_basis) && <CardDescription>{s(o.usps_basis)}</CardDescription>}</CardHeader>
          <CardContent className="space-y-4">
            <p className="rounded-xl border-l-4 bg-muted/50 p-4 text-sm leading-relaxed" style={{ borderColor: "var(--c1)" }}>{s(o.positioning) || "not available"}</p>
            <div className="grid gap-2 sm:grid-cols-2">
              {strs(o.usps).map((u, i) => (
                <div key={i} className="flex gap-2.5 rounded-xl border p-3 text-[13px]">
                  <span className="grid size-6 shrink-0 place-items-center rounded-full text-[11px] font-bold text-white" style={{ background: `var(--c${(i % 8) + 1})` }}>{i + 1}</span><span>{u}</span>
                </div>
              ))}
              {!strs(o.usps).length && <p className="text-sm text-muted-foreground">Nothing to quote — no page was read.</p>}
            </div>
            {s(o.tone) && <div><p className="mb-1 text-xs font-semibold uppercase tracking-wide text-muted-foreground">Tone of voice</p><p className="text-[13px] leading-relaxed text-muted-foreground">{s(o.tone)}</p></div>}
          </CardContent>
        </Card>
        <Card className="lg:col-span-2">
          <CardHeader><CardTitle className="flex items-center gap-2"><Package className="size-5 text-[var(--c2)]" /> Products & prices</CardTitle><CardDescription>As printed on the site — nothing inferred.</CardDescription></CardHeader>
          <CardContent className="space-y-2">
            {products.length ? products.slice(0, 8).map((p, i) => (
              <div key={i} className="flex items-center justify-between gap-3 rounded-xl border p-3">
                <div className="min-w-0"><p className="truncate text-sm font-semibold">{s(p.name)}</p><p className="truncate text-[11px] text-muted-foreground">{s(p.note) || "—"}</p></div>
                <p className="shrink-0 font-display text-base font-bold tabular" style={{ color: "var(--c2)" }}>{n(p.price) != null ? money(n(p.price), s(p.currency) || cur) : "—"}</p>
              </div>
            )) : <p className="text-sm text-muted-foreground">No product was identified on the pages read.</p>}
          </CardContent>
        </Card>
      </div>

      {/* audiences */}
      <Card>
        <CardHeader><CardTitle className="flex items-center gap-2"><Users className="size-5 text-[var(--c3)]" /> Audiences</CardTitle>{s(o.audiences_basis) && <CardDescription>{s(o.audiences_basis)}</CardDescription>}</CardHeader>
        <CardContent>
          {audiences.length ? (
            <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
              {audiences.slice(0, 8).map((a, i) => (
                <div key={i} className="rounded-2xl border p-4" style={{ borderTop: `3px solid var(--c${(i % 8) + 1})` }}>
                  <p className="font-display text-sm font-semibold">{s(a.name)}</p>
                  <p className="mt-1 text-[13px] leading-relaxed text-muted-foreground">{s(a.description)}</p>
                  <div className="mt-2.5 flex flex-wrap gap-1">{strs(a.signals).slice(0, 5).map((g, k) => <span key={k} className="rounded-md bg-muted px-1.5 py-0.5 text-[11px] leading-snug">{g}</span>)}</div>
                </div>
              ))}
            </div>
          ) : <p className="text-sm text-muted-foreground">No audience could be derived — the site was not read.</p>}
        </CardContent>
      </Card>

      {/* conversion paths + landing page */}
      <div className="grid gap-4 lg:grid-cols-2">
        <Card>
          <CardHeader><CardTitle className="flex items-center gap-2"><Route className="size-5 text-[var(--c4)]" /> Conversion paths</CardTitle><CardDescription>How a visitor gets from the home page to an enquiry, as linked in the HTML.</CardDescription></CardHeader>
          <CardContent className="space-y-2">
            {paths.length ? paths.slice(0, 8).map((p, i) => {
              const Icon = PATH_ICON[s(p.type)] ?? Route;
              const full = s(p.path), cut = ["whatsapp", "call"].includes(s(p.type)) ? -1 : full.lastIndexOf(" (");
              const steps = cut > 0 ? full.slice(0, cut) : full, tail = cut > 0 ? full.slice(cut + 2).replace(")", "") : "";
              return (
                <div key={i} className="flex items-start gap-3 rounded-xl border p-3">
                  <span className="grid size-8 shrink-0 place-items-center rounded-lg bg-muted"><Icon className="size-4" style={{ color: "var(--c4)" }} /></span>
                  <div className="min-w-0 flex-1">
                    <p className="flex flex-wrap items-center gap-1 text-sm font-medium">{steps.split(" → ").map((st, k, all) => <React.Fragment key={k}><span>{st}</span>{k < all.length - 1 && <ArrowRight className="size-3.5 text-muted-foreground" />}</React.Fragment>)}</p>
                    {tail && <p className="text-[11px] text-muted-foreground">{tail}</p>}
                  </div>
                  {n(p.clicks_from_home) != null && <Badge variant="outline">{n(p.clicks_from_home)} click{n(p.clicks_from_home) === 1 ? "" : "s"}</Badge>}
                </div>
              );
            }) : <p className="text-sm text-muted-foreground">No conversion path was found in the HTML of the pages read.</p>}
          </CardContent>
        </Card>
        <Card className="glow-card" style={{ "--glow": issues.length ? "var(--c7)" : "var(--c5)" } as React.CSSProperties}>
          <CardHeader><CardTitle className="flex items-center gap-2"><Target className="size-5 text-[var(--c7)]" /> Landing page audit</CardTitle>
            <CardDescription className="truncate">{s(lp.url) || "No landing page URL in the brief"}</CardDescription></CardHeader>
          <CardContent className="space-y-3 text-sm">
            {lp.found === true ? (
              <>
                <p className="font-display text-base font-semibold leading-snug">{s(lp.h1) || <span className="text-muted-foreground">No H1 heading</span>}</p>
                <div className="flex flex-wrap gap-1.5">{strs(lp.cta).map((c, i) => <Badge key={i} variant="brand">{c}</Badge>)}{!strs(lp.cta).length && <Badge variant="warning">No call to action found</Badge>}</div>
                <div className="grid grid-cols-3 gap-2 text-center">
                  {[["Form fields", n(lp.form_fields) ? String(n(lp.form_fields)) : "no form"], ["Words of copy", n(lp.word_count) != null ? String(n(lp.word_count)) : "—"], ["Tags on page", String(strs(lp.tracking_on_page).length)]].map(([k, v]) => (
                    <div key={k} className="rounded-xl bg-muted/60 p-2.5"><p className="font-display text-lg font-bold tabular">{v}</p><p className="text-[11px] text-muted-foreground">{k}</p></div>
                  ))}
                </div>
              </>
            ) : <p className="text-muted-foreground">The landing page was not read.</p>}
            {issues.length ? <ul className="space-y-1.5">{issues.map((t, i) => <li key={i} className="flex gap-2 rounded-lg bg-rose-500/8 px-3 py-2 text-[13px]"><AlertTriangle className="mt-0.5 size-3.5 shrink-0 text-rose-500" />{t}</li>)}</ul>
              : lp.found === true && <p className="flex items-center gap-2 rounded-lg bg-emerald-500/10 px-3 py-2 text-[13px]"><BadgeCheck className="size-4 text-emerald-500" /> None of the automated checks failed.</p>}
          </CardContent>
        </Card>
      </div>

      {/* site shape */}
      {(kinds.length > 0 || ctas.length > 0) && (
        <div className="grid gap-4 lg:grid-cols-2">
          <Card><CardHeader><CardTitle className="flex items-center gap-2"><Layers className="size-5 text-[var(--c6)]" /> What the site is made of</CardTitle><CardDescription>Pages read, by type (classified from URL and markup).</CardDescription></CardHeader>
            <CardContent>{kinds.length ? <Donut data={kinds} unit="count" height={220} /> : <p className="text-sm text-muted-foreground">No pages.</p>}</CardContent></Card>
          <Card><CardHeader><CardTitle className="flex items-center gap-2"><MousePointerClick className="size-5 text-[var(--c8)]" /> Calls to action the site repeats</CardTitle><CardDescription>Number of pages each one appears on.</CardDescription></CardHeader>
            <CardContent>{ctas.length ? <BarList items={ctas} unit="count" color="var(--c8)" /> : <p className="text-sm text-muted-foreground">No call to action was found.</p>}</CardContent></Card>
        </div>
      )}

      {/* category */}
      <Card>
        <CardHeader><CardTitle className="flex items-center gap-2"><Tag className="size-5 text-[var(--c2)]" /> Category — {s(cat.name) || "not stated"}</CardTitle></CardHeader>
        <CardContent className="grid gap-5 lg:grid-cols-3">
          <div className="lg:col-span-2"><p className="mb-2 text-xs font-semibold uppercase tracking-wide text-muted-foreground">Dynamics</p><List items={strs(cat.dynamics)} color="var(--c2)" empty="not available" /></div>
          <div className="space-y-4">
            <div><p className="mb-2 text-xs font-semibold uppercase tracking-wide text-muted-foreground">Seasonality</p><List items={strs(cat.seasonality)} color="var(--c4)" empty="Not assessed in this step — the Budget agent applies the calendar." /></div>
            <div><p className="mb-2 text-xs font-semibold uppercase tracking-wide text-muted-foreground">Purchase cycle</p><p className="text-[13px] leading-relaxed">{s(cat.purchase_cycle) || "not available"}</p></div>
          </div>
          {peers.length > 0 && (
            <div className="lg:col-span-3">
              <p className="mb-2 text-xs font-semibold uppercase tracking-wide text-muted-foreground">Category peers read</p>
              <div className="grid gap-2 sm:grid-cols-2 xl:grid-cols-4">
                {peers.map((p, i) => (
                  <div key={i} className="rounded-xl border p-3">
                    <p className="flex items-center justify-between gap-2 text-sm font-semibold"><span className="truncate">{s(p.name)}</span>{s(p.source) === "demo" && <Badge variant="muted">demo</Badge>}</p>
                    <p className="mt-0.5 line-clamp-2 text-[11px] text-muted-foreground">{s(p.title) || "—"}</p>
                    <p className="mt-1.5 text-[11px]"><span className="text-muted-foreground">Asks: </span>{strs(p.ctas).slice(0, 3).join(" · ") || "—"}</p>
                    <p className="text-[11px]"><span className="text-muted-foreground">Price seen: </span>{strs(p.prices)[0] ?? "—"}</p>
                    <div className="mt-1.5 flex flex-wrap gap-1">{strs(p.tags).filter((t) => ["meta_pixel", "google_ads", "linkedin_insight", "tiktok_pixel"].includes(t)).map((t) => <Badge key={t} variant="info">{t.replace(/_/g, " ")}</Badge>)}</div>
                  </div>
                ))}
              </div>
            </div>
          )}
        </CardContent>
      </Card>

      {/* implications + gaps */}
      <div className="grid gap-4 lg:grid-cols-5">
        <Card className="lg:col-span-3"><CardHeader><CardTitle className="flex items-center gap-2"><Target className="size-5 text-[var(--m-builder)]" /> What this means for the campaign</CardTitle></CardHeader>
          <CardContent><List items={strs(o.performance_implications)} color="var(--m-builder)" empty="not available" /></CardContent></Card>
        <Card className="lg:col-span-2"><CardHeader><CardTitle className="flex items-center gap-2"><ShieldAlert className="size-5 text-amber-500" /> Gaps & caveats</CardTitle><CardDescription>What this step could not see.</CardDescription></CardHeader>
          <CardContent><List items={strs(o.gaps)} color="#f59e0b" empty="No gap was recorded." /></CardContent></Card>
      </div>
    </div>
  );
}
