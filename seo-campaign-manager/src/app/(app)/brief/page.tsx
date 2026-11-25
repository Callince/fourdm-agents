"use client";
import * as React from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { toast } from "sonner";
import {
  ArrowRight, BadgeCheck, Building2, CalendarRange, Check, ClipboardList, Coins, FileSpreadsheet, FileText, Gauge, Globe2, KeyRound, Layers, Loader2, MapPin, Plus, Sparkles, Swords, Target, Trash2, UploadCloud, Wrench, X,
} from "lucide-react";
import { PageHeader } from "@/components/page-header";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Field, Input, Textarea } from "@/components/ui/form";
import { ErrorState, LoadingBlock } from "@/components/ui/states";
import { api, ApiClientError } from "@/lib/api";
import { cn } from "@/lib/utils";
import { CMS_OPTIONS, SCOPE_CATALOG, campaignMonths } from "@/lib/seo";
import { useCampaign, type CampaignLite } from "@/lib/campaign";
import { useShell } from "@/components/shell/app-shell";

type Competitor = { name: string; url?: string; url_basis?: "found" | "not_found"; url_confidence?: string | null; url_why?: string };
type ScopeItem = { key: string; label: string; what: string; why: string; fit: "high" | "medium" | "low"; recommended: boolean };
type Suggestions = { items: ScopeItem[]; source: "model" | "catalogue"; model?: string; note?: string; at: string };
type Doc = { id: string; kind: string; filename: string; size: number; status: string; analysis: Record<string, unknown> | null; error: string | null };
type Form = {
  id?: string; brand: string; category: string; brand_url: string; site_scope: "domain" | "subdomain" | "folder"; priority_pages: string; start_date: string; end_date: string;
  geography: string; languages: string; competitors: Competitor[]; objective: string;
  t_sessions: string; t_clicks: string; t_leads: string; t_sales: string; t_revenue: string; t_sov: string; t_keywords: string;
  currency: string; aov: string; lead_value: string; lead_to_sale: string;
  cms: string; who: string; content_pm: string; dev_hours: string;
  seed_keywords: string; brand_terms: string; negative_terms: string; scope: string[]; depth: "standard" | "deep";
};

const EMPTY: Form = {
  brand: "", category: "", brand_url: "", site_scope: "domain", priority_pages: "", start_date: "", end_date: "", geography: "", languages: "", competitors: Array.from({ length: 8 }, () => ({ name: "" })), objective: "",
  t_sessions: "", t_clicks: "", t_leads: "", t_sales: "", t_revenue: "", t_sov: "", t_keywords: "", currency: "INR", aov: "", lead_value: "", lead_to_sale: "", cms: "", who: "", content_pm: "", dev_hours: "",
  seed_keywords: "", brand_terms: "", negative_terms: "", scope: [], depth: "standard",
};
const CATALOGUE: Suggestions = { source: "catalogue", at: "", items: SCOPE_CATALOG.map((s) => ({ key: s.key, label: s.label, what: s.what, why: "", fit: s.core ? "high" : "medium", recommended: s.core })) };
const SCOPE_COLOR = ["var(--c2)", "var(--c3)", "var(--c4)", "var(--c1)", "var(--c5)", "var(--c6)", "var(--c7)", "var(--c8)", "var(--c4)", "var(--c5)", "var(--c6)"];
const lines = (s: string) => s.split(/[\n,;]+/).map((x) => x.trim()).filter(Boolean);
const num = (s: string) => { const n = Number(String(s).replace(/[,\s₹$]/g, "")); return s.trim() && isFinite(n) && n >= 0 ? n : null; };
const str = (n: number | null | undefined) => (n == null ? "" : String(n));

