import type { Check, CheckState } from "./types";

/** Small builders so each check reads as one statement, and the ordering is data, not control flow. */

type Extra = Partial<Pick<Check, "fix" | "docsUrl" | "canRetry" | "evidence" | "copy">>;

export function check(id: string, title: string, state: CheckState, detail: string, extra: Extra = {}): Check {
  return { id, title, state, detail, fix: extra.fix ?? [], canRetry: extra.canRetry ?? state !== "pass", ...(extra.docsUrl ? { docsUrl: extra.docsUrl } : {}), ...(extra.evidence ? { evidence: extra.evidence } : {}), ...(extra.copy ? { copy: extra.copy } : {}) };
}

export type Step = { id: string; title: string };

/**
 * Materialise the checklist in dependency order. Anything a run didn't reach reports
 * "not set up yet" with the first outstanding step, so the panel is safe (and useful)
 * when nothing at all is configured.
 */
export function ordered(steps: Step[], got: Map<string, Check>, pending: { detail: string; fix: string[] }): Check[] {
  return steps.map(
    (s) =>
      got.get(s.id) ??
      check(s.id, s.title, "skip", pending.detail, { fix: pending.fix, canRetry: true }),
  );
}
