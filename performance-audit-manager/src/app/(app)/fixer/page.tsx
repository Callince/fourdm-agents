"use client";
import * as React from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { toast } from "sonner";
import {
  AlertTriangle, Bug, CheckCircle2, Coins, ExternalLink, History, Inbox, KeyRound, Lightbulb, Loader2, MessageSquareCode, RefreshCw, Settings2, ShieldCheck, Sparkles, Stethoscope, Wrench,
} from "lucide-react";
import { api, useApi, type ApiClientError } from "@/lib/api";
import { cn } from "@/lib/utils";
import { PageHeader } from "@/components/page-header";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import { Field, Input, Select, Switch, Textarea } from "@/components/ui/form";
import { EmptyState, ErrorState, LoadingBlock } from "@/components/ui/states";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { ErrorInspector, KIND, ago, type FixError } from "@/components/fixer/error-watch";
import { FixerWork, STATUS } from "@/components/fixer/workbench";

type SessionRow = { id: string; title: string; kind: string; status: string; changed: number; costUsd: number; createdAt: string; updatedAt: string; by: string };
type FixSettings = { model: string; effort: string; budgetUsd: number; auth: "api_key" | "claude_login"; popups: boolean };
type Overview = {
  app: { name: string }; agent: { installed: boolean; version: string | null; running: string | null }; settings: FixSettings; models: { id: string; label: string }[];
  errors: FixError[]; sessions: SessionRow[]; open: string | null;
};
type Credit = { id: string; label: string; used: string; billing: string; keys: string; key: "missing" | "ok" | "rejected" | "unknown"; hint: string | null; balance: string | null; level: "ok" | "low" | "empty" | "unknown"; note: string | null };

const ASKS = [
  { kind: "debug", icon: Bug, label: "Something is not working", hint: "Describe what you did, what you expected and what happened instead.", mode: "look" as const, placeholder: "e.g. On the Media plan page, moving ₹5 lakh from one campaign to another says “saved” but the totals do not change." },
  { kind: "feature", icon: Lightbulb, label: "Add or change a feature", hint: "Describe what you want the application to do. It makes the change; you review it before it goes live.", mode: "work" as const, placeholder: "e.g. Add a “Download as CSV” button next to the .xlsx button on the Media plan page, with the same columns." },
  { kind: "question", icon: MessageSquareCode, label: "Ask how something works", hint: "It reads the code and explains. Nothing is changed.", mode: "look" as const, placeholder: "e.g. How is the plan CPL calculated, and which numbers feed into it?" },
];

function Ask({ open, onStarted }: { open: string | null; onStarted: (id: string) => void }) {
  const [ask, setAsk] = React.useState(ASKS[0]);
  const [text, setText] = React.useState("");
  const [busy, setBusy] = React.useState(false);
  async function go(mode: "look" | "work") {
    setBusy(true);
    try {
      const r = await api.post<{ session: { id: string } }>("/api/fixer/sessions", { kind: ask.kind, request: text, mode });
      setText("");
      onStarted(r.session.id);
    } catch (e) {
      toast.error((e as Error).message, { description: (e as ApiClientError).hint });
    }
    setBusy(false);
  }
  return (
    <Card>
      <CardHeader>
        <CardTitle>Tell the developer what you need</CardTitle>
        <CardDescription>In your own words. It works inside this application&apos;s code, checks its own work, and shows you every changed line before anything goes live.</CardDescription>
      </CardHeader>
      <CardContent className="space-y-3">
        <div className="grid gap-2 sm:grid-cols-3">
          {ASKS.map((a) => (
            <button key={a.kind} type="button" onClick={() => setAsk(a)} className={cn("flex items-start gap-2.5 rounded-xl border p-3 text-left transition hover:bg-muted/60", ask.kind === a.kind && "border-transparent ring-2")} style={ask.kind === a.kind ? ({ "--tw-ring-color": "var(--m-fixer)" } as React.CSSProperties) : undefined}>
              <a.icon className="mt-0.5 size-4 shrink-0" style={{ color: "var(--m-fixer)" }} />
              <span><span className="block text-sm font-semibold">{a.label}</span><span className="mt-0.5 block text-xs text-muted-foreground">{a.hint}</span></span>
            </button>
          ))}
        </div>
        <Textarea value={text} onChange={(e) => setText(e.target.value)} rows={4} placeholder={ask.placeholder} />
        <div className="flex flex-wrap items-center justify-end gap-2">
          {open && <p className="mr-auto text-xs text-amber-700 dark:text-amber-300">Another piece of work has changes that are not live yet. Finish or discard it before starting a new change.</p>}
          {ask.kind !== "question" && <Button variant="outline" disabled={!text.trim()} loading={busy} onClick={() => go("look")} title="It investigates and reports. Nothing is changed."><Stethoscope /> Look into it first</Button>}
          <Button variant="brand" disabled={!text.trim() || (ask.kind === "feature" && !!open)} loading={busy} onClick={() => go(ask.kind === "question" ? "look" : ask.mode === "work" ? "work" : "look")}>
            {ask.kind === "question" ? <><MessageSquareCode /> Ask</> : ask.kind === "feature" ? <><Wrench /> Build it</> : <><Stethoscope /> Diagnose</>}
          </Button>
        </div>
      </CardContent>
    </Card>
  );
}

