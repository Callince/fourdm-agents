"use client";
import * as React from "react";
import { toast } from "sonner";
import { BookMarked, CheckCircle2, ChevronDown, Database, Lock, Play, Save, ShieldCheck, Sparkles, TerminalSquare, Trash2, Undo2 } from "lucide-react";
import { PageHeader } from "@/components/page-header";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Field, Input, Select, Switch, Textarea } from "@/components/ui/form";
import { Async } from "@/components/ui/states";
import { api, useApi, type ApiClientError } from "@/lib/api";
import { CampaignPicker, NoCampaign, useCampaign } from "@/lib/campaign";
import { ago, cn, fmt } from "@/lib/utils";

type Result = { columns: string[]; rows: (string | number | boolean | null)[][]; row_count: number; truncated: boolean; ms: number; sql: string; tables: string[] };
type Answer = { ok: true; mode: "model" | "sql"; question: string; sql: string; explanation: string; result: Result; model?: string; cost_usd?: number | null } | { ok: false; mode: "model" | "sql"; question: string; sql: string | null; explanation: string; error: string; needs_sql?: boolean };
type Recipe = { id: string; name: string; question: string; sql: string; status: "saved" | "reviewed"; index_def: { label: string; unit: string; higher_is_better: boolean } | null; last_run: { at: string; rows: number; value?: number | null } | null; updated_at: string };
type Meta = { campaign: { id: string; name: string; brand: string; is_demo: boolean }; model: { available: boolean; reason: string }; schema: { table: string; scope: "brand" | "shared"; what: string; columns: string }[]; recipes: Recipe[]; row_cap: number; can_review: boolean; scope: string };

const A = "var(--m-aiq)";
const EXAMPLES: { label: string; sql: string }[] = [
  { label: "Cost per result by platform", sql: "select platform,\n       round(sum(spend)::numeric, 2)::float8 as spend,\n       sum(leads)::float8 as leads,\n       round((sum(spend) / nullif(sum(leads), 0))::numeric, 2)::float8 as cost_per_lead\n  from fact_daily\n where campaign_id = :audit and in_window\n group by 1\n order by 2 desc" },
  { label: "Weekly spend by funnel stage", sql: "select to_char(date_trunc('week', f.date), 'YYYY-MM-DD') as week,\n       coalesce(nullif(d.funnel_stage, ''), 'unclassified') as funnel_stage,\n       round(sum(f.spend)::numeric, 0)::float8 as spend\n  from fact_daily f\n  left join dim_entity d on d.campaign_id = f.campaign_id and d.level = 'campaign' and d.platform = f.platform and d.campaign = f.campaign\n where f.campaign_id = :audit and f.in_window\n group by 1, 2\n order by 1, 2" },
  { label: "Search terms with spend and no conversion", sql: "select search_term, campaign,\n       round(sum(spend)::numeric, 0)::float8 as spend,\n       sum(clicks)::float8 as clicks\n  from ad_search_terms\n group by 1, 2\nhaving sum(conversions) = 0 and sum(spend) > 0\n order by 3 desc\n limit 50" },
  { label: "Indices rated poor", sql: "select index_key, level, entity_key, round(value::numeric, 2)::float8 as value, round(benchmark_own::numeric, 2)::float8 as own_benchmark\n  from index_values\n where campaign_id = :audit and status = 'poor'\n order by level, index_key" },
];
const cell = (v: string | number | boolean | null) => (v == null ? "—" : typeof v === "number" ? fmt(v, Number.isInteger(v) ? 0 : 2) : typeof v === "boolean" ? (v ? "yes" : "no") : v);

