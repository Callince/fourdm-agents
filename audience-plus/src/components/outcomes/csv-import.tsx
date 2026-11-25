"use client";
import * as React from "react";
import { CheckCircle2, FileSpreadsheet, Search, Upload, X } from "lucide-react";
import { toast } from "sonner";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Select } from "@/components/ui/form";
import { Progress } from "@/components/ui/progress";
import { EmptyState, ErrorState } from "@/components/ui/states";
import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/table";
import { api, type ApiClientError } from "@/lib/api";
import { cn, fmt } from "@/lib/utils";
import { FIELDS, FIELD_LABEL, autoMap, parseCsv, toRow, type Field, type Mapping } from "./csv";
import type { BatchSummary, RowResult } from "./types";

const CHUNK = 500;
const MAX_ROWS = 10_000;
const MAX_BYTES = 5 * 1024 * 1024;
const RESULT_VARIANT: Record<RowResult["result"], "success" | "warning" | "muted" | "danger"> = { matched: "success", unmatched: "warning", duplicate: "muted", invalid: "danger", error: "danger" };

type Parsed = { name: string; headers: string[]; rows: string[][] };
const emptySummary = (): BatchSummary => ({ received: 0, matched: 0, unmatched: 0, duplicate: 0, invalid: 0, error: 0, retrain: null });

async function runChunks(rows: Record<string, string>[], dryRun: boolean, filename: string, onProgress: (done: number) => void) {
  const summary = emptySummary();
  const results: RowResult[] = [];
  for (let i = 0; i < rows.length; i += CHUNK) {
    const r = await api.post<{ summary: BatchSummary; results: RowResult[] }>("/api/outcomes/import", { rows: rows.slice(i, i + CHUNK), dryRun, filename });
    for (const k of ["received", "matched", "unmatched", "duplicate", "invalid", "error"] as const) summary[k] += r.summary[k];
    summary.retrain = r.summary.retrain ?? summary.retrain;
    results.push(...r.results.map((x) => ({ ...x, index: x.index + i })));
    onProgress(Math.min(rows.length, i + CHUNK));
  }
  return { summary, results };
}

