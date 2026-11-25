"use client";
import * as React from "react";
import Link from "next/link";
import { AlertTriangle, CheckCircle2, ClipboardCopy, Download, FileSpreadsheet, Hash, Loader2, ShieldAlert, Trash2, Users } from "lucide-react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Field, Select } from "@/components/ui/form";
import { Async, EmptyState, ErrorState, LoadingBlock, Skeleton } from "@/components/ui/states";
import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/table";
import { Tip } from "@/components/ui/tooltip";
import { api, useApi, type ApiClientError } from "@/lib/api";
import { ago, cn, fmtInt } from "@/lib/utils";

/**
 * The no-API activation route, for a marketer with no developer console:
 * pick a segment → see who is eligible → download a ready-to-upload hashed file →
 * follow the exact click path in Google Ads / Meta Ads Manager.
 *
 * Mountable anywhere (Campaigns tab, Connection Manager) as <ExportPanel segmentId? />.
 */

type Platform = "google_ads" | "meta";
type Choice = Platform | "both";
type Counts = { members: number; eligible: number; excluded_no_consent: number; excluded_no_identifier: number; uploadable: number };
type SegLite = { id: string; name: string; kind: string; size: number; consented_size: number; status: string };
type HistoryRow = {
  id: string;
  segment_id: string;
  segment_name: string | null;
  platform: Platform;
  part_no: number;
  part_count: number;
  rows: number;
  eligible: number;
  excluded_no_consent: number;
  excluded_no_identifier: number;
  filename: string;
  created_by_email: string | null;
  created_at: string;
  expires_at: string;
  downloaded_at: string | null;
  download_count: number;
  revoked_at: string | null;
  note: string | null;
  expired: boolean;
  link_live: boolean;
};
type Eligibility = {
  brand: string;
  segment: { id: string; name: string; size: number; consented_size: number; last_refreshed_at: string | null };
  list_name: string;
  counts: Partial<Record<Platform, Counts>>;
  meta_min_warning: string | null;
  filenames: Partial<Record<Platform, string>>;
};
type ListOut = { items: HistoryRow[]; segments: SegLite[]; eligibility: Eligibility | null };
type FileOut = { id: string; platform: Platform; filename: string; rows: number; part_no: number; part_count: number; sha256: string; url: string; expires_at: string };
type CreateOut = {
  batch_id: string;
  segment: { id: string; name: string };
  brand: string;
  list_name: string;
  expires_at: string;
  counts: Partial<Record<Platform, Counts>>;
  files: FileOut[];
  next_steps: Record<Platform, string[]>;
  platform_notes: Partial<Record<Platform, { verified: string; check: string | null; phone: string; header: string }>>;
  consent_note: string;
  phone_hash_warning: string | null;
  meta_min_warning: string | null;
};

const PLATFORM_LABEL: Record<Platform, string> = { google_ads: "Google Ads Customer Match", meta: "Meta Custom Audience" };
const PLATFORM_SHORT: Record<Platform, string> = { google_ads: "Google Ads", meta: "Meta" };
const CHOICE_LABEL: Record<Choice, string> = { google_ads: "Google Ads only", meta: "Meta only", both: "Both platforms (two files)" };
const PHONE_LINE = "The same phone number hashes differently for Google (+91…) and Meta (91…), so each platform gets its own file — don’t upload the Google file to Meta.";

