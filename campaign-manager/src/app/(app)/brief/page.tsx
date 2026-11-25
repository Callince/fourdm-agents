"use client";
import * as React from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { toast } from "sonner";
import {
  ArrowRight, BadgeCheck, Building2, CalendarRange, Check, ClipboardList, FileSpreadsheet, FileText, Globe2, Layers, Loader2, MapPin, Plus, Sparkles, Swords, Target, Trash2, UploadCloud, Wallet, X,
} from "lucide-react";
import { PageHeader } from "@/components/page-header";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Field, Input, Textarea } from "@/components/ui/form";
import { ErrorState, LoadingBlock } from "@/components/ui/states";
import { api, ApiClientError } from "@/lib/api";
import { cn, money } from "@/lib/utils";
import { campaignMonths, parseBudget } from "@/lib/budget";
import { MEDIUM_CATALOG } from "@/lib/mediums";
import { useCampaign, type CampaignLite } from "@/lib/campaign";
import { useShell } from "@/components/shell/app-shell";

type Competitor = { name: string; url?: string };
type Pick = { platform: string; sub: string };
type Opt = { sub: string; what: string; why: string; fit: "high" | "medium" | "low"; recommended: boolean };
type Suggestions = { groups: { platform: string; why: string; options: Opt[] }[]; source: "model" | "catalogue"; model?: string; note?: string; at: string };
type Doc = { id: string; kind: string; filename: string; size: number; status: string; analysis: Record<string, unknown> | null; error: string | null };
type Form = {
  id?: string; brand: string; category: string; brand_url: string; landing_url: string; start_date: string; end_date: string; geography: string;
  competitors: Competitor[]; budget_text: string; objective: string; mediums: Pick[];
};

const EMPTY: Form = { brand: "", category: "", brand_url: "", landing_url: "", start_date: "", end_date: "", geography: "", competitors: Array.from({ length: 8 }, () => ({ name: "" })), budget_text: "", objective: "", mediums: [] };
const CATALOGUE: Suggestions = {
  source: "catalogue", at: "", groups: MEDIUM_CATALOG.map((g) => ({ platform: g.platform, why: "", options: g.options.map((o) => ({ sub: o.sub, what: o.what, why: "", fit: "medium" as const, recommended: false })) })),
};
const PLATFORM_COLOR = ["var(--c6)", "var(--c5)", "var(--c1)", "var(--c2)", "var(--c5)", "var(--c4)", "var(--c3)", "var(--c7)", "var(--c4)", "var(--c8)"];
const key = (p: Pick) => `${p.platform}||${p.sub}`;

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

