"use client";
import * as React from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { toast } from "sonner";
import { ArrowRight, Building2, FileText, Gauge, KeyRound, LayoutDashboard, PenLine, Plus, Save, Sparkles, Target, X } from "lucide-react";
import { PageHeader } from "@/components/page-header";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Field, Input, Select, Textarea } from "@/components/ui/form";
import { ErrorState, LoadingBlock } from "@/components/ui/states";
import { api, ApiClientError, useApi } from "@/lib/api";
import { cn } from "@/lib/utils";
import { CampaignPicker, useCampaign, type CampaignLite } from "@/lib/campaign";
import {
  AUTHORITY_FORMATS, CONTENT_KINDS, COPY_FORMATS, ENGLISH_VARIANTS, KIND_BY_KEY, SOCIAL_PLATFORMS, TONES, UTILITY_FORMATS, WEBSITE_PAGES,
  type ContentKind, type ContentSpec, type KeywordSeed, type WriterKey,
} from "@/lib/content";
import { CheckGrid, ChipInput, KeywordEditor, Section, Uploader, type Doc, type SeedRow } from "@/components/overview/controls";
import { StatusStrip, type Overview } from "@/components/overview/status";
import { useShell } from "@/components/shell/app-shell";

type Competitor = { name: string; url: string };
type Form = {
  id?: string; brand: string; category: string; brand_url: string; geography: string; languages: string; competitors: Competitor[]; brand_terms: string[];
  kind: ContentKind | ""; outputs: string; words: string; wordsTyped: boolean; topic: string;
  pages: string[]; custom_pages: string[]; platforms: string[]; formats: string[]; pillar: string; meta_pages: string; calendar_start: string; posts_per_week: string; handles: string[];
  objective: string; audience: string; tone: string; regional_voice: string; english: string; cta: string; must_include: string[]; must_avoid: string[]; depth: "standard" | "deep"; writer_mode: "standard" | "economy";
  seeds: SeedRow[];
};

const MAX_COMPETITORS = 12;
const blankCompetitors = (): Competitor[] => Array.from({ length: 3 }, () => ({ name: "", url: "" }));
const EMPTY: Form = {
  brand: "", category: "", brand_url: "", geography: "", languages: "", competitors: blankCompetitors(), brand_terms: [],
  kind: "", outputs: "", words: "", wordsTyped: false, topic: "",
  pages: [], custom_pages: [], platforms: [], formats: [], pillar: "", meta_pages: "", calendar_start: "", posts_per_week: "", handles: [],
  objective: "", audience: "", tone: "", regional_voice: "", english: "", cta: "", must_include: [], must_avoid: [], depth: "standard", writer_mode: "standard",
  seeds: [],
};
const WRITER: Record<WriterKey, string> = { writer: "Content writer", social: "Social content writer", copywriter: "Copywriter (three models + creative director)" };
const FORMATS: Partial<Record<ContentKind, { list: string[]; label: string; hint: string }>> = {
  copywriting: { list: COPY_FORMATS, label: "Copy formats", hint: "Pick the formats the copywriters should produce." },
  utility: { list: UTILITY_FORMATS, label: "Utility formats", hint: "Pick the kinds of short working copy you need." },
  authority: { list: AUTHORITY_FORMATS, label: "Authority formats", hint: "Pick the forms the authority pieces should take." },
};
const opts = (list: string[]) => list.map((x) => ({ key: x, label: x }));
/** "" → null, a whole number → that number, anything else → "bad". */
const whole = (s: string): number | null | "bad" => { const t = s.replace(/[,\s]/g, ""); if (!t) return null; const n = Number(t); return Number.isInteger(n) ? n : "bad"; };

