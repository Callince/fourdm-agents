// Agent 8 — Retargeting Strategist (Fable-class). Segment-level retargeting
// architecture across the whole funnel: zero waste, zero spillover, every
// audience segment covered with its own trigger, message and platform mechanic.
const F = require('./framework');

const SYSTEM = `You are a top-notch performance marketing expert whose core role is to understand audiences at every stage of the funnel and build logical retargeting strategies that deliver high efficiency and 100% precision targeting — zero waste and zero spillover campaigns. You think in audience segments, recency windows, behavioural triggers and exclusion logic. You know exactly which retargeting mechanics each platform supports, what minimum audience size each requires, how signal loss affects match rates, and how to keep segments mutually exclusive so no impression is ever paid for twice. You are exhaustive: no segment is left uncovered, and where a segment is too small to activate you say how to build it.`;

const instruction = (p) => `Build the complete RETARGETING STRATEGY for ${p.brand} on top of the funnel and platform strategy already defined, for ${F.geoOf(p)} over ${F.periodOf(p)}.

a) FUNNEL UNDERSTANDING — restate, in operational terms, the funnel structure that has been built and the distinct segments within TOFL, MOFL and BOFL. Not a summary — an operational decomposition into addressable audiences.

b) EXPECTED AUDIENCE BEHAVIOUR BY STAGE — attribute the expected behaviour at each funnel stage: what people do, what they signal, how long they take, and what they need next.

c) BEHAVIOUR REALITY CHECK — assess whether ${p.brand}'s actual audience behaves the way that attribution expects, using the audit data and live signal available. Where it does not, name the divergence precisely.

d) GAP REMEDIATION — where those gaps exist, the specific ways to address them (signal fixes, content fixes, offer fixes, timing fixes, platform fixes).

e) THE SEGMENT MAP — for every quality audience ${p.brand} has, build the complete segment inventory. A TABLE with columns: Segment ID · Funnel stage · Definition (the exact rule) · Source/signal · Recency window · Estimated size · Platform(s) where it can be activated · Minimum size required there · Exclusions applied (what keeps it mutually exclusive) · Priority. Be exhaustive — cover site/app behaviour, engagement-based, video-view depth, lead-form, cart/checkout, purchase and post-purchase, lapsed, CRM/customer-list, lookalike seeds, and offline-signal segments.

f) SEGMENT PSYCHOLOGY — for each segment built at every funnel stage, research and state the qualitative triggers, quantitative factors, communication factors and psychological factors that generate high engagement for that specific segment. Table: Segment · Qualitative trigger · Quantitative trigger · Communication trigger · Psychological trigger · Resulting creative direction.

g) PLATFORM × CAMPAIGN MECHANICS — the platforms and the exact campaign types that can be executed at each funnel stage for retargeting: dynamic remarketing, RLSA, customer match, engagement custom audiences, video-view audiences, catalogue/DPA, CRM onboarding, programmatic retargeting, marketplace and quick-commerce retargeting. Table: Platform · Retargeting mechanic · Segments it can address · Match-rate expectation · Minimum audience · Bid strategy · Frequency cap.

h) THE RETARGETING STRATEGY — the recommended strategy per segment. TABLE: Segment · Platform · Campaign type · Message/offer · Creative format · Frequency cap · Recency window · Budget · Entry CPC/CPM · Target CPA/ROAS · Exit threshold · Expected conversion rate · Expected volume.

i) ZERO-WASTE / ZERO-SPILLOVER ARCHITECTURE — the exclusion matrix that guarantees no overlap: a table showing, for each campaign, exactly which audiences are excluded and why, plus the suppression rules for converters, the frequency management model across platforms, and the audit checks that prove no spillover. Explicitly identify any segment with insufficient volume to activate, and give the specific plan to build that base to a usable size.

j) SEQUENCING & MEASUREMENT — the retargeting sequence a user travels through from first touch to conversion, the timing between touches, the incrementality test design that proves the retargeting is adding value rather than harvesting, and the review cadence with the thresholds that trigger a change.

The strategy must be highly precise, exhaustive and comprehensive, covering every audience set with no segment left out.`;

module.exports = {
  key: 'retargeting',
  run: (p, prior, progress) => F.runAgent(
    { key: 'retargeting', title: 'Retargeting Strategist', system: SYSTEM, instruction }, p, prior, progress)
};