function Credits() {
  const { data, error, loading, reload } = useApi<{ credits: Credit[]; at: string }>("/api/fixer/credits");
  if (loading) return <LoadingBlock rows={4} />;
  if (error) return <ErrorState error={error} onRetry={reload} />;
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="max-w-2xl text-sm text-muted-foreground">Every paid service the application calls. Checking is free. <b>Adding credit is a payment, so it happens on the provider&apos;s own billing page</b> — the button opens it; come back and press Check again.</p>
        <Button size="sm" variant="outline" onClick={reload}><RefreshCw /> Check again</Button>
      </div>
      <div className="grid gap-3 lg:grid-cols-2">
        {data!.credits.map((c) => (
          <Card key={c.id} className={cn(c.level === "empty" && "border-destructive/50", c.key === "rejected" && "border-destructive/50")}>
            <CardContent className="space-y-3 pt-5">
              <div className="flex flex-wrap items-center gap-2">
                <p className="font-display text-base font-semibold">{c.label}</p>
                <Badge variant={c.key === "ok" ? "success" : c.key === "missing" || c.key === "rejected" ? "danger" : "muted"}><KeyRound /> {c.key === "ok" ? `Key accepted ${c.hint ?? ""}` : c.key === "missing" ? "No key saved" : c.key === "rejected" ? `Key rejected ${c.hint ?? ""}` : `Key not verified ${c.hint ?? ""}`}</Badge>
                {c.level !== "unknown" && <Badge variant={c.level === "ok" ? "success" : c.level === "low" ? "warning" : "danger"}><Coins /> {c.level === "ok" ? "Credit available" : c.level === "low" ? "Credit running low" : "No credit left"}</Badge>}
              </div>
              {c.balance && <p className="font-display text-xl font-bold">{c.balance}</p>}
              {c.note && <p className="text-sm text-muted-foreground">{c.note}</p>}
              <p className="text-xs text-muted-foreground"><b>Used for:</b> {c.used}</p>
              <div className="flex flex-wrap gap-2">
                <Button asChild size="sm" variant={c.level === "empty" || c.level === "low" ? "brand" : "outline"}><a href={c.billing} target="_blank" rel="noreferrer"><Coins /> Add credit <ExternalLink /></a></Button>
                <Button asChild size="sm" variant={c.key === "missing" || c.key === "rejected" ? "brand" : "outline"}><Link href="/settings"><KeyRound /> {c.key === "missing" ? "Save a key" : "Change the key"}</Link></Button>
                <Button asChild size="sm" variant="ghost"><a href={c.keys} target="_blank" rel="noreferrer">Get a key <ExternalLink /></a></Button>
              </div>
            </CardContent>
          </Card>
        ))}
      </div>
    </div>
  );
}

