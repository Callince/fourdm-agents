"use client";
import * as React from "react";
import { toast } from "sonner";
import { AlertTriangle, CheckCircle2, FileUp, Loader2, ShieldCheck, Upload } from "lucide-react";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Field, Input, Select } from "@/components/ui/form";
import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/table";
import { api, ApiClientError } from "@/lib/api";
import { fmtInt } from "@/lib/utils";
import { CUSTOMER_FIELDS, LEAD_FIELDS, autoMap, mappedKeys, missingRequired, parseCsv, toRow, type Mapping, type Spec } from "./csv-columns";

/**
 * CSV import: choose a file → the columns are matched for you → check the preview → dry run → import.
 * Parsing happens here, in the browser, so the file itself is never uploaded; only the mapped rows go.
 */

const MAX_ROWS = { customers: 10000, leads: 5000 } as const;

type Kind = "customers" | "leads";

type Summary = Record<string, number>;
type RowResult = { index: number; result: string; message?: string; activatable?: boolean; consentUnknown?: boolean; historical?: boolean };
type Outcome = { summary: Summary; results: RowResult[] };

const LABELS: Record<Kind, { title: string; description: string; endpoint: string }> = {
  customers: {
    title: "Import customers",
    description: "Contacts you already hold become visitors, identities and consent records — so segments and audience activation work with no tracking at all.",
    endpoint: "/api/ingest/import/customers",
  },
  leads: {
    title: "Import leads",
    description: "Enquiries go through the same intake as a web form: scored, deduped and routed to a dealer.",
    endpoint: "/api/ingest/import/leads",
  },
};

