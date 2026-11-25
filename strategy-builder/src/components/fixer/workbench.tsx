"use client";
import * as React from "react";
import { toast } from "sonner";
import {
  AlertTriangle, Check, CheckCircle2, ChevronRight, CircleDot, Eye, FileCode2, FilePlus2, FileX2, Loader2, PencilLine, Rocket, RotateCcw, Search, Send, Square, TerminalSquare, Trash2, Undo2, User, Wrench,
} from "lucide-react";
import { api } from "@/lib/api";
import { cn } from "@/lib/utils";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/form";
import { Markdown } from "@/components/markdown";

/** One piece of Code Fixer work, start to finish: understand → change → review → go live. Used in the pop-up and on the page. */

type Changed = { path: string; status: "added" | "modified" | "deleted"; added: number; removed: number };
export type FixSession = {
  id: string; title: string; kind: string; request: string; status: string; summary: string; note: string | null; changed: Changed[];
  snapshot: string | null; commit: string | null; costUsd: number; turns: number; model: string; by: string; createdAt: string; updatedAt: string;
};
type Ev = { t: string; kind: "say" | "tool" | "result" | "user" | "note" | "error"; text: string; tool?: string; file?: string; ok?: boolean };
type Deploy = { state: string; step: string; steps: { name: string; ok: boolean | null; detail?: string }[]; error: string | null; log?: string };
type View = { session: FixSession; events: Ev[]; next: number; running: boolean; deploy: Deploy | null };

const ACTIVE = ["diagnosing", "working", "deploying"];
const STEPS = [
  { key: "understand", label: "Understand", on: ["diagnosing", "diagnosed", "answered", "stopped", "failed"] },
  { key: "change", label: "Change the code", on: ["working"] },
  { key: "review", label: "Review", on: ["review", "discarded"] },
  { key: "live", label: "Go live", on: ["deploying", "live", "rolled_back"] },
];
export const STATUS: Record<string, { label: string; variant: "info" | "warning" | "success" | "danger" | "muted" | "default" }> = {
  diagnosing: { label: "Looking into it", variant: "info" }, diagnosed: { label: "Diagnosis ready", variant: "warning" }, working: { label: "Changing the code", variant: "info" },
  review: { label: "Waiting for your review", variant: "warning" }, deploying: { label: "Going live", variant: "info" }, live: { label: "Live", variant: "success" },
  failed: { label: "Stopped with an error", variant: "danger" }, stopped: { label: "Stopped", variant: "muted" }, discarded: { label: "Discarded", variant: "muted" },
  rolled_back: { label: "Rolled back", variant: "muted" }, answered: { label: "Answered", variant: "success" },
};

function ToolIcon({ tool }: { tool?: string }) {
  const I = tool === "Read" ? Eye : tool === "Edit" || tool === "MultiEdit" ? PencilLine : tool === "Write" ? FilePlus2 : tool === "Bash" ? TerminalSquare : Search;
  return <I className="size-3.5 shrink-0" />;
}

