"use client";
import * as React from "react";
import { toast } from "sonner";
import { FileSpreadsheet, FileText, Loader2, Sparkles, Trash2, UploadCloud } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { api } from "@/lib/api";
import { cn } from "@/lib/utils";
import type { BriefDoc } from "./types";

/** Lead / CRM sheets are stored under "leads" (an older upload may carry "sales"). */
const isLeadKind = (k: string) => k === "leads" || k === "sales";

/**
 * Upload to the existing `/api/documents` (multipart: file, kind, c). Brief documents are read and analysed on upload;
 * the lead / CRM sheet is stored and read by the ingest stage when the data is refreshed.
 */
export function Uploader({ kind, campaignReady, ensure, docs, loading, onChange, accept, title, body }: {
  kind: "brief" | "leads"; campaignReady: boolean; ensure: () => Promise<string | null>; docs: BriefDoc[]; loading?: boolean; onChange: (campaignId?: string) => void; accept: string; title: string; body: string;
}) {
  const [busy, setBusy] = React.useState<string | null>(null);
  const [over, setOver] = React.useState(false);
  const [again, setAgain] = React.useState<string | null>(null);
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
        const doc = j.document as BriefDoc;
        if (kind === "leads" && !isLeadKind(doc.kind)) {
          // The server filed the sheet as something else: say so and take it back out, rather than leave a lead sheet among the brief documents.
          await api.del(`/api/documents/${doc.id}`).catch(() => {});
          throw new Error(`${file.name}: the server did not store this as a lead sheet (it filed it as "${doc.kind}"), so it was removed. Nothing was added to the brief.`);
        }
        if (doc.status === "error") toast.error(`${file.name}: ${doc.error ?? "could not be read"}`);
        else toast.success(kind === "brief" ? `${file.name} read and stored` : `${file.name} stored — the ingest stage reads it when the data is refreshed`);
      } catch (e) {
        toast.error((e as Error).message, { duration: 9000 });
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
  async function reread(d: BriefDoc) {
    setAgain(d.id);
    try {
      const j = await api.post<{ document: BriefDoc }>(`/api/documents/${d.id}`, {});
      if (j.document.analysis?.mode === "model") toast.success(`${d.filename} read and analysed`);
      else toast.error(`${d.filename} could not be read by the model`, { description: String(j.document.analysis?.reading_note ?? "") });
      onChange();
    } catch (e) {
      toast.error((e as Error).message);
    }
    setAgain(null);
  }

  const mine = docs.filter((d) => (kind === "leads" ? isLeadKind(d.kind) : d.kind === "brief"));
  return (
    <div className="space-y-3">
      <button type="button" onClick={() => ref.current?.click()} onDragOver={(e) => { e.preventDefault(); setOver(true); }} onDragLeave={() => setOver(false)}
        onDrop={(e) => { e.preventDefault(); setOver(false); if (e.dataTransfer.files.length) void send(e.dataTransfer.files); }}
        className={cn("flex w-full flex-col items-center gap-2 rounded-2xl border-2 border-dashed px-4 py-7 text-center transition", over ? "border-primary bg-secondary/60" : "hover:border-primary/60 hover:bg-muted/50")}>
        {busy ? <Loader2 className="size-7 animate-spin text-primary" /> : <UploadCloud className="size-7 text-primary" />}
        <span className="font-display font-semibold">{busy ? `Reading ${busy}…` : title}</span>
        <span className="max-w-md text-xs text-muted-foreground">{busy ? (kind === "brief" ? "Extracting the text and digesting it." : "Storing the sheet for the ingest stage.") : body}</span>
        {!campaignReady && !busy && <span className="text-[11px] text-muted-foreground">The brief is saved as a draft when you upload.</span>}
      </button>
      <input ref={ref} type="file" accept={accept} multiple={kind === "brief"} hidden onChange={(e) => { if (e.target.files?.length) void send(e.target.files); e.target.value = ""; }} />
      {loading && mine.length === 0 && <div className="skeleton h-14 rounded-xl" aria-busy="true" aria-label="Loading documents" />}
      {!loading && campaignReady && mine.length === 0 && <p className="text-center text-xs text-muted-foreground">{kind === "brief" ? "No documents uploaded for this brief yet." : "No lead sheet uploaded — lead-quality indices will say so rather than guess."}</p>}
      {mine.map((d) => {
        const a = d.analysis ?? {};
        const facts = Array.isArray(a.key_facts) ? (a.key_facts as unknown[]).filter((x): x is string => typeof x === "string").slice(0, 4) : [];
        return (
          <div key={d.id} className="rounded-xl border bg-muted/30 p-3">
            <div className="flex items-start gap-3">
              {kind === "leads" ? <FileSpreadsheet className="mt-0.5 size-5 shrink-0 text-[var(--m-plan)]" /> : <FileText className="mt-0.5 size-5 shrink-0 text-[var(--m-brief)]" />}
              <div className="min-w-0 flex-1">
                <p className="flex flex-wrap items-center gap-2 text-sm font-semibold">
                  <span className="truncate">{d.filename}</span>
                  <Badge variant={d.status === "analysed" ? "success" : d.status === "error" ? "danger" : "muted"}>{d.status === "analysed" ? (a.mode === "model" ? "Analysed" : kind === "leads" ? "Stored" : "Text extracted") : d.status}</Badge>
                  {typeof a.doc_type === "string" && <Badge variant="outline">{a.doc_type}</Badge>}
                  <span className="text-[11px] font-normal text-muted-foreground tabular">{d.size >= 1048576 ? `${(d.size / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(d.size / 1024))} KB`}</span>
                </p>
                {d.error && <p className="mt-1 text-xs text-destructive">{d.error}</p>}
                {kind === "brief" && typeof a.summary === "string" && <p className="mt-1 text-[13px] leading-relaxed text-muted-foreground">{a.summary}</p>}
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
