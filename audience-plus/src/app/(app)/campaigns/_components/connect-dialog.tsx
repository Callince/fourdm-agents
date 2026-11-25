"use client";
import * as React from "react";
import Link from "next/link";
import { Hash, Loader2, Lock, ShieldAlert } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { DialogContent } from "@/components/ui/dialog";
import { Field, Select } from "@/components/ui/form";
import { ErrorState } from "@/components/ui/states";
import { api, type ApiClientError } from "@/lib/api";
import { fmtInt } from "@/lib/utils";
import type { Counts, PlatformInfo, PlatformKey, SegLite } from "./types";

export function ConnectDialog({
  segments,
  platforms,
  initial,
  onDone,
}: {
  segments: SegLite[];
  platforms: PlatformInfo[];
  initial?: { segmentId?: string; platform?: PlatformKey };
  onDone: (created: { id: string; status: string } | null, runNow: boolean) => void;
}) {
  const [segmentId, setSegmentId] = React.useState(initial?.segmentId ?? segments[0]?.id ?? "");
  const [platform, setPlatform] = React.useState<PlatformKey>(initial?.platform ?? "meta");
  const [schedule, setSchedule] = React.useState("nightly");
  const [counts, setCounts] = React.useState<Counts | null>(null);
  const [err, setErr] = React.useState<ApiClientError | null>(null);
  const [checking, setChecking] = React.useState(false);
  const [saving, setSaving] = React.useState(false);
  const pinfo = platforms.find((p) => p.platform === platform);

  React.useEffect(() => {
    if (!segmentId) return;
    let cancelled = false;
    setChecking(true);
    api
      .post<{ counts: Counts }>("/api/sync", { segmentId, platform, dryRun: true })
      .then((r) => !cancelled && (setCounts(r.counts), setErr(null)))
      .catch((e) => !cancelled && setErr(e as ApiClientError))
      .finally(() => !cancelled && setChecking(false));
    return () => {
      cancelled = true;
    };
  }, [segmentId, platform]);

  const connect = async (runNow: boolean) => {
    setSaving(true);
    try {
      const r = await api.post<{ id: string; status: string }>("/api/sync", { segmentId, platform, schedule });
      toast.success("Segment connected", { description: r.status === "blocked" ? "Blocked until credentials are added in Settings." : undefined });
      onDone(r, runNow && r.status !== "blocked");
    } catch (e) {
      toast.error((e as ApiClientError).message, { description: (e as ApiClientError).hint });
    } finally {
      setSaving(false);
    }
  };

  return (
    <DialogContent title="Connect a segment" description="Sync a saved segment to an ad platform audience. It re-syncs on the schedule you pick.">
      {!segments.length ? (
        <p className="text-sm text-muted-foreground">
          No saved segments yet.{" "}
          <Link className="font-semibold text-primary underline-offset-4 hover:underline" href="/audience">
            Build one in Audience
          </Link>{" "}
          first.
        </p>
      ) : (
        <div className="space-y-4">
          <Field label="Segment">
            <Select value={segmentId} onChange={(e) => setSegmentId(e.target.value)}>
              {segments.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name} ({fmtInt(s.size)})
                </option>
              ))}
            </Select>
          </Field>
          <div className="grid grid-cols-2 gap-3">
            <Field label="Platform">
              <Select value={platform} onChange={(e) => setPlatform(e.target.value as PlatformKey)}>
                {platforms.map((p) => (
                  <option key={p.platform} value={p.platform}>
                    {p.label}
                    {p.connected ? "" : " — not connected"}
                  </option>
                ))}
              </Select>
            </Field>
            <Field label="Re-sync">
              <Select value={schedule} onChange={(e) => setSchedule(e.target.value)}>
                <option value="hourly">Hourly</option>
                <option value="nightly">Nightly</option>
                <option value="manual">Manual only</option>
              </Select>
            </Field>
          </div>

          {err ? (
            <ErrorState error={err} compact />
          ) : (
            <div className="rounded-2xl border p-3">
              <div className="mb-2 flex items-center justify-between">
                <p className="text-sm font-semibold">What would be uploaded</p>
                {checking && <Loader2 className="size-4 animate-spin text-muted-foreground" />}
              </div>
              {counts && (
                <dl className="grid grid-cols-3 gap-2 text-center">
                  <div className="rounded-xl bg-emerald-500/8 p-2">
                    <dt className="text-[11px] font-semibold text-muted-foreground">Eligible</dt>
                    <dd className="font-display text-lg font-bold tabular text-emerald-700 dark:text-emerald-300">{fmtInt(counts.eligible)}</dd>
                  </div>
                  <div className="rounded-xl bg-amber-500/8 p-2">
                    <dt className="text-[11px] font-semibold text-muted-foreground">No marketing consent</dt>
                    <dd className="font-display text-lg font-bold tabular text-amber-700 dark:text-amber-300">{fmtInt(counts.excluded_no_consent)}</dd>
                  </div>
                  <div className="rounded-xl bg-muted p-2">
                    <dt className="text-[11px] font-semibold text-muted-foreground">No identifier</dt>
                    <dd className="font-display text-lg font-bold tabular">{fmtInt(counts.excluded_no_identifier)}</dd>
                  </div>
                </dl>
              )}
              {counts && counts.excluded_no_consent > 0 && (
                <p className="mt-2 flex gap-1.5 text-xs text-amber-700 dark:text-amber-300">
                  <ShieldAlert className="size-3.5 shrink-0" /> {fmtInt(counts.excluded_no_consent)} of {fmtInt(counts.members)} members are flagged and excluded — their consent doesn&apos;t cover marketing activation.
                </p>
              )}
              {counts && counts.eligible === 0 && <p className="mt-2 text-xs text-muted-foreground">Nobody in this segment is both consented and identified (form fill / login) yet, so a sync would upload nothing.</p>}
            </div>
          )}

          <div className="space-y-1.5 rounded-2xl bg-muted/60 p-3 text-xs text-muted-foreground">
            <p className="flex gap-1.5">
              <Hash className="size-3.5 shrink-0" /> Only SHA-256 hashes of normalised identifiers leave Audience+ ({pinfo?.identifiers ?? "hashed email + phone"}): email trimmed + lower-cased, phone in E.164. Never raw emails, phones or names.
            </p>
            <p className="flex gap-1.5">
              <Lock className="size-3.5 shrink-0" /> Consent is re-checked on every run; members who withdraw drop out of the next sync.
            </p>
          </div>

          {pinfo && !pinfo.connected && (
            <div className="rounded-xl border border-rose-500/30 bg-rose-500/5 p-3 text-sm">
              <b>{pinfo.label} isn&apos;t connected.</b> The destination will be created as <b>blocked</b> until you add credentials in{" "}
              <Link className="font-semibold underline underline-offset-4" href="/settings?tab=ads">
                Settings → Ad accounts
              </Link>
              .
            </div>
          )}

          <div className="flex flex-wrap justify-end gap-2">
            <Button variant="outline" onClick={() => connect(false)} loading={saving}>
              Connect
            </Button>
            <Button onClick={() => connect(true)} loading={saving} disabled={!pinfo?.connected || !counts?.eligible}>
              Connect & sync now
            </Button>
          </div>
        </div>
      )}
    </DialogContent>
  );
}