function Feed({ events, active }: { events: Ev[]; active: boolean }) {
  const end = React.useRef<HTMLDivElement>(null);
  const box = React.useRef<HTMLDivElement>(null);
  const stick = React.useRef(true);
  React.useEffect(() => {
    if (stick.current) end.current?.scrollIntoView({ block: "nearest" });
  }, [events.length]);
  // Runs of small steps (reads, searches) fold into one line so the conversation stays readable.
  const rows: ({ type: "ev"; e: Ev } | { type: "steps"; list: Ev[] })[] = [];
  for (const e of events) {
    const small = e.kind === "tool" || (e.kind === "result" && e.ok !== false);
    const last = rows[rows.length - 1];
    if (small && last?.type === "steps") last.list.push(e);
    else if (small) rows.push({ type: "steps", list: [e] });
    else rows.push({ type: "ev", e });
  }
  return (
    <div ref={box} onScroll={() => { const b = box.current!; stick.current = b.scrollHeight - b.scrollTop - b.clientHeight < 80; }} className="max-h-[46vh] min-h-32 space-y-3 overflow-y-auto rounded-2xl border bg-muted/30 p-3 scrollbar-thin">
      {rows.map((r, i) => {
        if (r.type === "steps") return <Steps key={i} list={r.list} open={active && i === rows.length - 1} />;
        const e = r.e;
        if (e.kind === "user") return (
          <div key={i} className="flex justify-end gap-2">
            <div className="max-w-[85%] whitespace-pre-wrap rounded-2xl rounded-br-md bg-primary px-3.5 py-2 text-sm text-primary-foreground">{e.text}</div>
            <span className="grid size-7 shrink-0 place-items-center rounded-full bg-secondary"><User className="size-3.5" /></span>
          </div>
        );
        if (e.kind === "say") return (
          <div key={i} className="flex gap-2">
            <span className="grid size-7 shrink-0 place-items-center rounded-full" style={{ background: "color-mix(in oklab, var(--m-fixer) 16%, transparent)", color: "var(--m-fixer)" }}><Wrench className="size-3.5" /></span>
            <div className="min-w-0 max-w-[92%] rounded-2xl rounded-bl-md border bg-card px-3.5 py-2"><Markdown className="text-[13.5px]">{e.text}</Markdown></div>
          </div>
        );
        if (e.kind === "result") return (
          <div key={i} className="ml-9 rounded-xl border border-destructive/30 bg-destructive/5 px-3 py-2">
            <p className="flex items-center gap-1.5 text-xs font-semibold text-destructive"><AlertTriangle className="size-3.5" /> {e.tool === "Bash" ? "A command failed — the agent reads this and corrects course" : "A step was refused or failed"}</p>
            <pre className="mt-1 max-h-40 overflow-auto whitespace-pre-wrap font-mono text-[11px] text-muted-foreground">{e.text}</pre>
          </div>
        );
        return (
          <p key={i} className={cn("ml-9 flex items-start gap-1.5 text-xs", e.kind === "error" ? "font-semibold text-destructive" : "text-muted-foreground")}>
            {e.kind === "error" ? <AlertTriangle className="mt-0.5 size-3.5 shrink-0" /> : <CircleDot className="mt-0.5 size-3.5 shrink-0" />} <span className="whitespace-pre-wrap">{e.text}</span>
          </p>
        );
      })}
      {active && <p className="ml-9 flex items-center gap-2 text-xs font-medium text-muted-foreground"><Loader2 className="size-3.5 animate-spin" /> Working…</p>}
      <div ref={end} />
    </div>
  );
}

function Steps({ list, open: openDefault }: { list: Ev[]; open: boolean }) {
  const [open, setOpen] = React.useState<boolean | null>(null);
  const shown = open ?? openDefault;
  const tools = list.filter((e) => e.kind === "tool");
  const edits = tools.filter((e) => e.tool === "Edit" || e.tool === "Write").length, runs = tools.filter((e) => e.tool === "Bash").length;
  const label = [`${tools.length} step${tools.length === 1 ? "" : "s"}`, edits ? `${edits} edit${edits === 1 ? "" : "s"}` : "", runs ? `${runs} command${runs === 1 ? "" : "s"}` : ""].filter(Boolean).join(" · ");
  return (
    <div className="ml-9">
      <button type="button" onClick={() => setOpen(!shown)} className="flex items-center gap-1 text-xs font-semibold text-muted-foreground hover:text-foreground">
        <ChevronRight className={cn("size-3.5 transition-transform", shown && "rotate-90")} /> {label}{!shown && tools.length ? ` — ${tools[tools.length - 1].text.slice(0, 70)}` : ""}
      </button>
      {shown && (
        <ul className="mt-1 space-y-0.5 border-l pl-3">
          {list.map((e, i) => e.kind === "tool"
            ? <li key={i} className="flex items-start gap-1.5 text-xs text-muted-foreground"><span className="mt-0.5"><ToolIcon tool={e.tool} /></span><span className={cn("min-w-0 break-words", e.tool === "Bash" && "font-mono text-[11px]")}>{e.text}</span></li>
            : <li key={i}><pre className="max-h-28 overflow-auto whitespace-pre-wrap rounded-lg bg-muted px-2 py-1 font-mono text-[11px] text-muted-foreground">{e.text}</pre></li>)}
        </ul>
      )}
    </div>
  );
}

function DiffView({ id, file }: { id: string; file: string }) {
  const [text, setText] = React.useState<string | null>(null);
  React.useEffect(() => {
    api.get<{ diff: string }>(`/api/fixer/sessions/${id}/diff?file=${encodeURIComponent(file)}`).then((d) => setText(d.diff)).catch((e) => setText(`Could not load the changes: ${(e as Error).message}`));
  }, [id, file]);
  if (text === null) return <p className="p-3 text-xs text-muted-foreground"><Loader2 className="mr-1 inline size-3.5 animate-spin" /> Loading the changed lines…</p>;
  const lines = text.split("\n").filter((l) => !/^(diff --git|index |--- |\+\+\+ |new file mode|deleted file mode)/.test(l));
  return (
    <pre className="max-h-[40vh] overflow-auto rounded-b-xl bg-muted/40 p-2 font-mono text-[11.5px] leading-[1.5] scrollbar-thin">
      {lines.length ? lines.map((l, i) => (
        <div key={i} className={cn("whitespace-pre-wrap break-all px-1.5", l.startsWith("@@") ? "mt-1 text-sky-600 dark:text-sky-400" : l.startsWith("+") ? "bg-emerald-500/12 text-emerald-800 dark:text-emerald-200" : l.startsWith("-") ? "bg-rose-500/12 text-rose-800 dark:text-rose-200" : "text-muted-foreground")}>{l || " "}</div>
      )) : <span className="text-muted-foreground">No line changes (the file was only created, removed or is binary).</span>}
    </pre>
  );
}

