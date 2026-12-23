"use client";
import * as React from "react";
import Link from "next/link";
import { toast } from "sonner";
import { CheckCircle2, Download, Fingerprint, Gauge, PencilLine, RefreshCw, ShieldAlert, Workflow } from "lucide-react";
import { PageHeader } from "@/components/page-header";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Progress } from "@/components/ui/progress";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Input, Textarea } from "@/components/ui/form";
import { Async, EmptyState, LoadingBlock } from "@/components/ui/states";
import { Markdown } from "@/components/markdown";
import { api, useApi, type ApiClientError } from "@/lib/api";
import { CampaignPicker, NoCampaign, useCampaign } from "@/lib/campaign";
import { scoreColor } from "@/lib/content";
import { ago, cn } from "@/lib/utils";

type Rec = Record<string, unknown>;
type Hit = { kind?: string; term?: string; count?: number; severity?: number; why?: string; fix?: string; example?: string };
type Out = {
  idx: number; label: string; title: string; text: string; words: number; stage: string; writer: string; model: string | null; meta: Rec; blueprint: Rec;
  draft_md: string | null; human_md: string | null; final_md: string | null;
  gate: { score?: number | null; pass?: boolean | null; first_score?: number | null; verdict?: string; hits?: Hit[]; blocking?: Hit[]; flagged_sentences?: { sentence: string; reasons?: string[] }[]; notes?: string[]; second_opinion?: { reads_as?: string; confidence?: number | null; tells?: string[]; strongest_human_trait?: string } | null } | null;
  gate_history: { round: number; score: number | null; blocking: number; hits: number; reader: number; action: string }[];
  grammar: { checked?: boolean; found?: number | null; fixed?: number; remaining_count?: number; remaining?: { text: string; message: string; category: string; context: string; replacements: string[] }[]; applied?: { from?: string; to?: string; rule?: string }[]; note?: string } | null;
  scores: { overall?: number; pass?: boolean; parts?: Record<string, number | null>; fail_reasons?: string[]; detail?: Rec } | null;
};
type View = {
  campaign: { id: string; brand: string; outputs_count: number; word_count: number; status: string }; kind: { key: string; label: string; unit: string; seo: boolean }; building: boolean;
  thresholds: { human: number; similarity: number }; parts: { key: string; label: string; what: string; weight: number }[];
  summary: { expected: number; written: number; scored: number; passed: number; average: number | null; human_average: number | null; words: number; scored_at: string | null };
  similarity: { max?: { a: number; b: number; combined: number } | null; pairs?: { a: number; b: number; combined: number; text_similarity: number | null; structure_similarity: number | null; opening_similarity: number | null }[] } | null;
  outputs: Out[];
};

const n0 = (v: number | null | undefined) => (v == null || !isFinite(v) ? "—" : String(Math.round(v)));
const STAGE: Record<string, string> = { planned: "Planned", drafted: "Drafted", humanised: "Through the AI check gate", checked: "Proofread", scored: "Scored" };

function Ring({ value, size = 84, label }: { value: number | null | undefined; size?: number; label?: string }) {
  const r = size / 2 - 7, c = 2 * Math.PI * r, v = value == null ? 0 : Math.max(0, Math.min(100, value));
  return (
    <div className="relative shrink-0" style={{ width: size, height: size }} role="img" aria-label={`${label ?? "Score"} ${n0(value)}`}>
      <svg width={size} height={size} className="-rotate-90">
        <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke="var(--muted)" strokeWidth="7" />
        <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke={scoreColor(value)} strokeWidth="7" strokeLinecap="round" strokeDasharray={c} strokeDashoffset={c * (1 - v / 100)} className="transition-all duration-700" />
      </svg>
      <span className="absolute inset-0 grid place-items-center font-display text-xl font-bold">{n0(value)}</span>
    </div>
  );
}

function Stat({ label, value, sub, color }: { label: string; value: React.ReactNode; sub?: React.ReactNode; color?: string }) {
  return (
    <Card className="glow-card"><CardContent className="p-4">
      <p className="text-xs font-semibold text-muted-foreground">{label}</p>
      <p className="mt-1 font-display text-2xl font-bold" style={{ color }}>{value}</p>
      {sub && <p className="mt-0.5 text-xs text-muted-foreground">{sub}</p>}
    </CardContent></Card>
  );
}

