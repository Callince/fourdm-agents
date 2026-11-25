/**
 * Shapes the OAuth doctor returns. One Check per thing that can go wrong, in dependency order,
 * each with plain-English prose and a numbered click-path. No stack traces, no secrets: `evidence`
 * carries at most an HTTP status or a platform error code.
 */

export type CheckState = "pass" | "fail" | "warn" | "skip";

export type Check = {
  id: string;
  title: string;
  state: CheckState;
  /** One or two sentences a marketer can act on. Never a stack trace. */
  detail: string;
  /** Numbered click-path. Empty only when nothing needs doing. */
  fix: string[];
  docsUrl?: string;
  canRetry: boolean;
  /** Status code / platform error code only — never a token, secret or key. */
  evidence?: string;
  /** A value the panel offers a copy button for (e.g. the redirect URI). Never a secret. */
  copy?: { label: string; value: string };
};

export type EasierRoute = { label: string; href: string; why: string };

export type Verdict = {
  readyToSync: boolean;
  headline: string;
  /** The single next action, in the user's words. */
  nextAction: string;
  blocked: boolean;
  /** Check id that blocks progress, when one does. */
  blockedBy: string | null;
  /** Set only when OAuth is blocked by something the user can't fix today. */
  easierRoute: EasierRoute | null;
  counts: { pass: number; fail: number; warn: number; skip: number };
};

export type DiagnosePlatform = "google" | "meta";

export type Diagnosis = {
  platform: DiagnosePlatform;
  generatedAt: string;
  /** The redirect URI this install expects to be registered, for copy-paste. */
  redirectUri: string;
  checks: Check[];
  verdict: Verdict;
};

// ───────────── redirect URI differ ─────────────

export type DiffOp = { op: "same" | "add" | "del"; text: string };

export type RedirectIssue = {
  code:
    | "whitespace"
    | "scheme"
    | "host"
    | "host_case"
    | "port"
    | "default_port"
    | "path"
    | "trailing_slash"
    | "query"
    | "fragment"
    | "unparseable"
    | "empty";
  label: string;
  detail: string;
  /** true when platforms treat the two values as the same registration. */
  equivalent: boolean;
};

export type RedirectDiff = {
  platform: DiagnosePlatform;
  /** What Audience+ will send. */
  expected: string;
  /** What the user says is registered, as typed. */
  registered: string;
  match: "exact" | "equivalent" | "different";
  issues: RedirectIssue[];
  /** Character-level diff of expected → registered. */
  diff: DiffOp[];
  /** The value to paste into the platform console. */
  corrected: string;
  where: string;
  note: string;
  acceptedVariants: string[];
  genuineDifferences: string[];
};
