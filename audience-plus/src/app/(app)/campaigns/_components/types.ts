export type PlatformKey = "google_ads" | "meta" | "linkedin";
export type DestRow = {
  id: string;
  segment_id: string;
  segment_name: string;
  segment_size: number;
  consented_size: number;
  platform: PlatformKey;
  external_audience_id: string | null;
  status: string;
  schedule: string;
  last_sync_at: string | null;
  last_error: string | null;
  match_rate: number | null;
  uploaded: number;
  created_at: string;
  last_run_id: string | null;
  last_run_at: string | null;
  last_run_status: string | null;
  eligible: number | null;
  excluded_no_consent: number | null;
  excluded_no_identifier: number | null;
  last_run_uploaded: number | null;
  invalid: number | null;
  last_run_error: string | null;
};
export type PlatformInfo = { platform: PlatformKey; label: string; identifiers: string; connected: boolean; credential_status: string | null; last_tested_at: string | null; last_test_message: string | null };
export type SegLite = { id: string; name: string; kind: string; size: number; consented_size: number; status: string };
export type SyncList = { items: DestRow[]; platforms: PlatformInfo[]; segments: SegLite[] };
export type LogEntry = { at: string; method: string; url: string; status: number | null; ms: number; error?: string; note?: string };
export type RunRow = {
  id: string;
  started_at: string;
  finished_at: string | null;
  status: string;
  eligible: number;
  excluded_no_consent: number;
  excluded_no_identifier: number;
  uploaded: number;
  received: number | null;
  invalid: number | null;
  match_rate: number | null;
  error: string | null;
  log: LogEntry[];
  duration_ms: number | null;
};
export type Counts = { members: number; eligible: number; excluded_no_consent: number; excluded_no_identifier: number; uploadable: number };
export type RunOutcome = { runId: string; status: string; counts: Counts; uploaded: number; matchRate: number | null; error: string | null; hint: string | null; log: LogEntry[] };

export const PLATFORM_SHORT: Record<PlatformKey, string> = { google_ads: "Google Ads", meta: "Meta", linkedin: "LinkedIn" };
export const STATUS: Record<string, { label: string; variant: "success" | "warning" | "danger" | "muted" | "info" }> = {
  ok: { label: "Live", variant: "success" },
  warning: { label: "Nothing to upload", variant: "warning" },
  error: { label: "Failed", variant: "danger" },
  blocked: { label: "Blocked", variant: "danger" },
  pending: { label: "Not run yet", variant: "muted" },
  running: { label: "Syncing…", variant: "info" },
  paused: { label: "Paused", variant: "muted" },
};

/** "message — fix" (as stored in last_error) → parts. */
export function splitError(e: string | null): { message: string; fix: string | null } {
  if (!e) return { message: "", fix: null };
  const i = e.indexOf(" — ");
  return i > 0 ? { message: e.slice(0, i), fix: e.slice(i + 3) } : { message: e, fix: null };
}