function SettingsTab({ o, reload }: { o: Overview; reload: () => void }) {
  const [s, setS] = React.useState(o.settings);
  const [saving, setSaving] = React.useState(false);
  async function save(p: Partial<FixSettings>) {
    const next = { ...s, ...p };
    setS(next);
    setSaving(true);
    try {
      await api.put("/api/fixer", p);
      reload();
    } catch (e) {
      toast.error((e as Error).message);
    }
    setSaving(false);
  }
  return (
    <div className="grid gap-4 lg:grid-cols-2">
      <Card>
        <CardHeader><CardTitle>The developer agent</CardTitle><CardDescription>Claude Code, run inside this application&apos;s folder on this computer.</CardDescription></CardHeader>
        <CardContent className="space-y-4">
          <p className="flex items-center gap-2 text-sm">{o.agent.installed ? <CheckCircle2 className="size-4 text-emerald-600" /> : <AlertTriangle className="size-4 text-destructive" />} {o.agent.installed ? `Claude Code is installed (${o.agent.version ?? "version unknown"})` : "Claude Code is not installed on this computer — install it from claude.com/claude-code, then reload this page."}</p>
          <Field label="Model" hint="The model that reads and writes the code.">
            <Select value={s.model} onChange={(e) => save({ model: e.target.value })}>{o.models.map((m) => <option key={m.id} value={m.id}>{m.label}</option>)}</Select>
          </Field>
          <Field label="How hard it thinks" hint="Higher is more thorough, slower and costs more.">
            <Select value={s.effort} onChange={(e) => save({ effort: e.target.value })}><option value="medium">Medium</option><option value="high">High (recommended)</option><option value="xhigh">Extra high</option><option value="max">Maximum</option></Select>
          </Field>
          <Field label="Spending limit for one piece of work (US$)" hint="It stops and tells you when it reaches this. Typical fixes cost well under $2.">
            <Input type="number" min={0.5} max={100} step={0.5} defaultValue={s.budgetUsd} onBlur={(e) => { const v = Number(e.target.value); if (v && v !== s.budgetUsd) void save({ budgetUsd: v }); }} className="max-w-32" />
          </Field>
          <Field label="How it signs in" hint="The saved key is billed to your Anthropic API account. The Claude Code login uses your Claude subscription, and needs you to have signed in once by running “claude” in a terminal.">
            <Select value={s.auth} onChange={(e) => save({ auth: e.target.value as FixSettings["auth"] })}><option value="api_key">This application&apos;s saved Anthropic key</option><option value="claude_login">The Claude Code login on this computer</option></Select>
          </Field>
          <label className="flex items-center justify-between gap-3 rounded-xl border p-3 text-sm"><span><b>Pop up when an error is caught</b><span className="block text-xs text-muted-foreground">A card appears in the corner of any page, with Inspect &amp; fix.</span></span><Switch checked={s.popups} onCheckedChange={(v) => save({ popups: v })} /></label>
          {saving && <p className="text-xs text-muted-foreground"><Loader2 className="mr-1 inline size-3 animate-spin" /> Saving…</p>}
        </CardContent>
      </Card>
      <Card>
        <CardHeader><CardTitle className="flex items-center gap-2"><ShieldCheck className="size-5 text-emerald-600" /> What keeps this safe</CardTitle></CardHeader>
        <CardContent>
          <ul className="list-disc space-y-2 pl-5 text-sm text-muted-foreground marker:text-primary">
            <li><b className="text-foreground">A restore point first.</b> The code is saved exactly as it is before the agent changes anything. Discard returns to it.</li>
            <li><b className="text-foreground">You see every changed line</b> and nothing goes live until you press Go live.</li>
            <li><b className="text-foreground">Going live checks itself.</b> Type check, build, restart, health check. A failed build leaves the running application as it was; an unhealthy restart rolls the code and the build back automatically.</li>
            <li><b className="text-foreground">Undo later.</b> Any change that went live can be undone from History.</li>
            <li><b className="text-foreground">The agent cannot touch your data.</b> It cannot read the database, uploads or saved keys, cannot use the network, and cannot restart or stop anything itself.</li>
            <li><b className="text-foreground">Only here.</b> The Code Fixer works only for a workspace admin, on the computer the application runs on.</li>
            <li><b className="text-foreground">What it cannot do.</b> Pay for credit, create accounts or sign in to other services — it tells you where to do that.</li>
          </ul>
        </CardContent>
      </Card>
    </div>
  );
}

