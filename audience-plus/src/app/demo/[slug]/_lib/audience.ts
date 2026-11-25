"use client";

/** Typed access to the Audience+ SDK loaded on the demo site (window.audience). */
export type AudienceApi = {
  track: (type: string, payload?: Record<string, unknown>) => Promise<unknown>;
  search: (term: string, results?: number) => Promise<unknown>;
  submitForm: (form: HTMLFormElement) => Promise<{ accepted?: number; lead?: LeadReply } | null>;
  openPreferences: () => void;
  consent: () => { analytics: boolean; marketing: boolean; lead_followup: boolean } | null;
  onConsent: (fn: (c: { analytics: boolean; marketing: boolean; lead_followup: boolean }) => void) => void;
};

export type LeadReply =
  | { status: "created"; lead: { id: string; dealerName: string | null } }
  | { status: "processing" }
  | { status: "invalid" | "failed" | "unavailable"; message: string };

export function audience(): AudienceApi | null {
  if (typeof window === "undefined") return null;
  const a = (window as unknown as { audience?: Partial<AudienceApi> & { __v?: number } }).audience;
  return a && a.__v ? (a as AudienceApi) : null;
}

/** Fire an event if the SDK is present; the demo still works (untracked) when it is blocked. */
export function track(type: string, payload?: Record<string, unknown>) {
  audience()?.track(type, payload);
}
