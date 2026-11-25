"use client";
import * as React from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { toast } from "sonner";
import {
  ArrowRight, Building2, CalendarRange, Check, ClipboardList, FileSpreadsheet, FileText, Gauge, Globe2, Layers, Loader2, Plus, Search, Share2, ShoppingBag, Sparkles, Swords, Target, Trash2, UploadCloud, Users,
} from "lucide-react";
import { PageHeader } from "@/components/page-header";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Field, Input, Switch, Textarea } from "@/components/ui/form";
import { ErrorState, LoadingBlock } from "@/components/ui/states";
import { api, ApiClientError } from "@/lib/api";
import { cn } from "@/lib/utils";
import { ALL_DISCIPLINES, DISCIPLINES, MAX_BRANDS, SOCIAL_PLATFORMS, TIERS, type Tier } from "@/lib/strategy";
import { useCampaign, type CampaignLite } from "@/lib/campaign";
import { useShell } from "@/components/shell/app-shell";

type Doc = { id: string; kind: string; filename: string; size: number; status: string; analysis: Record<string, unknown> | null; error: string | null };
type BrandForm = { id?: string; name: string; url: string; category: string; products: string; socials: Record<string, string>; marketplaces: string; notes: string; url_basis?: string; url_why?: string; open: boolean };
type Rival = { name: string; url?: string; tier: Tier; for_brand?: string; basis?: "listed" | "found"; url_basis?: string; url_why?: string; why?: string };
type Form = {
  id?: string; is_group: boolean; group_name: string; brands: BrandForm[]; category: string; geography: string; languages: string; rivals: Rival[]; find_competitors: boolean;
  objective: string; audience: string; positioning: string; challenges: string; budget_text: string; start_date: string; end_date: string; disciplines: string[]; depth: "standard" | "deep";
};