function FixerPage() {
  const sp = useSearchParams();
  const router = useRouter();
  const { data: o, error, loading, reload } = useApi<Overview>("/api/fixer", { poll: 10_000 });
  const [tab, setTab] = React.useState(sp.get("tab") ?? "ask");
  const [current, setCurrent] = React.useState<string | null>(sp.get("s"));
  const [inspect, setInspect] = React.useState<FixError | null>(null);
  const [past, setPast] = React.useState<string | null>(null);
  const [showAll, setShowAll] = React.useState(false);
  React.useEffect(() => { if (!current && o?.open) setCurrent(o.open); }, [o?.open, current]);
  const go = (t: string) => { setTab(t); router.replace(`/fixer?tab=${t}`, { scroll: false }); };

  if (loading) return <LoadingBlock rows={5} />;
  if (error) return <ErrorState error={error} onRetry={reload} />;
  if (!o) return null;
  const waiting = o.errors.filter((e) => e.status === "new" || e.status === "seen" || e.status === "fixing");
  const shown = showAll ? o.errors : waiting;
  const patch = async (e: FixError, status: string) => { await api.patch("/api/fixer/errors", { id: e.id, status }).catch(() => {}); reload(); };

  return (
    <>
      <PageHeader icon={Wrench} accent="var(--m-fixer)" title="Code Fixer"
        description={`${o.app.name}'s own developer. Describe a problem or a change, review what it did, and put it live — without leaving the application.`}
        actions={<>{waiting.length > 0 && <Badge variant="danger"><AlertTriangle /> {waiting.length} error{waiting.length === 1 ? "" : "s"} waiting</Badge>}{o.agent.running && <Badge variant="info"><Loader2 className="animate-spin" /> Agent working</Badge>}</>} />
      {!o.agent.installed && <ErrorState className="mb-4" error={{ message: "Claude Code is not installed on this computer", hint: "The Code Fixer drives Claude Code. Install it from claude.com/claude-code, then reload this page." } as Error & { hint: string }} />}

      <Tabs value={tab} onValueChange={go}>
        <TabsList>
          <TabsTrigger value="ask"><Sparkles /> Ask the developer</TabsTrigger>
          <TabsTrigger value="errors"><Inbox /> Errors{waiting.length ? ` (${waiting.length})` : ""}</TabsTrigger>
          <TabsTrigger value="history"><History /> History</TabsTrigger>
          <TabsTrigger value="credits"><Coins /> Credits &amp; keys</TabsTrigger>
          <TabsTrigger value="settings"><Settings2 /> Settings</TabsTrigger>
        </TabsList>

        <TabsContent value="ask" className="space-y-4">
          <Ask open={o.open && o.open !== current ? o.open : null} onStarted={(id) => { setCurrent(id); reload(); }} />
          {current && (
            <Card>
              <CardHeader className="flex-row items-center justify-between gap-2"><CardTitle className="text-base">Current work</CardTitle><Button size="sm" variant="ghost" onClick={() => setCurrent(null)}>Close</Button></CardHeader>
              <CardContent><FixerWork id={current} onChange={reload} /></CardContent>
            </Card>
          )}
        </TabsContent>

        <TabsContent value="errors" className="space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="max-w-2xl text-sm text-muted-foreground">Errors caught while the application was in use — on the server, in the browser, in an agent run or from a paid service. Repeats are counted, not listed twice.</p>
            <div className="flex gap-2">
              <Button size="sm" variant="ghost" onClick={() => setShowAll(!showAll)}>{showAll ? "Show waiting only" : `Show all (${o.errors.length})`}</Button>
              {o.errors.some((e) => e.status === "fixed" || e.status === "ignored") && <Button size="sm" variant="outline" onClick={async () => { await api.del("/api/fixer/errors").catch(() => {}); reload(); }}>Clear fixed &amp; ignored</Button>}
            </div>
          </div>
          {!shown.length ? <EmptyState icon={CheckCircle2} title="No errors waiting" body="When something fails while you use the application, it appears here and as a pop-up on the page you are on." /> : shown.map((e) => {
            const k = KIND[e.kind];
            return (
              <div key={e.id} className="flex flex-wrap items-start gap-3 rounded-2xl border bg-card p-3">
                <span className={cn("grid size-9 shrink-0 place-items-center rounded-xl", e.kind === "code" ? "bg-rose-500/12 text-rose-600" : "bg-amber-500/15 text-amber-600")}><k.icon className="size-4" /></span>
                <div className="min-w-0 flex-1">
                  <p className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground"><Badge variant={k.variant}>{k.label}</Badge><Badge variant={e.status === "fixed" ? "success" : e.status === "fixing" ? "info" : e.status === "ignored" ? "muted" : "outline"}>{e.status === "new" ? "new" : e.status === "seen" ? "seen" : e.status}</Badge>{e.where || e.source} · {e.count > 1 ? `${e.count} times · ` : ""}{ago(e.lastAt)}</p>
                  <p className="mt-1 line-clamp-2 break-words font-mono text-[12.5px]">{e.message}</p>
                </div>
                <div className="flex gap-2">
                  {e.status !== "ignored" && e.status !== "fixed" && <Button size="sm" variant="ghost" onClick={() => patch(e, "ignored")}>Ignore</Button>}
                  <Button size="sm" variant={e.status === "fixed" || e.status === "ignored" ? "outline" : "brand"} onClick={() => setInspect(e)}>{e.sessionId ? <><Wrench /> Open</> : <><Stethoscope /> Inspect &amp; fix</>}</Button>
                </div>
              </div>
            );
          })}
        </TabsContent>

        <TabsContent value="history" className="space-y-2">
          {!o.sessions.length ? <EmptyState icon={History} title="Nothing yet" body="Every question, diagnosis and change is kept here, with what was changed and a way to undo it." /> : o.sessions.map((s) => (
            <button key={s.id} type="button" onClick={() => setPast(s.id)} className="flex w-full flex-wrap items-center gap-3 rounded-2xl border bg-card p-3 text-left hover:bg-muted/50">
              <Badge variant={STATUS[s.status]?.variant ?? "muted"}>{STATUS[s.status]?.label ?? s.status}</Badge>
              <span className="min-w-0 flex-1 truncate text-sm font-semibold">{s.title}</span>
              <span className="text-xs text-muted-foreground">{s.changed ? `${s.changed} file${s.changed === 1 ? "" : "s"} · ` : ""}{s.costUsd ? `$${s.costUsd.toFixed(2)} · ` : ""}{s.by} · {ago(s.updatedAt)}</span>
            </button>
          ))}
        </TabsContent>

        <TabsContent value="credits"><Credits /></TabsContent>
        <TabsContent value="settings"><SettingsTab o={o} reload={reload} /></TabsContent>
      </Tabs>

      {inspect && <ErrorInspector error={inspect} sessionId={inspect.sessionId} onClose={() => { setInspect(null); reload(); }} />}
      {past && (
        <Dialog open onOpenChange={(v) => { if (!v) { setPast(null); reload(); } }}>
          <DialogContent wide className="max-w-4xl" title="Code Fixer" description="What was asked, what was done, and what changed."><FixerWork id={past} onChange={reload} /></DialogContent>
        </Dialog>
      )}
    </>
  );
}

export default function Page() {
  return <React.Suspense fallback={<LoadingBlock rows={5} />}><FixerPage /></React.Suspense>;
}