export function CsvImport({ onImported, canImport }: { onImported: () => void; canImport: boolean }) {
  const [file, setFile] = React.useState<Parsed | null>(null);
  const [map, setMap] = React.useState<Mapping>({});
  const [check, setCheck] = React.useState<{ summary: BatchSummary; results: RowResult[] } | null>(null);
  const [done, setDone] = React.useState<BatchSummary | null>(null);
  const [progress, setProgress] = React.useState<{ label: string; n: number; of: number } | null>(null);
  const [err, setErr] = React.useState<ApiClientError | Error | null>(null);
  const input = React.useRef<HTMLInputElement>(null);

  const mapped = React.useMemo(() => (file ? file.rows.map((r) => toRow(r, map)) : []), [file, map]);
  const hasKey = map.lead_id != null || map.phone != null || map.email != null;
  const ready = !!file && map.status != null && hasKey;

  async function pick(f: File | undefined) {
    setErr(null); setCheck(null); setDone(null);
    if (!f) return;
    if (f.size > MAX_BYTES) return setErr(new Error(`That file is ${fmt(f.size / 1048576, 1)} MB — split it into files under 5 MB.`));
    const cells = parseCsv(await f.text());
    if (cells.length < 2) return setErr(new Error("No rows found — the first line must be the column names."));
    if (cells.length - 1 > MAX_ROWS) return setErr(new Error(`That file has ${fmt(cells.length - 1)} rows — import at most ${fmt(MAX_ROWS)} at a time.`));
    const headers = cells[0].map((h, i) => h.trim() || `Column ${i + 1}`);
    setFile({ name: f.name, headers, rows: cells.slice(1) });
    setMap(autoMap(headers));
  }

  async function run(dryRun: boolean) {
    if (!file) return;
    setErr(null);
    setProgress({ label: dryRun ? "Matching" : "Importing", n: 0, of: mapped.length });
    try {
      const r = await runChunks(mapped, dryRun, file.name, (n) => setProgress({ label: dryRun ? "Matching" : "Importing", n, of: mapped.length }));
      if (dryRun) setCheck(r);
      else {
        setDone(r.summary);
        setCheck(r);
        toast.success(`${r.summary.matched} outcomes recorded`, { description: r.summary.unmatched ? `${r.summary.unmatched} went to the inbox for manual matching.` : undefined });
        onImported();
      }
    } catch (e) {
      setErr(e as ApiClientError);
    } finally {
      setProgress(null);
    }
  }

  function reset() {
    setFile(null); setMap({}); setCheck(null); setDone(null); setErr(null);
    if (input.current) input.current.value = "";
  }

  const byIndex = new Map((check?.results ?? []).map((r) => [r.index, r]));
  const shownFields = FIELDS.filter((f) => map[f] != null);

  return (
    <Card>
      <CardHeader className="flex flex-row flex-wrap items-start justify-between gap-3">
        <div>
          <CardTitle className="flex items-center gap-2"><FileSpreadsheet className="size-4 text-m-leads" />Import outcomes from a spreadsheet</CardTitle>
          <CardDescription>Export sales and lost enquiries from your DMS as CSV. Nothing is saved until you press Import; re-importing the same file changes nothing.</CardDescription>
        </div>
        {file && <Button size="sm" variant="ghost" onClick={reset}><X />Start over</Button>}
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        {!canImport && <p className="text-sm text-muted-foreground">You need the dealer ops or analyst role to import outcomes.</p>}
        {!file && canImport && (
          <label
            className="flex cursor-pointer flex-col items-center gap-2 rounded-2xl border border-dashed px-6 py-10 text-center hover:bg-muted/40"
            onDragOver={(e) => e.preventDefault()}
            onDrop={(e) => { e.preventDefault(); void pick(e.dataTransfer.files?.[0]); }}
          >
            <Upload className="size-6 text-muted-foreground" />
            <span className="font-semibold">Choose a CSV file or drop it here</span>
            <span className="text-sm text-muted-foreground">Needs a won/lost column and a phone, email or lead id column. Dates like 12/09/2026 are read as day/month.</span>
            <input ref={input} type="file" accept=".csv,text/csv,.tsv,text/tab-separated-values" className="sr-only" onChange={(e) => void pick(e.target.files?.[0])} />
          </label>
        )}
        {err && <ErrorState error={err} />}

        {file && (
          <>
            <div>
              <p className="mb-2 text-sm font-semibold">{file.name} · {fmt(file.rows.length)} rows — check the columns</p>
              <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
                {FIELDS.map((f: Field) => (
                  <label key={f} className="flex items-center justify-between gap-2 rounded-xl border px-3 py-2 text-sm">
                    <span className={cn("shrink-0", (f === "status" || (!hasKey && ["lead_id", "phone", "email"].includes(f))) && "font-semibold")}>
                      {FIELD_LABEL[f]}{f === "status" && <span className="text-rose-600"> *</span>}
                    </span>
                    <Select className="h-8 max-w-[55%] text-xs" value={map[f] ?? ""} onChange={(e) => { setCheck(null); setMap({ ...map, [f]: e.target.value === "" ? undefined : Number(e.target.value) }); }}>
                      <option value="">— not in file —</option>
                      {file.headers.map((h, i) => <option key={i} value={i}>{h}</option>)}
                    </Select>
                  </label>
                ))}
              </div>
              {!ready && <p className="mt-2 text-sm text-amber-700 dark:text-amber-300">Pick the won/lost column and at least one of phone, email or lead id.</p>}
              {map.external_id == null && <p className="mt-1 text-xs text-muted-foreground">No deal id column — each row gets an id from its contents, so importing the same file twice is still safe.</p>}
            </div>

            <div>
              <p className="mb-2 text-sm font-semibold">Preview (first 20 rows)</p>
              {shownFields.length === 0 ? (
                <EmptyState icon={Search} title="No columns matched yet" body="Pick which column holds each field above." />
              ) : (
                <div className="overflow-x-auto rounded-xl border">
                  <Table>
                    <THead><TR><TH>#</TH>{shownFields.map((f) => <TH key={f}>{FIELD_LABEL[f]}</TH>)}{check && <TH>Match</TH>}</TR></THead>
                    <TBody>
                      {mapped.slice(0, 20).map((r, i) => {
                        const res = byIndex.get(i);
                        return (
                          <TR key={i}>
                            <TD className="tabular text-muted-foreground">{i + 1}</TD>
                            {shownFields.map((f) => <TD key={f} className={cn("max-w-44 truncate text-xs", f === "status" && !["won", "lost"].includes(r[f] ?? "") && "text-rose-600")}>{r[f] ?? ""}</TD>)}
                            {check && (
                              <TD>
                                {res ? <span title={res.message}><Badge variant={RESULT_VARIANT[res.result]}>{res.result}{res.matchedBy ? ` · ${res.matchedBy}` : ""}</Badge></span> : null}
                                {res?.message && res.result !== "matched" && <p className="mt-0.5 max-w-56 truncate text-[11px] text-muted-foreground">{res.message}</p>}
                              </TD>
                            )}
                          </TR>
                        );
                      })}
                    </TBody>
                  </Table>
                </div>
              )}
            </div>

            {progress && (
              <div>
                <div className="mb-1 flex justify-between text-xs text-muted-foreground"><span>{progress.label}…</span><span className="tabular">{fmt(progress.n)}/{fmt(progress.of)}</span></div>
                <Progress value={(progress.n / Math.max(1, progress.of)) * 100} color="var(--m-leads)" />
              </div>
            )}

            {check && (
              <div className={cn("rounded-2xl border p-4", done ? "border-emerald-500/40 bg-emerald-500/5" : "bg-muted/30")}>
                <p className="flex items-center gap-2 font-semibold">{done && <CheckCircle2 className="size-4 text-emerald-600" />}{done ? "Imported" : "Match check — nothing saved yet"}</p>
                <div className="mt-2 flex flex-wrap gap-2 text-sm">
                  <Badge variant="success">{check.summary.matched} {done ? "recorded" : "will be recorded"}</Badge>
                  <Badge variant="warning">{check.summary.unmatched} no matching lead → inbox</Badge>
                  <Badge variant="muted">{check.summary.duplicate} already imported</Badge>
                  <Badge variant="danger">{check.summary.invalid + check.summary.error} invalid</Badge>
                </div>
                {done?.retrain === "scheduled" && <p className="mt-2 text-sm text-muted-foreground">The scoring model is retraining on the new outcomes.</p>}
              </div>
            )}

            {!done && (
              <div className="flex flex-wrap gap-2">
                <Button variant="outline" disabled={!ready || !!progress} onClick={() => run(true)}><Search />Check matches</Button>
                <Button disabled={!ready || !check || !!progress || check.summary.matched + check.summary.unmatched === 0} loading={progress?.label === "Importing"} onClick={() => run(false)}>
                  <Upload />Import {check ? fmt(check.summary.matched + check.summary.unmatched) : ""} outcomes
                </Button>
              </div>
            )}
          </>
        )}
      </CardContent>
    </Card>
  );
}