export function ExportPanel({ segmentId: fixedSegment }: { segmentId?: string } = {}) {
  const [picked, setPicked] = React.useState("");
  const [choice, setChoice] = React.useState<Choice>("both");
  // keyed by segment+platform, so changing either hides a stale result without an effect
  const [result, setResult] = React.useState<{ key: string; data: CreateOut } | null>(null);
  const [busy, setBusy] = React.useState(false);

  // Two fetches, everything else derived — no state-syncing effect:
  //   `all`    → the segment picker (and, with no segment chosen, the unscoped history)
  //   `scoped` → this segment's eligibility counts + its own export history
  const all = useApi<ListOut>("/api/exports");
  const effectiveSegment = fixedSegment || picked || all.data?.segments[0]?.id || "";
  const scoped = useApi<ListOut>(effectiveSegment ? `/api/exports?segmentId=${effectiveSegment}&platform=${choice}` : null);
  const state = effectiveSegment ? scoped : all;

  const key = `${effectiveSegment}:${choice}`;
  const shown = result?.key === key ? result.data : null;
  const reload = () => {
    all.reload();
    scoped.reload();
  };

  const generate = async () => {
    setBusy(true);
    try {
      const r = await api.post<CreateOut>("/api/exports", { segmentId: effectiveSegment, platform: choice });
      setResult({ key, data: r });
      toast.success(`${r.files.length} file${r.files.length > 1 ? "s" : ""} ready`, { description: "The download link works for 30 minutes and once only." });
      if (r.files.length === 1) download(r.files[0]); // single file → one click is enough
      reload();
    } catch (e) {
      toast.error((e as ApiClientError).message, { description: (e as ApiClientError).hint });
    } finally {
      setBusy(false);
    }
  };

  const download = (f: FileOut) => {
    const a = document.createElement("a");
    a.href = f.url;
    a.download = f.filename;
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(reload, 1200);
  };

  const revoke = async (row: HistoryRow) => {
    if (!confirm(`Revoke the download link for ${row.filename}? The file itself was never stored, so nothing else is deleted.`)) return;
    try {
      const r = await api.del<{ note?: string }>(`/api/exports/${row.id}`);
      toast.success("Link revoked", { description: r.note });
      reload();
    } catch (e) {
      toast.error((e as ApiClientError).message);
    }
  };

  return (
    <div className="space-y-4">
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <FileSpreadsheet className="size-4 text-m-campaigns" /> Upload a file instead (no API setup)
          </CardTitle>
          <CardDescription>
            Audience+ builds the exact file each platform expects — only consented members, only SHA-256 hashes. You drag it into Google Ads or Meta Ads Manager. Nothing to connect, no developer console, no
            tokens.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <Async state={state} loading={<LoadingBlock rows={4} />}>
            {(d) =>
              !d.segments.length ? (
                <EmptyState
                  icon={Users}
                  title="No saved segments yet"
                  body="An export is always a segment. Build and save one in Audience, then come back here to download the upload file."
                  action={
                    <Button asChild>
                      <Link href="/audience">Build a segment</Link>
                    </Button>
                  }
                />
              ) : (
                <>
                  <div className="grid gap-3 sm:grid-cols-2">
                    {fixedSegment ? (
                      <Field label="Segment" hint="Fixed by the page you came from">
                        <div className="flex h-10 items-center rounded-xl border bg-muted/40 px-3 text-sm font-semibold">
                          {d.segments.find((s) => s.id === fixedSegment)?.name ?? d.eligibility?.segment.name ?? "This segment"}
                        </div>
                      </Field>
                    ) : (
                      <Field label="Segment">
                        <Select value={effectiveSegment} onChange={(e) => setPicked(e.target.value)} aria-label="Segment to export">
                          {d.segments.map((s) => (
                            <option key={s.id} value={s.id}>
                              {s.name} ({fmtInt(s.size)})
                            </option>
                          ))}
                        </Select>
                      </Field>
                    )}
                    <Field label="Where are you uploading it?" hint={PHONE_LINE}>
                      <Select value={choice} onChange={(e) => setChoice(e.target.value as Choice)} aria-label="Platform">
                        {(["both", "google_ads", "meta"] as Choice[]).map((c) => (
                          <option key={c} value={c}>
                            {CHOICE_LABEL[c]}
                          </option>
                        ))}
                      </Select>
                    </Field>
                  </div>

                  <EligibilityBlock e={d.eligibility} loading={state.loading} />

                  {d.eligibility?.meta_min_warning && (choice === "meta" || choice === "both") && (
                    <Callout tone="warning" icon={AlertTriangle} title="Meta needs a bigger list">
                      {d.eligibility.meta_min_warning}
                    </Callout>
                  )}

                  <Callout tone="muted" icon={Hash} title="What is actually in the file">
                    Two columns of SHA-256 digests and nothing else — no names, no raw emails, no phone numbers. Email is trimmed and lower-cased before hashing; the phone is put in E.164 first.{" "}
                    {choice !== "meta" && (
                      <>
                        Google&apos;s file uses the header <code className="rounded bg-muted px-1 font-mono text-[11px]">Email,Phone</code>.{" "}
                      </>
                    )}
                    {choice !== "google_ads" && (
                      <>
                        Meta&apos;s uses <code className="rounded bg-muted px-1 font-mono text-[11px]">email,phone</code> — Meta lets you map the columns during upload, so{" "}
                        <b>check the column names in your account</b> and map them across.
                      </>
                    )}
                  </Callout>

                  <Button size="lg" className="w-full sm:w-auto" onClick={generate} loading={busy} disabled={!effectiveSegment || !anyEligible(d.eligibility)}>
                    {!busy && <Download />} {choice === "both" ? "Prepare both files" : `Download the ${PLATFORM_SHORT[choice as Platform]} file`}
                  </Button>
                  {!anyEligible(d.eligibility) && !state.loading && d.eligibility && (
                    <p className="text-xs text-muted-foreground">
                      Nobody in this segment is both consented for marketing and identified by an email or phone, so there is nothing to upload yet.
                    </p>
                  )}
                </>
              )
            }
          </Async>
          {state.error && state.data && <ErrorState error={state.error} onRetry={reload} compact />}
        </CardContent>
      </Card>

      {shown && <ResultCard r={shown} onDownload={download} />}
      <HistoryCard rows={state.data?.items ?? null} loading={state.loading && !state.data} error={state.error} onRetry={reload} onRevoke={revoke} scoped={!!effectiveSegment} />
    </div>
  );
}