function fromCampaign(c: CampaignLite): Form {
  const s: ContentSpec = c.content_spec ?? {};
  const kind = KIND_BY_KEY[c.content_kind] ? c.content_kind : "blog";
  const competitors: Competitor[] = (c.competitors ?? []).map((x) => ({ name: x.name, url: x.url ?? "" }));
  if (!competitors.length) competitors.push({ name: "", url: "" });
  return {
    id: c.id, brand: c.brand, category: c.category ?? "", brand_url: c.brand_url ?? "", geography: c.geography ?? "", languages: c.languages ?? "", competitors,
    brand_terms: (c.brand_terms ?? []).filter((t) => t.trim().toLowerCase() !== c.brand.trim().toLowerCase()),
    kind, outputs: String(c.outputs_count ?? ""), words: s.word_count ? String(s.word_count) : "", wordsTyped: !!s.word_count && s.word_count !== KIND_BY_KEY[kind].defaultWords, topic: s.topic ?? "",
    pages: s.pages ?? [], custom_pages: s.custom_pages ?? [], platforms: s.platforms ?? [], formats: s.formats ?? [], pillar: s.pillar ?? "", meta_pages: (s.meta_pages ?? []).join("\n"),
    calendar_start: s.calendar_start ?? "", posts_per_week: s.posts_per_week ? String(s.posts_per_week) : "", handles: s.social_handles ?? [],
    objective: c.objective ?? "", audience: s.audience ?? "", tone: s.tone ?? "", writer_mode: s.writer_mode === "economy" ? "economy" : "standard", regional_voice: s.regional_voice ?? "", english: s.english ?? "", cta: s.call_to_action ?? "",
    must_include: s.must_include ?? [], must_avoid: s.must_avoid ?? [], depth: c.depth ?? "standard",
    seeds: (c.keyword_seeds ?? []).map((k) => ({ keyword: k.keyword, volume: k.volume == null ? "" : String(k.volume), type: k.type ?? "" })),
  };
}

/** Problems that can be told before the server is asked, keyed like the server's field errors. */
function check(f: Form): Record<string, string> {
  const e: Record<string, string> = {};
  if (f.brand.trim().length < 2) e.brand = "Enter the brand name";
  if (!f.kind) e.content_kind = "Choose the kind of content";
  const n = whole(f.outputs);
  if (n === null) e.outputs_count = "Enter how many outputs you want";
  else if (n === "bad" || n < 1 || n > 60) e.outputs_count = "A whole number from 1 to 60";
  if (f.kind && f.kind !== "meta" && whole(f.words) === "bad") e["content_spec.word_count"] = "A whole number of words";
  if (f.kind === "calendar" && whole(f.posts_per_week) === "bad") e["content_spec.posts_per_week"] = "A whole number from 1 to 21";
  if (!f.objective.trim()) e.objective = "Say why this content exists and what it must achieve";
  f.seeds.forEach((r, i) => { if (r.keyword.trim() && r.volume.trim() && !(Number(r.volume.replace(/[,\s]/g, "")) >= 0)) e[`keyword_seeds.${i}.volume`] = `Row ${i + 1}: the volume must be a number`; });
  return e;
}

function payload(f: Form) {
  const kind = f.kind as ContentKind;
  const spec: ContentSpec = {};
  const text = (k: "topic" | "pillar" | "audience" | "tone" | "regional_voice" | "english" | "call_to_action", v: string) => { if (v.trim()) spec[k] = v.trim(); };
  const list = (k: "pages" | "custom_pages" | "platforms" | "formats" | "meta_pages" | "must_include" | "must_avoid" | "social_handles", v: string[]) => { if (v.length) spec[k] = v; };
  text("topic", f.topic);
  if (kind === "website") { list("pages", f.pages.filter((p) => WEBSITE_PAGES.some((w) => w.key === p))); list("custom_pages", f.custom_pages); }
  if (kind === "cluster") text("pillar", f.pillar);
  if (kind === "meta") list("meta_pages", f.meta_pages.split(/\n+/).map((x) => x.trim()).filter(Boolean));
  if (kind === "social" || kind === "calendar") list("platforms", f.platforms.filter((p) => SOCIAL_PLATFORMS.some((s) => s.key === p)));
  if (kind === "social" || kind === "calendar" || kind === "linkedin") list("social_handles", f.handles);
  if (kind === "calendar") { spec.calendar_start = f.calendar_start || null; spec.posts_per_week = whole(f.posts_per_week) as number | null; }
  const formats = FORMATS[kind];
  if (formats) list("formats", f.formats.filter((x) => formats.list.includes(x)));
  text("audience", f.audience); text("tone", f.tone); text("regional_voice", f.regional_voice); text("english", f.english); text("call_to_action", f.cta);
  list("must_include", f.must_include); list("must_avoid", f.must_avoid);
  if (f.writer_mode === "economy") spec.writer_mode = "economy";
  const words = whole(f.words);
  if (kind !== "meta" && typeof words === "number") spec.word_count = words;
  const keyword_seeds: KeywordSeed[] = f.seeds.filter((r) => r.keyword.trim()).map((r) => {
    const v = r.volume.replace(/[,\s]/g, "");
    return { keyword: r.keyword.trim(), ...(v ? { volume: Number(v) } : {}), ...(r.type ? { type: r.type } : {}) };
  });
  const opt = (v: string) => (v.trim() ? v.trim() : undefined);
  return {
    id: f.id, brand: f.brand.trim(), category: opt(f.category), brand_url: opt(f.brand_url), geography: opt(f.geography), languages: opt(f.languages),
    competitors: f.competitors.filter((c) => c.name.trim()).map((c) => ({ name: c.name.trim(), ...(c.url.trim() ? { url: c.url.trim() } : {}) })),
    objective: f.objective.trim(), content_kind: kind, outputs_count: whole(f.outputs) as number, content_spec: spec, keyword_seeds, brand_terms: f.brand_terms, depth: f.depth,
  };
}

