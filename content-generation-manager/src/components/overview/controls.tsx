"use client";
import * as React from "react";
import { toast } from "sonner";
import { Check, FileSpreadsheet, FileText, Loader2, Plus, Sparkles, Trash2, UploadCloud, X } from "lucide-react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input, Select, Textarea } from "@/components/ui/form";
import { api } from "@/lib/api";
import { cn } from "@/lib/utils";

export type Doc = { id: string; kind: string; filename: string; size: number; status: string; analysis: Record<string, unknown> | null; error: string | null; created_at?: string };
export type SeedRow = { keyword: string; volume: string; type: "" | "primary" | "secondary" | "long_tail" };
export type UploadKind = "brief" | "brand" | "keywords";

type IconType = React.ComponentType<{ className?: string; style?: React.CSSProperties }>;

export function Section({ letter, icon: Icon, title, hint, accent = "var(--m-overview)", children, className, id }: { letter: string; icon: IconType; title: string; hint?: React.ReactNode; accent?: string; children: React.ReactNode; className?: string; id?: string }) {
  return (
    <Card id={id} className={cn("animate-fade-up scroll-mt-24", className)}>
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

/** Free-text chips: Enter or a comma adds one; whatever is left in the box is added when the box loses focus. */
export function ChipInput({ id, label, value, onChange, placeholder, max = 30, invalid }: { id?: string; label: string; value: string[]; onChange: (v: string[]) => void; placeholder?: string; max?: number; invalid?: boolean }) {
  const [text, setText] = React.useState("");
  const add = (raw: string) => {
    const parts = raw.split(/[,\n]+/).map((x) => x.trim()).filter(Boolean);
    if (!parts.length) return;
    const have = new Set(value.map((x) => x.toLowerCase()));
    const next = [...value];
    for (const p of parts) if (!have.has(p.toLowerCase()) && next.length < max) { have.add(p.toLowerCase()); next.push(p); }
    onChange(next);
    setText("");
  };
  return (
    <div className={cn("flex min-h-10 w-full flex-wrap items-center gap-1.5 rounded-xl border border-input bg-card px-2 py-1.5 shadow-xs focus-within:border-ring focus-within:ring-2 focus-within:ring-ring/40", invalid && "border-destructive")}>
      {value.map((v) => (
        <span key={v} className="inline-flex max-w-full items-center gap-1 rounded-lg bg-secondary px-2 py-1 text-xs font-semibold text-secondary-foreground">
          <span className="truncate">{v}</span>
          <button type="button" onClick={() => onChange(value.filter((x) => x !== v))} className="rounded p-0.5 hover:bg-background/60" aria-label={`Remove ${v}`}><X className="size-3" /></button>
        </span>
      ))}
      <input id={id} aria-label={label} aria-invalid={invalid || undefined} value={text} disabled={value.length >= max}
        onChange={(e) => (/[,\n]/.test(e.target.value) ? add(e.target.value) : setText(e.target.value))}
        onKeyDown={(e) => {
          if (e.key === "Enter") { e.preventDefault(); add(text); }
          else if (e.key === "Backspace" && !text && value.length) onChange(value.slice(0, -1));
        }}
        onBlur={() => add(text)}
        onPaste={(e) => { const t = e.clipboardData.getData("text"); if (/[,\n]/.test(t)) { e.preventDefault(); add(t); } }}
        placeholder={value.length >= max ? `Limit of ${max} reached` : value.length ? "Add another" : placeholder}
        className="h-7 min-w-[140px] flex-1 bg-transparent px-1 text-sm outline-none placeholder:text-muted-foreground/70" />
    </div>
  );
}

/** A group of tick boxes over a fixed list (page types, platforms, formats). */
export function CheckGrid({ id, legend, options, value, onChange, color = "var(--m-overview)", cols = "sm:grid-cols-2 lg:grid-cols-4" }: { id?: string; legend: string; options: readonly { key: string; label: string }[]; value: string[]; onChange: (v: string[]) => void; color?: string; cols?: string }) {
  return (
    <div id={id} role="group" aria-label={legend} className={cn("grid gap-2", cols)}>
      {options.map((o) => {
        const on = value.includes(o.key);
        return (
          <button type="button" key={o.key} role="checkbox" aria-checked={on} onClick={() => onChange(on ? value.filter((x) => x !== o.key) : [...value, o.key])}
            className={cn("flex items-center gap-2.5 rounded-xl border px-3 py-2 text-left text-sm font-semibold transition", on ? "border-transparent" : "hover:bg-muted/60")}
            style={on ? { background: `color-mix(in oklab, ${color} 13%, transparent)`, boxShadow: `inset 0 0 0 1.5px ${color}` } : undefined}>
            <span className={cn("grid size-[18px] shrink-0 place-items-center rounded-md border", on && "border-transparent text-white")} style={on ? { background: color } : undefined}>{on && <Check className="size-3" strokeWidth={3.5} />}</span>
            <span className="min-w-0">{o.label}</span>
          </button>
        );
      })}
    </div>
  );
}

const TYPE_LABEL: Record<Exclude<SeedRow["type"], "">, string> = { primary: "Primary", secondary: "Secondary", long_tail: "Long tail" };
export const MAX_SEEDS = 600;

/** Typed keywords: one row each, with an optional monthly volume and type; a pasted list becomes rows. */
export function KeywordEditor({ rows, onChange, error }: { rows: SeedRow[]; onChange: (r: SeedRow[]) => void; error?: string }) {
  const [paste, setPaste] = React.useState("");
  const [open, setOpen] = React.useState(false);
  const filled = rows.filter((r) => r.keyword.trim()).length;
  const patch = (i: number, p: Partial<SeedRow>) => onChange(rows.map((r, j) => (j === i ? { ...r, ...p } : r)));
  function addPasted() {
    const have = new Set(rows.map((r) => r.keyword.trim().toLowerCase()).filter(Boolean));
    const fresh: SeedRow[] = [];
    let skipped = 0;
    for (const k of paste.split(/[\n,;]+/).map((x) => x.trim().slice(0, 160)).filter(Boolean)) {
      if (have.has(k.toLowerCase())) { skipped++; continue; }
      have.add(k.toLowerCase());
      fresh.push({ keyword: k, volume: "", type: "" });
    }
    const kept = rows.filter((r) => r.keyword.trim());
    const room = Math.max(0, MAX_SEEDS - kept.length);
    onChange([...kept, ...fresh.slice(0, room)]);
    setPaste("");
    setOpen(false);
    const added = Math.min(fresh.length, room);
    if (added) toast.success(`${added} keyword${added === 1 ? "" : "s"} added${skipped ? ` · ${skipped} already in the list` : ""}`);
    else toast.message(fresh.length ? `The list is full (${MAX_SEEDS} keywords)` : "Nothing new to add");
  }
  return (
    <div id="f-keyword_seeds" className="space-y-3">
      {rows.length > 0 && (
        <div className="overflow-x-auto rounded-xl border">
          <table className="w-full min-w-[520px] text-sm">
            <thead className="bg-muted/50 text-left text-[11px] font-bold uppercase tracking-wider text-muted-foreground">
              <tr><th scope="col" className="px-3 py-2">Keyword</th><th scope="col" className="w-36 px-3 py-2">Monthly volume</th><th scope="col" className="w-40 px-3 py-2">Type</th><th scope="col" className="w-10 px-1 py-2"><span className="sr-only">Remove</span></th></tr>
            </thead>
            <tbody>
              {rows.map((r, i) => (
                <tr key={i} className="border-t">
                  <td className="px-2 py-1.5"><Input aria-label={`Keyword ${i + 1}`} value={r.keyword} maxLength={160} onChange={(e) => patch(i, { keyword: e.target.value })} placeholder="e.g. electric scooter price" className="h-9" /></td>
                  <td className="px-2 py-1.5"><Input aria-label={`Monthly volume of keyword ${i + 1}`} inputMode="numeric" value={r.volume} onChange={(e) => patch(i, { volume: e.target.value })} placeholder="Optional" className="h-9 tabular" /></td>
                  <td className="px-2 py-1.5">
                    <Select aria-label={`Type of keyword ${i + 1}`} value={r.type} onChange={(e) => patch(i, { type: e.target.value as SeedRow["type"] })} className="h-9">
                      <option value="">Not set</option>
                      {(Object.keys(TYPE_LABEL) as (keyof typeof TYPE_LABEL)[]).map((k) => <option key={k} value={k}>{TYPE_LABEL[k]}</option>)}
                    </Select>
                  </td>
                  <td className="px-1 py-1.5"><button type="button" onClick={() => onChange(rows.filter((_, j) => j !== i))} className="rounded-lg p-1.5 text-muted-foreground hover:bg-muted hover:text-destructive" aria-label={`Remove keyword ${i + 1}`}><Trash2 className="size-4" /></button></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {error && <p className="text-xs font-medium text-destructive">{error}</p>}
      <div className="flex flex-wrap items-center gap-2">
        <Button type="button" variant="outline" size="sm" disabled={rows.length >= MAX_SEEDS} onClick={() => onChange([...rows, { keyword: "", volume: "", type: "" }])}><Plus /> Add a keyword</Button>
        <Button type="button" variant="ghost" size="sm" aria-expanded={open} onClick={() => setOpen((o) => !o)}>Paste a list</Button>
        <span className="ml-auto text-xs tabular text-muted-foreground">{filled} keyword{filled === 1 ? "" : "s"} · up to {MAX_SEEDS}</span>
      </div>
      {open && (
        <div className="space-y-2 rounded-xl bg-muted/40 p-3">
          <Textarea aria-label="Paste a list of keywords" rows={4} value={paste} onChange={(e) => setPaste(e.target.value)} placeholder={"One keyword per line, or separated by commas\nelectric scooter\nelectric scooter price"} />
          <div className="flex gap-2"><Button type="button" size="sm" disabled={!paste.trim()} onClick={addPasted}>Add to the table</Button><Button type="button" size="sm" variant="ghost" onClick={() => { setOpen(false); setPaste(""); }}>Cancel</Button></div>
        </div>
      )}
    </div>
  );
}

const KIND_LABEL: Record<string, string> = { brief: "Brief document", brand: "Brand document", keywords: "Keyword file" };
export const UPLOAD_ACCEPT = ".docx,.xlsx,.pdf";
const size = (n: number) => (n >= 1048576 ? `${(n / 1048576).toFixed(1)} MB` : n >= 1024 ? `${Math.round(n / 1024)} KB` : `${n} B`);

/** Upload area for one kind of document, with the files of that kind listed under it. */
export function Uploader({ kind, campaignId, docs, onChange, title, body }: { kind: UploadKind; campaignId: string | undefined; docs: Doc[]; onChange: () => void; title: string; body: string }) {
  const [busy, setBusy] = React.useState<string | null>(null);
  const [over, setOver] = React.useState(false);
  const [again, setAgain] = React.useState<string | null>(null);
  const [removing, setRemoving] = React.useState<string | null>(null);
  const ref = React.useRef<HTMLInputElement>(null);
  const disabled = !campaignId;

  async function send(files: FileList | File[]) {
    if (!campaignId) return;
    const list = Array.from(files);
    for (const file of list) {
      setBusy(file.name);
      try {
        const fd = new FormData();
        fd.set("file", file);
        fd.set("kind", kind);
        fd.set("c", campaignId);
        const res = await fetch("/api/documents", { method: "POST", body: fd, credentials: "same-origin" });
        const j = await res.json().catch(() => null);
        if (!res.ok || !j?.document) throw new Error(j?.error?.message ? `${file.name}: ${j.error.message}${j.error.hint ? ` — ${j.error.hint}` : ""}` : `${file.name}: upload failed (HTTP ${res.status})`);
        const d = j.document as Doc;
        if (d.status === "error") toast.error(`${file.name}: ${d.error ?? "could not be read"}`);
        else if (kind === "keywords") toast.success(`${file.name} stored for the keyword analyser`);
        else toast.success(d.analysis?.mode === "model" ? `${file.name} read and analysed` : `${file.name} stored — its text was extracted`);
      } catch (e) {
        toast.error((e as Error).message);
      }
    }
    setBusy(null);
    onChange();
  }
  async function remove(d: Doc) {
    setRemoving(d.id);
    try {
      await api.del(`/api/documents/${d.id}`);
      toast.success(`${d.filename} removed`);
      onChange();
    } catch (e) {
      toast.error((e as Error).message);
    }
    setRemoving(null);
  }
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
  const Icon = kind === "keywords" ? FileSpreadsheet : FileText;
  return (
    <div className="space-y-3">
      <button type="button" disabled={disabled || !!busy} onClick={() => ref.current?.click()}
        onDragOver={(e) => { e.preventDefault(); if (!disabled) setOver(true); }} onDragLeave={() => setOver(false)}
        onDrop={(e) => { e.preventDefault(); setOver(false); if (!disabled && !busy && e.dataTransfer.files.length) void send(e.dataTransfer.files); }}
        className={cn("flex w-full flex-col items-center gap-2 rounded-2xl border-2 border-dashed px-4 py-6 text-center transition", disabled ? "cursor-not-allowed opacity-60" : over ? "border-primary bg-secondary/60" : "hover:border-primary/60 hover:bg-muted/50")}>
        {busy ? <Loader2 className="size-7 animate-spin text-primary" /> : <UploadCloud className={cn("size-7", disabled ? "text-muted-foreground" : "text-primary")} />}
        <span className="font-display font-semibold">{busy ? `Reading ${busy}…` : title}</span>
        <span className="max-w-md text-xs text-muted-foreground">{disabled ? "Save the brief first, then upload files" : busy ? "This can take a minute for a long file." : body}</span>
      </button>
      <input ref={ref} type="file" accept={UPLOAD_ACCEPT} multiple hidden onChange={(e) => { if (e.target.files?.length) void send(e.target.files); e.target.value = ""; }} />
      {mine.map((d) => {
        const a = d.analysis ?? {};
        const facts = Array.isArray(a.key_facts) ? (a.key_facts as unknown[]).filter((x): x is string => typeof x === "string").slice(0, 4) : [];
        const failed = d.status === "error";
        return (
          <div key={d.id} className="rounded-xl border bg-muted/30 p-3">
            <div className="flex items-start gap-3">
              <Icon className="mt-0.5 size-5 shrink-0 text-[var(--m-overview)]" />
              <div className="min-w-0 flex-1">
                <p className="flex flex-wrap items-center gap-2 text-sm font-semibold">
                  <span className="truncate">{d.filename}</span>
                  <Badge variant="outline">{KIND_LABEL[d.kind] ?? d.kind}</Badge>
                  <Badge variant={d.status === "analysed" ? "success" : failed ? "danger" : "muted"}>{d.status === "analysed" ? (a.mode === "model" ? "Analysed" : kind === "keywords" ? "Stored" : "Text extracted") : failed ? "Failed" : d.status}</Badge>
                  {typeof a.doc_type === "string" && a.doc_type && <Badge variant="muted">{a.doc_type}</Badge>}
                  <span className="text-xs font-normal tabular text-muted-foreground">{size(d.size)}</span>
                </p>
                {d.error && <p className="mt-1 text-xs text-destructive">{d.error}</p>}
                {typeof a.summary === "string" && a.summary && <p className="mt-1 text-[13px] leading-relaxed text-muted-foreground">{a.summary}</p>}
                {facts.length > 0 && <ul className="mt-2 list-disc space-y-0.5 pl-4 text-xs text-muted-foreground marker:text-primary">{facts.map((f, i) => <li key={i}>{f}</li>)}</ul>}
                {typeof a.reading_note === "string" && <p className="mt-2 text-xs text-muted-foreground">{a.reading_note}</p>}
                {kind !== "keywords" && d.status === "analysed" && (a.mode !== "model" || typeof a.reading_note === "string") && (
                  <button type="button" disabled={again === d.id} onClick={() => reread(d)} className="mt-2 inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1 text-xs font-semibold hover:bg-muted disabled:opacity-60">
                    {again === d.id ? <Loader2 className="size-3.5 animate-spin" /> : <Sparkles className="size-3.5" />} {again === d.id ? "Reading…" : "Read again"}
                  </button>
                )}
              </div>
              <button type="button" disabled={removing === d.id} onClick={() => remove(d)} className="rounded-lg p-1.5 text-muted-foreground hover:bg-muted hover:text-destructive disabled:opacity-60" aria-label={`Remove ${d.filename}`}>
                {removing === d.id ? <Loader2 className="size-4 animate-spin" /> : <Trash2 className="size-4" />}
              </button>
            </div>
          </div>
        );
      })}
    </div>
  );
}