const anyEligible = (e: Eligibility | null | undefined) => !e || Object.values(e.counts).some((c) => (c?.uploadable ?? 0) > 0);

function Callout({ tone, icon: Icon, title, children }: { tone: "warning" | "muted" | "info"; icon: React.ComponentType<{ className?: string }>; title: string; children: React.ReactNode }) {
  const cls =
    tone === "warning"
      ? "border-amber-500/40 bg-amber-500/8 text-amber-900 dark:text-amber-100"
      : tone === "info"
        ? "border-sky-500/35 bg-sky-500/8"
        : "border-border bg-muted/50";
  return (
    <div className={cn("rounded-2xl border p-3", cls)}>
      <p className="flex items-center gap-1.5 text-sm font-semibold">
        <Icon className="size-4 shrink-0" /> {title}
      </p>
      <div className="mt-1 text-xs leading-relaxed text-muted-foreground [&_b]:text-foreground">{children}</div>
    </div>
  );
}

/** Eligible / excluded, per platform, BEFORE anything is exported. */
function EligibilityBlock({ e, loading }: { e: Eligibility | null; loading: boolean }) {
  if (!e)
    return loading ? (
      <Skeleton className="h-24 rounded-2xl" />
    ) : (
      <p className="text-sm text-muted-foreground">Pick a segment to see how many people would be in the file.</p>
    );
  const platforms = Object.keys(e.counts) as Platform[];
  const first = e.counts[platforms[0]]!;
  return (
    <div className="rounded-2xl border p-3">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <p className="text-sm font-semibold">
          In the file{loading && <Loader2 className="ml-1.5 inline size-3.5 animate-spin text-muted-foreground" />}
        </p>
        <p className="text-xs text-muted-foreground">
          {fmtInt(first.members)} members in &ldquo;{e.segment.name}&rdquo;
          {e.segment.last_refreshed_at ? ` · refreshed ${ago(e.segment.last_refreshed_at)}` : " · never refreshed"}
        </p>
      </div>
      <div className="mt-2 space-y-2">
        {platforms.map((p) => {
          const c = e.counts[p]!;
          return (
            <div key={p} className="grid grid-cols-3 gap-2 text-center">
              {platforms.length > 1 && <p className="col-span-3 text-left text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">{PLATFORM_SHORT[p]}</p>}
              <div className="rounded-xl bg-emerald-500/8 p-2">
                <p className="text-[11px] font-semibold text-muted-foreground">Rows in the file</p>
                <p className="font-display text-lg font-bold tabular text-emerald-700 dark:text-emerald-300">{fmtInt(c.uploadable)}</p>
              </div>
              <Tip content="Consent does not cover marketing activation — flagged and left out, never silently included.">
                <div className="rounded-xl bg-amber-500/8 p-2">
                  <p className="text-[11px] font-semibold text-muted-foreground">No marketing consent</p>
                  <p className="font-display text-lg font-bold tabular text-amber-700 dark:text-amber-300">{fmtInt(c.excluded_no_consent)}</p>
                </div>
              </Tip>
              <Tip content="Consented, but Audience+ has no email or phone for them yet (no form fill or login).">
                <div className="rounded-xl bg-muted p-2">
                  <p className="text-[11px] font-semibold text-muted-foreground">No identifier</p>
                  <p className="font-display text-lg font-bold tabular">{fmtInt(c.excluded_no_identifier)}</p>
                </div>
              </Tip>
            </div>
          );
        })}
      </div>
      {first.excluded_no_consent > 0 && (
        <p className="mt-2 flex gap-1.5 text-xs text-amber-700 dark:text-amber-300">
          <ShieldAlert className="size-3.5 shrink-0" /> {fmtInt(first.excluded_no_consent)} of {fmtInt(first.members)} members are excluded because their consent doesn&apos;t cover marketing activation.
        </p>
      )}
      <p className="mt-2 text-xs text-muted-foreground">
        Name the list <b className="text-foreground">{e.list_name}</b> in the ad platform so it matches this segment.
      </p>
    </div>
  );
}