const HANDLED = ["brand", "category", "brand_url", "geography", "languages", "competitors", "brand_terms", "content_kind", "outputs_count", "objective", "keyword_seeds", "depth",
  ...["topic", "pages", "custom_pages", "platforms", "formats", "pillar", "meta_pages", "calendar_start", "posts_per_week", "audience", "tone", "regional_voice", "english", "word_count", "call_to_action", "must_include", "must_avoid", "social_handles", "writer_mode"].map((k) => `content_spec.${k}`)];

function OverviewPage() {
  const router = useRouter();
  const sp = useSearchParams();
  const isNew = sp.get("new") === "1";
  const { campaign, campaigns, loading, error, reload, withC } = useCampaign();
  const [f, setF] = React.useState<Form>(EMPTY);
  const [loaded, setLoaded] = React.useState<string | null>(null);
  /** A brief this page has just saved: the form stays as typed while the address and the list catch up. */
  const [pinned, setPinned] = React.useState<string | null>(null);
  const [err, setErr] = React.useState<Record<string, string>>({});
  const [saveError, setSaveError] = React.useState<ApiClientError | null>(null);
  const [saving, setSaving] = React.useState(false);

  // Another brand picked in the shell: the shell keeps this page mounted, so load that brand's brief from scratch.
  const shell = useShell();
  const seenTenant = React.useRef(shell.tenantId);
  React.useEffect(() => {
    if (seenTenant.current === shell.tenantId) return;
    seenTenant.current = shell.tenantId;
    // eslint-disable-next-line @next/next/no-location-assign-relative-destination
    window.location.assign("/overview");
  }, [shell.tenantId]);

  const urlTarget = isNew ? "new" : campaign?.id ?? "new";
  if (pinned && urlTarget === pinned) setPinned(null);
  const target = pinned ?? urlTarget;
  if (!loading && !error && loaded !== target) {
    setLoaded(target);
    setF(target !== "new" && campaign ? fromCampaign(campaign) : { ...EMPTY, competitors: blankCompetitors() });
    setErr({});
    setSaveError(null);
  }

  const showStatus = !isNew && !!f.id && loaded !== "new";
  const overview = useApi<Overview>(isNew ? null : "/api/overview", { poll: undefined });
  const building = !!overview.data?.campaigns.some((c) => c.id === f.id && c.building);
  const reloadOverview = overview.reload;
  React.useEffect(() => {
    if (!building) return;
    const t = setInterval(reloadOverview, 4000);
    return () => clearInterval(t);
  }, [building, reloadOverview]);
  const docsState = useApi<{ documents: Doc[] }>(f.id ? `/api/documents?c=${f.id}` : null);
  const docs = docsState.data?.documents ?? [];

  const set = <K extends keyof Form>(k: K, v: Form[K]) => setF((p) => ({ ...p, [k]: v }));
  const fe = (key: string) => err[key] ?? Object.entries(err).find(([k]) => k.startsWith(`${key}.`))?.[1];
  const kind = f.kind ? KIND_BY_KEY[f.kind] : null;
  const formats = f.kind ? FORMATS[f.kind] : undefined;
  const outputs = whole(f.outputs);

  function pickKind(k: ContentKind | "") {
    setF((p) => ({ ...p, kind: k, words: k && !p.wordsTyped ? String(KIND_BY_KEY[k].defaultWords) : p.words }));
  }

  async function save() {
    const local = check(f);
    setSaveError(null);
    setErr(local);
    const first = Object.keys(local)[0];
    if (first) {
      toast.error("The brief is not saved yet", { description: local[first] });
      focusField(first);
      return;
    }
    setSaving(true);
    try {
      const r = await api.post<{ campaign: CampaignLite; tenantId: string; switchedBrand: boolean; createdBrand: boolean }>("/api/brief", payload(f));
      const id = r.campaign.id;
      toast.success(r.createdBrand ? `${r.campaign.brand} added as a brand — brief saved` : f.id ? "Brief saved" : "Brief created");
      if (r.createdBrand || r.switchedBrand) {
        // The shell reads the active brand on the server: a full load picks the new brand up everywhere.
        // eslint-disable-next-line @next/next/no-location-assign-relative-destination
        window.location.assign(`/overview?c=${id}`);
        return;
      }
      setPinned(id);
      setLoaded(id);
      setF({ ...fromCampaign(r.campaign), wordsTyped: f.wordsTyped });
      reload();
      overview.reload();
      router.replace(`/overview?c=${id}`);
    } catch (e) {
      const x = e instanceof ApiClientError ? e : new ApiClientError(0, "client", (e as Error).message);
      const fields = x.fields ?? {};
      setErr(fields);
      const keys = Object.keys(fields);
      if (!keys.length || keys.some((k) => !HANDLED.some((h) => k === h || k.startsWith(`${h}.`)))) setSaveError(x);
      toast.error(x.message, { description: keys.length ? fields[keys[0]] : x.hint });
      if (keys.length) focusField(keys[0]);
    } finally {
      setSaving(false);
    }
  }
  function focusField(key: string) {
    const parts = key.split(".");
    const id = parts[0] === "content_spec" ? parts.slice(0, 2).join(".") : parts[0];
    requestAnimationFrame(() => document.getElementById(`f-${id}`)?.scrollIntoView({ behavior: "smooth", block: "center" }));
  }

  if (error) return <ErrorState error={error} onRetry={reload} />;
  if (loading || loaded === null) return <LoadingBlock rows={6} />;

  const editing = !!f.id;
  const emptyWorkspace = !campaigns.length && !editing;
  const strayErrors = Object.entries(err).filter(([k]) => !HANDLED.some((h) => k === h || k.startsWith(`${h}.`)));

  return (
    <div className="pb-28">
      <PageHeader icon={LayoutDashboard} accent="var(--m-overview)" title="Overview"
        description="The content brief: the brand, what to write, the keywords and the documents the agents work from."
        actions={<>
          {!isNew && <CampaignPicker campaigns={campaigns} campaign={campaign} />}
          <Button asChild variant="outline"><Link href="/overview?new=1" onClick={() => setPinned(null)}><Plus /> New content brief</Link></Button>
        </>} />

      {showStatus && f.id && <StatusStrip state={overview} campaignId={f.id} withC={withC} />}

      {emptyWorkspace && !isNew && (
        <div className="mb-6 flex items-start gap-3 rounded-2xl border bg-secondary/50 p-5 animate-fade-up">
          <span className="brand-gradient grid size-10 shrink-0 place-items-center rounded-xl text-white"><Sparkles className="size-5" /></span>
          <div>
            <p className="font-display text-lg font-bold">Welcome — start with a content brief</p>
            <p className="mt-1 max-w-2xl text-sm text-muted-foreground">Name the brand, choose what to write and say what it must achieve. Saving the brief adds the brand to your workspace; after that you can connect accounts, upload documents and open the content builder.</p>
          </div>
        </div>
      )}
      {isNew && <p className="mb-4 text-sm text-muted-foreground">A new brief. A brand name that is not in your workspace yet is added as a new brand when you save.</p>}

      <div className="grid gap-5 lg:grid-cols-2" id="brief">
        <Section letter="1" icon={Building2} title="Brand" className="lg:col-span-2" hint="Who the content is for, where it will be read and who it competes with.">
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
            <Field label="Brand name *" error={fe("brand")}><Input id="f-brand" required aria-invalid={!!fe("brand")} value={f.brand} maxLength={120} onChange={(e) => set("brand", e.target.value)} placeholder="e.g. Komaki Electric" /></Field>
            <Field label="Category" error={fe("category")}><Input id="f-category" value={f.category} maxLength={200} onChange={(e) => set("category", e.target.value)} placeholder="e.g. Electric two-wheelers" /></Field>
            <Field label="Website" error={fe("brand_url")}><Input id="f-brand_url" aria-invalid={!!fe("brand_url")} value={f.brand_url} maxLength={500} onChange={(e) => set("brand_url", e.target.value)} placeholder="brand.com" inputMode="url" /></Field>
            <Field label="Geography" className="lg:col-span-2" hint="Countries, states and cities the content is for." error={fe("geography")}><Input id="f-geography" value={f.geography} maxLength={600} onChange={(e) => set("geography", e.target.value)} placeholder="e.g. India — Chennai, Coimbatore, Kochi" /></Field>
            <Field label="Languages" error={fe("languages")}><Input id="f-languages" value={f.languages} maxLength={200} onChange={(e) => set("languages", e.target.value)} placeholder="e.g. English, Tamil" /></Field>
          </div>
          <div className="mt-5 grid gap-5 lg:grid-cols-2">
            <div id="f-competitors">
              <p className="text-[13px] font-semibold text-foreground/90">Competitors</p>
              <p className="mb-2 text-xs text-muted-foreground">A name, and the website if you know it. Up to {MAX_COMPETITORS}.</p>
              <div className="space-y-2">
                {f.competitors.map((c, i) => (
                  <div key={i} className="flex items-center gap-2">
                    <span className="w-5 shrink-0 text-right text-[11px] font-bold tabular text-muted-foreground">{i + 1}</span>
                    <Input aria-label={`Competitor ${i + 1} name`} value={c.name} maxLength={160} onChange={(e) => set("competitors", f.competitors.map((x, j) => (j === i ? { ...x, name: e.target.value } : x)))} placeholder="Name" className="min-w-0 flex-1" />
                    <Input aria-label={`Competitor ${i + 1} website`} value={c.url} maxLength={500} inputMode="url" onChange={(e) => set("competitors", f.competitors.map((x, j) => (j === i ? { ...x, url: e.target.value } : x)))} placeholder="Website (optional)" className="min-w-0 flex-1" />
                    <button type="button" onClick={() => set("competitors", f.competitors.length > 1 ? f.competitors.filter((_, j) => j !== i) : [{ name: "", url: "" }])} className="shrink-0 rounded-lg p-1.5 text-muted-foreground hover:bg-muted hover:text-destructive" aria-label={`Remove competitor ${i + 1}`}><X className="size-4" /></button>
                  </div>
                ))}
              </div>
              {fe("competitors") && <p className="mt-1.5 text-xs font-medium text-destructive">{fe("competitors")}</p>}
              <Button type="button" variant="ghost" size="sm" className="mt-2" disabled={f.competitors.length >= MAX_COMPETITORS} onClick={() => set("competitors", [...f.competitors, { name: "", url: "" }])}><Plus /> Add a competitor</Button>
            </div>
            <Field label="Brand terms" hint="Other ways the brand name is written, product and range names. Press Enter after each. The brand name itself is always included." error={fe("brand_terms")}>
              <ChipInput id="f-brand_terms" label="Brand terms" value={f.brand_terms} onChange={(v) => set("brand_terms", v)} max={40} invalid={!!fe("brand_terms")} placeholder="e.g. Komaki XGT" />
            </Field>
          </div>
        </Section>

        <Section letter="2" icon={PenLine} title="What to write" accent="var(--m-brief)" className="lg:col-span-2" hint="The kind of content, how much of it, and what it is about.">
          <div className="grid gap-4 lg:grid-cols-3">
            <Field label="Kind of content *" className="lg:col-span-1" error={fe("content_kind")}>
              <Select id="f-content_kind" required aria-invalid={!!fe("content_kind")} value={f.kind} onChange={(e) => pickKind(e.target.value as ContentKind | "")}>
                <option value="">Choose…</option>
                {CONTENT_KINDS.map((k) => <option key={k.key} value={k.key}>{k.label}</option>)}
              </Select>
            </Field>
            <div className="rounded-xl bg-muted/50 p-3 lg:col-span-2" aria-live="polite">
              {kind ? (
                <>
                  <p className="text-sm">{kind.what}.</p>
                  <p className="mt-1.5 flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">Written by <Badge variant="info">{WRITER[kind.writer]}</Badge></p>
                </>
              ) : <p className="text-sm text-muted-foreground">Choose a kind of content to see what it covers and which writer handles it.</p>}
            </div>
          </div>

          {f.kind === "website" && (
            <div className="mt-5 space-y-4">
              <Field label="Pages to write" error={fe("content_spec.pages")}>
                <CheckGrid id="f-content_spec.pages" legend="Pages to write" options={WEBSITE_PAGES} value={f.pages} onChange={(v) => set("pages", v)} color="var(--m-brief)" />
              </Field>
              <Field label="Add a custom page" hint="Any page that is not in the list — type its name and press Enter." error={fe("content_spec.custom_pages")}>
                <ChipInput id="f-content_spec.custom_pages" label="Add a custom page" value={f.custom_pages} onChange={(v) => set("custom_pages", v)} max={20} placeholder="e.g. Dealer locator, Warranty" />
              </Field>
            </div>
          )}
          {f.kind === "cluster" && (
            <Field className="mt-5" label="Pillar topic" hint="The main topic the supporting articles are built around." error={fe("content_spec.pillar")}>
              <Input id="f-content_spec.pillar" value={f.pillar} maxLength={300} onChange={(e) => set("pillar", e.target.value)} placeholder="e.g. Buying an electric scooter in India" />
            </Field>
          )}
          {f.kind === "meta" && (
            <Field className="mt-5" label="Pages to write metadata for" hint="URLs or page names, one per line. Up to 60." error={fe("content_spec.meta_pages")}>
              <Textarea id="f-content_spec.meta_pages" rows={4} value={f.meta_pages} onChange={(e) => set("meta_pages", e.target.value)} placeholder={"brand.com/products/model-x\nbrand.com/dealers"} className="font-mono text-[13px]" />
            </Field>
          )}
          {(f.kind === "social" || f.kind === "calendar") && (
            <Field className="mt-5" label="Platforms" error={fe("content_spec.platforms")}>
              <CheckGrid id="f-content_spec.platforms" legend="Platforms" options={SOCIAL_PLATFORMS} value={f.platforms} onChange={(v) => set("platforms", v)} color="var(--m-brief)" />
            </Field>
          )}
          {f.kind === "calendar" && (
            <div className="mt-4 grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
              <Field label="Calendar starts on" error={fe("content_spec.calendar_start")}><Input id="f-content_spec.calendar_start" type="date" value={f.calendar_start} onChange={(e) => set("calendar_start", e.target.value)} /></Field>
              <Field label="Posts per week" hint="1 to 21." error={fe("content_spec.posts_per_week")}><Input id="f-content_spec.posts_per_week" type="number" min={1} max={21} step={1} inputMode="numeric" value={f.posts_per_week} onChange={(e) => set("posts_per_week", e.target.value)} placeholder="e.g. 5" /></Field>
            </div>
          )}
          {(f.kind === "social" || f.kind === "calendar" || f.kind === "linkedin") && (
            <Field className="mt-4" label="Social handles or profile URLs" hint="Full profile URLs so past posts can be read. Press Enter after each." error={fe("content_spec.social_handles")}>
              <ChipInput id="f-content_spec.social_handles" label="Social handles or profile URLs" value={f.handles} onChange={(v) => set("handles", v)} max={10} placeholder={f.kind === "linkedin" ? "https://www.linkedin.com/company/brand" : "https://www.instagram.com/brand"} />
            </Field>
          )}
          {formats && (
            <Field className="mt-5" label={formats.label} hint={formats.hint} error={fe("content_spec.formats")}>
              <CheckGrid id="f-content_spec.formats" legend={formats.label} options={opts(formats.list)} value={f.formats.filter((x) => formats.list.includes(x))} onChange={(v) => set("formats", v)} color="var(--m-brief)" cols="sm:grid-cols-2 lg:grid-cols-3" />
            </Field>
          )}

          <div className="mt-5 grid gap-4 sm:grid-cols-2">
            <Field label="Number of outputs *" error={fe("outputs_count")}
              hint={<>{kind && typeof outputs === "number" && outputs >= 1 && outputs <= 60 && <b className="text-foreground">{outputs} {kind.unit}{outputs === 1 ? "" : "s"}. </b>}No two outputs will look, read or be built alike. 1 to 60.</>}>
              <Input id="f-outputs_count" required aria-invalid={!!fe("outputs_count")} type="number" min={1} max={60} step={1} inputMode="numeric" value={f.outputs} onChange={(e) => set("outputs", e.target.value)} placeholder="e.g. 6" />
            </Field>
            {f.kind !== "meta" && (
              <Field label="Words per output" error={fe("content_spec.word_count")} hint={kind ? `Target length of one ${kind.unit}. Left empty, ${kind.defaultWords.toLocaleString("en-IN")} is used.` : "Target length of one output."}>
                <Input id="f-content_spec.word_count" aria-invalid={!!fe("content_spec.word_count")} type="number" min={10} max={6000} step={10} inputMode="numeric" value={f.words}
                  onChange={(e) => setF((p) => ({ ...p, words: e.target.value, wordsTyped: e.target.value.trim() !== "" }))} placeholder={kind ? String(kind.defaultWords) : "e.g. 1200"} />
              </Field>
            )}
            <Field label="Topic" className="sm:col-span-2" hint="What the content is about." error={fe("content_spec.topic")}>
              <Textarea id="f-content_spec.topic" rows={3} maxLength={2000} value={f.topic} onChange={(e) => set("topic", e.target.value)} placeholder="e.g. Choosing and owning an electric scooter for city commuting: range, charging at home, running cost" />
            </Field>
          </div>
        </Section>

        <Section letter="3" icon={Target} title="Objective, audience and voice" accent="var(--m-builder)" className="lg:col-span-2" hint="Why the content exists and how it should sound.">
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Objective *" className="sm:col-span-2" hint="Why this content exists, who it is for, and what it must achieve." error={fe("objective")}>
              <Textarea id="f-objective" required aria-invalid={!!fe("objective")} rows={4} maxLength={8000} value={f.objective} onChange={(e) => set("objective", e.target.value)} placeholder="e.g. Help first-time buyers in five cities compare electric scooters with confidence, and bring them to book a test ride." />
            </Field>
            <Field label="Audience" className="sm:col-span-2" error={fe("content_spec.audience")}>
              <Textarea id="f-content_spec.audience" rows={2} maxLength={1500} value={f.audience} onChange={(e) => set("audience", e.target.value)} placeholder="e.g. Office commuters aged 25–40 replacing a petrol scooter" />
            </Field>
            <Field label="Tone" error={fe("content_spec.tone")}>
              <Select id="f-content_spec.tone" value={f.tone} onChange={(e) => set("tone", e.target.value)}>
                <option value="">Not set</option>
                {f.tone && !TONES.includes(f.tone) && <option value={f.tone}>{f.tone}</option>}
                {TONES.map((t) => <option key={t} value={t}>{t}</option>)}
              </Select>
            </Field>
            <Field label="English variant" error={fe("content_spec.english")}>
              <Select id="f-content_spec.english" value={f.english} onChange={(e) => set("english", e.target.value)}>
                <option value="">Not set</option>
                {ENGLISH_VARIANTS.map((v) => <option key={v.key} value={v.key}>{v.label}</option>)}
              </Select>
            </Field>
            <Field label="Regional voice" hint="e.g. Chennai Tamil-English, Mumbai street, Yorkshire" error={fe("content_spec.regional_voice")}>
              <Input id="f-content_spec.regional_voice" value={f.regional_voice} maxLength={200} onChange={(e) => set("regional_voice", e.target.value)} />
            </Field>
            <Field label="Call to action" error={fe("content_spec.call_to_action")}>
              <Input id="f-content_spec.call_to_action" value={f.cta} maxLength={400} onChange={(e) => set("cta", e.target.value)} placeholder="e.g. Book a test ride" />
            </Field>
            <Field label="Must include" hint="Points the content has to make. Press Enter after each." error={fe("content_spec.must_include")}>
              <ChipInput id="f-content_spec.must_include" label="Must include" value={f.must_include} onChange={(v) => set("must_include", v)} max={30} placeholder="e.g. 3-year battery warranty" />
            </Field>
            <Field label="Must never say" hint="Words, claims and topics to keep out. Press Enter after each." error={fe("content_spec.must_avoid")}>
              <ChipInput id="f-content_spec.must_avoid" label="Must never say" value={f.must_avoid} onChange={(v) => set("must_avoid", v)} max={60} placeholder="e.g. cheapest, guaranteed" />
            </Field>
          </div>
          <div id="f-depth" className="mt-5 flex flex-wrap items-center gap-3 rounded-xl bg-muted/50 p-3">
            <Gauge className="size-5 text-[var(--c4)]" />
            <div className="min-w-0 flex-1">
              <p className="text-sm font-semibold">Depth</p>
              <p className="text-xs text-muted-foreground">Deep reads more pages before writing than standard.</p>
            </div>
            <div className="flex gap-1.5" role="group" aria-label="Depth">
              {(["standard", "deep"] as const).map((k) => (
                <button type="button" key={k} onClick={() => set("depth", k)} aria-pressed={f.depth === k} className={cn("rounded-xl border px-4 py-2 text-xs font-semibold capitalize transition", f.depth === k ? "border-transparent bg-[var(--c4)] text-white" : "bg-background hover:bg-muted")}>{k}</button>
              ))}
            </div>
          </div>
          <div id="f-content_spec.writer_mode" className="mt-3 flex flex-wrap items-center gap-3 rounded-xl bg-muted/50 p-3">
            <Gauge className="size-5 text-[var(--c5)]" />
            <div className="min-w-0 flex-1">
              <p className="text-sm font-semibold">Writer</p>
              <p className="text-xs text-muted-foreground">Standard: the writing model writes each piece whole. Economy (articles and pages only): it plans each piece, a small model writes it section by section, and it finishes only what the checks flag. Costs a fraction; compare the scores.</p>
            </div>
            <div className="flex gap-1.5" role="group" aria-label="Writer">
              {(["standard", "economy"] as const).map((k) => (
                <button type="button" key={k} onClick={() => set("writer_mode", k)} aria-pressed={f.writer_mode === k} className={cn("rounded-xl border px-4 py-2 text-xs font-semibold capitalize transition", f.writer_mode === k ? "border-transparent bg-[var(--c5)] text-white" : "bg-background hover:bg-muted")}>{k}</button>
              ))}
            </div>
          </div>
        </Section>

        <Section letter="4" icon={KeyRound} title="Keywords" accent="var(--m-keywords)" hint="Type the keywords the content should be built around, upload a keyword file, or both.">
          <KeywordEditor rows={f.seeds} onChange={(r) => set("seeds", r)} error={fe("keyword_seeds")} />
          <div className="mt-5">
            <p className="mb-2 text-[13px] font-semibold text-foreground/90">Keyword file</p>
            <Uploader kind="keywords" campaignId={f.id} docs={docs} onChange={docsState.reload} title="Drop a keyword file here, or click to choose" body="Word (.docx), Excel (.xlsx) or PDF — up to 30 MB. The keyword analyser reads it when the builder runs." />
          </div>
        </Section>

        <Section letter="5" icon={FileText} title="Documents" accent="var(--m-connect)" hint="Each file is read when it is uploaded.">
          {docsState.error && <ErrorState compact className="mb-3" error={docsState.error} onRetry={docsState.reload} />}
          {f.id && docsState.loading && !docsState.data && <LoadingBlock rows={2} className="mb-3" />}
          <div className="space-y-5">
            <div>
              <p className="mb-2 text-[13px] font-semibold text-foreground/90">Brand documents</p>
              <Uploader kind="brand" campaignId={f.id} docs={docs} onChange={docsState.reload} title="Drop brand documents here, or click to choose" body="Brand book, tone-of-voice guide, product sheet. Word (.docx), Excel (.xlsx) or PDF — up to 30 MB each." />
            </div>
            <div>
              <p className="mb-2 text-[13px] font-semibold text-foreground/90">Brief documents</p>
              <Uploader kind="brief" campaignId={f.id} docs={docs} onChange={docsState.reload} title="Drop brief documents here, or click to choose" body="A written brief or any notes that go with it. Word (.docx), Excel (.xlsx) or PDF — up to 30 MB each." />
            </div>
          </div>
        </Section>
      </div>

      {(saveError || strayErrors.length > 0) && (
        <div className="mt-5 space-y-2">
          {saveError && <ErrorState compact error={saveError} />}
          {strayErrors.length > 0 && <ul className="list-disc space-y-0.5 pl-5 text-xs font-medium text-destructive">{strayErrors.map(([k, v]) => <li key={k}>{k}: {v}</li>)}</ul>}
        </div>
      )}

      <div className="fixed inset-x-0 bottom-0 z-20 border-t bg-background/85 backdrop-blur lg:left-[272px]">
        <div className="mx-auto flex max-w-[1400px] flex-wrap items-center gap-3 px-4 py-3 sm:px-6 lg:px-8">
          <div className="min-w-0 flex-1">
            <p className="truncate text-sm font-semibold">{f.brand || "New content brief"}{kind ? ` · ${kind.label}` : ""}</p>
            <p className="truncate text-xs text-muted-foreground">
              {Object.keys(err).length ? <span className="font-semibold text-destructive">{Object.keys(err).length} field{Object.keys(err).length === 1 ? "" : "s"} to fix</span>
                : editing ? "Saved brief — save again after any change." : "Not saved yet. * marks what is needed."}
            </p>
          </div>
          {editing && (
            <>
              <Button asChild variant="outline"><Link href={`/connect?c=${f.id}`}>Next: connect accounts</Link></Button>
              <Button asChild variant="outline"><Link href={`/builder?c=${f.id}`}>Go to the content builder <ArrowRight /></Link></Button>
            </>
          )}
          <Button variant="brand" size="lg" onClick={save} loading={saving}><Save /> {editing ? "Save brief" : "Create brief"}</Button>
        </div>
      </div>
    </div>
  );
}

export default function Page() {
  return <React.Suspense fallback={<LoadingBlock rows={6} />}><OverviewPage /></React.Suspense>;
}
