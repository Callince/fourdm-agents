/** Client-side shapes of the /api/outcomes/* responses. */

export type Health = "ok" | "warning" | "critical" | "insufficient";

export type ModelPoint = { version: number; trainedOn: number; auc: number | null; baselineAuc: number | null; trigger: string | null; createdAt: string };

export type CoverageCardData = {
  settings: { coverageDays: number; windowDays: number; warnBelow: number; criticalBelow: number; dealerOverdueAlert: number };
  totals: {
    eligible: number; covered: number; overdue: number; unassigned: number; coverage: number | null; freshnessDays: number | null; health: Health;
    /** The one definition of coverage, from the server — rendered verbatim so no surface can imply another. */
    definition: string;
    benchmarkNote: string | null;
    benchmarkMaturityDays: number;
  };
  trend: { week: string; leads: number; covered: number; mature: boolean; recorded: number; coverage: number | null }[];
  thisMonth: { total: number; won: number; dealerLink: number; webhook: number; csv: number; app: number; sameTimeLastMonth: number };
  inboxPending: number;
  moat: {
    totalOutcomes: number; won: number; lost: number; withBehaviour: number; behaviourShare: number | null; sessionsBeforeEnquiry: number;
    firstOutcomeAt: string | null; bySource: { source: string; n: number }[]; models: ModelPoint[]; latestAuc: number | null; latestBaselineAuc: number | null;
    modelVersions: number; minOutcomesToTrain: number; outcomesSinceLastTrain: number; nextRetrainIn: number;
  };
  generatedAt: string;
};

export type DealerCoverage = {
  dealerId: string; name: string; city: string; region: string | null; phone: string | null; active: boolean; eligible: number; covered: number;
  overdue: number; openTotal: number; freshnessDays: number | null; lastOutcomeAt: string | null; outcomes30d: number; coverage: number | null;
};

export type Reminder = {
  dealerId: string; name: string; city: string; phone: string | null; overdue: number; open: number; coverage: number | null;
  link: string | null; linkExpiresAt: string | null; lastUsedAt: string | null; waText: string | null; waUrl: string | null;
};

export type CoverageData = CoverageCardData & {
  dealers: DealerCoverage[];
  regions: { region: string; eligible: number; covered: number; overdue: number; coverage: number | null }[];
  overdue: { id: string; name: string | null; productInterest: string | null; city: string | null; status: string; createdAt: string; dealerId: string; dealerName: string; ageDays: number }[];
  reminders: Reminder[] | null;
};

export type PortalToken = { id: string; createdAt: string; expiresAt: string; lastUsedAt: string | null; useCount: number; updateCount: number; createdBy: string | null; link: string | null };
export type PortalTokenRow = { dealerId: string; name: string; city: string; region: string | null; phone: string | null; active: boolean; token: PortalToken | null };

export type RowResult = { index: number; externalId: string | null; result: "matched" | "unmatched" | "duplicate" | "invalid" | "error"; leadId?: string | null; matchedBy?: string | null; message?: string; status?: "won" | "lost" };
export type BatchSummary = { received: number; matched: number; unmatched: number; duplicate: number; invalid: number; error: number; retrain: string | null };

export type InboxItem = {
  id: string; externalId: string; source: string; converted: boolean; priceBand: string | null; lostReason: string | null; closedAt: string | null;
  deliveredOn: string | null; dealerRef: string | null; dealerId: string | null; dealerName: string | null; leadRef: string | null; phone: string | null; email: string | null;
  reason: string; state: string; attempts: number; createdAt: string;
  suggestions: { id: string; name: string | null; productInterest: string | null; city: string | null; status: string; createdAt: string }[];
};

export const SOURCE_LABEL: Record<string, string> = { dealer_link: "Dealer link", webhook: "DMS webhook", csv: "CSV import", app: "In the app" };
export const HEALTH: Record<Health, { label: string; variant: "success" | "warning" | "danger" | "muted"; color: string }> = {
  ok: { label: "Healthy", variant: "success", color: "#10b981" },
  warning: { label: "Low", variant: "warning", color: "#f59e0b" },
  critical: { label: "Critical", variant: "danger", color: "#e11d48" },
  insufficient: { label: "Too few leads yet", variant: "muted", color: "var(--c8)" },
};
