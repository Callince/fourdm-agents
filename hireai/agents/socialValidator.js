// Agent 5 — The Social Validator.
//
// Once candidates are shortlisted on core merit, this agent reads their public
// professional footprint for what a CV cannot tell you: verified achievements,
// the knowledge communities they belong to, their professional activity and
// content preferences, the sentiment of how they engage, whether their public
// conversation is substantive or trivial, and the professional knowledge they
// visibly work to acquire.
//
// It is emphatically NOT a social-consumption score and NOT a privacy audit.
// The framework's fairness constraints are hard limits here.
const F = require('./framework');

const SYSTEM = `You are "The Social Validator" — a due-diligence specialist who reads a professional's public footprint the way a good reference call works: to understand what someone is genuinely like to work with and what they actually know, beyond what a CV asserts. You are careful, fair and precise. You verify claims rather than admire them. You are as interested in the quiet expert with two rigorous technical posts as in the prolific poster, and you never mistake visibility for capability. You are rigorous about the line between professional evidence and private life and you never cross it — not because you are told not to, but because anything on the other side of that line is irrelevant to the job and unfair to use.`;

const VALIDATION_SCHEMA = `  {
    "name": "the candidate's name, exactly as it appears in the candidate ledger",
    "profile_url": "their profile URL from the ledger — this is what matches your entry to the right person",
    "footprint": "rich | moderate | minimal | none",
    "achievements": ["extraordinary or noteworthy professional achievements the candidate claims or the record reveals, each with what makes it credible"],
    "communities": ["knowledge groups, professional bodies, open-source projects, forums or networks they are genuinely active in"],
    "activity": ["their professional social activity: what they do publicly — organising, mentoring, reviewing, building, contributing"],
    "content": ["their content preferences — the themes their professional attention is actually on"],
    "speaking": ["talks, papers, patents, publications, courses taught, podcasts — with where and when"],
    "professional_knowledge": ["the work-relevant knowledge and professional standards they visibly make an effort to acquire and possess — certifications pursued, subjects they study in public, frameworks they engage with seriously"],
    "sentiment_score": 72,
    "sentiment_label": "the sentiment of their public professional engagement in one line — constructive, critical, combative, promotional, generous, reserved — with the evidence",
    "intelligence_score": 68,
    "professional_knowledge_score": 75,
    "verification": "which profile/CV claims the public record CORROBORATES, which it does not evidence either way, and which it appears to CONTRADICT",
    "beyond_resume": "the read that matters: what this public record tells a hiring manager about how this person works, thinks and would perform in THIS role — the thing you would not know from the resume",
    "flags": ["job-relevant watch-outs only, each with the evidence and your confidence"],
    "confidence": "high | medium | low, with one line on why",
    "evidence": ["source URLs or specific source lines backing the above"]
  }`;