/** The generated files + the numbered click path per platform. */
function ResultCard({ r, onDownload }: { r: CreateOut; onDownload: (f: FileOut) => void }) {
  const platforms = Object.keys(r.next_steps) as Platform[];
  const [copied, setCopied] = React.useState<string | null>(null);

  const copy = async (p: Platform) => {
    const files = r.files.filter((f) => f.platform === p);
    const text = [
      `${PLATFORM_LABEL[p]} — upload instructions`,
      `Brand: ${r.brand}   Segment: ${r.segment.name}   Rows: ${r.counts[p]?.uploadable ?? 0}`,
      `Name the list: ${r.list_name}`,
      `File${files.length > 1 ? "s" : ""}: ${files.map((f) => f.filename).join(", ")}`,
      "",
      ...r.next_steps[p].map((s, i) => `${i + 1}. ${s}`),
      "",
      r.consent_note,
    ].join("\n");
    try {
      await navigator.clipboard.writeText(text);
      setCopied(p);
      setTimeout(() => setCopied(null), 2500);
      toast.success("Instructions copied");
    } catch {
      toast.error("Couldn't reach the clipboard", { description: "Your browser blocked it — select the steps and copy manually." });
    }
  };

  return (
    <Card className="border-m-campaigns/40">
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <CheckCircle2 className="size-4 text-emerald-600 dark:text-emerald-400" /> Your file{r.files.length > 1 ? "s are" : " is"} ready
        </CardTitle>
        <CardDescription>
          The link works for 30 minutes and once only, so a link pasted into a chat can&apos;t be reused. The file itself is never stored — it is built the moment you download it.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-5">
        {r.phone_hash_warning && (
          <Callout tone="warning" icon={AlertTriangle} title="Two files — don't mix them up">
            {r.phone_hash_warning}
          </Callout>
        )}
        {r.meta_min_warning && (
          <Callout tone="warning" icon={AlertTriangle} title="Meta needs a bigger list">
            {r.meta_min_warning}
          </Callout>
        )}

        <div className="space-y-2">
          {r.files.map((f) => (
            <div key={f.id} className="flex flex-col gap-2 rounded-2xl border p-3 sm:flex-row sm:items-center">
              <div className="min-w-0 flex-1">
                <p className="truncate font-mono text-xs font-semibold">{f.filename}</p>
                <p className="mt-0.5 text-xs text-muted-foreground tabular">
                  {PLATFORM_SHORT[f.platform]} · {fmtInt(f.rows)} rows{f.part_count > 1 ? ` · part ${f.part_no} of ${f.part_count}` : ""} · sha256 {f.sha256.slice(0, 12)}…
                </p>
              </div>
              <Button size="lg" className="shrink-0" onClick={() => onDownload(f)}>
                <Download /> Download file
              </Button>
            </div>
          ))}
        </div>

        {platforms.map((p) => (
          <div key={p} className="rounded-2xl border p-3">
            <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
              <p className="font-display font-semibold">{PLATFORM_LABEL[p]} — what to do next</p>
              <Button size="sm" variant="outline" onClick={() => copy(p)}>
                <ClipboardCopy /> {copied === p ? "Copied" : "Copy instructions"}
              </Button>
            </div>
            <ol className="list-decimal space-y-1.5 pl-5 text-sm">
              {r.next_steps[p].map((s, i) => (
                <li key={i} className="leading-relaxed">
                  {s}
                </li>
              ))}
            </ol>
            <p className="mt-2 text-xs text-muted-foreground">
              Phone hashing for {PLATFORM_SHORT[p]}: {r.platform_notes[p]?.phone}. {r.platform_notes[p]?.verified}
            </p>
            {r.platform_notes[p]?.check && (
              <p className="mt-1 text-xs font-semibold text-amber-700 dark:text-amber-300">Check the column names in your account: {r.platform_notes[p]?.check}</p>
            )}
          </div>
        ))}

        <Callout tone="info" icon={ShieldAlert} title="A file is a snapshot — consent and erasure need a re-upload">
          {r.consent_note}
        </Callout>
      </CardContent>
    </Card>
  );
}

