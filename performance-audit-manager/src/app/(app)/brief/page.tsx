"use client";
import * as React from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { toast } from "sonner";
import {
  AlertTriangle, ArrowRight, Building2, CalendarRange, CalendarClock, Check, ClipboardList, Coins, FileSpreadsheet, FileText, Gauge, Globe2, HelpCircle, Megaphone, MapPin, Plus, ShoppingCart, Smartphone, Swords, Tag, Target, Trash2, UserPlus, Wallet, X,
} from "lucide-react";
import { PageHeader } from "@/components/page-header";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Field, Input, Switch, Textarea } from "@/components/ui/form";
import { ErrorState, LoadingBlock } from "@/components/ui/states";
import { api, ApiClientError } from "@/lib/api";
import { cn, money } from "@/lib/utils";
import { COST_CAP_USD, DEPTHS, OBJECTIVES, PLATFORMS, windowDays, type Depth, type ObjectiveType, effectiveCap } from "@/lib/audit";
import { useCampaign } from "@/lib/campaign";
import { useShell } from "@/components/shell/app-shell";
import { CapControl, DepthCards } from "@/components/brief/depth";
import { Uploader } from "@/components/brief/uploader";
import { evenSpread, monthLabel, type AuditBrief, type BriefCompetitor, type BriefDoc } from "@/components/brief/types";

type Kpi = { kpi: string; target: string; unit: string };
type Form = {
  id?: string; brand: string; category: string; brand_url: string; landing_urls: string; start_date: string; end_date: string; geography: string; languages: string;
  objective_type: ObjectiveType; objective: string; kpis: Kpi[]; audit_question: string;
  currency: string; budget_total: string; budget_text: string; aov: string; lead_value: string; lead_to_sale: string;
  competitors: BriefCompetitor[]; brand_terms: string; platforms: string[]; naming_hint: string;
  next_start: string; next_end: string; next_budget: string; next_notes: string;
  depth: Depth; cost_cap_usd: number; modelled_ok: boolean | null;
};

const MAX_COMPETITORS = 10, MAX_KPIS = 20;
const EMPTY: Form = {
  brand: "", category: "", brand_url: "", landing_urls: "", start_date: "", end_date: "", geography: "", languages: "",
  objective_type: "leads", objective: "", kpis: [{ kpi: "", target: "", unit: "" }], audit_question: "",
  currency: "INR", budget_total: "", budget_text: "", aov: "", lead_value: "", lead_to_sale: "",
  competitors: Array.from({ length: 5 }, () => ({ name: "" })), brand_terms: "", platforms: [], naming_hint: "",
  next_start: "", next_end: "", next_budget: "", next_notes: "", depth: "standard", cost_cap_usd: COST_CAP_USD, modelled_ok: null,
};
const OBJ_ICON: Record<ObjectiveType, React.ComponentType<{ className?: string; style?: React.CSSProperties }>> = { leads: UserPlus, sales: ShoppingCart, awareness: Megaphone, app_installs: Smartphone };
const OBJ_COLOR: Record<ObjectiveType, string> = { leads: "var(--c1)", sales: "var(--c5)", awareness: "var(--c4)", app_installs: "var(--c2)" };
const lines = (s: string) => s.split(/[\n,;]+/).map((x) => x.trim()).filter(Boolean);
const urlLines = (s: string) => s.split(/[\n\s,;]+/).map((x) => x.trim()).filter(Boolean);
const num = (s: string) => { const n = Number(String(s).replace(/[,\s₹$€£%]/g, "")); return s.trim() && isFinite(n) && n >= 0 ? n : null; };
const str = (n: number | null | undefined) => (n == null ? "" : String(n));
const looksUrl = (v: string) => /^(https?:\/\/)?([a-z0-9-]+\.)+[a-z]{2,}(\/\S*)?$/i.test(v.trim());
const today = () => new Date().toISOString().slice(0, 10);

function Section({ letter, id, icon: Icon, title, hint, accent = "var(--m-brief)", children, className }: { letter: string; id?: string; icon: React.ComponentType<{ className?: string; style?: React.CSSProperties }>; title: string; hint?: React.ReactNode; accent?: string; children: React.ReactNode; className?: string }) {
  return (
    <Card id={id} className={cn("animate-fade-up scroll-mt-6", className)}>
      <CardHeader className="flex-row items-start gap-3">
        <span className="grid size-10 shrink-0 place-items-center rounded-xl" style={{ background: `color-mix(in oklab, ${accent} 14%, transparent)` }}>
          <Icon className="size-[18px]" style={{ color: accent }} />
        </span>
        <div className="min-w-0">
          <CardTitle className="flex items-center gap-2">
            <span className="rounded-md px-1.5 py-0.5 text-[10px] font-bold uppercase tracking-wider text-white" style={{ background: accent }}>{letter}</span>
            {title}
          </CardTitle>
          {hint && <CardDescription className="mt-1">{hint}</CardDescription>}
        </div>
      </CardHeader>
      <CardContent>{children}</CardContent>
    </Card>
  );
}

