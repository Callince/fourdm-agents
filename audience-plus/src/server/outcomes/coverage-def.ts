/**
 * ONE definition of outcome coverage, shared by every surface that shows it — the coverage card
 * and Leads → Outcomes (`/api/outcomes/coverage`) and the anonymised peer benchmark
 * (`outcome_coverage` in benchmarks/metrics.ts).
 *
 * coverage = leads that were **shared with a dealer** and are old enough to have closed, and that
 * have a recorded won/lost outcome ÷ all such leads.
 *
 * A lead no dealer ever received cannot produce an outcome, so it is excluded from both sides of
 * the ratio and reported separately as "never reached a dealer". The benchmark used to omit that
 * requirement, which is why the same data could read `coverage: null / insufficient` on the card
 * and `0.40, enough: true` in Benchmarks.
 *
 * Maturity: the card uses the brand's own `coverageDays` setting; the peer benchmark is fixed at
 * COVERAGE_MATURITY_DAYS so tenants are comparable. They are the same number by default, and the
 * card says so when a brand has changed its setting.
 *
 * Dependency-free on purpose: both the outcomes module and the benchmarks module import it.
 */

export const COVERAGE_MATURITY_DAYS = 21;

export function coverageDefinition(days: number) {
  return `Leads shared with a dealer more than ${days} days ago that have a won/lost outcome recorded, ÷ all such leads. Leads that never reached a dealer can't produce an outcome and are excluded from both sides.`;
}

/** Note shown next to the number when the brand's maturity differs from the peer benchmark's. */
export function coverageBenchmarkNote(days: number) {
  return days === COVERAGE_MATURITY_DAYS
    ? null
    : `The peer benchmark uses a fixed ${COVERAGE_MATURITY_DAYS} days so brands stay comparable; this brand counts from ${days} days, so the two figures differ by design.`;
}