function ChangedFiles({ id, files }: { id: string; files: Changed[] }) {
  const [open, setOpen] = React.useState<string | null>(null);
  return (
    <div className="space-y-1.5">
      {files.map((f) => {
        const I = f.status === "added" ? FilePlus2 : f.status === "deleted" ? FileX2 : FileCode2;
        return (
          <div key={f.path} className="overflow-hidden rounded-xl border bg-card">
            <button type="button" onClick={() => setOpen(open === f.path ? null : f.path)} className="flex w-full items-center gap-2 px-3 py-2 text-left hover:bg-muted/60">
              <ChevronRight className={cn("size-3.5 shrink-0 transition-transform", open === f.path && "rotate-90")} />
              <I className="size-4 shrink-0 text-muted-foreground" />
              <span className="min-w-0 flex-1 truncate font-mono text-xs">{f.path}</span>
              <Badge variant={f.status === "added" ? "success" : f.status === "deleted" ? "danger" : "muted"}>{f.status === "added" ? "new file" : f.status === "deleted" ? "removed" : "changed"}</Badge>
              <span className="font-mono text-[11px]"><span className="text-emerald-600">+{f.added}</span> <span className="text-rose-600">−{f.removed}</span></span>
            </button>
            {open === f.path && <DiffView id={id} file={f.path} />}
          </div>
        );
      })}
    </div>
  );
}

/** Keyed by the piece of work, so switching to another one starts from a clean slate. */
export function FixerWork(p: { id: string; onChange?: (s: FixSession) => void; compact?: boolean }) {
  return <Work key={p.id} {...p} />;
}