export function ImportDialog({ kind, open, onOpenChange, onDone }: { kind: Kind; open: boolean; onOpenChange: (o: boolean) => void; onDone?: () => void }) {
  const spec: Spec[] = kind === "customers" ? CUSTOMER_FIELDS : LEAD_FIELDS;
  const meta = LABELS[kind];
  const [filename, setFilename] = React.useState("");
  const [headers, setHeaders] = React.useState<string[]>([]);
  const [rows, setRows] = React.useState<string[][]>([]);
  const [mapping, setMapping] = React.useState<Mapping>({});
  const [basis, setBasis] = React.useState<"consent" | "legitimate_use">("consent");
  const [consentSource, setConsentSource] = React.useState("");
  const [preview, setPreview] = React.useState<Outcome | null>(null);
  const [done, setDone] = React.useState<Outcome | null>(null);
  const [busy, setBusy] = React.useState<null | "preview" | "import">(null);
  const [parseError, setParseError] = React.useState<string | null>(null);

  function reset() {
    setFilename(""); setHeaders([]); setRows([]); setMapping({}); setPreview(null); setDone(null); setParseError(null); setConsentSource("");
  }

  async function onFile(e: React.ChangeEvent<HTMLInputElement>) {
    const f = e.target.files?.[0];
    if (!f) return;
    setParseError(null); setPreview(null); setDone(null);
    try {
      const text = await f.text();
      const parsed = parseCsv(text);
      if (parsed.length < 2) {
        setParseError("That file has a header row but no data rows.");
        return;
      }
      const [head, ...body] = parsed;
      if (body.length > MAX_ROWS[kind]) {
        setParseError(`${fmtInt(body.length)} rows — the limit is ${fmtInt(MAX_ROWS[kind])} per import. Split the file.`);
        return;
      }
      setFilename(f.name);
      setHeaders(head);
      setRows(body);
      setMapping(autoMap(head, spec));
    } catch {
      setParseError("Couldn't read that file. It needs to be a CSV (comma, semicolon or tab separated).");
    }
  }

  const missing = missingRequired(mapping, spec);
  const payloadRows = React.useMemo(() => rows.map((r) => toRow(r, mapping, spec)), [rows, mapping, spec]);
  const canImport = !missing.length && !!rows.length && consentSource.trim().length >= 3;

  async function send(dryRun: boolean) {
    setBusy(dryRun ? "preview" : "import");
    try {
      const out = await api.post<Outcome>(meta.endpoint, {
        rows: payloadRows,
        mapped: mappedKeys(mapping),
        lawfulBasis: basis,
        consentSource: consentSource.trim(),
        dryRun,
        filename,
      });
      if (dryRun) setPreview(out);
      else {
        setDone(out);
        toast.success(`${fmtInt((out.summary.imported ?? 0) + (out.summary.merged ?? 0) + (out.summary.created ?? 0))} rows imported`);
        onDone?.();
      }
    } catch (err) {
      const e = err as ApiClientError;
      toast.error(e.message, { description: e.hint });
    } finally {
      setBusy(null);
    }
  }

  const shown = done ?? preview;

  return (
    <Dialog open={open} onOpenChange={(o) => { onOpenChange(o); if (!o) reset(); }}>
      <DialogContent wide title={meta.title} description={meta.description}>
        <div className="flex flex-col gap-5">
          {/* 1 — file */}
          <section>
            <p className="text-[11px] font-bold uppercase tracking-wider text-muted-foreground">Step 1 · Choose a file</p>
            <label className="mt-2 flex cursor-pointer items-center gap-3 rounded-xl border border-dashed p-4 hover:bg-muted">
              <FileUp className="size-5 shrink-0 text-muted-foreground" />
              <span className="min-w-0 text-sm">
                {filename ? <><span className="font-semibold">{filename}</span> · {fmtInt(rows.length)} rows</> : <>Pick a CSV export from your CRM, DMS or mailing list</>}
              </span>
              <input type="file" accept=".csv,text/csv,text/plain" className="sr-only" onChange={onFile} />
            </label>
            {parseError && (
              <p className="mt-2 flex items-start gap-2 rounded-xl bg-destructive/10 p-3 text-sm text-destructive">
                <AlertTriangle className="mt-0.5 size-4 shrink-0" />{parseError}
              </p>
            )}
          </section>

          {/* 2 — mapping */}
          {!!headers.length && (
            <section>
              <p className="text-[11px] font-bold uppercase tracking-wider text-muted-foreground">Step 2 · Check the columns</p>
              <p className="mt-1 text-sm text-muted-foreground">Matched automatically from your headers. Anything left as “Not imported” is ignored.</p>
              <div className="mt-3 grid gap-3 sm:grid-cols-2">
                {spec.map((f) => (
                  <Field key={f.key} label={<span className="flex items-center gap-1.5">{f.label}{f.required && <Badge variant="warning">Required</Badge>}</span>} hint={f.hint}>
                    <Select
                      value={mapping[f.key] == null ? "" : String(mapping[f.key])}
                      onChange={(e) => setMapping((m) => ({ ...m, [f.key]: e.target.value === "" ? undefined : Number(e.target.value) }))}
                    >
                      <option value="">Not imported</option>
                      {headers.map((h, i) => <option key={i} value={i}>{h || `Column ${i + 1}`}</option>)}
                    </Select>
                  </Field>
                ))}
              </div>
              {!!missing.length && (
                <p className="mt-3 flex items-start gap-2 rounded-xl bg-amber-500/10 p-3 text-sm text-amber-700 dark:text-amber-400">
                  <AlertTriangle className="mt-0.5 size-4 shrink-0" />Still to map: {missing.join(", ")}.
                </p>
              )}
            </section>
          )}

          {/* 3 — first rows, as they will be read */}
          {!!rows.length && !missing.length && (
            <section>
              <p className="text-[11px] font-bold uppercase tracking-wider text-muted-foreground">Step 3 · The first rows, as Audience+ will read them</p>
              <div className="mt-2 overflow-x-auto rounded-xl border">
                <Table>
                  <THead>
                    <TR>{mappedKeys(mapping).map((k) => <TH key={k}>{spec.find((s) => s.key === k)?.label ?? k}</TH>)}</TR>
                  </THead>
                  <TBody>
                    {payloadRows.slice(0, 5).map((r, i) => (
                      <TR key={i}>{mappedKeys(mapping).map((k) => <TD key={k} className="whitespace-nowrap text-xs">{r[k] ?? <span className="text-muted-foreground">—</span>}</TD>)}</TR>
                    ))}
                  </TBody>
                </Table>
              </div>
            </section>
          )}

          {/* 4 — lawful basis */}
          {!!rows.length && (
            <section>
              <p className="text-[11px] font-bold uppercase tracking-wider text-muted-foreground">Step 4 · Why you may hold this data</p>
              <p className="mt-1 flex items-start gap-2 rounded-xl bg-muted p-3 text-sm text-muted-foreground">
                <ShieldCheck className="mt-0.5 size-4 shrink-0" />
                Under the DPDP Act every imported person needs a lawful basis on record, and the notice they saw has to have described what is collected. Both are stored against this batch and against every consent record it writes.
              </p>
              <div className="mt-3 grid gap-3 sm:grid-cols-2">
                <Field label="Lawful basis">
                  <Select value={basis} onChange={(e) => setBasis(e.target.value as "consent" | "legitimate_use")}>
                    <option value="consent">Consent — they agreed, and you can evidence it</option>
                    <option value="legitimate_use">Certain legitimate uses — e.g. data they gave you for a purchase</option>
                  </Select>
                </Field>
                <Field label="Where they were told" hint="Kept on every consent record this import writes">
                  <Input value={consentSource} onChange={(e) => setConsentSource(e.target.value)} placeholder="Dealership enquiry form, Mar 2025" maxLength={200} />
                </Field>
              </div>
            </section>
          )}

          {/* 5 — result */}
          {shown && (
            <section>
              <p className="text-[11px] font-bold uppercase tracking-wider text-muted-foreground">{done ? "Imported" : "Dry run — nothing written yet"}</p>
              <div className="mt-2 flex flex-wrap gap-2">
                {Object.entries(shown.summary)
                  .filter(([, v]) => typeof v === "number")
                  .map(([k, v]) => (
                    <Badge key={k} variant={k === "invalid" && v > 0 ? "warning" : k === "activatable" ? "success" : "outline"}>
                      {k.replace(/([A-Z])/g, " $1").toLowerCase()}: {fmtInt(v)}
                    </Badge>
                  ))}
              </div>
              {kind === "customers" && shown.summary.excludedNoConsent > 0 && (
                <p className="mt-3 rounded-xl bg-muted p-3 text-sm text-muted-foreground">
                  {fmtInt(shown.summary.excludedNoConsent)} of these people do not have marketing consent on record{shown.summary.consentUnknown > 0 ? ` (${fmtInt(shown.summary.consentUnknown)} because the column was blank)` : ""}. They import, they are segmentable, and they will never be included in a Google, Meta or file export — the same rule the live sync already applies.
                </p>
              )}
              {kind === "leads" && (shown.summary.historical ?? 0) > 0 && (
                <p className="mt-3 rounded-xl bg-muted p-3 text-sm text-muted-foreground">
                  {fmtInt(shown.summary.historical)} of these are older than two days. They will be backdated to their real enquiry date and kept out of today&apos;s SLA figures — but they are still assigned to a dealer, so the leaderboard and outcome matching can find them.
                </p>
              )}
              {!!shown.results.filter((r) => r.result === "invalid").length && (
                <div className="mt-3 rounded-xl border">
                  <p className="border-b px-3 py-2 text-xs font-semibold">Rows that will be skipped</p>
                  <ul className="max-h-40 divide-y overflow-y-auto scrollbar-thin text-xs">
                    {shown.results.filter((r) => r.result === "invalid").slice(0, 20).map((r) => (
                      <li key={r.index} className="flex gap-3 px-3 py-1.5"><span className="shrink-0 font-mono text-muted-foreground">row {r.index + 2}</span><span>{r.message}</span></li>
                    ))}
                  </ul>
                </div>
              )}
            </section>
          )}

          <div className="sticky bottom-0 -mx-5 -mb-5 flex items-center justify-end gap-2 border-t bg-card/95 p-4 backdrop-blur">
            {done ? (
              <Button variant="brand" onClick={() => onOpenChange(false)}><CheckCircle2 /> Done</Button>
            ) : (
              <>
                <Button variant="outline" disabled={!canImport || !!busy} onClick={() => send(true)}>
                  {busy === "preview" ? <Loader2 className="animate-spin" /> : null} Dry run
                </Button>
                <Button variant="brand" disabled={!canImport || !!busy} onClick={() => send(false)}>
                  {busy === "import" ? <Loader2 className="animate-spin" /> : <Upload />} Import {rows.length ? fmtInt(rows.length) : ""} rows
                </Button>
              </>
            )}
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
