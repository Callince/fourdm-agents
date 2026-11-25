import "server-only";

/**
 * Bridge to the Leads module's intake. Loaded lazily so the collector keeps working (events,
 * identity) even when the Leads engine is missing or failing; the caller gets a clear status.
 */

export type LeadInput = {
  anonId?: string | null;
  name?: string;
  phone?: string;
  email?: string;
  city?: string;
  region?: string;
  pincode?: string;
  productInterest?: string;
  message?: string;
  source: string;
  utm?: Record<string, string | null>;
  consentLeadFollowup?: boolean;
  /** preferred test-ride / visit date, YYYY-MM-DD */
  preferredDate?: string | null;
};
export type LeadResult = { id: string; combinedScore: number | null; band: string | null; dealerName: string | null };
type CreateLead = (tenantId: string, input: LeadInput) => Promise<LeadResult>;

export type LeadOutcome =
  | { status: "created"; lead: LeadResult }
  | { status: "processing" }
  | { status: "unavailable"; message: string }
  | { status: "failed"; message: string };

let loader: Promise<CreateLead | null> | null = null;

async function load(): Promise<CreateLead | null> {
  try {
    const m = (await import("@/server/leads/intake")) as { createLead?: CreateLead };
    return typeof m.createLead === "function" ? m.createLead : null;
  } catch (e) {
    console.warn("[ingest] leads intake unavailable:", (e as Error).message);
    return null;
  }
}

/** Test hook: substitute the intake (scripts only). */
export function __setCreateLead(fn: CreateLead | null) {
  loader = Promise.resolve(fn);
}

/** Create a lead; waits up to `waitMs` so a form can show the result, then lets it finish in the background. */
export async function createLeadSafe(tenantId: string, input: LeadInput, waitMs = 8000): Promise<LeadOutcome> {
  if (!loader) loader = load();
  const fn = await loader;
  if (!fn) {
    loader = null; // retry the import next time (the module may be deployed later)
    return { status: "unavailable", message: "Lead intake is not installed" };
  }
  const p: Promise<LeadOutcome> = fn(tenantId, input).then(
    (lead) => ({ status: "created", lead }) as LeadOutcome,
    (e: unknown) => {
      console.error(`[ingest] createLead failed for ${tenantId}:`, (e as Error).message);
      return { status: "failed", message: (e as Error).message } as LeadOutcome;
    },
  );
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<LeadOutcome>((r) => {
    timer = setTimeout(() => r({ status: "processing" }), waitMs);
    (timer as { unref?: () => void }).unref?.();
  });
  const out = await Promise.race([p, timeout]);
  if (timer) clearTimeout(timer);
  return out;
}