function fromBrief(c: AuditBrief): Form {
  const comps: BriefCompetitor[] = (c.competitors ?? []).map((x) => (x.url_basis ? { name: x.name, url: x.url, url_basis: x.url_basis, url_confidence: x.url_confidence, url_why: x.url_why }
    : { name: x.url && !x.name.includes(" ") ? x.url.replace(/^https?:\/\//, "") : x.name, url: x.url }));
  while (comps.length < 5) comps.push({ name: "" });
  const b = c.budget ?? {}, v = c.business_value ?? {}, n = c.next_campaign ?? {};
  const kpis = (c.kpis_promised ?? []).map((k) => ({ kpi: k.kpi, target: str(k.target), unit: k.unit ?? "" }));
  return {
    id: c.id, brand: c.brand, category: c.category ?? "", brand_url: c.brand_url ?? "", landing_urls: (c.landing_urls ?? []).join("\n"), start_date: c.start_date ?? "", end_date: c.end_date ?? "",
    geography: c.geography ?? "", languages: c.languages ?? "", objective_type: OBJECTIVES.some((o) => o.key === c.objective_type) ? c.objective_type : "leads", objective: c.objective ?? "",
    kpis: kpis.length ? kpis : [{ kpi: "", target: "", unit: "" }], audit_question: c.audit_question ?? "",
    currency: (b.currency || v.currency || "INR").toUpperCase(), budget_total: str(b.total), budget_text: c.budget_text ?? "", aov: str(v.aov), lead_value: str(v.lead_value), lead_to_sale: str(v.lead_to_sale_pct),
    competitors: comps, brand_terms: (c.brand_terms ?? []).join(", "), platforms: c.platforms ?? [], naming_hint: c.naming_hint ?? "",
    next_start: n.start_date ?? "", next_end: n.end_date ?? "", next_budget: str(n.budget), next_notes: n.notes ?? "",
    depth: c.depth in DEPTHS ? c.depth : "standard", cost_cap_usd: effectiveCap(Number(c.cost_cap_usd) || null), modelled_ok: c.modelled_ok ?? null,
  };
}

/** The body `/api/brief` validates (BriefInput). Empty KPI rows and empty competitor boxes are left out. */
function payload(f: Form) {
  const currency = (f.currency || "INR").toUpperCase();
  return {
    id: f.id, brand: f.brand, category: f.category, brand_url: f.brand_url, landing_urls: urlLines(f.landing_urls), start_date: f.start_date || null, end_date: f.end_date || null,
    geography: f.geography, languages: f.languages,
    competitors: f.competitors.filter((c) => c.name.trim()).map((c) => ({ name: c.name, ...(c.url && !c.url_basis ? { url: c.url } : {}) })),
    objective: f.objective, objective_type: f.objective_type,
    kpis_promised: f.kpis.filter((k) => k.kpi.trim()).map((k) => ({ kpi: k.kpi, target: num(k.target), ...(k.unit.trim() ? { unit: k.unit.trim() } : {}) })),
    audit_question: f.audit_question, budget_text: f.budget_text, budget: { currency, total: num(f.budget_total) },
    business_value: { currency, aov: num(f.aov), lead_value: num(f.lead_value), lead_to_sale_pct: num(f.lead_to_sale) },
    brand_terms: lines(f.brand_terms), platforms: f.platforms,
    next_campaign: { start_date: f.next_start || null, end_date: f.next_end || null, budget: num(f.next_budget), notes: f.next_notes },
    naming_hint: f.naming_hint, depth: f.depth, cost_cap_usd: f.cost_cap_usd, modelled_ok: f.modelled_ok,
  };
}

export default function BriefPage() {
  const router = useRouter();
  const sp = useSearchParams();
  const isNew = sp.get("new") === "1";
  const { campaign: raw, loading, error, reload } = useCampaign();
  const campaign = raw as unknown as AuditBrief | null;
  const [f, setF] = React.useState<Form>(EMPTY);
  const [loaded, setLoaded] = React.useState<string | null>(null);
  const [err, setErr] = React.useState<Record<string, string>>({});
  const [saving, setSaving] = React.useState(false);
  const [docs, setDocs] = React.useState<BriefDoc[]>([]);
  const [docsLoading, setDocsLoading] = React.useState(false);
  const [docsError, setDocsError] = React.useState<string | null>(null);
  const [finding, setFinding] = React.useState(false);

  /** A name is enough: have the server find and verify the website of every competitor (and the brand) given without one. */
  async function findSites(id: string, quiet = false) {
    setFinding(true);
    try {
      const r = await api.post<{ resolved?: { name: string; domain: string | null }[]; not_found?: { name: string; why: string }[]; brand?: { url: string | null; domain: string | null; why: string } | null; campaign: AuditBrief }>("/api/brief/resolve", { campaignId: id });
      const resolved = r.resolved ?? [], notFound = r.not_found ?? [];
      setF((p) => {
        const by = new Map((r.campaign.competitors ?? []).map((x) => [x.name.trim().toLowerCase(), x]));
        return { ...p, brand_url: p.brand_url || r.campaign.brand_url || "",
          competitors: p.competitors.map((x) => { const hit = by.get(x.name.trim().toLowerCase()); return hit && hit.url_basis && !looksUrl(x.name) ? { ...x, url: hit.url, url_basis: hit.url_basis, url_confidence: hit.url_confidence, url_why: hit.url_why } : x; }) };
      });
      const found = resolved.length + (r.brand?.url ? 1 : 0), missed = notFound.length + (r.brand && !r.brand.url ? 1 : 0);
      if (found) toast.success(`Website found for ${found} name${found === 1 ? "" : "s"}`, { description: [r.brand?.domain, ...resolved.map((x) => x.domain)].filter(Boolean).join(", ") });
      if (missed) toast.error(`No website could be verified for ${[r.brand && !r.brand.url ? "the brand" : "", ...notFound.map((x) => x.name)].filter(Boolean).join(", ")}`, { description: "Type the website in the same box instead of the name.", duration: 9000 });
      if (!found && !missed && !quiet) toast.message("Every name already has a website");
    } catch (e) {
      if (!quiet) toast.error((e as Error).message, { description: (e as ApiClientError).hint });
    } finally {
      setFinding(false);
    }
  }

  // The brand can change under this page two ways: our own save created it (keep the form exactly as it
  // is), or the user picked another brand in the switcher (load that brand's brief from scratch).
  const shell = useShell();
  const ownSwitch = React.useRef(false);
  const seenTenant = React.useRef(shell.tenantId);
  React.useEffect(() => {
    if (seenTenant.current === shell.tenantId) return;
    seenTenant.current = shell.tenantId;
    if (ownSwitch.current) {
      ownSwitch.current = false;
      reload();
    } else window.location.assign("/brief");
  }, [shell.tenantId, reload]);

  React.useEffect(() => {
    if (loading || loaded) return;
    if (!isNew && campaign) {
      setF(fromBrief(campaign));
      setLoaded(campaign.id);
    } else setLoaded("new");
  }, [loading, campaign, isNew, loaded]);

  const loadDocs = React.useCallback((id?: string) => {
    const cid = id ?? f.id;
    if (!cid) return;
    setDocsLoading(true);
    api.get<{ documents: BriefDoc[] }>(`/api/documents?c=${cid}`).then((d) => { setDocs(d.documents ?? []); setDocsError(null); }).catch((e) => setDocsError((e as Error).message)).finally(() => setDocsLoading(false));
  }, [f.id]);
  React.useEffect(() => { if (f.id) loadDocs(f.id); }, [f.id, loadDocs]);

  const set = <K extends keyof Form>(k: K, v: Form[K]) => setF((p) => ({ ...p, [k]: v }));
  const days = windowDays({ start_date: f.start_date || null, end_date: f.end_date || null });
  const spread = React.useMemo(() => evenSpread(num(f.budget_total), f.start_date, f.end_date), [f.budget_total, f.start_date, f.end_date]);
  const nextDays = windowDays({ start_date: f.next_start || null, end_date: f.next_end || null });
  const named = f.competitors.filter((c) => c.name.trim()).length;
  /** Server errors for repeatable rows are indexed by position among the rows that were sent (empty rows are left out). */
  const sentIndex = (rows: { on: boolean }[], i: number) => (rows[i].on ? rows.slice(0, i).filter((r) => r.on).length : -1);
  const kpiErr = (i: number, key: "kpi" | "target" | "unit") => { const p = sentIndex(f.kpis.map((k) => ({ on: !!k.kpi.trim() })), i); return p < 0 ? undefined : err[`kpis_promised.${p}.${key}`]; };
  const compErr = (i: number) => { const p = sentIndex(f.competitors.map((c) => ({ on: !!c.name.trim() })), i); return p < 0 ? undefined : err[`competitors.${p}.name`] ?? err[`competitors.${p}.url`]; };

  async function save(quiet = false): Promise<string | null> {
    setSaving(true);
    setErr({});
    try {
      const r = await api.post<{ campaign: AuditBrief; switchedBrand: boolean; createdBrand: boolean }>("/api/brief", payload(f));
      setF((p) => ({ ...p, id: r.campaign.id }));
      if (r.createdBrand) toast.success(`${r.campaign.brand} added as a brand`);
      else if (!quiet) toast.success("Audit brief saved");
      window.history.replaceState(null, "", `/brief?c=${r.campaign.id}`);
      if (r.switchedBrand) {
        ownSwitch.current = true;
        setTimeout(() => router.refresh(), 150);
      }
      if (!r.campaign.is_demo && (!r.campaign.brand_url || (r.campaign.competitors ?? []).some((x) => !x.url && x.url_basis !== "not_found"))) void findSites(r.campaign.id, true);
      return r.campaign.id;
    } catch (e) {
      const x = e as ApiClientError;
      const fields = x.fields ?? {};
      setErr(fields);
      const n = Object.keys(fields).length;
      toast.error(n > 1 ? `${n} fields need attention` : x.message, { description: n > 1 ? "Each one is marked in red below." : x.hint });
      const first = Object.keys(fields)[0];
      if (first) (document.getElementById(`f-${first}`) ?? document.getElementById(`f-${first.split(".")[0]}`))?.scrollIntoView({ behavior: "smooth", block: "center" });
      return null;
    } finally {
      setSaving(false);
    }
  }
  const ensure = async () => f.id ?? (await save(true));
  async function next() {
    const id = await save(true);
    if (id) router.push(`/connect?c=${id}`);
  }

  if (error) return <ErrorState error={error} onRetry={reload} />;
  if (!loaded) return <LoadingBlock rows={6} />;

  const essentials = [f.brand, f.category, f.brand_url, f.start_date, f.end_date, f.geography, f.objective, f.audit_question];
  const done = essentials.filter((v) => v.trim()).length + (named ? 1 : 0);
  const total = essentials.length + 1;
  const windowWarn = days == null ? null : days < 1 ? "The end date is before the start date." : days < 14 ? `The window is ${days} day${days === 1 ? "" : "s"} — the brief gate (S0) needs at least 14 days to judge anything.` : f.end_date > today() ? "The window ends in the future — the brief gate (S0) only passes a window that has already ended." : null;
  const otherErrors = Object.entries(err).filter(([k]) => k === "_" || k === "id" || k === "name");

  return (
    <div className="pb-28">
      <PageHeader icon={ClipboardList} accent="var(--m-brief)" title="Audit brief"
        description="What the audit is judged against: the brand, the window being audited, the objective and the KPIs promised, the planned spend, the competitors and how deep to go. Step 1 of 3."
        actions={<><Badge variant={done === total ? "success" : "muted"}>{done} of {total} essentials</Badge><Button variant="outline" onClick={() => save()} loading={saving}>Save draft</Button></>} />

      {otherErrors.length > 0 && <ErrorState className="mb-5" compact error={otherErrors.map(([, m]) => m).join(" · ")} />}

      <div className="grid gap-5 lg:grid-cols-2">
        <Section letter="1" icon={Building2} title="Brand & website" hint="Who the audit is for. A new brand name creates that brand in your workspace.">
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Brand" error={err.brand}><Input id="f-brand" aria-invalid={!!err.brand} value={f.brand} onChange={(e) => set("brand", e.target.value)} placeholder="e.g. Voltra Motors" /></Field>
            <Field label="Category" error={err.category}><Input id="f-category" aria-invalid={!!err.category} value={f.category} onChange={(e) => set("category", e.target.value)} placeholder="e.g. Electric two-wheelers" /></Field>
            <Field label="Website" className="sm:col-span-2" hint="Leave it empty and the brand name is used to find and verify the website." error={err.brand_url}>
              <div className="relative"><Globe2 className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" /><Input id="f-brand_url" aria-invalid={!!err.brand_url} className="pl-9" value={f.brand_url} onChange={(e) => set("brand_url", e.target.value)} placeholder="brand.com" inputMode="url" /></div>
            </Field>
            <Field label="Landing pages the campaigns sent people to" className="sm:col-span-2" hint="Optional, up to 20 — one per line. Used for the landing-page health and funnel checks." error={err.landing_urls ?? Object.entries(err).find(([k]) => k.startsWith("landing_urls."))?.[1]}>
              <Textarea id="f-landing_urls" rows={3} value={f.landing_urls} onChange={(e) => set("landing_urls", e.target.value)} placeholder={"brand.com/model-x\nbrand.com/model-x/test-ride"} className="font-mono text-[13px]" />
            </Field>
          </div>
        </Section>

        <Section letter="2" icon={CalendarRange} title="Audit window, geography & languages" accent="var(--m-connect)" hint="The window is the period being audited. Every account — ads, GA4, Search Console — is read for exactly these dates and nothing outside them.">
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Window starts" error={err.start_date}><Input id="f-start_date" aria-invalid={!!err.start_date} type="date" value={f.start_date} max={f.end_date || undefined} onChange={(e) => set("start_date", e.target.value)} /></Field>
            <Field label="Window ends" error={err.end_date}><Input id="f-end_date" aria-invalid={!!err.end_date} type="date" value={f.end_date} min={f.start_date || undefined} onChange={(e) => set("end_date", e.target.value)} /></Field>
            <Field label="Geography" className="sm:col-span-2" hint="Countries, states and cities the campaigns ran in." error={err.geography}>
              <div className="relative"><MapPin className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" /><Input id="f-geography" className="pl-9" value={f.geography} onChange={(e) => set("geography", e.target.value)} placeholder="e.g. India — Bengaluru, Chennai, Hyderabad" /></div>
            </Field>
            <Field label="Languages" className="sm:col-span-2" hint="Languages the ads and the site ran in." error={err.languages}><Input id="f-languages" value={f.languages} onChange={(e) => set("languages", e.target.value)} placeholder="e.g. English, Hindi" /></Field>
          </div>
          {days != null && days > 0 && <p className="mt-3 text-xs text-muted-foreground"><b className="text-foreground tabular">{days} days</b> in the audit window.</p>}
          {windowWarn && <p className="mt-2 flex items-start gap-2 rounded-xl border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs text-amber-800 dark:text-amber-200"><AlertTriangle className="mt-0.5 size-3.5 shrink-0" />{windowWarn}</p>}
        </Section>

        <Section letter="3" id="f-objective_type" icon={Target} title="Objective, promised KPIs & the audit question" accent="var(--m-builder)" className="lg:col-span-2"
          hint="The objective type decides how the headline score is weighted. The KPIs are what the client was promised — the audit measures delivery against them.">
          <div className="grid gap-2.5 sm:grid-cols-2 xl:grid-cols-4" role="radiogroup" aria-label="Objective type">
            {OBJECTIVES.map((o) => {
              const on = f.objective_type === o.key, c = OBJ_COLOR[o.key], Icon = OBJ_ICON[o.key];
              return (
                <button type="button" key={o.key} role="radio" aria-checked={on} onClick={() => set("objective_type", o.key)}
                  className={cn("flex items-start gap-3 rounded-2xl border p-3.5 text-left transition", on ? "border-transparent" : "hover:bg-muted/60")}
                  style={on ? { background: `color-mix(in oklab, ${c} 12%, transparent)`, boxShadow: `inset 0 0 0 2px ${c}` } : undefined}>
                  <span className="grid size-9 shrink-0 place-items-center rounded-xl" style={{ background: on ? c : `color-mix(in oklab, ${c} 15%, transparent)`, color: on ? "white" : c }}><Icon className="size-[18px]" /></span>
                  <span className="min-w-0 flex-1"><span className="block font-display font-bold">{o.label}</span><span className="block text-xs text-muted-foreground">{o.what}</span></span>
                  {on && <Check className="size-4 shrink-0" style={{ color: c }} strokeWidth={3} />}
                </button>
              );
            })}
          </div>
          {err.objective_type && <p className="mt-2 text-xs font-medium text-destructive">{err.objective_type}</p>}

          <Field className="mt-4" label="The objective, in words" error={err.objective}>
            <Textarea id="f-objective" rows={3} value={f.objective} onChange={(e) => set("objective", e.target.value)} placeholder="e.g. Generate qualified test-ride enquiries in five cities at a cost per qualified lead under ₹1,400, while growing brand search." />
          </Field>

          <div className="mt-5" id="f-kpis_promised">
            <p className="text-[13px] font-semibold">KPIs promised to the client</p>
            <p className="text-xs text-muted-foreground">One row per KPI: what was promised, the target figure and its unit. Leave the target empty if only the KPI was named.</p>
            {err.kpis_promised && <p className="mt-1 text-xs font-medium text-destructive">{err.kpis_promised}</p>}
            <div className="mt-2 space-y-2">
              {f.kpis.map((k, i) => {
                const e1 = kpiErr(i, "kpi"), e2 = kpiErr(i, "target"), e3 = kpiErr(i, "unit");
                const upd = (patch: Partial<Kpi>) => set("kpis", f.kpis.map((x, j) => (j === i ? { ...x, ...patch } : x)));
                return (
                  <div key={i}>
                    <div className="grid grid-cols-[minmax(0,1fr)_auto] gap-2 sm:grid-cols-[minmax(0,1fr)_150px_120px_auto]">
                      <Input aria-label={`KPI ${i + 1}`} aria-invalid={!!e1} className="col-span-2 sm:col-span-1" value={k.kpi} onChange={(e) => upd({ kpi: e.target.value })} placeholder="e.g. Test-ride leads" />
                      <div className="grid grid-cols-2 gap-2 sm:contents">
                        <Input aria-label={`Target for KPI ${i + 1}`} aria-invalid={!!e2} inputMode="decimal" className="tabular" value={k.target} onChange={(e) => upd({ target: e.target.value })} placeholder="Target" />
                        <Input aria-label={`Unit for KPI ${i + 1}`} aria-invalid={!!e3} value={k.unit} onChange={(e) => upd({ unit: e.target.value.slice(0, 24) })} placeholder="Unit — leads, INR, %" />
                      </div>
                      <button type="button" onClick={() => set("kpis", f.kpis.length > 1 ? f.kpis.filter((_, j) => j !== i) : [{ kpi: "", target: "", unit: "" }])} className="grid size-10 place-items-center rounded-xl border text-muted-foreground hover:bg-muted hover:text-destructive" aria-label={`Remove KPI ${i + 1}`}><Trash2 className="size-4" /></button>
                    </div>
                    {(e1 || e2 || e3) && <p className="mt-1 text-xs font-medium text-destructive">{[e1, e2, e3].filter(Boolean).join(" · ")}</p>}
                    {k.target.trim() !== "" && num(k.target) == null && !e2 && <p className="mt-1 text-xs text-amber-700 dark:text-amber-300">The target is not a number — it will be saved without one.</p>}
                  </div>
                );
              })}
            </div>
            <Button type="button" variant="ghost" size="sm" className="mt-2" disabled={f.kpis.length >= MAX_KPIS} onClick={() => set("kpis", [...f.kpis, { kpi: "", target: "", unit: "" }])}><Plus /> Add a KPI</Button>
          </div>

          <Field className="mt-4" label={<span className="inline-flex items-center gap-1.5"><HelpCircle className="size-3.5 text-[var(--m-builder)]" /> The audit question</span>} hint="The one question this audit must answer. The report's summary is written to it." error={err.audit_question}>
            <Textarea id="f-audit_question" rows={2} value={f.audit_question} onChange={(e) => set("audit_question", e.target.value)} placeholder="e.g. Which campaigns earned their budget, where did the funnel lose people, and how should next quarter's budget be split?" />
          </Field>
        </Section>

        <Section letter="4" id="f-budget" icon={Wallet} title="Planned spend in the window" accent="var(--c5)" hint="What was planned to be spent. Pacing compares actual delivery with this plan.">
          <div className="grid gap-4 sm:grid-cols-[110px_minmax(0,1fr)]">
            <Field label="Currency" error={err["budget.currency"]}><Input value={f.currency} onChange={(e) => set("currency", e.target.value.toUpperCase().replace(/[^A-Z]/g, "").slice(0, 4))} placeholder="INR" /></Field>
            <Field label="Total planned spend" error={err["budget.total"] ?? err.budget}><Input inputMode="numeric" className="tabular" aria-invalid={!!err["budget.total"]} value={f.budget_total} onChange={(e) => set("budget_total", e.target.value)} placeholder="e.g. 6000000" /></Field>
            <Field label="The plan as it was written" className="sm:col-span-2" hint="Optional — exactly as in the media plan or the email." error={err.budget_text}><Input id="f-budget_text" value={f.budget_text} onChange={(e) => set("budget_text", e.target.value)} placeholder="e.g. ₹60 lakh over six months across Meta and Google" /></Field>
          </div>
          <div className="mt-4 rounded-xl bg-muted/50 p-3">
            <p className="flex flex-wrap items-center gap-2 text-xs font-semibold">Monthly plan used for pacing <Badge variant="warning">assumed even</Badge></p>
            {f.budget_total.trim() !== "" && num(f.budget_total) == null ? <p className="mt-1.5 text-xs text-destructive">The total is not a number.</p>
              : spread.length === 0 ? <p className="mt-1.5 text-xs text-muted-foreground">Enter the total and the audit window to see the month-by-month plan. No monthly plan was given, so the total is spread by the days of each month inside the window.</p> : (
                <>
                  <div className="mt-2 flex flex-wrap gap-1.5">
                    {spread.map((m) => (
                      <span key={m.month} className="rounded-lg border bg-card px-2.5 py-1.5 text-xs">
                        <span className="block text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">{monthLabel(m.month)} · {m.days}d</span>
                        <span className="font-display font-bold tabular">{money(m.amount, f.currency || "INR", true)}</span>
                      </span>
                    ))}
                  </div>
                  <p className="mt-2 text-[11px] text-muted-foreground">{money(num(f.budget_total), f.currency || "INR")} spread by the days of each month inside the window. The pacing index is labelled with this assumption.</p>
                </>
              )}
          </div>
        </Section>

        <Section letter="5" id="f-business_value" icon={Coins} title="Business value" accent="var(--m-plan)" hint="Optional. Lets the audit express results in money. Figures built on these are labelled as assumed.">
          <div className="grid gap-4 sm:grid-cols-3">
            <Field label="Value of one lead" error={err["business_value.lead_value"]}><Input inputMode="numeric" className="tabular" value={f.lead_value} onChange={(e) => set("lead_value", e.target.value)} placeholder={f.currency || "INR"} /></Field>
            <Field label="Average order value" error={err["business_value.aov"]}><Input inputMode="numeric" className="tabular" value={f.aov} onChange={(e) => set("aov", e.target.value)} placeholder={f.currency || "INR"} /></Field>
            <Field label="Leads that become sales, %" error={err["business_value.lead_to_sale_pct"]}><Input inputMode="decimal" className="tabular" aria-invalid={!!err["business_value.lead_to_sale_pct"]} value={f.lead_to_sale} onChange={(e) => set("lead_to_sale", e.target.value)} placeholder="e.g. 6" /></Field>
          </div>
          <p className="mt-3 text-xs text-muted-foreground">Amounts are in {f.currency || "INR"} — the currency set under planned spend.</p>
        </Section>

        <Section letter="6" id="f-competitors" icon={Swords} title="Competitors" accent="var(--c7)" hint={`Up to ${MAX_COMPETITORS}, as brand names or URLs — a name is enough: the website is found and verified for you. Only the competitors listed here are ever read.`}>
          {err.competitors && <p className="mb-2 text-xs font-medium text-destructive">{err.competitors}</p>}
          <div className="grid gap-2 sm:grid-cols-2">
            {f.competitors.map((c, i) => {
              const ce = compErr(i);
              return (
                <div key={i} className="relative">
                  <span className="pointer-events-none absolute left-3 top-3 text-[11px] font-bold tabular text-muted-foreground">{i + 1}</span>
                  <Input className="pl-8 pr-8" aria-label={`Competitor ${i + 1}`} aria-invalid={!!ce} value={c.name} onChange={(e) => set("competitors", f.competitors.map((x, j) => (j === i ? { name: e.target.value } : x)))} placeholder="Name or URL" />
                  {ce && <p className="mt-1 pl-1 text-[11px] font-medium text-destructive">{ce}</p>}
                  {c.url_basis === "found" && c.url && <p className="mt-1 truncate pl-1 text-[11px] text-emerald-600 dark:text-emerald-400" title={c.url_why}>Website found: <b>{c.url.replace(/^https?:\/\//, "")}</b>{c.url_confidence === "medium" || c.url_confidence === "low" ? " — please check" : ""}</p>}
                  {c.url_basis === "not_found" && <p className="mt-1 pl-1 text-[11px] text-destructive" title={c.url_why}>No website could be verified — type it here instead of the name.</p>}
                  {(c.name || f.competitors.length > 1) && (
                    <button type="button" onClick={() => set("competitors", f.competitors.length > 1 ? f.competitors.filter((_, j) => j !== i) : [{ name: "" }])} className="absolute right-2 top-2 rounded-md p-1 text-muted-foreground hover:bg-muted" aria-label={`Remove competitor ${i + 1}`}><X className="size-3.5" /></button>
                  )}
                </div>
              );
            })}
          </div>
          <div className="mt-3 flex flex-wrap items-center gap-2">
            <Button type="button" variant="ghost" size="sm" disabled={f.competitors.length >= MAX_COMPETITORS} onClick={() => set("competitors", [...f.competitors, { name: "" }])}><Plus /> Add another</Button>
            <Button type="button" variant="outline" size="sm" loading={finding} disabled={!f.competitors.some((c) => c.name.trim() && !looksUrl(c.name))} onClick={async () => { const id = await save(true); if (id) await findSites(id); }}><Globe2 /> Find the websites</Button>
            <span className="ml-auto text-xs text-muted-foreground tabular">{named} of {MAX_COMPETITORS}</span>
          </div>
          {named > DEPTHS[f.depth].competitors && <p className="mt-2 text-xs text-amber-700 dark:text-amber-300">A {DEPTHS[f.depth].label} run reads the first {DEPTHS[f.depth].competitors} competitors; the rest are kept in the brief but not pulled.</p>}
        </Section>

        <Section letter="7" id="f-platforms" icon={Tag} title="Platforms, brand terms & campaign naming" accent="var(--m-keywords)" hint="What is in scope, how the brand's name is written, and how the ad campaigns are named.">
          <p className="text-[13px] font-semibold">Platforms in scope</p>
          <div className="mt-2 flex flex-wrap gap-2">
            {PLATFORMS.map((p) => {
              const on = f.platforms.includes(p.key);
              return (
                <button type="button" key={p.key} aria-pressed={on} onClick={() => set("platforms", on ? f.platforms.filter((x) => x !== p.key) : [...f.platforms, p.key])}
                  className={cn("inline-flex items-center gap-2 rounded-xl border px-3 py-2 text-xs font-semibold transition", on ? "border-transparent" : "hover:bg-muted/60")}
                  style={on ? { background: `color-mix(in oklab, ${p.color} 13%, transparent)`, boxShadow: `inset 0 0 0 1.5px ${p.color}` } : undefined}>
                  <span className={cn("grid size-4 place-items-center rounded border", on && "border-transparent text-white")} style={on ? { background: p.color } : undefined}>{on && <Check className="size-3" strokeWidth={3.5} />}</span>
                  {p.label}
                </button>
              );
            })}
          </div>
          <p className={cn("mt-2 text-xs", err.platforms ? "font-medium text-destructive" : "text-muted-foreground")}>{err.platforms ?? Object.entries(err).find(([k]) => k.startsWith("platforms."))?.[1] ?? (f.platforms.length ? `${f.platforms.length} selected.` : "Nothing ticked — every connected platform is audited.")}</p>
          <div className="mt-4 grid gap-4">
            <Field label="Brand terms" hint="Separated by commas. Used to split brand from non-brand search; the brand name is always included." error={err.brand_terms ?? Object.entries(err).find(([k]) => k.startsWith("brand_terms."))?.[1]}>
              <Input id="f-brand_terms" value={f.brand_terms} onChange={(e) => set("brand_terms", e.target.value)} placeholder="Voltra, Voltra Motors, Voltra S2" />
            </Field>
            <Field label="Campaign-naming convention" hint="Optional. How campaign names encode funnel stage, objective, audience and geography — the name parser reads this first." error={err.naming_hint}>
              <Input id="f-naming_hint" className="font-mono text-[13px]" value={f.naming_hint} onChange={(e) => set("naming_hint", e.target.value)} placeholder="BR_<Funnel>_<Objective>_<Theme>_<Audience>_<Geo>" />
            </Field>
          </div>
        </Section>

        <Section letter="8" id="f-next_campaign" icon={CalendarClock} title="The next campaign" accent="var(--c3)" hint="Optional. What the audit plans for: dates, budget and anything already decided. The strategy stage splits this budget.">
          <div className="grid gap-4 sm:grid-cols-3">
            <Field label="Starts" error={err["next_campaign.start_date"]}><Input type="date" value={f.next_start} max={f.next_end || undefined} onChange={(e) => set("next_start", e.target.value)} /></Field>
            <Field label="Ends" error={err["next_campaign.end_date"]}><Input type="date" value={f.next_end} min={f.next_start || undefined} onChange={(e) => set("next_end", e.target.value)} /></Field>
            <Field label={`Budget, ${f.currency || "INR"}`} error={err["next_campaign.budget"]}><Input inputMode="numeric" className="tabular" value={f.next_budget} onChange={(e) => set("next_budget", e.target.value)} placeholder="e.g. 3300000" /></Field>
            <Field label="Notes" className="sm:col-span-3" error={err["next_campaign.notes"]}><Textarea rows={2} value={f.next_notes} onChange={(e) => set("next_notes", e.target.value)} placeholder="e.g. Festive quarter. Same five cities; one more may be added." /></Field>
          </div>
          {nextDays != null && nextDays < 1 && <p className="mt-2 text-xs text-destructive">The next campaign ends before it starts.</p>}
          {nextDays != null && nextDays > 0 && <p className="mt-2 text-xs text-muted-foreground"><b className="text-foreground tabular">{nextDays} days</b>{num(f.next_budget) != null ? <> · {money(num(f.next_budget), f.currency || "INR", true)} to split</> : null}.</p>}
        </Section>

        <Section letter="9" id="f-depth" icon={Gauge} title="Run depth & cost cap" accent="var(--c4)" className="lg:col-span-2"
          hint="Every first-party index, the forensics and the funnel run identically at every depth. Depth only changes how many competitors are pulled and how much model judgement is bought.">
          <DepthCards value={f.depth} onChange={(d) => set("depth", d)} />
          {err.depth && <p className="mt-2 text-xs font-medium text-destructive">{err.depth}</p>}
          <div className="mt-5 rounded-2xl border p-4" id="f-cost_cap_usd">
            <p className="flex flex-wrap items-center gap-2 text-sm font-semibold"><Coins className="size-4 text-[var(--c5)]" /> Cost cap for one run <Badge variant="success">hard limit</Badge></p>
            <div className="mt-3"><CapControl value={f.cost_cap_usd} onChange={(v) => set("cost_cap_usd", v)} depth={f.depth} /></div>
            {err.cost_cap_usd && <p className="mt-2 text-xs font-medium text-destructive">{err.cost_cap_usd}</p>}
          </div>
          <label className="mt-4 flex cursor-pointer items-start gap-3 rounded-2xl border p-4" id="f-modelled_ok">
            <Switch checked={f.modelled_ok === true} onCheckedChange={(v) => set("modelled_ok", v)} className="mt-0.5" aria-label="Allow modelled public data where no account is connected" />
            <span className="min-w-0 flex-1">
              <span className="block text-sm font-semibold">Where a platform has no account connected, modelled public data may stand in (always labelled)</span>
              <span className="mt-0.5 block text-xs text-muted-foreground">
                {f.modelled_ok === true ? "On — a platform without a connected account is estimated from public sources, and every such figure carries a “modelled” label and a range."
                  : f.modelled_ok === false ? "Off — a platform without a connected account is reported as missing. Nothing is estimated in its place."
                  : "Not decided yet — until you switch this on, a platform without a connected account is reported as missing."}
              </span>
            </span>
          </label>
        </Section>

        <Section letter="10" icon={FileText} title="Brief documents" className="lg:col-span-2" hint="The client brief, media plans, earlier audits, brand books. Each file is read when it is uploaded and the brief stage (S0) uses it.">
          {docsError && <ErrorState className="mb-3" compact error={docsError} onRetry={() => loadDocs()} />}
          <Uploader kind="brief" campaignReady={!!f.id} ensure={ensure} docs={docs} loading={docsLoading} onChange={(id) => loadDocs(id)} accept=".docx,.doc,.rtf,.pptx,.pdf,.xlsx,.csv,.txt" title="Drop documents here, or click to choose" body="Word (.docx, .doc), PowerPoint (.pptx), PDF or Excel (.xlsx) — up to 30 MB each" />
        </Section>

        <Section letter="11" icon={FileSpreadsheet} title="Lead / CRM sheet" accent="var(--m-plan)" className="lg:col-span-2"
          hint="Optional. One row per lead with the date, the campaign or UTM it came from and what became of it (qualified, won, value). It feeds the Lead Quality Index — without it, lead quality is reported as not measured.">
          <Uploader kind="leads" campaignReady={!!f.id} ensure={ensure} docs={docs} loading={docsLoading} onChange={(id) => loadDocs(id)} accept=".xlsx,.csv" title="Drop the lead sheet here, or click to choose" body="Excel (.xlsx) or CSV — one row per lead. The newest sheet is the one the audit reads." />
        </Section>
      </div>

      <div className="fixed inset-x-0 bottom-0 z-20 border-t bg-background/85 backdrop-blur lg:left-[272px]">
        <div className="mx-auto flex max-w-[1400px] flex-wrap items-center gap-3 px-4 py-3 sm:px-6 lg:px-8">
          <div className="min-w-0 flex-1">
            <p className="truncate text-sm font-semibold">{f.brand || "New audit"}{f.category ? ` · ${f.category}` : ""}</p>
            <p className="truncate text-xs text-muted-foreground">{OBJECTIVES.find((o) => o.key === f.objective_type)?.label} · {days && days > 0 ? `${days}-day window` : "no window yet"} · {named} competitor{named === 1 ? "" : "s"} · {DEPTHS[f.depth].label} run, capped at ${f.cost_cap_usd.toFixed(2)}</p>
          </div>
          <Button variant="brand" size="lg" onClick={next} loading={saving}>Connect accounts <ArrowRight /></Button>
        </div>
      </div>
    </div>
  );
}