function Uploader({ kind, campaignReady, ensure, docs, onChange, accept, title, body }: { kind: "brief" | "leads"; campaignReady: boolean; ensure: () => Promise<string | null>; docs: Doc[]; onChange: (campaignId?: string) => void; accept: string; title: string; body: string }) {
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
        else toast.success(kind === "brief" ? `${file.name} read and analysed` : `${file.name} added to lead classification`);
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
        <span className="max-w-md text-xs text-muted-foreground">{busy ? (kind === "brief" ? "Extracting the text and having the model digest it." : "Finding the leads table and profiling its columns.") : body}</span>
        {!campaignReady && !busy && <span className="text-[11px] text-muted-foreground">The brief is saved as a draft when you upload.</span>}
      </button>
      <input ref={ref} type="file" accept={accept} multiple hidden onChange={(e) => { if (e.target.files?.length) void send(e.target.files); e.target.value = ""; }} />
      {mine.map((d) => {
        const a = d.analysis ?? {};
        const facts = Array.isArray(a.key_facts) ? (a.key_facts as string[]).slice(0, 4) : [];
        return (
          <div key={d.id} className="rounded-xl border bg-muted/30 p-3">
            <div className="flex items-start gap-3">
              {kind === "leads" ? <FileSpreadsheet className="mt-0.5 size-5 shrink-0 text-[var(--m-leads)]" /> : <FileText className="mt-0.5 size-5 shrink-0 text-[var(--m-brief)]" />}
              <div className="min-w-0 flex-1">
                <p className="flex flex-wrap items-center gap-2 text-sm font-semibold">
                  <span className="truncate">{d.filename}</span>
                  <Badge variant={d.status === "analysed" ? "success" : d.status === "error" ? "danger" : "muted"}>{d.status === "analysed" ? (a.mode === "model" ? "Analysed" : kind === "leads" ? "Ready" : "Text extracted") : d.status}</Badge>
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
  const comps = c.competitors.map((x) => ({ name: x.url && !x.name.includes(" ") ? x.url.replace(/^https?:\/\//, "") : x.name, url: x.url }));
  while (comps.length < 8) comps.push({ name: "", url: undefined });
  return { id: c.id, brand: c.brand, category: c.category, brand_url: c.brand_url, landing_url: c.landing_url ?? "", start_date: c.start_date ?? "", end_date: c.end_date ?? "", geography: c.geography, competitors: comps, budget_text: c.budget_text, objective: c.objective, mediums: c.mediums };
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
  const [custom, setCustom] = React.useState("");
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

  // Load the active campaign into the form once (unless starting a new one).
  React.useEffect(() => {
    if (loading || loaded) return;
    if (!isNew && campaign) {
      setF(fromCampaign(campaign));
      setSugg(((campaign as unknown as { medium_suggestions: Suggestions | null }).medium_suggestions) ?? null);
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
  const budget = React.useMemo(() => parseBudget(f.budget_text, months), [f.budget_text, months]);
  const picked = React.useMemo(() => new Set(f.mediums.map(key)), [f.mediums]);
  const days = f.start_date && f.end_date ? Math.round((+new Date(f.end_date) - +new Date(f.start_date)) / 864e5) + 1 : null;

  async function save(quiet = false): Promise<string | null> {
    setSaving(true);
    setErr({});
    try {
      const r = await api.post<{ campaign: CampaignLite; switchedBrand: boolean; createdBrand: boolean }>("/api/brief", {
        ...f, landing_url: f.landing_url || null, start_date: f.start_date || null, end_date: f.end_date || null, competitors: f.competitors.filter((c) => c.name.trim()),
      });
      setF((p) => ({ ...p, id: r.campaign.id }));
      if (r.createdBrand) toast.success(`${r.campaign.brand} added as a brand`);
      else if (!quiet) toast.success("Brief saved");
      window.history.replaceState(null, "", `/brief?c=${r.campaign.id}`);
      if (r.switchedBrand) {
        ownSwitch.current = true;
        // After the URL update has settled, so the refresh (which redraws the brand switcher) is not dropped.
        setTimeout(() => router.refresh(), 150);
      }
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
      const s = await api.post<Suggestions>("/api/brief/mediums", { campaignId: id });
      setSugg(s);
      if (s.source === "model") {
        // Pre-tick the recommended options only when the user has not chosen anything yet.
        if (!f.mediums.length) set("mediums", s.groups.flatMap((g) => g.options.filter((o) => o.recommended).map((o) => ({ platform: g.platform, sub: o.sub }))));
        toast.success("Mediums suggested for this brief");
      } else toast.message(s.note ?? "Showing the standard catalogue");
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setSuggesting(false);
    }
  }

  function toggle(p: Pick) {
    set("mediums", picked.has(key(p)) ? f.mediums.filter((m) => key(m) !== key(p)) : [...f.mediums, p]);
  }
  async function next() {
    if (!f.mediums.length) {
      toast.error("Choose at least one medium for the plan");
      document.getElementById("f-mediums")?.scrollIntoView({ behavior: "smooth", block: "center" });
      return;
    }
    const id = await save(true);
    if (id) router.push(`/connect?c=${id}`);
  }

  if (error) return <ErrorState error={error} onRetry={reload} />;
  if (!loaded) return <LoadingBlock rows={6} />;
  const shown = sugg ?? CATALOGUE;
  const required = [f.brand, f.category, f.brand_url, f.start_date, f.end_date, f.geography, f.budget_text, f.objective];
  const done = required.filter((v) => v.trim()).length + (f.mediums.length ? 1 : 0);

  return (
    <div className="pb-28">
      <PageHeader icon={ClipboardList} accent="var(--m-brief)" title="Campaign brief"
        description="Everything the agents need to study the brand, its past campaigns and its competitors, and to build the plan. Step 1 of 3."
        actions={<><Badge variant={done === 9 ? "success" : "muted"}>{done} of 9 essentials</Badge><Button variant="outline" onClick={() => save()} loading={saving}>Save draft</Button></>} />

      <div className="grid gap-5 lg:grid-cols-2">
        <Section letter="a–d" icon={Building2} title="Brand" hint="Who the campaign is for. A new brand name creates that brand in your workspace.">
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Brand" error={err.brand}><Input id="f-brand" value={f.brand} onChange={(e) => set("brand", e.target.value)} placeholder="e.g. Komaki Electric" /></Field>
            <Field label="Category" error={err.category}><Input id="f-category" value={f.category} onChange={(e) => set("category", e.target.value)} placeholder="e.g. Electric two-wheelers" /></Field>
            <Field label="URL of the brand" error={err.brand_url}><Input id="f-brand_url" value={f.brand_url} onChange={(e) => set("brand_url", e.target.value)} placeholder="brand.com" inputMode="url" /></Field>
            <Field label="Landing page URL" hint="Optional — where the ads will send people." error={err.landing_url}><Input id="f-landing_url" value={f.landing_url} onChange={(e) => set("landing_url", e.target.value)} placeholder="brand.com/offer" inputMode="url" /></Field>
          </div>
        </Section>

        <Section letter="e–f" icon={CalendarRange} title="Period & geography" accent="var(--m-connect)" hint="The objective and the budget are read against this period, never on their own.">
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Start date" error={err.start_date}><Input id="f-start_date" type="date" value={f.start_date} onChange={(e) => set("start_date", e.target.value)} /></Field>
            <Field label="End date" error={err.end_date}><Input id="f-end_date" type="date" value={f.end_date} min={f.start_date || undefined} onChange={(e) => set("end_date", e.target.value)} /></Field>
            <Field label="Geography" className="sm:col-span-2" hint="Countries, states, cities, or radius around outlets." error={err.geography}>
              <div className="relative"><MapPin className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" /><Input id="f-geography" className="pl-9" value={f.geography} onChange={(e) => set("geography", e.target.value)} placeholder="e.g. Tamil Nadu and Kerala — Chennai, Coimbatore, Kochi" /></div>
            </Field>
          </div>
          {days != null && days > 0 && <p className="mt-3 text-xs text-muted-foreground"><b className="text-foreground">{days} days</b> across {months.length} calendar month{months.length === 1 ? "" : "s"}.</p>}
        </Section>

        <Section letter="g" icon={Swords} title="Competitors" accent="var(--c7)" hint="Brand names or URLs. Eight slots to start — add as many or as few as fit.">
          <div className="grid gap-2 sm:grid-cols-2">
            {f.competitors.map((c, i) => (
              <div key={i} className="relative">
                <span className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-[11px] font-bold tabular text-muted-foreground">{i + 1}</span>
                <Input className="pl-8 pr-8" value={c.name} onChange={(e) => set("competitors", f.competitors.map((x, j) => (j === i ? { name: e.target.value } : x)))} placeholder="Name or URL" />
                {(c.name || f.competitors.length > 1) && (
                  <button type="button" onClick={() => set("competitors", f.competitors.length > 1 ? f.competitors.filter((_, j) => j !== i) : [{ name: "" }])} className="absolute right-2 top-1/2 -translate-y-1/2 rounded-md p-1 text-muted-foreground hover:bg-muted" aria-label="Remove competitor"><X className="size-3.5" /></button>
                )}
              </div>
            ))}
          </div>
          <Button type="button" variant="ghost" size="sm" className="mt-3" onClick={() => set("competitors", [...f.competitors, { name: "" }])}><Plus /> Add another</Button>
        </Section>

        <Section letter="h" icon={Wallet} title="Budget" accent="var(--m-plan)" hint="Type it the way you would in an email — a total, a monthly split, or both.">
          <Textarea id="f-budget_text" rows={5} value={f.budget_text} onChange={(e) => set("budget_text", e.target.value)} placeholder={"Total 45 lakh\nDec: 12 lakh\nJan: 18 lakh\nFeb: 15 lakh"} className="font-mono text-[13px]" />
          <div className="mt-3 rounded-xl bg-muted/50 p-3">
            <div className="flex items-baseline justify-between">
              <span className="text-xs font-semibold text-muted-foreground">Read as</span>
              <span className="font-display text-lg font-bold tabular">{budget.total ? money(budget.total, budget.currency) : "—"}</span>
            </div>
            {months.length > 0 && budget.total > 0 && (
              <div className="mt-2 flex h-16 items-end gap-1.5">
                {budget.monthly.map((m) => {
                  const max = Math.max(...budget.monthly.map((x) => x.amount), 1);
                  return (
                    <div key={m.month} className="flex min-w-0 flex-1 flex-col items-center gap-1" title={`${m.month}: ${money(m.amount, budget.currency)}`}>
                      <div className="w-full rounded-md brand-gradient" style={{ height: `${Math.max(6, (m.amount / max) * 40)}px` }} />
                      <span className="truncate text-[10px] tabular text-muted-foreground">{new Date(m.month + "-01T00:00:00Z").toLocaleString("en", { month: "short", timeZone: "UTC" })} · {money(m.amount, budget.currency, true)}</span>
                    </div>
                  );
                })}
              </div>
            )}
            {!months.length && <p className="mt-1 text-xs text-muted-foreground">Set the campaign period to see the monthly split.</p>}
            {budget.note && months.length > 0 && <p className="mt-2 text-xs text-muted-foreground">{budget.note}</p>}
          </div>
        </Section>

        <Section letter="i" icon={Target} title="Objective of the campaign" accent="var(--m-builder)" className="lg:col-span-2" hint="Say what must be true at the end of the period — with numbers where you have them. This sets the brain of the whole plan.">
          <Textarea id="f-objective" rows={4} value={f.objective} onChange={(e) => set("objective", e.target.value)} placeholder="e.g. 6,000 qualified test-ride leads across five cities at a blended cost per lead under ₹750, and a 25% lift in branded search over the quarter." />
        </Section>

        <Section letter="j" icon={FileText} title="Supporting documents" className="lg:col-span-2" hint="Brand decks, past reports, research, guidelines. Each file is read and analysed the moment it is uploaded, and every agent uses it.">
          <Uploader kind="brief" campaignReady={!!f.id} ensure={ensure} docs={docs} onChange={(id) => loadDocs(id)} accept=".docx,.doc,.rtf,.pptx,.pdf,.xlsx,.csv,.txt" title="Drop documents here, or click to choose" body="Word (.docx, .doc), PowerPoint (.pptx), PDF or Excel (.xlsx) — up to 30 MB each" />
        </Section>

        <Section letter="k" icon={Layers} title="Mediums" accent="var(--c6)" className="lg:col-span-2"
          hint="Have the planner model read the brand, category, competitors, objective and budget, and lay out every available option on each platform. Then tick the ones you want in the plan.">
          <div id="f-mediums" className="mb-4 flex flex-wrap items-center gap-3">
            <Button type="button" variant="brand" onClick={suggest} loading={suggesting} disabled={!f.brand.trim() || !f.objective.trim()}><Sparkles /> {sugg?.source === "model" ? "Suggest again" : "Suggest mediums for this brief"}</Button>
            {(!f.brand.trim() || !f.objective.trim()) && <span className="text-xs text-muted-foreground">Needs the brand and the objective first.</span>}
            {sugg?.source === "model" && <Badge variant="info"><BadgeCheck /> Tailored by {sugg.model}</Badge>}
            <span className="ml-auto text-sm font-semibold tabular">{f.mediums.length} selected</span>
          </div>
          {sugg?.note && <p className="mb-4 rounded-xl border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs text-amber-800 dark:text-amber-200">{sugg.note}</p>}
          {suggesting ? <LoadingBlock rows={5} /> : (
            <div className="grid gap-4 xl:grid-cols-2">
              {shown.groups.map((g, gi) => {
                const color = PLATFORM_COLOR[gi % PLATFORM_COLOR.length];
                const n = g.options.filter((o) => picked.has(key({ platform: g.platform, sub: o.sub }))).length;
                const order = { high: 0, medium: 1, low: 2 } as const;
                const opts = [...g.options].sort((a, b) => Number(b.recommended) - Number(a.recommended) || order[a.fit] - order[b.fit]);
                return (
                  <div key={g.platform} className="rounded-2xl border p-4" style={{ borderColor: n ? `color-mix(in oklab, ${color} 45%, var(--border))` : undefined }}>
                    <div className="mb-1 flex items-center gap-2">
                      <span className="size-2.5 rounded-full" style={{ background: color }} />
                      <h4 className="font-display text-[15px] font-semibold">{g.platform}</h4>
                      {n > 0 && <Badge>{n} selected</Badge>}
                      <button type="button" className="ml-auto text-xs font-semibold text-primary hover:underline"
                        onClick={() => { const all = g.options.map((o) => ({ platform: g.platform, sub: o.sub })); set("mediums", n === all.length ? f.mediums.filter((m) => m.platform !== g.platform) : [...f.mediums.filter((m) => m.platform !== g.platform), ...all]); }}>
                        {n === g.options.length ? "Clear" : "Select all"}
                      </button>
                    </div>
                    {g.why && <p className="mb-3 text-xs text-muted-foreground">{g.why}</p>}
                    <div className="flex flex-col gap-1.5">
                      {opts.map((o) => {
                        const on = picked.has(key({ platform: g.platform, sub: o.sub }));
                        return (
                          <button type="button" key={o.sub} onClick={() => toggle({ platform: g.platform, sub: o.sub })} aria-pressed={on}
                            className={cn("flex items-start gap-3 rounded-xl border px-3 py-2 text-left transition", on ? "border-transparent text-foreground" : "hover:bg-muted/60", sugg?.source === "model" && o.fit === "low" && !on && "opacity-60")}
                            style={on ? { background: `color-mix(in oklab, ${color} 13%, transparent)`, boxShadow: `inset 0 0 0 1.5px ${color}` } : undefined}>
                            <span className={cn("mt-0.5 grid size-[18px] shrink-0 place-items-center rounded-md border", on && "border-transparent text-white")} style={on ? { background: color } : undefined}>{on && <Check className="size-3" strokeWidth={3.5} />}</span>
                            <span className="min-w-0 flex-1">
                              <span className="flex flex-wrap items-center gap-1.5 text-sm font-semibold">
                                {o.sub}
                                {o.recommended && <Badge variant="brand">Recommended</Badge>}
                                {sugg?.source === "model" && !o.recommended && <Badge variant={o.fit === "high" ? "success" : o.fit === "medium" ? "info" : "muted"}>{o.fit} fit</Badge>}
                              </span>
                              <span className="block text-xs text-muted-foreground">{o.why || o.what}</span>
                            </span>
                          </button>
                        );
                      })}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
          <div className="mt-4 flex flex-wrap items-center gap-2">
            <Input className="max-w-xs" value={custom} onChange={(e) => setCustom(e.target.value)} placeholder="Anything else — e.g. JioAds, Truecaller" onKeyDown={(e) => { if (e.key === "Enter" && custom.trim()) { e.preventDefault(); toggle({ platform: "Other", sub: custom.trim() }); setCustom(""); } }} />
            <Button type="button" variant="outline" disabled={!custom.trim()} onClick={() => { toggle({ platform: "Other", sub: custom.trim() }); setCustom(""); }}><Plus /> Add medium</Button>
            {f.mediums.filter((m) => m.platform === "Other").map((m) => (
              <Badge key={m.sub} className="gap-1.5 py-1">{m.sub}<button type="button" onClick={() => toggle(m)} aria-label={`Remove ${m.sub}`}><X className="size-3" /></button></Badge>
            ))}
          </div>
        </Section>

        <Section letter="l" icon={FileSpreadsheet} title="Lead classification sheet" accent="var(--m-leads)" className="lg:col-span-2"
          hint="The leads you have accumulated so far, with what became of them. This trains the lead-classification model on the separate Lead classification dashboard.">
          <Uploader kind="leads" campaignReady={!!f.id} ensure={ensure} docs={docs} onChange={(id) => loadDocs(id)} accept=".xlsx,.csv,.docx,.pptx,.pdf" title="Drop the leads database here, or click to choose" body="A spreadsheet works best (.xlsx). A .docx, .pptx or .pdf is accepted if the leads are in a table." />
        </Section>
      </div>

      {/* m — the page's call to action */}
      <div className="fixed inset-x-0 bottom-0 z-20 border-t bg-background/85 backdrop-blur lg:left-[272px]">
        <div className="mx-auto flex max-w-[1400px] flex-wrap items-center gap-3 px-4 py-3 sm:px-6 lg:px-8">
          <div className="min-w-0 flex-1">
            <p className="truncate text-sm font-semibold">{f.brand || "New campaign"}{f.category ? ` · ${f.category}` : ""}</p>
            <p className="truncate text-xs text-muted-foreground"><Globe2 className="mr-1 inline size-3" />{f.mediums.length} medium{f.mediums.length === 1 ? "" : "s"} · {budget.total ? money(budget.total, budget.currency, true) : "no budget yet"} · {days && days > 0 ? `${days} days` : "no period yet"}</p>
          </div>
          <Button variant="brand" size="lg" onClick={next} loading={saving}>Connect accounts <ArrowRight /></Button>
        </div>
      </div>
    </div>
  );
}
