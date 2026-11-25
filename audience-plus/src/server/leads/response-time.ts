import "server-only";

/**
 * One definition of "dealer first response", used by every surface that reports one
 * (Leads KPIs, the peer benchmark contribution, the geo assessment).
 *
 * `leads.first_contact_at` is only ever written when a contact was actually observed — a dealer
 * moving the lead to Contacted, or the close-out portal recording it. Nothing synthesises it, so
 * a lead with no observed contact stays null and is simply absent from response-time statistics
 * (never counted as zero, never counted as "the age of the lead").
 *
 * Rows that do carry a timestamp still get a plausibility bound, because historical data can
 * contain values written before that rule existed, plus DMS clock skew. A first response is an
 * SLA-scale event — the SLA itself is capped at 1,440 minutes (24h) — so a gap of more than
 * MAX_FIRST_RESPONSE_DAYS is a data-quality artefact, not a response time, and is excluded rather
 * than allowed to drag a median (or a cross-tenant benchmark median) into the tens of thousands
 * of minutes. The same filter is applied to the number shown to the brand and to the number it
 * contributes to the peer pool, so the two can never disagree.
 */

export const MAX_FIRST_RESPONSE_DAYS = 7;
export const MAX_FIRST_RESPONSE_MINS = MAX_FIRST_RESPONSE_DAYS * 24 * 60;

/** SQL predicate for a usable first-response measurement on a `leads` row. */
export const firstResponseUsable = (alias = "") => {
  const a = alias ? `${alias}.` : "";
  return `${a}first_contact_at is not null and ${a}first_contact_at >= ${a}created_at
    and ${a}first_contact_at < ${a}created_at + interval '${MAX_FIRST_RESPONSE_DAYS} days'`;
};

/** Minutes from enquiry to first contact, for the same rows the predicate admits. */
export const firstResponseMins = (alias = "") => {
  const a = alias ? `${alias}.` : "";
  return `extract(epoch from ${a}first_contact_at - ${a}created_at) / 60`;
};