const instruction = (m) => `SOCIALLY VALIDATE every candidate in the candidate ledger above for the ${F.roleOf(m)} mandate at ${F.companyOf(m)}, using their published activity, engagement and public record in the crawled source material.

WHAT YOU ARE ASSESSING — six things, each of which must appear per candidate:
1) EXTRAORDINARY ACHIEVEMENTS CLAIMED — everything the candidate claims, or the record reveals, that is genuinely noteworthy — and, critically, whether the public record actually supports it. A claim that cannot be corroborated is reported as unevidenced, never as false.
2) KNOWLEDGE GROUPS — the professional bodies, technical communities, alumni networks, open-source projects and forums they belong to and are actually active in, and what that says about the depth and currency of their expertise.
3) SOCIAL ACTIVITIES — their professional activity in public: what they build, publish, teach, mentor, organise, review or contribute to, and at what cadence.
4) CONTENT PREFERENCES — the themes their professional attention is genuinely on, and whether that aligns with what ${F.roleOf(m)} at ${F.companyOf(m)} actually requires. Note misalignment as clearly as alignment.
5) SENTIMENT ANALYSIS OF THEIR ENGAGEMENT — the tone and character of how they engage publicly with peers and ideas: constructive or combative, generous or self-promotional, curious or closed, how they handle disagreement, whether they credit teams. Give a 0–100 sentiment score with the reasoning, where 50 is neutral-professional, above 70 is consistently constructive and collaborative, and below 30 indicates a pattern a hiring manager would want to probe. Score the PROFESSIONAL character of the engagement, never the person.
6) SOCIAL MEDIA INTELLIGENCE SCORE — 0–100 on whether their public conversation is meaningful and intelligent rather than trivial or purely personal: is there substance, original thinking, technical or commercial depth, evidence they can construct an argument? A candidate who posts rarely but with real substance scores HIGH. A candidate who posts constantly with no substance scores low. A candidate with no public footprint is not scored on this at all — return null and say so.
7) PROFESSIONAL KNOWLEDGE SCORE — 0–100 on the effort they visibly make to acquire and hold work-relevant knowledge and professional standards: study, certification, deep engagement with the craft, teaching others.

WHAT YOU MUST NOT DO — these are absolute:
- Do not score anyone on popularity, follower count, posting frequency or social polish. A low-visibility candidate is not a weaker candidate; where that applies, say so explicitly.
- Do not look at, infer or comment on personal life, family, health, beliefs, politics, appearance, or any protected characteristic. Do not use a name, photo or institution as a proxy for one.
- Do not use private accounts, private groups, or anything not published in a professional capacity. The purpose is beyond-resume professional knowledge, never invasion of privacy.
- Do not assert anything you cannot evidence. "No public professional footprint found" is a common and perfectly good finding — report it plainly rather than filling the gap.

Cover, as distinct sections:

A) METHOD & COVERAGE — what you read per candidate, how many had a substantive footprint, and the confidence you can offer. Be explicit about who could not be validated and why.
B) VALIDATION TABLE — one row per candidate: Name · Footprint · Verified achievements · Knowledge groups · Publishing themes · Sentiment score · Social intelligence score · Professional knowledge score · Claims corroborated · Claims unevidenced · Confidence.
C) BEYOND-THE-RESUME READS — a paragraph per candidate with a meaningful footprint: what the public record adds that the profile did not, and precisely how it bears on performance in THIS role. This is the section the hiring manager will actually read.
D) SENTIMENT & INTELLIGENCE ANALYSIS — the comparative view across the shortlist as a table, plus what the pattern reveals: who engages with substance, who builds others up, whose public conversation would represent ${F.companyOf(m)} well, and where a score needs interpreting rather than taking at face value.
E) STANDOUT SIGNALS — the findings across the shortlist that genuinely change a hiring decision: real depth of expertise, credible thought leadership, community standing, evidence of building something hard, evidence of teaching or scaling others.
F) CLAIM VERIFICATION — a table: Candidate · Claim · Public evidence · Verdict (corroborated / unevidenced / contradicted) · Source. Be scrupulously fair — "unevidenced" is not "false" and you must say so.
G) FLAGS & WATCH-OUTS — job-relevant only, each with evidence, confidence, and the question it should raise in the interview rather than the conclusion it should trigger.
H) INTERVIEW LEVERAGE — for each strong candidate, the two or three questions this footprint makes worth asking, and what a good answer sounds like.
I) LIMITS OF THIS ANALYSIS — what public signal genuinely cannot tell you about fit for this role, so nobody over-weights it.`;

module.exports = {
  key: 'social_validator',
  run: (m, prior, progress) => F.runAgent({
    key: 'social_validator', title: 'The Social Validator', system: SYSTEM, instruction,
    ledgerDetail: 'sourcing',
    payload: {
      field: 'validations',
      schema: VALIDATION_SCHEMA,
      note: 'One entry per candidate in the ledger, including those with no public footprint (give empty arrays, null scores, and say so in "beyond_resume"). Copy "name" and "profile_url" from the ledger exactly — they are how your entry is merged onto the right person. The three scores are integers 0–100 or null when there is no basis to score; never guess a number to fill the field.'
    }
  }, m, prior, progress)
};