function Work({ id, onChange, compact }: { id: string; onChange?: (s: FixSession) => void; compact?: boolean }) {
  const [view, setView] = React.useState<View | null>(null);
  const [events, setEvents] = React.useState<Ev[]>([]);
  const [lost, setLost] = React.useState(false);
  const [busy, setBusy] = React.useState<string | null>(null);
  const [text, setText] = React.useState("");
  const [confirm, setConfirm] = React.useState<"discard" | "undo" | null>(null);
  const next = React.useRef(0);
  const status = view?.session.status ?? "diagnosing";
  const active = ACTIVE.includes(status);

  const load = React.useCallback(async () => {
    try {
      const v = await api.get<View>(`/api/fixer/sessions/${id}?from=${next.current}`);
      next.current = v.next;
      if (v.events.length) setEvents((e) => [...e, ...v.events]);
      setView((old) => { if (old?.session.status !== v.session.status) onChange?.(v.session); return v; });
      setLost(false);
    } catch {
      setLost(true); // expected for a few seconds while the application restarts itself
    }
  }, [id, onChange]);
  React.useEffect(() => {
    void load();
  }, [load]);
  React.useEffect(() => {
    const t = setInterval(load, active || lost ? 1500 : 8000);
    return () => clearInterval(t);
  }, [load, active, lost]);

  async function act(action: string, extra: Record<string, unknown> = {}, label = action) {
    setBusy(label);
    try {
      await api.post(`/api/fixer/sessions/${id}`, { action, ...extra });
      await load();
    } catch (e) {
      toast.error((e as Error).message, { description: (e as { hint?: string }).hint });
    }
    setBusy(null);
    setConfirm(null);
  }
  const send = (mode: "look" | "work", message = text) => { if (message.trim()) { setText(""); void act("message", { text: message, mode }, `send-${mode}`); } };

  if (!view) return <p className="flex items-center gap-2 p-6 text-sm text-muted-foreground"><Loader2 className="size-4 animate-spin" /> {lost ? "Waiting for the application…" : "Opening…"}</p>;
  const s = view.session, d = view.deploy;
  const stepIx = STEPS.findIndex((x) => x.on.includes(status));
  return (
    <div className="space-y-4">
      {/* where we are */}
      <ol className="flex flex-wrap items-center gap-x-1 gap-y-2">
        {STEPS.map((x, i) => {
          const done = i < stepIx || status === "live", cur = i === stepIx && status !== "live";
          return (
            <li key={x.key} className="flex items-center gap-1">
              <span className={cn("flex items-center gap-1.5 rounded-full px-2.5 py-1 text-xs font-semibold", done ? "bg-emerald-500/12 text-emerald-700 dark:text-emerald-300" : cur ? "text-white" : "bg-muted text-muted-foreground")} style={cur ? { background: "var(--m-fixer)" } : undefined}>
                {done ? <Check className="size-3.5" /> : cur && active ? <Loader2 className="size-3.5 animate-spin" /> : <span className="grid size-4 place-items-center rounded-full border border-current text-[10px]">{i + 1}</span>} {x.label}
              </span>
              {i < STEPS.length - 1 && <ChevronRight className="size-3.5 text-muted-foreground" />}
            </li>
          );
        })}
        <li className="ml-auto flex items-center gap-2 text-[11px] text-muted-foreground">
          <Badge variant={STATUS[status]?.variant ?? "muted"}>{STATUS[status]?.label ?? status}</Badge>
          {s.costUsd > 0 && <span title="What this piece of work has cost in model usage so far">${s.costUsd.toFixed(2)}</span>}
        </li>
      </ol>

      {lost && <p className="rounded-xl border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-xs font-medium text-amber-800 dark:text-amber-200"><Loader2 className="mr-1 inline size-3.5 animate-spin" /> The application is restarting — this reconnects by itself in a few seconds.</p>}
      {!compact && <p className="text-sm font-semibold">{s.title}</p>}

      <Feed events={events} active={status === "diagnosing" || status === "working"} />

      {s.note && s.note !== "undo" && status !== "deploying" && (
        <div className={cn("rounded-xl border px-3 py-2 text-sm", status === "failed" || status === "rolled_back" || (status === "review" && /fail|error/i.test(s.note)) ? "border-destructive/30 bg-destructive/5" : "bg-muted/40")}>
          <p className="whitespace-pre-wrap text-[13px]">{s.note.length > 900 ? `${s.note.slice(0, 900)}…` : s.note}</p>
        </div>
      )}

      {/* what happens next, by state */}
      {(status === "diagnosing" || status === "working") && (
        <div className="flex items-center justify-between gap-3 rounded-xl border bg-card px-3 py-2">
          <p className="text-sm text-muted-foreground">{status === "working" ? "The developer agent is changing the code and checking its work. Nothing goes live until you approve it." : "The developer agent is reading the code to find the cause. It cannot change anything in this step."}</p>
          <Button size="sm" variant="outline" loading={busy === "stop"} onClick={() => act("stop")}><Square /> Stop</Button>
        </div>
      )}

      {status === "diagnosed" && (
        <div className="flex flex-wrap items-center gap-2 rounded-xl border bg-card p-3">
          <p className="mr-auto text-sm"><b>The diagnosis is above.</b> <span className="text-muted-foreground">If the fix it proposes looks right, let it make the change — you still review it before anything goes live.</span></p>
          <Button variant="brand" loading={busy === "send-work"} onClick={() => send("work", "Go ahead and make the fix you described. Keep it as small as it can be, then check it.")}><Wrench /> Fix it</Button>
        </div>
      )}

      {(status === "review" || status === "live" || status === "deploying") && s.changed.length > 0 && (
        <div className="space-y-2">
          <p className="text-xs font-bold uppercase tracking-wider text-muted-foreground">{s.changed.length} file{s.changed.length === 1 ? "" : "s"} changed · <span className="text-emerald-600">+{s.changed.reduce((a, f) => a + f.added, 0)}</span> <span className="text-rose-600">−{s.changed.reduce((a, f) => a + f.removed, 0)}</span> lines</p>
          <ChangedFiles id={s.id} files={s.changed} />
        </div>
      )}

      {status === "review" && (
        <div className="rounded-xl border bg-card p-3">
          {confirm === "discard" ? (
            <div className="flex flex-wrap items-center gap-2">
              <p className="mr-auto text-sm">Discard these changes? The code goes back exactly to how it was before this piece of work.</p>
              <Button size="sm" variant="outline" onClick={() => setConfirm(null)}>Keep them</Button>
              <Button size="sm" variant="destructive" loading={busy === "discard"} onClick={() => act("discard")}><Trash2 /> Discard</Button>
            </div>
          ) : (
            <div className="flex flex-wrap items-center gap-2">
              <p className="mr-auto max-w-xl text-sm"><b>Review the changes.</b> <span className="text-muted-foreground">Going live type-checks, builds and restarts the application (about two minutes, a few seconds offline). If it does not come back healthy, it rolls back by itself.</span></p>
              <Button size="sm" variant="outline" onClick={() => setConfirm("discard")}><Trash2 /> Discard</Button>
              <Button variant="brand" loading={busy === "deploy"} onClick={() => act("deploy")}><Rocket /> Go live</Button>
            </div>
          )}
        </div>
      )}

      {(status === "deploying" || (d && (status === "live" || status === "rolled_back" || /Going live|build|type check/i.test(s.note ?? "")))) && d && (
        <div className="rounded-xl border bg-card p-3">
          <p className="mb-2 text-xs font-bold uppercase tracking-wider text-muted-foreground">Going live</p>
          <ul className="space-y-1">
            {d.steps.map((x, i) => (
              <li key={i} className="flex items-start gap-2 text-sm">
                {x.ok === null ? <Loader2 className="mt-0.5 size-4 animate-spin text-sky-500" /> : x.ok ? <CheckCircle2 className="mt-0.5 size-4 text-emerald-500" /> : <AlertTriangle className="mt-0.5 size-4 text-destructive" />}
                <span className={cn(x.ok === false && "font-semibold")}>{x.name}</span>
              </li>
            ))}
          </ul>
          {d.state === "failed" && status === "review" && (
            <div className="mt-3 flex flex-wrap items-center gap-2 border-t pt-3">
              <p className="mr-auto text-sm text-muted-foreground">The running application was not harmed. The developer agent can read this failure and correct its change.</p>
              <Button size="sm" loading={busy === "send-work"} onClick={() => send("work", `Going live failed. Correct your change so this passes, then re-check with the type checker.\n\n<failure>\n${(d.error ?? "").slice(0, 3500)}\n</failure>`)}><Wrench /> Let it fix this</Button>
            </div>
          )}
        </div>
      )}

      {status === "live" && (
        <div className="flex flex-wrap items-center gap-2 rounded-xl border border-emerald-500/30 bg-emerald-500/8 p-3">
          {confirm === "undo" ? (
            <>
              <p className="mr-auto text-sm">Undo this change? The files it touched go back as they were, then the application rebuilds and restarts.</p>
              <Button size="sm" variant="outline" onClick={() => setConfirm(null)}>Keep it</Button>
              <Button size="sm" variant="destructive" loading={busy === "undo"} onClick={() => act("undo")}><Undo2 /> Undo</Button>
            </>
          ) : (
            <>
              <p className="mr-auto flex items-center gap-2 text-sm font-semibold"><CheckCircle2 className="size-4 text-emerald-600" /> This change is live in the application.</p>
              <Button size="sm" variant="outline" onClick={() => setConfirm("undo")}><Undo2 /> Undo this change</Button>
            </>
          )}
        </div>
      )}

      {/* follow-up */}
      {!active && (
        <div className="rounded-xl border bg-card p-2">
          <Textarea value={text} onChange={(e) => setText(e.target.value)} rows={2} placeholder={status === "review" ? "Ask for an adjustment before it goes live — e.g. “also handle the empty case”, “make the button say Save”…" : status === "live" ? "Ask for a follow-up change, or a question about what was done…" : "Reply, ask a question, or say what to do next…"}
            className="resize-none border-0 bg-transparent shadow-none focus-visible:ring-0" onKeyDown={(e) => { if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) send("work"); }} />
          <div className="flex flex-wrap items-center justify-end gap-2 px-1 pb-1">
            <span className="mr-auto pl-2 text-[11px] text-muted-foreground">The agent remembers this whole conversation.</span>
            <Button size="sm" variant="outline" disabled={!text.trim()} loading={busy === "send-look"} onClick={() => send("look")} title="It reads the code and answers. It cannot change anything."><Eye /> Just answer</Button>
            <Button size="sm" disabled={!text.trim()} loading={busy === "send-work"} onClick={() => send("work")} title="It may change code. You review before anything goes live."><Send /> {status === "review" ? "Adjust the change" : "Do it"}</Button>
          </div>
        </div>
      )}
      {(status === "failed" || status === "stopped") && !text && (
        <button type="button" onClick={() => send("work", "Continue from where you stopped.")} className="flex items-center gap-1.5 text-xs font-semibold text-primary hover:underline"><RotateCcw className="size-3.5" /> Continue from where it stopped</button>
      )}
    </div>
  );
}