function MetaList({ meta }: { meta: Rec }) {
  const rows: [string, React.ReactNode][] = [];
  const s = (k: string, label: string) => { const v = meta[k]; if (typeof v === "string" && v.trim()) rows.push([label, <>{v} <span className="text-muted-foreground">({v.length} chars)</span></>]); };
  s("platform", "Platform"); s("format", "Format"); s("scheduled_date", "Goes out on"); s("hook", "Hook"); s("meta_title", "Meta title"); s("meta_description", "Meta description"); s("slug", "URL slug"); s("h1", "H1"); s("cta", "Call to action"); s("visual_direction", "Visual"); s("idea", "Idea");
  const tags = Array.isArray(meta.hashtags) ? (meta.hashtags as unknown[]).map(String) : [];
  const alts = Array.isArray(meta.alt_texts) ? (meta.alt_texts as { image?: string; alt?: string }[]) : [];
  const product = meta.product as { name?: string; url?: string } | null | undefined;
  if (!rows.length && !tags.length && !alts.length && !product?.url) return <p className="text-sm text-muted-foreground">This kind of content carries no metadata.</p>;
  return (
    <dl className="grid gap-2.5 text-sm">
      {rows.map(([k, v]) => <div key={k} className="grid gap-0.5 sm:grid-cols-[150px_1fr]"><dt className="font-semibold text-muted-foreground">{k}</dt><dd>{v}</dd></div>)}
      {tags.length > 0 && <div className="grid gap-0.5 sm:grid-cols-[150px_1fr]"><dt className="font-semibold text-muted-foreground">Hashtags</dt><dd className="flex flex-wrap gap-1">{tags.map((t) => <Badge key={t} variant="outline">#{t.replace(/^#/, "")}</Badge>)}</dd></div>}
      {alts.length > 0 && <div className="grid gap-0.5 sm:grid-cols-[150px_1fr]"><dt className="font-semibold text-muted-foreground">Image alt text</dt><dd><ul className="list-disc pl-4">{alts.map((a, i) => <li key={i}><span className="text-muted-foreground">{a.image}:</span> {a.alt}</li>)}</ul></dd></div>}
      {product?.url && <div className="grid gap-0.5 sm:grid-cols-[150px_1fr]"><dt className="font-semibold text-muted-foreground">Product linked</dt><dd><a className="text-primary underline-offset-4 hover:underline" href={product.url} target="_blank" rel="noreferrer">{product.name || product.url}</a></dd></div>}
    </dl>
  );
}

type Anyrec = Record<string, unknown>;
const rec = (x: unknown): Anyrec => (x && typeof x === "object" && !Array.isArray(x) ? (x as Anyrec) : {});
const arr = (x: unknown): Anyrec[] => (Array.isArray(x) ? (x.filter((y) => y && typeof y === "object") as Anyrec[]) : []);
const strs = (x: unknown): string[] => (Array.isArray(x) ? x.filter((y): y is string => typeof y === "string") : []);

/** What the measurement found for any part under 80: the exact measure, this text's figure and the reference. */
function Shortfalls({ scores }: { scores: { parts?: Record<string, number | null>; detail?: unknown } | null }) {
  const parts = scores?.parts ?? {}, d = rec(scores?.detail);
  const low = (k: string) => parts[k] != null && (parts[k] as number) < 80;
  const voice = rec(d.voice), near = rec(d.nearest), kw = rec(d.keywords);
  const blocks: { title: string; lines: string[] }[] = [];
  if (low("voice") && arr(voice.gaps).length) blocks.push({ title: `Brand voice match ${Math.round(parts.voice as number)}: measured against ${String(voice.reference ?? "the brand's own writing")}`, lines: arr(voice.gaps).map((g) => `${String(g.label)}: this text ${String(g.yours)}, the brand ${String(g.brand)}. ${String(g.advice ?? "")}`) });
  if (low("originality")) blocks.push({ title: `Originality ${Math.round(parts.originality as number)}`, lines: [near.idx != null ? `Closest to output #${String(near.idx)}: wording ${String(near.text_similarity ?? "n/a")}, structure ${String(near.structure_similarity ?? "n/a")}, opening ${String(near.opening_similarity ?? "n/a")}.` : "", strs(near.shared_phrases).length ? `Phrases both use: ${strs(near.shared_phrases).slice(0, 10).join("; ")}.` : "", ...arr(d.competitor_overlap).slice(0, 2).map((o) => `Overlaps ${o.own_site ? "the brand's own page" : "a competitor page"} ${String(o.url ?? "")} at ${String(o.max_similarity ?? "")}.`)].filter(Boolean) });
  if (low("keywords") && strs(kw.notes).length) blocks.push({ title: `Keyword plan ${Math.round(parts.keywords as number)}`, lines: strs(kw.notes).slice(0, 8) });
  const unsup = arr(rec(d.facts).unsupported);
  if (unsup.length) blocks.push({ title: `Figures to check: ${unsup.length} not found on the brand's pages or in the brief`, lines: unsup.slice(0, 8).map((u) => `"${String(u.figure)}" in: ${String(u.sentence ?? "").slice(0, 200)}`) });
  if (!blocks.length) return null;
  return (
    <div className="mb-4 rounded-xl border border-border bg-muted/30 p-3 text-sm">
      <p className="font-semibold">What was measured</p>
      {blocks.map((b, i) => (<div key={i} className="mt-2"><p className="text-xs font-medium">{b.title}</p><ul className="mt-1 list-disc pl-5 text-xs text-muted-foreground">{b.lines.map((l, j) => <li key={j}>{l}</li>)}</ul></div>))}
    </div>
  );
}

function Detail({ o, v, withC, onSaved }: { o: Out; v: View; withC: (u: string) => string; onSaved: () => void }) {
  const [edit, setEdit] = React.useState(false);
  const [title, setTitle] = React.useState(o.title);
  const [text, setText] = React.useState(o.text);
  const [busy, setBusy] = React.useState(false);
  React.useEffect(() => { setEdit(false); setTitle(o.title); setText(o.text); }, [o.idx, o.title, o.text]);
  const parts = o.scores?.parts ?? {};
  const hits = o.gate?.hits ?? [], flagged = o.gate?.flagged_sentences ?? [];
  async function save() {
    setBusy(true);
    try {
      await api.patch(`/api/outputs/${o.idx}`, { campaignId: v.campaign.id, title, text });
      toast.success("Saved. Its scores were cleared — run the final gate to score it again.");
      setEdit(false);
      onSaved();
    } catch (e) { toast.error((e as ApiClientError).message, { description: (e as ApiClientError).hint }); }
    setBusy(false);
  }
  return (
    <Card className="min-w-0">
      <CardHeader className="flex-row flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <Badge variant="outline">#{o.idx} · {o.label}</Badge>
            <Badge variant="muted">{STAGE[o.stage] ?? o.stage}</Badge>
            {o.scores ? (o.scores.pass ? <Badge variant="success"><CheckCircle2 /> Passed the final gate</Badge> : <Badge variant="warning"><ShieldAlert /> Held at the gate</Badge>) : <Badge variant="muted">Not scored yet</Badge>}
          </div>
          <CardTitle className="mt-2 text-lg">{o.title || o.label}</CardTitle>
          <p className="mt-1 text-xs text-muted-foreground">{o.words.toLocaleString()} words{v.kind.key !== "meta" ? ` (target ${v.campaign.word_count.toLocaleString()})` : ""}{o.model ? ` · written with ${o.model}` : ""}</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Ring value={o.scores?.overall} size={68} label="Content score" />
          <div className="flex flex-col gap-1.5">
            <Button size="sm" variant="outline" onClick={() => setEdit((x) => !x)} disabled={v.building}><PencilLine /> {edit ? "Close editor" : "Edit"}</Button>
            <Button size="sm" variant="outline" asChild><a href={withC(`/api/downloads?format=docx&idx=${o.idx}`)}><Download /> Word</a></Button>
          </div>
        </div>
      </CardHeader>
      <CardContent>
        {o.scores?.fail_reasons?.length ? (
          <div className="mb-4 rounded-xl border border-amber-500/30 bg-amber-500/5 p-3 text-sm"><p className="font-semibold">Why it is held</p><ul className="mt-1 list-disc pl-5 text-muted-foreground">{o.scores.fail_reasons.map((r, i) => <li key={i}>{r}</li>)}</ul></div>
        ) : null}
        <Shortfalls scores={o.scores} />
        {edit ? (
          <div className="grid gap-3">
            <Input value={title} onChange={(e) => setTitle(e.target.value)} aria-label="Title" />
            <Textarea value={text} onChange={(e) => setText(e.target.value)} rows={22} className="font-mono text-[13px] leading-relaxed" aria-label="Text (markdown)" />
            <div className="flex flex-wrap items-center gap-2">
              <Button variant="brand" onClick={save} loading={busy} disabled={!title.trim() || !text.trim()}>Save my edit</Button>
              <Button variant="ghost" onClick={() => { setEdit(false); setTitle(o.title); setText(o.text); }}>Discard</Button>
              <p className="text-xs text-muted-foreground">Your edit becomes the final text. The scores are cleared until the final gate runs again.</p>
            </div>
          </div>
        ) : (
          <Tabs defaultValue="text">
            <TabsList>
              <TabsTrigger value="text">Final text</TabsTrigger>
              <TabsTrigger value="score">Score</TabsTrigger>
              <TabsTrigger value="gate"><Fingerprint /> AI check gate</TabsTrigger>
              <TabsTrigger value="grammar">Grammar</TabsTrigger>
              <TabsTrigger value="meta">Metadata</TabsTrigger>
              <TabsTrigger value="versions">Versions</TabsTrigger>
            </TabsList>
            <TabsContent value="text"><div className="rounded-xl border bg-card p-4 sm:p-6"><Markdown>{o.text}</Markdown></div></TabsContent>
            <TabsContent value="score">
              {!o.scores ? <p className="text-sm text-muted-foreground">Not scored yet. The final gate scores every output once grammar has run.</p> : (
                <div className="grid gap-3">
                  {v.parts.map((p) => { const val = parts[p.key]; return (
                    <div key={p.key} className="grid items-center gap-2 sm:grid-cols-[190px_1fr_56px]">
                      <div><p className="text-sm font-semibold">{p.label} <span className="font-normal text-muted-foreground">· {Math.round(p.weight * 100)}%</span></p></div>
                      <div><Progress value={val ?? 0} color={scoreColor(val)} /><p className="mt-1 text-xs text-muted-foreground">{val == null ? "Does not apply to this kind of content; left out of the score." : p.what}</p></div>
                      <p className="text-right font-display text-lg font-bold" style={{ color: scoreColor(val) }}>{val == null ? "n/a" : n0(val)}</p>
                    </div>); })}
                  <p className="text-xs text-muted-foreground">Every part is computed in code from the text. No model gives or adjusts a score.</p>
                </div>
              )}
            </TabsContent>
            <TabsContent value="gate">
              {!o.gate ? <p className="text-sm text-muted-foreground">This output has not been through the AI check gate yet.</p> : (
                <div className="grid gap-4">
                  <div className="flex flex-wrap items-center gap-4">
                    <Ring value={o.gate.score} label="Human score" />
                    <div className="min-w-0 flex-1 text-sm">
                      <p className="font-semibold">{o.gate.pass ? `Passed at ${n0(o.gate.score)} (pass mark ${v.thresholds.human}).` : `Not passed: ${n0(o.gate.score)} against a pass mark of ${v.thresholds.human}.`}{o.gate.first_score != null && o.gate.first_score !== o.gate.score ? ` The first draft scored ${n0(o.gate.first_score)}.` : ""}</p>
                      {o.gate.verdict && <p className="mt-1 text-muted-foreground">{o.gate.verdict}</p>}
                      {o.gate.second_opinion?.reads_as && <p className="mt-1 text-muted-foreground">Second opinion from another lab&apos;s model: reads as <b>{o.gate.second_opinion.reads_as || "—"}</b>{o.gate.second_opinion.confidence != null ? ` (confidence ${n0(o.gate.second_opinion.confidence)})` : ""}.{o.gate.second_opinion.strongest_human_trait ? ` Most human trait: ${o.gate.second_opinion.strongest_human_trait}` : ""}</p>}
                    </div>
                  </div>
                  {o.gate_history.length > 0 && <div><p className="mb-1.5 text-sm font-semibold">Rounds</p><ol className="grid gap-1 text-sm">{o.gate_history.map((r) => <li key={r.round} className="flex flex-wrap gap-x-3 rounded-lg bg-muted/50 px-3 py-1.5"><span className="font-semibold">Round {r.round}</span><span>score {n0(r.score)}</span><span className="text-muted-foreground">{r.hits} pattern{r.hits === 1 ? "" : "s"}, {r.blocking} blocking, {r.reader} marked by the reader</span><span className="ml-auto">{r.action}</span></li>)}</ol></div>}
                  {hits.length > 0 && <div><p className="mb-1.5 text-sm font-semibold">Patterns still in the text</p><ul className="grid gap-1.5 text-sm">{hits.map((h, i) => <li key={i} className="rounded-lg border p-2.5"><span className="font-semibold">“{h.term}”</span> <Badge variant="muted">{h.kind}</Badge> {h.count && h.count > 1 ? <span className="text-muted-foreground">×{h.count}</span> : null}<p className="mt-0.5 text-muted-foreground">{h.why} {h.fix ? <span className="text-foreground">Fix: {h.fix}</span> : null}</p></li>)}</ul></div>}
                  {flagged.length > 0 && <div><p className="mb-1.5 text-sm font-semibold">Sentences flagged</p><ul className="grid gap-1.5 text-sm">{flagged.map((f, i) => <li key={i} className="rounded-lg border-l-2 border-amber-500/60 bg-muted/40 px-3 py-1.5">{f.sentence}{f.reasons?.length ? <span className="block text-xs text-muted-foreground">{f.reasons.join(" · ")}</span> : null}</li>)}</ul></div>}
                  {!hits.length && !flagged.length && <p className="text-sm text-muted-foreground">No machine-writing pattern is left in this text.</p>}
                  <p className="text-xs text-muted-foreground">The human score is this app&apos;s own measure, computed in code from known machine-writing patterns. It is not a promise about any third-party AI detector; those tools use their own models and often disagree with one another.</p>
                </div>
              )}
            </TabsContent>
            <TabsContent value="grammar">
              {!o.grammar ? <p className="text-sm text-muted-foreground">Grammar and spelling have not been checked yet.</p> : o.grammar.checked === false ? <p className="text-sm text-muted-foreground">{o.grammar.note}</p> : (
                <div className="grid gap-3 text-sm">
                  <p><b>{o.grammar.found ?? 0}</b> issue{o.grammar.found === 1 ? "" : "s"} found, <b>{o.grammar.fixed ?? 0}</b> fixed, <b>{o.grammar.remaining_count ?? 0}</b> left for a person to decide.</p>
                  {(o.grammar.applied ?? []).length > 0 && <div><p className="mb-1 font-semibold">Fixed</p><ul className="grid gap-1">{o.grammar.applied!.slice(0, 30).map((a, i) => <li key={i} className="rounded-lg bg-muted/50 px-3 py-1.5"><span className="line-through decoration-rose-400/70">{a.from}</span> → <span className="font-semibold">{a.to}</span> <span className="text-xs text-muted-foreground">{a.rule}</span></li>)}</ul></div>}
                  {(o.grammar.remaining ?? []).length > 0 && <div><p className="mb-1 font-semibold">Left to decide</p><ul className="grid gap-1">{o.grammar.remaining!.map((r, i) => <li key={i} className="rounded-lg border p-2.5"><Badge variant="muted">{r.category}</Badge> <span className="font-semibold">“{r.text}”</span> <span className="text-muted-foreground">in “…{r.context}…”</span><p className="mt-0.5 text-muted-foreground">{r.message}{r.replacements?.length ? ` Suggested: ${r.replacements.join(" / ")}` : ""}</p></li>)}</ul></div>}
                </div>
              )}
            </TabsContent>
            <TabsContent value="meta"><MetaList meta={o.meta} /></TabsContent>
            <TabsContent value="versions">
              <Tabs defaultValue={o.draft_md ? "draft" : "human"}>
                <TabsList><TabsTrigger value="draft">First draft</TabsTrigger><TabsTrigger value="human">After the AI check gate</TabsTrigger><TabsTrigger value="final">After proofreading</TabsTrigger></TabsList>
                {(["draft", "human", "final"] as const).map((k) => { const t = k === "draft" ? o.draft_md : k === "human" ? o.human_md : o.final_md; return <TabsContent key={k} value={k}>{t ? <div className="rounded-xl border bg-card p-4"><Markdown>{t}</Markdown></div> : <p className="text-sm text-muted-foreground">This stage has not run yet.</p>}</TabsContent>; })}
              </Tabs>
            </TabsContent>
          </Tabs>
        )}
      </CardContent>
    </Card>
  );
}

function ScoreInner() {
  const { campaign, campaigns, loading, withC } = useCampaign();
  const [poll, setPoll] = React.useState(0);
  const state = useApi<View>(campaign ? withC("/api/outputs") : null, { poll: poll || undefined });
  const building = !!state.data?.building;
  React.useEffect(() => setPoll(building ? 4000 : 0), [building]);
  const [sel, setSel] = React.useState<number | null>(null);
  const [busy, setBusy] = React.useState(false);
  const head = (extra?: React.ReactNode) => (
    <PageHeader icon={Gauge} accent="var(--m-keywords)" title="Content score"
      description="Every output with its text, its score and why: the AI check gate, SEO hygiene, keywords, brief fit, brand voice, originality and grammar. All computed in code." actions={extra} />
  );
  if (loading) return <>{head()}<LoadingBlock rows={4} /></>;
  if (!campaign) return <>{head()}<NoCampaign what="the content score" /></>;
  async function rescore(only: "score" | "humanpro") {
    setBusy(true);
    try {
      await api.post("/api/builder", only === "score" ? { campaignId: campaign!.id, only } : { campaignId: campaign!.id, from: only });
      toast.success(only === "score" ? "Scoring again" : "The AI check gate, grammar and the final score are running again");
      state.reload();
    } catch (e) { toast.error((e as ApiClientError).message, { description: (e as ApiClientError).hint }); }
    setBusy(false);
  }
  return (
    <>
      {head(<><CampaignPicker campaigns={campaigns} campaign={campaign} /><Button asChild variant="outline"><Link href={withC("/downloads")}><Download /> Downloads</Link></Button></>)}
      <Async state={state} loading={<LoadingBlock rows={5} />}>{(v) => !v.outputs.length ? (
        <EmptyState icon={Gauge} title={v.building ? "The agents are still working" : "Nothing has been written yet"}
          body={v.building ? "Outputs appear here as the writing agent finishes each one." : "Run the content builder. Outputs and their scores appear here."}
          action={<Button asChild variant="brand"><Link href={withC("/builder")}><Workflow /> Open the content builder</Link></Button>} />
      ) : (() => {
        const cur = v.outputs.find((o) => o.idx === sel) ?? v.outputs[0];
        const unscored = v.outputs.some((o) => !o.scores);
        const max = v.similarity?.max;
        return (
          <div className="space-y-5">
            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
              <Stat label="Average content score" value={n0(v.summary.average)} color={scoreColor(v.summary.average)} sub={v.summary.scored_at ? `scored ${ago(v.summary.scored_at)}` : "not scored yet"} />
              <Stat label="Average human score" value={n0(v.summary.human_average)} color={scoreColor(v.summary.human_average)} sub={`pass mark ${v.thresholds.human}`} />
              <Stat label="Passed the final gate" value={`${v.summary.passed} of ${v.summary.scored || v.summary.written}`} sub={v.summary.scored < v.summary.written ? `${v.summary.written - v.summary.scored} not scored yet` : undefined} />
              <Stat label="Outputs written" value={`${v.summary.written} of ${v.summary.expected}`} sub={`${v.summary.words.toLocaleString()} words in all`} />
              <Stat label="Closest pair" value={max ? max.combined.toFixed(2) : "—"} color={max ? (max.combined > v.thresholds.similarity ? "var(--c7)" : "var(--c5)") : undefined} sub={max ? `#${max.a} and #${max.b} · limit ${v.thresholds.similarity}` : v.outputs.length < 2 ? "one output only" : "measured by the final gate"} />
            </div>
            {(v.building || unscored) && (
              <div className="flex flex-wrap items-center gap-3 rounded-2xl border bg-muted/40 p-3 text-sm">
                <span className="flex-1">{v.building ? "The builder is running. This page refreshes by itself." : "Some outputs have no score (they were edited, or the final gate has not run)."}</span>
                {!v.building && <><Button size="sm" variant="outline" loading={busy} onClick={() => rescore("score")}><RefreshCw /> Score again</Button><Button size="sm" variant="outline" loading={busy} onClick={() => rescore("humanpro")}><Fingerprint /> Run the AI check gate again</Button></>}
              </div>
            )}
            <div className="grid gap-5 xl:grid-cols-[300px_minmax(0,1fr)]">
              <div className="grid min-w-0 grid-cols-1 content-start gap-2" role="tablist" aria-label="Outputs">
                {v.outputs.map((o) => (
                  <button key={o.idx} role="tab" aria-selected={o.idx === cur.idx} onClick={() => setSel(o.idx)}
                    className={cn("flex min-w-0 items-center gap-3 rounded-xl border p-3 text-left transition hover:bg-muted/60", o.idx === cur.idx && "border-primary/50 bg-muted")}>
                    <span className="grid size-10 shrink-0 place-items-center rounded-xl font-display text-sm font-bold" style={{ background: `color-mix(in oklab, ${scoreColor(o.scores?.overall)} 16%, transparent)`, color: scoreColor(o.scores?.overall) }}>{n0(o.scores?.overall)}</span>
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-sm font-semibold">{o.title || o.label}</span>
                      <span className="block truncate text-xs text-muted-foreground">#{o.idx} · {o.label} · {o.words.toLocaleString()} words · human {n0(o.gate?.score)}</span>
                    </span>
                    {o.scores ? (o.scores.pass ? <CheckCircle2 className="size-4 shrink-0 text-emerald-500" /> : <ShieldAlert className="size-4 shrink-0 text-amber-500" />) : null}
                  </button>
                ))}
              </div>
              <Detail o={cur} v={v} withC={withC} onSaved={state.reload} />
            </div>
            {(v.similarity?.pairs?.length ?? 0) > 0 && (
              <Card><CardHeader><CardTitle className="text-base">No two outputs alike</CardTitle></CardHeader><CardContent>
                <p className="mb-3 text-sm text-muted-foreground">Every pair is compared on wording, structure and opening. A pair over {v.thresholds.similarity} is treated as too alike and one of the two is rebuilt.</p>
                <div className="overflow-x-auto"><table className="w-full text-sm"><thead><tr className="border-b text-left text-xs text-muted-foreground"><th className="px-2 py-2">Pair</th><th className="px-2 py-2">Combined</th><th className="px-2 py-2">Wording</th><th className="px-2 py-2">Structure</th><th className="px-2 py-2">Opening</th></tr></thead>
                  <tbody>{[...v.similarity!.pairs!].sort((a, b) => b.combined - a.combined).slice(0, 12).map((p) => <tr key={`${p.a}-${p.b}`} className="border-b last:border-0"><td className="px-2 py-2 font-semibold">#{p.a} and #{p.b}</td><td className="px-2 py-2" style={{ color: p.combined > v.thresholds.similarity ? "var(--c7)" : undefined }}>{p.combined.toFixed(2)}</td><td className="px-2 py-2">{p.text_similarity?.toFixed(2) ?? "—"}</td><td className="px-2 py-2">{p.structure_similarity?.toFixed(2) ?? "—"}</td><td className="px-2 py-2">{p.opening_similarity?.toFixed(2) ?? "—"}</td></tr>)}</tbody></table></div>
              </CardContent></Card>
            )}
          </div>
        );
      })()}</Async>
    </>
  );
}

export default function ScorePage() {
  return <React.Suspense fallback={<LoadingBlock rows={4} />}><ScoreInner /></React.Suspense>;
}