export default function AskPage() {
  const { campaign, campaigns, loading, withC } = useCampaign();
  const meta = useApi<Meta>(campaign ? withC("/api/ask") : null);
  const [question, setQuestion] = React.useState("");
  const [sql, setSql] = React.useState("");
  const [busy, setBusy] = React.useState<"ask" | "sql" | null>(null);
  const [answer, setAnswer] = React.useState<Answer | null>(null);
  const [name, setName] = React.useState("");
  const [open, setOpen] = React.useState<string | null>(null);
  const [review, setReview] = React.useState<{ id: string; label: string; unit: string; higher: boolean } | null>(null);

  const run = async (mode: "ask" | "sql", text?: string) => {
    const payload = mode === "ask" ? { question: question.trim() } : { sql: (text ?? sql).trim() };
    if (!(mode === "ask" ? payload.question : payload.sql)) return toast.error(mode === "ask" ? "Type a question first" : "Write a query first");
    setBusy(mode);
    try {
      const a = await api.post<Answer>(withC("/api/ask"), payload);
      setAnswer(a);
      if (a.sql) setSql(a.sql);
      if (a.ok && !name) setName((a.question || "").slice(0, 80));
      if (!a.ok && !a.needs_sql) toast.error("The query was not run", { description: a.error });
    } catch (e) { const err = e as ApiClientError; toast.error(err.message, { description: err.hint }); }
    finally { setBusy(null); }
  };
  const save = async () => {
    if (!answer?.ok) return;
    if (name.trim().length < 2) return toast.error("Give the recipe a name");
    try { await api.post(withC("/api/ask/recipes"), { name: name.trim(), question: answer.question, sql: answer.sql }); toast.success("Saved as a recipe", { description: "An admin can review it so it runs as an index in every later audit of this brand." }); meta.reload(); }
    catch (e) { const err = e as ApiClientError; toast.error(err.message, { description: err.hint }); }
  };
  const patch = async (id: string, body: unknown, done: string) => {
    try { await api.patch(withC(`/api/ask/recipes/${id}`), body); toast.success(done); setReview(null); meta.reload(); }
    catch (e) { const err = e as ApiClientError; toast.error(err.message, { description: err.hint }); }
  };
  const del = async (id: string) => {
    try { await api.del(`/api/ask/recipes/${id}`); toast.success("Recipe deleted"); meta.reload(); } catch (e) { toast.error((e as ApiClientError).message); }
  };
  if (!loading && !campaign) return (<><PageHeader title="Ask the data" icon={TerminalSquare} accent={A} /><NoCampaign what="the data console" /></>);
  return (
    <>
      <PageHeader title="Ask the data" icon={TerminalSquare} accent={A} description="Type a question and a model writes one read-only query against the audit's canonical tables — or write the SQL yourself. The answer comes back as a table with the query beside it."
        actions={<CampaignPicker campaigns={campaigns} campaign={campaign} />} />
      <Async state={meta}>{(m) => (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center gap-2 rounded-2xl border bg-card p-3 text-xs text-muted-foreground">
            <Badge variant="success"><ShieldCheck /> Read-only sandbox</Badge><span>One SELECT at a time · this brand&apos;s rows only (row-level security) · canonical tables only · time limit · first {m.row_cap} rows</span>
            <Badge variant="outline" className="ml-auto">SQL only</Badge><span>{m.scope.replace(/^SQL only\.\s*/, "")}</span>
          </div>
          <div className="grid gap-4 xl:grid-cols-5">
            <div className="space-y-4 xl:col-span-3">
              <Card className="glow-card"><CardHeader><CardTitle className="flex items-center gap-2"><Sparkles className="size-5" style={{ color: A }} /> Ask a question</CardTitle>
                <CardDescription>{m.model.available ? "The model sees the table definitions and your question — never a row of data. First-party questions go to Anthropic only." : m.model.reason}</CardDescription></CardHeader>
                <CardContent className="space-y-3">
                  <Textarea rows={2} placeholder="For example: cost per lead by creative format for Bengaluru in October" value={question} onChange={(e) => setQuestion(e.target.value)} disabled={!m.model.available} onKeyDown={(e) => { if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) void run("ask"); }} />
                  <div className="flex flex-wrap items-center gap-2"><Button variant="brand" onClick={() => run("ask")} loading={busy === "ask"} disabled={!m.model.available || !!busy}><Sparkles /> Ask</Button>
                    {!m.model.available && <span className="flex items-center gap-1.5 text-xs text-muted-foreground"><Lock className="size-3.5" /> Write the SQL below instead — the same sandbox runs it.</span>}</div>
                </CardContent></Card>
              <Card><CardHeader><CardTitle className="flex items-center gap-2"><TerminalSquare className="size-5" style={{ color: "var(--c3)" }} /> The query</CardTitle><CardDescription>Use <code className="rounded bg-muted px-1">:audit</code> for the current audit&apos;s id, and <code className="rounded bg-muted px-1">in_window</code> for the audit window. Edit and run again.</CardDescription></CardHeader>
                <CardContent className="space-y-3">
                  <Textarea rows={9} spellCheck={false} className="font-mono text-[13px] leading-relaxed" placeholder={"select platform, sum(spend)::float8 as spend\n  from fact_daily\n where campaign_id = :audit and in_window\n group by 1"} value={sql} onChange={(e) => setSql(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) void run("sql"); }} />
                  <div className="flex flex-wrap items-center gap-2"><Button onClick={() => run("sql")} loading={busy === "sql"} disabled={!!busy}><Play /> Run query</Button>
                    <span className="text-xs text-muted-foreground">Start from:</span>{EXAMPLES.map((ex) => <button key={ex.label} type="button" onClick={() => setSql(ex.sql)} className="cursor-pointer rounded-full border px-2.5 py-1 text-xs font-medium hover:bg-muted">{ex.label}</button>)}</div>
                </CardContent></Card>
            </div>
            <Card className="xl:col-span-2"><CardHeader><CardTitle className="flex items-center gap-2"><Database className="size-5" style={{ color: "var(--c6)" }} /> Tables you can read</CardTitle><CardDescription>The canonical schema. Nothing else is reachable from here.</CardDescription></CardHeader>
              <CardContent><ul className="max-h-[520px] space-y-1.5 overflow-y-auto pr-1 scrollbar-thin">{m.schema.map((t) => (
                <li key={t.table} className="rounded-xl border">
                  <button type="button" onClick={() => setOpen((o) => (o === t.table ? null : t.table))} className="flex w-full cursor-pointer items-center justify-between gap-2 px-3 py-2 text-left"><span className="min-w-0"><span className="font-mono text-sm font-semibold">{t.table}</span> {t.scope === "shared" && <Badge variant="muted">shared public data</Badge>}<span className="block truncate text-xs text-muted-foreground">{t.what}</span></span><ChevronDown className={cn("size-4 shrink-0 transition-transform", open === t.table && "rotate-180")} /></button>
                  {open === t.table && (<div className="border-t px-3 py-2"><p className="text-xs text-muted-foreground">{t.what}</p><p className="mt-1.5 break-words font-mono text-[11px] leading-relaxed">{t.columns}</p>
                    <Button size="sm" variant="ghost" className="mt-1.5" onClick={() => setSql(`select *\n  from ${t.table}${/campaign_id/.test(t.columns) ? "\n where campaign_id = :audit" : ""}\n limit 50`)}>Start a query on this table</Button></div>)}
                </li>))}</ul></CardContent></Card>
          </div>

          {answer && (answer.ok ? (
            <div className="grid gap-4 xl:grid-cols-5">
              <Card className="xl:col-span-3"><CardHeader className="flex-row items-start justify-between gap-2 space-y-0"><div><CardTitle>Answer</CardTitle><CardDescription>{answer.result.row_count} row{answer.result.row_count === 1 ? "" : "s"}{answer.result.truncated ? ` (the first ${m.row_cap}; the query returned more)` : ""} · {answer.result.ms} ms</CardDescription></div>{answer.result.truncated && <Badge variant="warning">truncated</Badge>}</CardHeader>
                <CardContent>{answer.result.rows.length ? (<div className="max-h-[520px] overflow-auto rounded-xl border scrollbar-thin"><table className="w-full text-sm"><thead className="sticky top-0 bg-muted"><tr className="text-left text-[11px] uppercase tracking-wider text-muted-foreground">{answer.result.columns.map((c) => <th key={c} className="whitespace-nowrap px-3 py-2">{c}</th>)}</tr></thead>
                  <tbody>{answer.result.rows.map((r, i) => <tr key={i} className="border-t">{r.map((v, j) => <td key={j} className={cn("max-w-[360px] truncate px-3 py-2", typeof v === "number" && "text-right tabular")} title={typeof v === "string" ? v : undefined}>{cell(v)}</td>)}</tr>)}</tbody></table></div>)
                  : <p className="rounded-xl border border-dashed p-4 text-sm text-muted-foreground">The query ran and returned no rows.</p>}</CardContent></Card>
              <Card className="xl:col-span-2"><CardHeader><CardTitle>The query that produced it</CardTitle><CardDescription>{answer.mode === "model" ? `Written by ${answer.model ?? "the model"}${answer.cost_usd != null ? ` · $${answer.cost_usd.toFixed(4)}` : ""}` : "Your own SQL"} · read {answer.result.tables.join(", ") || "no table"}</CardDescription></CardHeader>
                <CardContent className="space-y-3">{answer.explanation && <p className="text-sm">{answer.explanation}</p>}
                  <pre className="max-h-72 overflow-auto rounded-xl bg-muted p-3 font-mono text-[12px] leading-relaxed scrollbar-thin">{answer.sql}</pre>
                  <div className="flex flex-wrap items-end gap-2"><Field label="Save as a recipe" className="min-w-0 flex-1"><Input placeholder="Recipe name" value={name} onChange={(e) => setName(e.target.value)} /></Field><Button variant="secondary" onClick={save}><Save /> Save</Button></div>
                  <p className="text-[11px] text-muted-foreground">A saved recipe can be reviewed by an admin. A reviewed recipe that returns one row with a column named <code>value</code>, filtered on <code>:audit</code>, runs as an index in every later audit of this brand.</p></CardContent></Card>
            </div>
          ) : (
            <Card className={cn(answer.needs_sql ? "border-amber-500/30" : "border-rose-500/35")}><CardContent className="space-y-2 p-5"><p className="font-display font-semibold">{answer.needs_sql ? "Write the SQL yourself" : "The query was not run"}</p><p className="text-sm text-muted-foreground">{answer.error}</p>
              {answer.sql && <pre className="max-h-52 overflow-auto rounded-xl bg-muted p-3 font-mono text-[12px] scrollbar-thin">{answer.sql}</pre>}</CardContent></Card>
          ))}

          <Card><CardHeader><CardTitle className="flex items-center gap-2"><BookMarked className="size-5" style={{ color: "var(--c4)" }} /> Recipes</CardTitle><CardDescription>Saved queries for this brand. Reviewed recipes run as indices in every later audit (S5).</CardDescription></CardHeader>
            <CardContent>{m.recipes.length ? (<ul className="space-y-2.5">{m.recipes.map((r) => (
              <li key={r.id} className="rounded-xl border p-3">
                <div className="flex flex-wrap items-center gap-2"><p className="font-display text-sm font-bold">{r.name}</p><Badge variant={r.status === "reviewed" ? "success" : "outline"}>{r.status === "reviewed" ? <><CheckCircle2 /> Reviewed — runs as an index</> : "Saved"}</Badge>
                  {r.index_def && <Badge variant="muted">{r.index_def.label} · {r.index_def.unit || "number"} · {r.index_def.higher_is_better ? "higher is better" : "lower is better"}</Badge>}
                  <span className="ml-auto text-[11px] text-muted-foreground">updated {ago(r.updated_at)}{r.last_run?.value != null ? ` · last value ${fmt(r.last_run.value, 2)}` : ""}</span></div>
                {r.question && <p className="mt-1 text-xs text-muted-foreground">{r.question}</p>}
                <pre className="mt-2 max-h-28 overflow-auto rounded-lg bg-muted p-2 font-mono text-[11px] scrollbar-thin">{r.sql}</pre>
                <div className="mt-2 flex flex-wrap gap-2"><Button size="sm" variant="outline" disabled={!!busy} onClick={() => { setSql(r.sql); void run("sql", r.sql); }}><Play /> Run</Button>
                  {m.can_review && (r.status === "reviewed" ? <Button size="sm" variant="ghost" onClick={() => patch(r.id, { action: "unreview" }, "The recipe no longer runs as an index")}><Undo2 /> Remove from the indices</Button>
                    : <Button size="sm" variant="ghost" onClick={() => setReview({ id: r.id, label: r.name.slice(0, 80), unit: "", higher: true })}><ShieldCheck /> Review as an index</Button>)}
                  <Button size="sm" variant="ghost" onClick={() => del(r.id)}><Trash2 /> Delete</Button></div>
                {review?.id === r.id && (<div className="mt-3 grid items-end gap-3 rounded-xl bg-muted/50 p-3 sm:grid-cols-[1fr_160px_auto_auto]">
                  <Field label="Index label"><Input value={review.label} onChange={(e) => setReview({ ...review, label: e.target.value })} /></Field>
                  <Field label="Unit"><Select value={review.unit} onChange={(e) => setReview({ ...review, unit: e.target.value })}><option value="">Number</option><option value="pct">Per cent</option><option value="currency">Currency</option><option value="ratio">Ratio</option><option value="count">Count</option><option value="index">Index</option><option value="days">Days</option></Select></Field>
                  <label className="flex items-center gap-2 pb-2 text-sm"><Switch checked={review.higher} onCheckedChange={(v) => setReview({ ...review, higher: !!v })} /> Higher is better</label>
                  <Button variant="brand" onClick={() => patch(r.id, { action: "review", index_def: { label: review.label, unit: review.unit, higher_is_better: review.higher } }, "Reviewed — it will run as an index in every later audit")}>Confirm</Button></div>)}
              </li>))}</ul>) : <p className="rounded-xl border border-dashed p-4 text-sm text-muted-foreground">No recipe saved yet. Run a query that answers a question you will ask again, then save it.</p>}</CardContent></Card>
        </div>)}</Async>
    </>
  );
}