function HistoryCard({
  rows,
  loading,
  error,
  onRetry,
  onRevoke,
  scoped,
}: {
  rows: HistoryRow[] | null;
  loading: boolean;
  error: ApiClientError | null;
  onRetry: () => void;
  onRevoke: (r: HistoryRow) => void;
  scoped: boolean;
}) {
  return (
    <Card className="overflow-hidden">
      <CardHeader>
        <CardTitle>Export history</CardTitle>
        <CardDescription>Who exported what, when, how many rows, and whether the file was ever downloaded{scoped ? " — for the segment above" : ""}.</CardDescription>
      </CardHeader>
      {loading ? (
        <CardContent>
          <LoadingBlock rows={3} />
        </CardContent>
      ) : error && !rows ? (
        <CardContent>
          <ErrorState error={error} onRetry={onRetry} compact />
        </CardContent>
      ) : !rows?.length ? (
        <CardContent>
          <EmptyState icon={FileSpreadsheet} title="Nothing exported yet" body="Every file you download is recorded here, with its row counts and who downloaded it." />
        </CardContent>
      ) : (
        <div className="overflow-x-auto">
          <Table>
            <THead>
              <TR>
                <TH>File</TH>
                <TH>Platform</TH>
                <TH className="text-right">Rows</TH>
                <TH className="text-right">Excluded</TH>
                <TH>Exported by</TH>
                <TH>Link</TH>
                <TH />
              </TR>
            </THead>
            <TBody>
              {rows.map((x) => {
                return (
                  <TR key={x.id}>
                    <TD className="max-w-[260px]">
                      <p className="truncate font-mono text-[11px] font-semibold">{x.filename}</p>
                      <p className="text-xs text-muted-foreground">
                        {x.segment_name ?? "deleted segment"} · {ago(x.created_at)}
                        {x.part_count > 1 ? ` · part ${x.part_no}/${x.part_count}` : ""}
                      </p>
                    </TD>
                    <TD className="whitespace-nowrap text-xs">{PLATFORM_SHORT[x.platform]}</TD>
                    <TD className="text-right font-semibold tabular">{fmtInt(x.rows)}</TD>
                    <TD className="text-right text-xs tabular">
                      <Tip content={`${fmtInt(x.excluded_no_consent)} without marketing consent · ${fmtInt(x.excluded_no_identifier)} without a hashed email/phone`}>
                        <span className={cn(x.excluded_no_consent > 0 && "text-amber-700 dark:text-amber-300")}>
                          {fmtInt(x.excluded_no_consent)} / {fmtInt(x.excluded_no_identifier)}
                        </span>
                      </Tip>
                    </TD>
                    <TD className="max-w-[160px] truncate text-xs text-muted-foreground">{x.created_by_email ?? "—"}</TD>
                    <TD>
                      {x.revoked_at ? (
                        <Badge variant="muted">Revoked</Badge>
                      ) : x.downloaded_at ? (
                        <Tip content={`Downloaded ${x.download_count}×, first ${ago(x.downloaded_at)}${x.note ? ` · ${x.note}` : ""}`}>
                          <span>
                            <Badge variant="success">Downloaded</Badge>
                          </span>
                        </Tip>
                      ) : x.expired ? (
                        <Badge variant="muted">Expired, never used</Badge>
                      ) : (
                        <Badge variant="info">Link live</Badge>
                      )}
                    </TD>
                    <TD>
                      <div className="flex justify-end">
                        {x.link_live && (
                          <Button size="icon" variant="ghost" aria-label="Revoke link" onClick={() => onRevoke(x)}>
                            <Trash2 />
                          </Button>
                        )}
                      </div>
                    </TD>
                  </TR>
                );
              })}
            </TBody>
          </Table>
        </div>
      )}
    </Card>
  );
}