function Section({ letter, icon: Icon, title, hint, accent = "var(--m-brief)", children, className }: { letter: string; icon: React.ComponentType<{ className?: string; style?: React.CSSProperties }>; title: string; hint?: React.ReactNode; accent?: string; children: React.ReactNode; className?: string }) {
  return (
    <Card className={cn("animate-fade-up", className)}>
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

function Uploader({ kind, campaignReady, ensure, docs, onChange, accept, title, body }: { kind: "brief" | "sales"; campaignReady: boolean; ensure: () => Promise<string | null>; docs: Doc[]; onChange: (campaignId?: string) => void; accept: string; title: string; body: string }) {
  const [busy, setBusy] = React.useState<string | null>(null);
  const [over, setOver] = React.useState(false);
  const ref = React.useRef<HTMLInputElement>(null);
  async function send(files: FileList | File[]) {
    const list = Array.from(files); // copy first: the input is cleared while the brief is being saved
    const id = await ensure();
    if (!id) {
      toast.error("The file was not uploaded because the brief could not be saved yet", { description: "Enter the brand name (and fix any field marked in red), then add the file again." });
      return;
    }
    for (const file of list) {
      setBusy(file.name);
      try {
        const fd = new FormData();
        fd.set("file", file);
        fd.set("kind", kind);
        fd.set("c", id);
        const res = await fetch("/api/documents", { method: "POST", body: fd, credentials: "same-origin" });
        const j = await res.json().catch(() => null);
        if (!res.ok || !j?.document) throw new Error(j?.error?.message ? `${file.name}: ${j.error.message}${j.error.hint ? ` — ${j.error.hint}` : ""}` : `${file.name}: upload failed (HTTP ${res.status})`);
        if (j.document.status === "error") toast.error(`${file.name}: ${j.document.error ?? "could not be read"}`);
        else toast.success(kind === "brief" ? `${file.name} read and analysed` : `${file.name} stored for the SEO to Sales agent`);
      } catch (e) {
        toast.error((e as Error).message);
      }
    }
    setBusy(null);
    onChange(id); // pass the id: on a first upload this component's props still predate the saved brief
  }
  async function remove(id: string) {
    try {
      await api.del(`/api/documents/${id}`);
      onChange();
    } catch (e) {
      toast.error((e as Error).message);
    }
  }
  const [again, setAgain] = React.useState<string | null>(null);
  async function reread(d: Doc) {
    setAgain(d.id);
    try {
      const j = await api.post<{ document: Doc }>(`/api/documents/${d.id}`, {});
      if (j.document.analysis?.mode === "model") toast.success(`${d.filename} read and analysed`);
      else toast.error(`${d.filename} could not be read by the model`, { description: String(j.document.analysis?.reading_note ?? "") });
      onChange();
    } catch (e) {
      toast.error((e as Error).message);
    }
    setAgain(null);
  }
  const mine = docs.filter((d) => d.kind === kind);
  return (
    <div className="space-y-3">
      <button type="button" onClick={() => ref.current?.click()} onDragOver={(e) => { e.preventDefault(); setOver(true); }} onDragLeave={() => setOver(false)}
        onDrop={(e) => { e.preventDefault(); setOver(false); if (e.dataTransfer.files.length) void send(e.dataTransfer.files); }}
        className={cn("flex w-full flex-col items-center gap-2 rounded-2xl border-2 border-dashed px-4 py-7 text-center transition", over ? "border-primary bg-secondary/60" : "hover:border-primary/60 hover:bg-muted/50")}>
        {busy ? <Loader2 className="size-7 animate-spin text-primary" /> : <UploadCloud className="size-7 text-primary" />}
        <span className="font-display font-semibold">{busy ? `Reading ${busy}…` : title}</span>
        <span className="max-w-md text-xs text-muted-foreground">{busy ? (kind === "brief" ? "Extracting the text and having the model digest it." : "Storing the sheet for the SEO to Sales agent.") : body}</span>
        {!campaignReady && !busy && <span className="text-[11px] text-muted-foreground">The brief is saved as a draft when you upload.</span>}
      </button>
      <input ref={ref} type="file" accept={accept} multiple hidden onChange={(e) => { if (e.target.files?.length) void send(e.target.files); e.target.value = ""; }} />
      {mine.map((d) => {
        const a = d.analysis ?? {};
        const facts = Array.isArray(a.key_facts) ? (a.key_facts as string[]).slice(0, 4) : [];
        return (
          <div key={d.id} className="rounded-xl border bg-muted/30 p-3">
            <div className="flex items-start gap-3">
              {kind === "sales" ? <FileSpreadsheet className="mt-0.5 size-5 shrink-0 text-[var(--m-plan)]" /> : <FileText className="mt-0.5 size-5 shrink-0 text-[var(--m-brief)]" />}
              <div className="min-w-0 flex-1">
                <p className="flex flex-wrap items-center gap-2 text-sm font-semibold">
                  <span className="truncate">{d.filename}</span>
                  <Badge variant={d.status === "analysed" ? "success" : d.status === "error" ? "danger" : "muted"}>{d.status === "analysed" ? (a.mode === "model" ? "Analysed" : kind === "sales" ? "Ready" : "Text extracted") : d.status}</Badge>
                  {typeof a.doc_type === "string" && <Badge variant="outline">{a.doc_type}</Badge>}
                </p>
                {d.error && <p className="mt-1 text-xs text-destructive">{d.error}</p>}
                {typeof a.summary === "string" && <p className="mt-1 text-[13px] leading-relaxed text-muted-foreground">{a.summary}</p>}
                {facts.length > 0 && <ul className="mt-2 list-disc space-y-0.5 pl-4 text-xs text-muted-foreground marker:text-primary">{facts.map((f, i) => <li key={i}>{f}</li>)}</ul>}
                {typeof a.reading_note === "string" && <p className="mt-2 text-xs text-muted-foreground">{a.reading_note}</p>}
                {kind === "brief" && d.status === "analysed" && (a.mode !== "model" || typeof a.reading_note === "string") && (
                  <button type="button" disabled={again === d.id} onClick={() => reread(d)} className="mt-2 inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1 text-xs font-semibold hover:bg-muted disabled:opacity-60">
                    {again === d.id ? <Loader2 className="size-3.5 animate-spin" /> : <Sparkles className="size-3.5" />} {again === d.id ? "Reading…" : "Read again"}
                  </button>
                )}
              </div>
              <button type="button" onClick={() => remove(d.id)} className="rounded-lg p-1.5 text-muted-foreground hover:bg-muted hover:text-destructive" aria-label={`Remove ${d.filename}`}><Trash2 className="size-4" /></button>
            </div>
          </div>
        );
      })}
    </div>
  );
}

function fromCampaign(c: CampaignLite): Form {
  const comps: Competitor[] = c.competitors.map((x) => (x.url_basis ? { name: x.name, url: x.url, url_basis: x.url_basis, url_confidence: x.url_confidence, url_why: x.url_why }
    : { name: x.url && !x.name.includes(" ") ? x.url.replace(/^https?:\/\//, "") : x.name, url: x.url }));
  while (comps.length < 8) comps.push({ name: "" });
  const t = c.targets ?? {}, b = c.business_value ?? {}, p = c.platform ?? {};
  return {
    id: c.id, brand: c.brand, category: c.category, brand_url: c.brand_url, site_scope: c.site_scope ?? "domain", priority_pages: (c.priority_pages ?? []).join("\n"), start_date: c.start_date ?? "", end_date: c.end_date ?? "",
    geography: c.geography, languages: c.languages ?? "", competitors: comps, objective: c.objective,
    t_sessions: str(t.organic_sessions), t_clicks: str(t.non_brand_clicks), t_leads: str(t.leads), t_sales: str(t.sales), t_revenue: str(t.revenue), t_sov: str(t.sov_pct), t_keywords: (t.named_keywords ?? []).join("\n"),
    currency: b.currency ?? "INR", aov: str(b.aov), lead_value: str(b.lead_value), lead_to_sale: str(b.lead_to_sale_pct),
    cms: p.cms ?? "", who: p.who_can_change ?? "", content_pm: str(p.content_per_month), dev_hours: str(p.dev_hours_per_month),
    seed_keywords: (c.seed_keywords ?? []).join("\n"), brand_terms: (c.brand_terms ?? []).join(", "), negative_terms: (c.negative_terms ?? []).join(", "), scope: c.scope ?? [], depth: c.depth ?? "standard",
  };
}

function payload(f: Form) {
  return {
    id: f.id, brand: f.brand, category: f.category, brand_url: f.brand_url, site_scope: f.site_scope, priority_pages: lines(f.priority_pages), start_date: f.start_date || null, end_date: f.end_date || null,
    geography: f.geography, languages: f.languages, competitors: f.competitors.filter((c) => c.name.trim()).map((c) => ({ name: c.name, ...(c.url && !c.url_basis ? { url: c.url } : {}) })), objective: f.objective,
    targets: { organic_sessions: num(f.t_sessions), non_brand_clicks: num(f.t_clicks), leads: num(f.t_leads), sales: num(f.t_sales), revenue: num(f.t_revenue), sov_pct: num(f.t_sov), named_keywords: lines(f.t_keywords) },
    business_value: { currency: f.currency || "INR", aov: num(f.aov), lead_value: num(f.lead_value), lead_to_sale_pct: num(f.lead_to_sale) },
    platform: { cms: f.cms, who_can_change: f.who, content_per_month: num(f.content_pm), dev_hours_per_month: num(f.dev_hours) },
    seed_keywords: lines(f.seed_keywords), brand_terms: lines(f.brand_terms), negative_terms: lines(f.negative_terms), scope: f.scope, depth: f.depth,
  };
}

export default function BriefPage() {
  const router = useRouter();
  const sp = useSearchParams();
  const isNew = sp.get("new") === "1";
  const { campaign, loading, error, reload } = useCampaign();
  const [f, setF] = React.useState<Form>(EMPTY);
  const [loaded, setLoaded] = React.useState<string | null>(null);
  const [err, setErr] = React.useState<Record<string, string>>({});
  const [saving, setSaving] = React.useState(false);
  const [suggesting, setSuggesting] = React.useState(false);
  const [sugg, setSugg] = React.useState<Suggestions | null>(null);
  const [docs, setDocs] = React.useState<Doc[]>([]);
  const [finding, setFinding] = React.useState(false);
  const looksUrl = (v: string) => /^(https?:\/\/)?([a-z0-9-]+\.)+[a-z]{2,}(\/\S*)?$/i.test(v.trim());
  /** A name is enough: have the server find and verify the website of every competitor (and the brand) given without one. */
  async function findSites(id: string, quiet = false) {
    setFinding(true);
    try {
      const r = await api.post<{ resolved: { name: string; domain: string | null }[]; not_found: { name: string; why: string }[]; brand: { url: string | null; domain: string | null; why: string } | null; campaign: CampaignLite }>("/api/brief/resolve", { campaignId: id });
      setF((p) => {
        const by = new Map(r.campaign.competitors.map((x) => [x.name.trim().toLowerCase(), x]));
        return { ...p, brand_url: p.brand_url || r.campaign.brand_url || "",
          competitors: p.competitors.map((x) => { const hit = by.get(x.name.trim().toLowerCase()); return hit && hit.url_basis && !looksUrl(x.name) ? { ...x, url: hit.url, url_basis: hit.url_basis, url_confidence: hit.url_confidence, url_why: hit.url_why } : x; }) };
      });
      const found = r.resolved.length + (r.brand?.url ? 1 : 0), missed = r.not_found.length + (r.brand && !r.brand.url ? 1 : 0);
      if (found) toast.success(`Website found for ${found} name${found === 1 ? "" : "s"}`, { description: [r.brand?.domain, ...r.resolved.map((x) => x.domain)].filter(Boolean).join(", ") });
      if (missed) toast.error(`No website could be verified for ${[r.brand && !r.brand.url ? "the brand" : "", ...r.not_found.map((x) => x.name)].filter(Boolean).join(", ")}`, { description: "Type the website in the same box instead of the name.", duration: 9000 });
      if (!found && !missed && !quiet) toast.message("Every name already has a website");
    } catch (e) {
      if (!quiet) toast.error((e as Error).message);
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
      setF(fromCampaign(campaign));
      setSugg((campaign.scope_suggestions as Suggestions | null) ?? null);
      setLoaded(campaign.id);
    } else setLoaded("new");
  }, [loading, campaign, isNew, loaded]);

  const loadDocs = React.useCallback((id?: string) => {
    const cid = id ?? f.id;
    if (!cid) return;
    api.get<{ documents: Doc[] }>(`/api/documents?c=${cid}`).then((d) => setDocs(d.documents)).catch(() => {});
  }, [f.id]);
  React.useEffect(() => { if (f.id) loadDocs(f.id); }, [f.id, loadDocs]);

  const set = <K extends keyof Form>(k: K, v: Form[K]) => setF((p) => ({ ...p, [k]: v }));
  const months = React.useMemo(() => campaignMonths({ start_date: f.start_date || null, end_date: f.end_date || null }), [f.start_date, f.end_date]);
  const days = f.start_date && f.end_date ? Math.round((+new Date(f.end_date) - +new Date(f.start_date)) / 864e5) + 1 : null;

  async function save(quiet = false): Promise<string | null> {
    setSaving(true);
    setErr({});
    try {
      const r = await api.post<{ campaign: CampaignLite; switchedBrand: boolean; createdBrand: boolean }>("/api/brief", payload(f));
      setF((p) => ({ ...p, id: r.campaign.id, scope: p.scope.length ? p.scope : r.campaign.scope }));
      if (r.createdBrand) toast.success(`${r.campaign.brand} added as a brand`);
      else if (!quiet) toast.success("Brief saved");
      window.history.replaceState(null, "", `/brief?c=${r.campaign.id}`);
      if (r.switchedBrand) {
        ownSwitch.current = true;
        setTimeout(() => router.refresh(), 150);
      }
      if (!r.campaign.is_demo && (!r.campaign.brand_url || r.campaign.competitors.some((x) => !x.url && x.url_basis !== "not_found"))) void findSites(r.campaign.id, true);
      return r.campaign.id;
    } catch (e) {
      const x = e as ApiClientError;
      setErr(x.fields ?? {});
      toast.error(x.message);
      if (x.fields) document.getElementById(`f-${Object.keys(x.fields)[0]}`)?.scrollIntoView({ behavior: "smooth", block: "center" });
      return null;
    } finally {
      setSaving(false);
    }
  }
  const ensure = async () => f.id ?? (await save(true));

  async function suggest() {
    const id = await save(true);
    if (!id) return;
    setSuggesting(true);
    try {
      const s = await api.post<Suggestions>("/api/brief/scope", { campaignId: id });
      setSugg(s);
      if (s.source === "model") {
        set("scope", s.items.filter((o) => o.recommended).map((o) => o.key));
        toast.success("Scope suggested for this brief — review the ticks");
      } else toast.message(s.note ?? "Showing the standard scope list");
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setSuggesting(false);
    }
  }
  const toggle = (k: string) => set("scope", f.scope.includes(k) ? f.scope.filter((x) => x !== k) : [...f.scope, k]);
  async function next() {
    const id = await save(true);
    if (id) router.push(`/connect?c=${id}`);
  }

  if (error) return <ErrorState error={error} onRetry={reload} />;
  if (!loaded) return <LoadingBlock rows={6} />;
  const shown = sugg ?? CATALOGUE;
  const required = [f.brand, f.category, f.brand_url, f.start_date, f.end_date, f.geography, f.objective];
  const done = required.filter((v) => v.trim()).length + (f.competitors.some((c) => c.name.trim()) ? 1 : 0);
  const scopeShown = f.scope.length ? f.scope : SCOPE_CATALOG.filter((s) => s.core).map((s) => s.key);

  return (
    <div className="pb-28">
      <PageHeader icon={ClipboardList} accent="var(--m-brief)" title="Campaign brief"
        description="Everything the agents need to study the brand, its organic history and its competitors, and to build the SEO campaign. Step 1 of 3."
        actions={<><Badge variant={done === 8 ? "success" : "muted"}>{done} of 8 essentials</Badge><Button variant="outline" onClick={() => save()} loading={saving}>Save draft</Button></>} />

      <div className="grid gap-5 lg:grid-cols-2">
        <Section letter="1" icon={Building2} title="Brand & website" hint="Who the campaign is for. A new brand name creates that brand in your workspace.">
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Brand" error={err.brand}><Input id="f-brand" value={f.brand} onChange={(e) => set("brand", e.target.value)} placeholder="e.g. Komaki Electric" /></Field>
            <Field label="Category" error={err.category}><Input id="f-category" value={f.category} onChange={(e) => set("category", e.target.value)} placeholder="e.g. Electric two-wheelers" /></Field>
            <Field label="URL of the brand" hint="Leave it empty and the brand name is used to find and verify the website." error={err.brand_url}><Input id="f-brand_url" value={f.brand_url} onChange={(e) => set("brand_url", e.target.value)} placeholder="brand.com" inputMode="url" /></Field>
            <Field label="The campaign covers">
              <div className="flex gap-1.5">
                {([["domain", "Whole domain"], ["subdomain", "A sub-domain"], ["folder", "A folder"]] as const).map(([k, l]) => (
                  <button type="button" key={k} onClick={() => set("site_scope", k)} aria-pressed={f.site_scope === k} className={cn("flex-1 rounded-xl border px-2 py-2 text-xs font-semibold transition", f.site_scope === k ? "border-transparent bg-[var(--m-brief)] text-white" : "hover:bg-muted")}>{l}</button>
                ))}
              </div>
            </Field>
            <Field label="Priority pages or sections" className="sm:col-span-2" hint="Optional — product, service, category or location pages the business cares about most. One per line.">
              <Textarea rows={3} value={f.priority_pages} onChange={(e) => set("priority_pages", e.target.value)} placeholder={"brand.com/products/model-x\nbrand.com/dealers"} className="font-mono text-[13px]" />
            </Field>
          </div>
        </Section>

        <Section letter="2" icon={CalendarRange} title="Period, geography & languages" accent="var(--m-connect)" hint="The objective is read against this period, never on its own. The geography also decides which search engines matter.">
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Start date" error={err.start_date}><Input id="f-start_date" type="date" value={f.start_date} onChange={(e) => set("start_date", e.target.value)} /></Field>
            <Field label="End date" error={err.end_date}><Input id="f-end_date" type="date" value={f.end_date} min={f.start_date || undefined} onChange={(e) => set("end_date", e.target.value)} /></Field>
            <Field label="Geography" className="sm:col-span-2" hint="Countries, states and cities." error={err.geography}>
              <div className="relative"><MapPin className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" /><Input id="f-geography" className="pl-9" value={f.geography} onChange={(e) => set("geography", e.target.value)} placeholder="e.g. India — Chennai, Coimbatore, Kochi" /></div>
            </Field>
            <Field label="Languages" className="sm:col-span-2" hint="Languages the site and the campaign must cover."><Input value={f.languages} onChange={(e) => set("languages", e.target.value)} placeholder="e.g. English, Tamil" /></Field>
          </div>
          {days != null && days > 0 && <p className="mt-3 text-xs text-muted-foreground"><b className="text-foreground">{days} days</b> across {months.length} calendar month{months.length === 1 ? "" : "s"}.</p>}
        </Section>

        <Section letter="3" icon={Swords} title="Competitors" accent="var(--c7)" hint="Brand names or URLs — a name is enough: the website is found and verified for you. Only the competitors you list here are ever analysed; no other site is added.">
          <div className="grid gap-2 sm:grid-cols-2">
            {f.competitors.map((c, i) => (
              <div key={i} className="relative">
                <span className="pointer-events-none absolute left-3 top-3 text-[11px] font-bold tabular text-muted-foreground">{i + 1}</span>
                <Input className="pl-8 pr-8" value={c.name} onChange={(e) => set("competitors", f.competitors.map((x, j) => (j === i ? { name: e.target.value } : x)))} placeholder="Name or URL" />
                {c.url_basis === "found" && c.url && <p className="mt-1 truncate pl-1 text-[11px] text-emerald-600 dark:text-emerald-400" title={c.url_why}>Website found: <b>{c.url.replace(/^https?:\/\//, "")}</b>{c.url_confidence === "medium" ? " — please check" : ""}</p>}
                {c.url_basis === "not_found" && <p className="mt-1 pl-1 text-[11px] text-destructive" title={c.url_why}>No website could be verified — type it here instead of the name.</p>}
                {(c.name || f.competitors.length > 1) && (
                  <button type="button" onClick={() => set("competitors", f.competitors.length > 1 ? f.competitors.filter((_, j) => j !== i) : [{ name: "" }])} className="absolute right-2 top-2 rounded-md p-1 text-muted-foreground hover:bg-muted" aria-label="Remove competitor"><X className="size-3.5" /></button>
                )}
              </div>
            ))}
          </div>
          <div className="mt-3 flex flex-wrap gap-2">
            <Button type="button" variant="ghost" size="sm" onClick={() => set("competitors", [...f.competitors, { name: "" }])}><Plus /> Add another</Button>
            <Button type="button" variant="outline" size="sm" loading={finding} disabled={!f.competitors.some((c) => c.name.trim() && !looksUrl(c.name))} onClick={async () => { const id = await save(true); if (id) await findSites(id); }}><Globe2 /> Find the websites</Button>
          </div>
        </Section>

        <Section letter="4" icon={KeyRound} title="Keywords & brand terms" accent="var(--m-keywords)" hint="Optional. What the brand wants to be found for, how its name is written, and what it must never be associated with.">
          <div className="grid gap-4">
            <Field label="Seed keywords, products and services" hint="One per line."><Textarea rows={4} value={f.seed_keywords} onChange={(e) => set("seed_keywords", e.target.value)} placeholder={"electric scooter\nelectric scooter price\nev charging at home"} /></Field>
            <div className="grid gap-4 sm:grid-cols-2">
              <Field label="Brand name variants" hint="Used to split brand from non-brand traffic."><Input value={f.brand_terms} onChange={(e) => set("brand_terms", e.target.value)} placeholder="Komaki, Komaki Electric, Komaki XGT" /></Field>
              <Field label="Topics to stay away from"><Input value={f.negative_terms} onChange={(e) => set("negative_terms", e.target.value)} placeholder="e.g. recall, fire" /></Field>
            </div>
          </div>
        </Section>

        <Section letter="5" icon={Target} title="Objective of the SEO campaign" accent="var(--m-builder)" className="lg:col-span-2" hint="Say what must be true at the end of the period. Add target numbers where you have them — every one is optional. This sets the brain of the whole campaign.">
          <Textarea id="f-objective" rows={4} value={f.objective} onChange={(e) => set("objective", e.target.value)} placeholder="e.g. Grow non-brand organic clicks by 60% and organic enquiries by 40% in six months, and reach the top 3 for our category keywords in five cities." />
          <div className="mt-4 grid gap-3 sm:grid-cols-3 lg:grid-cols-6">
            <Field label="Organic sessions"><Input inputMode="numeric" value={f.t_sessions} onChange={(e) => set("t_sessions", e.target.value)} placeholder="per month" /></Field>
            <Field label="Non-brand clicks"><Input inputMode="numeric" value={f.t_clicks} onChange={(e) => set("t_clicks", e.target.value)} placeholder="per month" /></Field>
            <Field label="Leads"><Input inputMode="numeric" value={f.t_leads} onChange={(e) => set("t_leads", e.target.value)} placeholder="in the period" /></Field>
            <Field label="Sales"><Input inputMode="numeric" value={f.t_sales} onChange={(e) => set("t_sales", e.target.value)} placeholder="in the period" /></Field>
            <Field label="Revenue"><Input inputMode="numeric" value={f.t_revenue} onChange={(e) => set("t_revenue", e.target.value)} placeholder="in the period" /></Field>
            <Field label="Share of voice %"><Input inputMode="decimal" value={f.t_sov} onChange={(e) => set("t_sov", e.target.value)} placeholder="e.g. 12" /></Field>
          </div>
          <Field className="mt-3" label="Keywords that must rank" hint="Optional — named keywords the business wants in the top positions. One per line."><Textarea rows={2} value={f.t_keywords} onChange={(e) => set("t_keywords", e.target.value)} /></Field>
        </Section>

        <Section letter="6" icon={Coins} title="Business value" accent="var(--m-plan)" hint="Optional. Lets the SEO to Sales agent express organic outcomes in revenue. Figures built on these are labelled as assumed.">
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Currency"><Input value={f.currency} onChange={(e) => set("currency", e.target.value.toUpperCase().slice(0, 4))} placeholder="INR" /></Field>
            <Field label="Average order value"><Input inputMode="numeric" value={f.aov} onChange={(e) => set("aov", e.target.value)} /></Field>
            <Field label="Value of one lead"><Input inputMode="numeric" value={f.lead_value} onChange={(e) => set("lead_value", e.target.value)} /></Field>
            <Field label="Leads that become sales, %"><Input inputMode="decimal" value={f.lead_to_sale} onChange={(e) => set("lead_to_sale", e.target.value)} placeholder="e.g. 6" /></Field>
          </div>
        </Section>

        <Section letter="7" icon={Wrench} title="Website platform & resources" accent="var(--c3)" hint="The work plan is sized to this capacity. The app only recommends: every change is handed over as a change document for your team to carry out.">
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="CMS or platform">
              <select value={f.cms} onChange={(e) => set("cms", e.target.value)} className="h-10 w-full rounded-xl border bg-background px-3 text-sm">
                <option value="">Choose…</option>
                {CMS_OPTIONS.map((o) => <option key={o} value={o}>{o}</option>)}
              </select>
            </Field>
            <Field label="Who can change the site"><Input value={f.who} onChange={(e) => set("who", e.target.value)} placeholder="e.g. Agency developer, in-house writer" /></Field>
            <Field label="Content pieces per month"><Input inputMode="numeric" value={f.content_pm} onChange={(e) => set("content_pm", e.target.value)} placeholder="e.g. 8" /></Field>
            <Field label="Developer hours per month"><Input inputMode="numeric" value={f.dev_hours} onChange={(e) => set("dev_hours", e.target.value)} placeholder="e.g. 30" /></Field>
          </div>
        </Section>

        <Section letter="8" icon={FileText} title="Supporting documents" className="lg:col-span-2" hint="Brand books, earlier SEO audits, keyword lists, content calendars, sales data. Each file is read and analysed the moment it is uploaded, and every agent uses it.">
          <Uploader kind="brief" campaignReady={!!f.id} ensure={ensure} docs={docs} onChange={(id) => loadDocs(id)} accept=".docx,.doc,.rtf,.pptx,.pdf,.xlsx,.csv,.txt" title="Drop documents here, or click to choose" body="Word (.docx, .doc), PowerPoint (.pptx), PDF or Excel (.xlsx) — up to 30 MB each" />
        </Section>

        <Section letter="9" icon={Layers} title="SEO scope" accent="var(--c6)" className="lg:col-span-2"
          hint="Have the strategist model read the brand, category, competitors, objective and period, and judge which areas of SEO apply. Then tick what to include — an agent whose area is not ticked is skipped.">
          <div className="mb-4 flex flex-wrap items-center gap-3">
            <Button type="button" variant="brand" onClick={suggest} loading={suggesting} disabled={!f.brand.trim() || !f.objective.trim()}><Sparkles /> {sugg?.source === "model" ? "Suggest again" : "Suggest the scope for this brief"}</Button>
            {(!f.brand.trim() || !f.objective.trim()) && <span className="text-xs text-muted-foreground">Needs the brand and the objective first.</span>}
            {sugg?.source === "model" && <Badge variant="info"><BadgeCheck /> Tailored by {sugg.model}</Badge>}
            <span className="ml-auto text-sm font-semibold tabular">{scopeShown.length} selected</span>
          </div>
          {sugg?.note && <p className="mb-4 rounded-xl border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs text-amber-800 dark:text-amber-200">{sugg.note}</p>}
          {suggesting ? <LoadingBlock rows={4} /> : (
            <div className="grid gap-2 sm:grid-cols-2 xl:grid-cols-3">
              {shown.items.map((o, i) => {
                const on = scopeShown.includes(o.key);
                const color = SCOPE_COLOR[i % SCOPE_COLOR.length];
                return (
                  <button type="button" key={o.key} onClick={() => set("scope", on ? scopeShown.filter((x) => x !== o.key) : [...scopeShown, o.key])} aria-pressed={on}
                    className={cn("flex items-start gap-3 rounded-xl border px-3 py-2.5 text-left transition", on ? "border-transparent" : "hover:bg-muted/60", sugg?.source === "model" && o.fit === "low" && !on && "opacity-60")}
                    style={on ? { background: `color-mix(in oklab, ${color} 13%, transparent)`, boxShadow: `inset 0 0 0 1.5px ${color}` } : undefined}>
                    <span className={cn("mt-0.5 grid size-[18px] shrink-0 place-items-center rounded-md border", on && "border-transparent text-white")} style={on ? { background: color } : undefined}>{on && <Check className="size-3" strokeWidth={3.5} />}</span>
                    <span className="min-w-0 flex-1">
                      <span className="flex flex-wrap items-center gap-1.5 text-sm font-semibold">
                        {o.label}
                        {o.recommended && sugg?.source === "model" && <Badge variant="brand">Recommended</Badge>}
                        {sugg?.source === "model" && !o.recommended && <Badge variant={o.fit === "high" ? "success" : o.fit === "medium" ? "info" : "muted"}>{o.fit} fit</Badge>}
                      </span>
                      <span className="block text-xs text-muted-foreground">{o.why || o.what}</span>
                    </span>
                  </button>
                );
              })}
            </div>
          )}
          <div className="mt-5 flex flex-wrap items-center gap-3 rounded-xl bg-muted/50 p-3">
            <Gauge className="size-5 text-[var(--c4)]" />
            <div className="min-w-0 flex-1">
              <p className="text-sm font-semibold">Depth of the build</p>
              <p className="text-xs text-muted-foreground">Controls how many keywords, competitor pages and site pages are processed — and so the tool cost, shown before the build starts. 1,000 keywords are tracked for the brand either way.</p>
            </div>
            <div className="flex gap-1.5">
              {(["standard", "deep"] as const).map((k) => (
                <button type="button" key={k} onClick={() => set("depth", k)} aria-pressed={f.depth === k} className={cn("rounded-xl border px-4 py-2 text-xs font-semibold capitalize transition", f.depth === k ? "border-transparent bg-[var(--c4)] text-white" : "bg-background hover:bg-muted")}>{k}</button>
              ))}
            </div>
          </div>
        </Section>

        <Section letter="10" icon={FileSpreadsheet} title="Sales or enquiry sheet" accent="var(--m-plan)" className="lg:col-span-2"
          hint="Optional. Past enquiries or orders with the landing page or source, the date and the outcome. The SEO to Sales agent joins it to organic landing pages to show which clusters actually sell.">
          <Uploader kind="sales" campaignReady={!!f.id} ensure={ensure} docs={docs} onChange={(id) => loadDocs(id)} accept=".xlsx,.csv" title="Drop the sheet here, or click to choose" body="Excel (.xlsx) or CSV — one row per enquiry or order" />
        </Section>
      </div>

      <div className="fixed inset-x-0 bottom-0 z-20 border-t bg-background/85 backdrop-blur lg:left-[272px]">
        <div className="mx-auto flex max-w-[1400px] flex-wrap items-center gap-3 px-4 py-3 sm:px-6 lg:px-8">
          <div className="min-w-0 flex-1">
            <p className="truncate text-sm font-semibold">{f.brand || "New campaign"}{f.category ? ` · ${f.category}` : ""}</p>
            <p className="truncate text-xs text-muted-foreground"><Globe2 className="mr-1 inline size-3" />{scopeShown.length} scope item{scopeShown.length === 1 ? "" : "s"} · {f.competitors.filter((c) => c.name.trim()).length} competitors · {days && days > 0 ? `${days} days` : "no period yet"}</p>
          </div>
          <Button variant="brand" size="lg" onClick={next} loading={saving}>Connect accounts <ArrowRight /></Button>
        </div>
      </div>
    </div>
  );
}