const newBrand = (open = true): BrandForm => ({ name: "", url: "", category: "", products: "", socials: {}, marketplaces: "", notes: "", open });
const blankRivals = (): Rival[] => TIERS.flatMap((t) => Array.from({ length: 3 }, () => ({ name: "", tier: t.key })));
const EMPTY: Form = { is_group: false, group_name: "", brands: [newBrand()], category: "", geography: "", languages: "", rivals: blankRivals(), find_competitors: true, objective: "", audience: "", positioning: "", challenges: "", budget_text: "", start_date: "", end_date: "", disciplines: [...ALL_DISCIPLINES], depth: "standard" };
const COLORS = ["var(--c2)", "var(--c3)", "var(--c4)", "var(--c1)", "var(--c5)", "var(--c6)", "var(--c7)", "var(--c8)", "var(--c4)", "var(--c5)"];
const lines = (s: string) => s.split(/[\n,;]+/).map((x) => x.trim()).filter(Boolean);
const host = (u?: string) => (u ?? "").replace(/^https?:\/\//, "").replace(/^www\./, "").replace(/\/$/, "");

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

function Uploader({ kind, campaignReady, ensure, docs, onChange, accept, title, body }: { kind: "brief"; campaignReady: boolean; ensure: () => Promise<string | null>; docs: Doc[]; onChange: (campaignId?: string) => void; accept: string; title: string; body: string }) {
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
        else toast.success(`${file.name} read and analysed`);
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
        <span className="max-w-md text-xs text-muted-foreground">{busy ? "Extracting the text and having the model digest it." : body}</span>
        {!campaignReady && !busy && <span className="text-[11px] text-muted-foreground">The brief is saved as a draft when you upload.</span>}
      </button>
      <input ref={ref} type="file" accept={accept} multiple hidden onChange={(e) => { if (e.target.files?.length) void send(e.target.files); e.target.value = ""; }} />
      {mine.map((d) => {
        const a = d.analysis ?? {};
        const facts = Array.isArray(a.key_facts) ? (a.key_facts as string[]).slice(0, 4) : [];
        return (
          <div key={d.id} className="rounded-xl border bg-muted/30 p-3">
            <div className="flex items-start gap-3">
              <FileText className="mt-0.5 size-5 shrink-0 text-[var(--m-brief)]" />
              <div className="min-w-0 flex-1">
                <p className="flex flex-wrap items-center gap-2 text-sm font-semibold">
                  <span className="truncate">{d.filename}</span>
                  <Badge variant={d.status === "analysed" ? "success" : d.status === "error" ? "danger" : "muted"}>{d.status === "analysed" ? (a.mode === "model" ? "Analysed" : "Text extracted") : d.status}</Badge>
                  {typeof a.doc_type === "string" && <Badge variant="outline">{a.doc_type}</Badge>}
                </p>
                {d.error && <p className="mt-1 text-xs text-destructive">{d.error}</p>}
                {typeof a.summary === "string" && <p className="mt-1 text-[13px] leading-relaxed text-muted-foreground">{a.summary}</p>}
                {facts.length > 0 && <ul className="mt-2 list-disc space-y-0.5 pl-4 text-xs text-muted-foreground marker:text-primary">{facts.map((f, i) => <li key={i}>{f}</li>)}</ul>}
                {typeof a.reading_note === "string" && <p className="mt-2 text-xs text-muted-foreground">{a.reading_note}</p>}
                {d.status === "analysed" && (a.mode !== "model" || typeof a.reading_note === "string") && (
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
  const rivals: Rival[] = c.competitors.map((x) => ({ name: x.name, url: x.url, tier: x.tier, for_brand: x.for_brand, basis: x.basis, url_basis: x.url_basis, url_why: x.url_why, why: x.why }));
  for (const t of TIERS) while (rivals.filter((r) => r.tier === t.key).length < 3) rivals.push({ name: "", tier: t.key });
  return {
    id: c.id, is_group: c.is_group, group_name: c.is_group ? c.brand : "", category: c.category, geography: c.geography, languages: c.languages ?? "", rivals, find_competitors: c.find_competitors,
    brands: c.brands.length ? c.brands.map((b, i) => ({ id: b.id, name: b.name, url: host(b.url), category: b.category, products: b.products, socials: { ...(b.socials as Record<string, string>) }, marketplaces: (b.marketplaces ?? []).join("\n"), notes: b.notes, url_basis: b.url_basis, url_why: b.url_why, open: i === 0 })) : [newBrand()],
    objective: c.objective, audience: c.audience, positioning: c.positioning, challenges: c.challenges, budget_text: c.budget_text, start_date: c.start_date ?? "", end_date: c.end_date ?? "",
    disciplines: c.disciplines?.length ? c.disciplines : [...ALL_DISCIPLINES], depth: c.depth ?? "standard",
  };
}

function payload(f: Form) {
  const brands = (f.is_group ? f.brands : f.brands.slice(0, 1)).filter((b) => b.name.trim());
  return {
    id: f.id, is_group: f.is_group, group_name: f.group_name, category: f.category, geography: f.geography, languages: f.languages, find_competitors: f.find_competitors,
    brands: brands.map((b) => ({ id: b.id, name: b.name, url: b.url_basis === "found" && !b.url ? "" : b.url, category: b.category, products: b.products, socials: Object.fromEntries(Object.entries(b.socials).filter(([, v]) => v?.trim())), marketplaces: lines(b.marketplaces), notes: b.notes })),
    competitors: f.rivals.filter((r) => r.name.trim() && r.basis !== "found").map((r) => ({ name: r.name, tier: r.tier, ...(r.url && !r.url_basis ? { url: r.url } : {}), ...(r.for_brand ? { for_brand: r.for_brand } : {}) })),
    objective: f.objective, audience: f.audience, positioning: f.positioning, challenges: f.challenges, budget_text: f.budget_text, start_date: f.start_date || null, end_date: f.end_date || null, disciplines: f.disciplines, depth: f.depth,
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
  const [docs, setDocs] = React.useState<Doc[]>([]);
  const [finding, setFinding] = React.useState(false);

  // The client can change under this page two ways: our own save created it (keep the form exactly as it is), or the
  // user picked another client in the switcher (load that client's brief from scratch).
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
  const setBrand = (i: number, patch: Partial<BrandForm>) => setF((p) => ({ ...p, brands: p.brands.map((b, j) => (j === i ? { ...b, ...patch } : b)) }));
  const setRival = (i: number, patch: Partial<Rival>) => setF((p) => ({ ...p, rivals: p.rivals.map((r, j) => (j === i ? { ...r, ...patch } : r)) }));
  const brandsShown = f.is_group ? f.brands : f.brands.slice(0, 1);
  const client = (f.is_group ? f.group_name : f.brands[0]?.name) || "";

  /** A name is enough: have the server find and verify the website of every brand and competitor given without one. */
  async function findSites(id: string, quiet = false) {
    setFinding(true);
    try {
      const r = await api.post<{ resolved: { name: string; domain: string | null }[]; not_found: { name: string; why: string }[]; campaign: CampaignLite }>("/api/brief/resolve", { campaignId: id });
      setF((p) => ({ ...fromCampaign(r.campaign), brands: fromCampaign(r.campaign).brands.map((b, i) => ({ ...b, open: p.brands[i]?.open ?? false })) }));
      if (r.resolved.length) toast.success(`Website found for ${r.resolved.length} name${r.resolved.length === 1 ? "" : "s"}`, { description: r.resolved.map((x) => x.domain).filter(Boolean).join(", ") });
      if (r.not_found.length) toast.error(`No website could be verified for ${r.not_found.map((x) => x.name).join(", ")}`, { description: "Type the website in instead of leaving it blank.", duration: 9000 });
      if (!r.resolved.length && !r.not_found.length && !quiet) toast.message("Every name already has a website");
    } catch (e) {
      if (!quiet) toast.error((e as Error).message);
    } finally {
      setFinding(false);
    }
  }

  async function save(quiet = false): Promise<string | null> {
    const local: Record<string, string> = {};
    if (f.is_group && !f.group_name.trim()) local.group_name = "Enter the group / company name";
    if (!brandsShown.some((b) => b.name.trim())) local["brands.0.name"] = "Enter the brand name";
    if (Object.keys(local).length) {
      setErr(local);
      toast.error(Object.values(local)[0]);
      return null;
    }
    setSaving(true);
    setErr({});
    try {
      const r = await api.post<{ campaign: CampaignLite; switchedBrand: boolean; createdBrand: boolean }>("/api/brief", payload(f));
      setF((p) => ({ ...p, id: r.campaign.id, brands: p.brands.map((b) => ({ ...b, id: r.campaign.brands.find((x) => x.name.toLowerCase() === b.name.trim().toLowerCase())?.id ?? b.id })) }));
      if (r.createdBrand) toast.success(`${r.campaign.brand} added as a client`);
      else if (!quiet) toast.success("Brief saved");
      window.history.replaceState(null, "", `/brief?c=${r.campaign.id}`);
      if (r.switchedBrand) {
        ownSwitch.current = true;
        setTimeout(() => router.refresh(), 150);
      }
      if (r.campaign.brands.some((b) => !b.url && b.url_basis !== "not_found") || r.campaign.competitors.some((x) => !x.url && x.url_basis !== "not_found")) void findSites(r.campaign.id, true);
      return r.campaign.id;
    } catch (e) {
      const x = e as ApiClientError;
      setErr(x.fields ?? {});
      toast.error(x.message, { description: x.fields ? Object.values(x.fields)[0] : x.hint });
      return null;
    } finally {
      setSaving(false);
    }
  }
  const ensure = async () => f.id ?? (await save(true));
  async function next() {
    const id = await save(true);
    if (id) router.push(`/builder?c=${id}`);
  }

  if (error) return <ErrorState error={error} onRetry={reload} />;
  if (loading || !loaded) return <LoadingBlock rows={6} />;
  const listed = f.rivals.filter((r) => r.name.trim()).length;

  return (
    <div className="pb-28">
      <PageHeader icon={ClipboardList} accent="var(--m-brief)" title="Strategy brief"
        description="Tell the agents who the strategy is for. One brand, or a group of up to five brands — each brand is read, audited and planned as its own brand, then consolidated into one group strategy. A name is enough: websites, social profiles and competitors that you leave out are found and verified. Step 1 of 3."
        actions={<><Button variant="outline" onClick={() => save()} loading={saving}>Save draft</Button><Button variant="brand" onClick={next} loading={saving}>Open the builder <ArrowRight /></Button></>} />

      <div className="grid gap-5 lg:grid-cols-2">
        <Section letter="1" icon={Layers} title="One brand or a group" className="lg:col-span-2" hint="Choose a group when one company owns several brands or product lines that each need their own analysis and one corporate strategy over them.">
          <div className="flex flex-wrap items-center gap-3">
            {([[false, "A single brand", "One brand, one strategy"], [true, "A group of brands", `2 to ${MAX_BRANDS} brands under one company`]] as const).map(([v, t, d]) => (
              <button type="button" key={t} aria-pressed={f.is_group === v} onClick={() => setF((p) => ({ ...p, is_group: v, brands: v && p.brands.length < 2 ? [...p.brands, newBrand()] : p.brands }))}
                className={cn("flex min-w-[220px] flex-1 items-center gap-3 rounded-xl border px-4 py-3 text-left transition", f.is_group === v ? "border-transparent" : "hover:bg-muted/60")}
                style={f.is_group === v ? { background: "color-mix(in oklab, var(--m-brief) 12%, transparent)", boxShadow: "inset 0 0 0 1.5px var(--m-brief)" } : undefined}>
                <span className={cn("grid size-5 shrink-0 place-items-center rounded-full border", f.is_group === v && "border-transparent bg-[var(--m-brief)] text-white")}>{f.is_group === v && <Check className="size-3" strokeWidth={3.5} />}</span>
                <span><span className="block text-sm font-semibold">{t}</span><span className="block text-xs text-muted-foreground">{d}</span></span>
              </button>
            ))}
          </div>
          {f.is_group && (
            <div className="mt-4 grid gap-4 sm:grid-cols-2">
              <Field label="Group / company name" error={err.group_name}><Input id="f-group_name" value={f.group_name} onChange={(e) => set("group_name", e.target.value)} placeholder="e.g. SLN Coffee Private Limited" aria-invalid={!!err.group_name} /></Field>
              <p className="self-end pb-2 text-xs text-muted-foreground">{brandsShown.filter((b) => b.name.trim()).length} of {MAX_BRANDS} brands added. Every brand below gets its own brand understanding, audit, competitors and plan; the overall strategy then brings them together at group level.</p>
            </div>
          )}
        </Section>

        {brandsShown.map((b, i) => (
          <Section key={i} letter={f.is_group ? `B${i + 1}` : "2"} icon={Building2} title={b.name.trim() || (f.is_group ? `Brand ${i + 1}` : "The brand")} accent={COLORS[(i + 3) % COLORS.length]} className="lg:col-span-2"
            hint={f.is_group ? "Analysed as its own brand." : "Only the name is required. Everything else sharpens the reading."}>
            <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
              <Field label="Brand name" error={i === 0 ? err["brands.0.name"] : undefined}><Input id={`f-brands.${i}.name`} value={b.name} onChange={(e) => setBrand(i, { name: e.target.value })} placeholder="e.g. Levista" aria-invalid={i === 0 && !!err["brands.0.name"]} /></Field>
              <Field label="Website" hint={b.url_basis === "found" ? `Found and verified${b.url_why ? ` — ${b.url_why}` : ""}` : b.url_basis === "not_found" ? "No site could be verified — type it in" : "Leave blank and it is looked up"}>
                <Input value={b.url} onChange={(e) => setBrand(i, { url: e.target.value, url_basis: undefined })} placeholder="brand.com" inputMode="url" />
              </Field>
              <Field label="Category"><Input value={b.category} onChange={(e) => setBrand(i, { category: e.target.value })} placeholder={f.category || "e.g. Filter coffee"} /></Field>
              <Field label="Key products or lines"><Input value={b.products} onChange={(e) => setBrand(i, { products: e.target.value })} placeholder="e.g. Instant, filter, decoction" /></Field>
            </div>
            <button type="button" onClick={() => setBrand(i, { open: !b.open })} className="mt-4 inline-flex items-center gap-2 text-xs font-semibold text-primary hover:underline" aria-expanded={b.open}>
              <Share2 className="size-3.5" /> {b.open ? "Hide" : "Add"} social profiles, marketplaces and notes <span className="font-normal text-muted-foreground">({Object.values(b.socials).filter((v) => v?.trim()).length} profiles given — the rest are taken from links on the brand's site)</span>
            </button>
            {b.open && (
              <div className="mt-3 space-y-4">
                <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
                  {SOCIAL_PLATFORMS.map((p) => <Field key={p.key} label={p.label}><Input value={b.socials[p.key] ?? ""} onChange={(e) => setBrand(i, { socials: { ...b.socials, [p.key]: e.target.value } })} placeholder={p.placeholder} /></Field>)}
                </div>
                <div className="grid gap-4 sm:grid-cols-2">
                  <Field label={<span className="inline-flex items-center gap-1.5"><ShoppingBag className="size-3.5" /> Marketplace or store links</span>} hint="Optional — one per line. Amazon and Flipkart search results for the brand are read either way.">
                    <Textarea value={b.marketplaces} onChange={(e) => setBrand(i, { marketplaces: e.target.value })} placeholder={"amazon.in/stores/brand\nflipkart.com/brand-store"} />
                  </Field>
                  <Field label="Anything the agents should know about this brand" hint="History, positioning, what has been tried, what must not be said."><Textarea value={b.notes} onChange={(e) => setBrand(i, { notes: e.target.value })} /></Field>
                </div>
              </div>
            )}
            {f.is_group && f.brands.length > 2 && <div className="mt-3 text-right"><button type="button" onClick={() => setF((p) => ({ ...p, brands: p.brands.filter((_, j) => j !== i) }))} className="inline-flex items-center gap-1.5 text-xs font-semibold text-muted-foreground hover:text-destructive"><Trash2 className="size-3.5" /> Remove this brand</button></div>}
          </Section>
        ))}
        {f.is_group && f.brands.length < MAX_BRANDS && (
          <button type="button" onClick={() => setF((p) => ({ ...p, brands: [...p.brands.map((b) => ({ ...b, open: false })), newBrand()] }))} className="flex items-center justify-center gap-2 rounded-2xl border-2 border-dashed p-5 text-sm font-semibold text-primary transition hover:border-primary/60 hover:bg-muted/50 lg:col-span-2">
            <Plus className="size-4" /> Add another brand ({f.brands.length} of {MAX_BRANDS})
          </button>
        )}

        <Section letter="3" icon={Globe2} title="Market" accent="var(--c3)">
          <div className="grid gap-4">
            <Field label={f.is_group ? "Group category (each brand can have its own above)" : "Category"}><Input value={f.category} onChange={(e) => set("category", e.target.value)} placeholder="e.g. Packaged coffee" /></Field>
            <Field label="Geography" hint="Country first, then cities or regions after a dash — local competitors are found for these."><Input value={f.geography} onChange={(e) => set("geography", e.target.value)} placeholder="India — Tamil Nadu, Karnataka, Kerala" /></Field>
            <Field label="Languages the audience uses"><Input value={f.languages} onChange={(e) => set("languages", e.target.value)} placeholder="English, Tamil, Kannada" /></Field>
          </div>
        </Section>

        <Section letter="4" icon={CalendarRange} title="Strategy period and budget" accent="var(--c4)" hint="Left blank, the strategy covers the next twelve months.">
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Start" error={err.start_date}><Input type="date" value={f.start_date} onChange={(e) => set("start_date", e.target.value)} /></Field>
            <Field label="End" error={err.end_date}><Input type="date" value={f.end_date} onChange={(e) => set("end_date", e.target.value)} /></Field>
            <Field label="Budget or team, as you would say it" className="sm:col-span-2" hint="Optional. Used to keep the plan achievable — never to invent media figures."><Input value={f.budget_text} onChange={(e) => set("budget_text", e.target.value)} placeholder="e.g. ₹40 lakh for the year; two-person in-house team plus an agency" /></Field>
          </div>
        </Section>

        <Section letter="5" icon={Target} title="Objective" accent="var(--c1)" className="lg:col-span-2" hint="What the business needs this strategy to achieve, in your own words.">
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Business objective"><Textarea className="min-h-[120px]" value={f.objective} onChange={(e) => set("objective", e.target.value)} placeholder="e.g. Become the first-choice filter coffee brand for under-35 households in the South, and open the North through e-commerce." /></Field>
            <Field label="Biggest challenges today"><Textarea className="min-h-[120px]" value={f.challenges} onChange={(e) => set("challenges", e.target.value)} placeholder="e.g. Seen as a regional brand; low repeat on marketplaces; competitors outspend us." /></Field>
            <Field label={<span className="inline-flex items-center gap-1.5"><Users className="size-3.5" /> Audience, as you understand it</span>}><Textarea value={f.audience} onChange={(e) => set("audience", e.target.value)} placeholder="Who buys, who decides, who you want next." /></Field>
            <Field label="What the brand stands for today"><Textarea value={f.positioning} onChange={(e) => set("positioning", e.target.value)} placeholder="Current positioning, tagline, promise — the agents compare this with what the brand actually communicates." /></Field>
          </div>
        </Section>

        <Section letter="6" icon={Swords} title="Competitors" accent="var(--c7)" className="lg:col-span-2"
          hint="Name the ones you know — a name or a website. The competitor agent tracks three sets: national competitors, local or regional competitors, and global reference brands.">
          <div className="mb-4 flex flex-wrap items-center gap-3 rounded-xl bg-muted/50 p-3">
            <Switch checked={f.find_competitors} onCheckedChange={(v) => set("find_competitors", v)} aria-label="Complete each set automatically" />
            <div className="min-w-0 flex-1"><p className="text-sm font-semibold">Complete each set automatically</p><p className="text-xs text-muted-foreground">{f.find_competitors ? `Each set is completed to ${f.is_group ? "3 national, 2 local and 2 global per brand" : "about 5 national, 4 local and 5 global"}. A suggested competitor is added only after its own website has been opened and shows its name.` : "Only the competitors you name are tracked."}</p></div>
            {f.id && <Button type="button" variant="outline" size="sm" onClick={() => findSites(f.id!)} loading={finding}><Search /> Find missing websites</Button>}
          </div>
          <div className="grid gap-5 lg:grid-cols-3">
            {TIERS.map((t, ti) => (
              <div key={t.key}>
                <p className="text-sm font-bold" style={{ color: COLORS[ti + 5] }}>{t.label}</p>
                <p className="mb-2 text-xs text-muted-foreground">{t.what}</p>
                <div className="space-y-2">
                  {f.rivals.map((r, i) => r.tier !== t.key ? null : (
                    <div key={i}>
                      <div className="flex gap-2">
                        <Input value={r.name} onChange={(e) => setRival(i, { name: e.target.value, basis: undefined, url_basis: undefined, url: undefined })} placeholder="Name or website" aria-label={`${t.label} competitor`} />
                        {f.is_group && (
                          <select value={r.for_brand ?? ""} onChange={(e) => setRival(i, { for_brand: e.target.value || undefined })} className="h-10 w-28 shrink-0 rounded-xl border bg-card px-2 text-xs" aria-label="Competes with">
                            <option value="">All brands</option>
                            {f.brands.filter((b) => b.name.trim()).map((b) => <option key={b.name} value={b.name}>{b.name}</option>)}
                          </select>
                        )}
                      </div>
                      {(r.basis === "found" || r.url_basis) && r.name.trim() && <p className="mt-0.5 truncate text-[11px] text-muted-foreground">{r.basis === "found" && <Badge variant="info" className="mr-1">found by the agent</Badge>}{r.url_basis === "not_found" ? "no website verified" : host(r.url)}{r.why ? ` · ${r.why}` : ""}</p>}
                    </div>
                  ))}
                  <button type="button" onClick={() => setF((p) => ({ ...p, rivals: [...p.rivals, { name: "", tier: t.key }] }))} className="inline-flex items-center gap-1 text-xs font-semibold text-primary hover:underline"><Plus className="size-3.5" /> Add</button>
                </div>
              </div>
            ))}
          </div>
        </Section>

        <Section letter="7" icon={FileText} title="Supporting documents" className="lg:col-span-2" hint="Brand books, earlier strategies, research, sales decks. Each file is read and analysed the moment it is uploaded, and every agent uses it.">
          <Uploader kind="brief" campaignReady={!!f.id} ensure={ensure} docs={docs} onChange={(id) => loadDocs(id)} accept=".docx,.doc,.rtf,.pptx,.pdf,.xlsx,.csv,.txt" title="Drop documents here, or click to choose" body="Word (.docx, .doc), PowerPoint (.pptx), PDF or Excel (.xlsx) — up to 30 MB each" />
        </Section>

        <Section letter="8" icon={Sparkles} title="Strategy builders" accent="var(--c6)" className="lg:col-span-2"
          hint="Every builder follows the same four steps: where the brand stands, the benchmark against competitors and global brands, what is learnt, and the strategy. Untick one and it is not run. The research agents and the overall strategy always run.">
          <div className="grid gap-2 sm:grid-cols-2 xl:grid-cols-3">
            {DISCIPLINES.map((o, i) => {
              const on = f.disciplines.includes(o.key);
              const color = COLORS[i % COLORS.length];
              return (
                <button type="button" key={o.key} aria-pressed={on} onClick={() => { const nextList = on ? f.disciplines.filter((x) => x !== o.key) : [...f.disciplines, o.key]; if (!nextList.length) return toast.message("Keep at least one strategy builder"); set("disciplines", nextList); }}
                  className={cn("flex items-start gap-3 rounded-xl border px-3 py-2.5 text-left transition", on ? "border-transparent" : "hover:bg-muted/60")}
                  style={on ? { background: `color-mix(in oklab, ${color} 13%, transparent)`, boxShadow: `inset 0 0 0 1.5px ${color}` } : undefined}>
                  <span className={cn("mt-0.5 grid size-[18px] shrink-0 place-items-center rounded-md border", on && "border-transparent text-white")} style={on ? { background: color } : undefined}>{on && <Check className="size-3" strokeWidth={3.5} />}</span>
                  <span className="min-w-0 flex-1"><span className="block text-sm font-semibold">{o.label}</span><span className="block text-xs text-muted-foreground">{o.what}</span></span>
                </button>
              );
            })}
          </div>
          <div className="mt-5 flex flex-wrap items-center gap-3 rounded-xl bg-muted/50 p-3">
            <Gauge className="size-5 text-[var(--c4)]" />
            <div className="min-w-0 flex-1">
              <p className="text-sm font-semibold">Depth of the research</p>
              <p className="text-xs text-muted-foreground">Standard reads about 40 pages and 30 posts per platform for each brand, and reads competitors lightly. Deep doubles that and reads every competitor's platforms in depth — slower, and it uses more of the paid-data limit.</p>
            </div>
            <div className="flex gap-1.5">
              {(["standard", "deep"] as const).map((k) => <button type="button" key={k} onClick={() => set("depth", k)} aria-pressed={f.depth === k} className={cn("rounded-xl border px-4 py-2 text-xs font-semibold capitalize transition", f.depth === k ? "border-transparent bg-[var(--c4)] text-white" : "bg-background hover:bg-muted")}>{k}</button>)}
            </div>
          </div>
        </Section>
      </div>

      <div className="fixed inset-x-0 bottom-0 z-20 border-t bg-background/85 backdrop-blur lg:left-[272px]">
        <div className="mx-auto flex max-w-[1400px] flex-wrap items-center gap-3 px-4 py-3 sm:px-6 lg:px-8">
          <div className="min-w-0 flex-1">
            <p className="truncate text-sm font-semibold">{client || "New strategy brief"}{f.category ? ` · ${f.category}` : ""}</p>
            <p className="truncate text-xs text-muted-foreground">{brandsShown.filter((b) => b.name.trim()).length} brand{brandsShown.filter((b) => b.name.trim()).length === 1 ? "" : "s"} · {listed} competitor{listed === 1 ? "" : "s"} named{f.find_competitors ? " (the rest are found)" : ""} · {f.disciplines.length} strategy builders · {f.depth} depth</p>
          </div>
          <Button variant="brand" size="lg" onClick={next} loading={saving}>Open the builder <ArrowRight /></Button>
        </div>
      </div>
    </div>
  );
}
