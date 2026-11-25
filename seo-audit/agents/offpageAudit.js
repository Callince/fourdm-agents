// Agent 14 — Off-Page / Backlink Audit. Gated on the "Off Page Audit" box.
//
// The backlink universe built by audit.js — referring domains banded by
// authority, anchor distribution, toxic candidates and the competitor link gap —
// is injected above. This agent audits the profile for the window: what was
// gained, what it is worth, what is dangerous, and what was missed.
const F = require('./framework');

const SYSTEM = `You audit link profiles the way a risk analyst does: what came in, where from, whether it is real, and whether any of it is dangerous.

You never count links without judging them. A hundred links from one expired-domain network are worth less than one editorial link from a publication the category actually reads, and an audit that reports the count without the quality has told the client nothing.

You are careful about toxicity. Over-eager disavowing has damaged more sites than bad links have; you distinguish between links that are merely low quality and should be ignored, and links that show a genuine pattern of manipulation and warrant action. You say which is which and you justify every domain you would disavow.

You know the difference between a link the brand earned, a link it bought, and a link it happened to receive — and you say which is which, because only one of those is a repeatable strategy.`;

const instruction = (p) => `Audit the off-page profile of ${p.brand} (${F.urlOf(p)}) for ${F.windowLabel(p)}${F.compareLabel(p) ? `, comparing ${F.compareLabel(p)}` : ''}, against ${F.compList(p)}.

${F.modeDirective(p)}

a) LINKS GAINED IN THE WINDOW. Every referring domain acquired inside ${F.windowLabel(p)}. Table: Referring domain · DR/authority · First seen · Linking page · Target URL · Anchor text · Follow/nofollow · Relevance to ${F.categoryOf(p)} · Link type (editorial / directory / PR / UGC / partner / paid-looking) · Est. value. Then the counts: domains gained, domains lost, net movement, and the same for each competitor over the same period.

b) QUALITY OF WHAT WAS GAINED. Table: Authority band (90+, 80–89, 60–79, 40–59, 20–39, 0–19) · Domains gained by ${p.brand} · By each competitor · Share of total. Then the reading: is ${p.brand} acquiring links at the authority level its ambitions require, and how does the shape of its acquisition compare with the competitors who are outranking it?

c) RELEVANCE. Links judged on topical fit rather than authority alone. Table: Referring domain · Its topic · Relevance to ${F.categoryOf(p)} (high/medium/low/none) · Why it links · Value. State what proportion of the profile is topically relevant, and how that compares with each competitor.

d) THE BACKLINK SCORE. A composite score for ${p.brand}'s profile — authority, relevance, diversity, anchor health, follow ratio, velocity and growth — with the components and weights stated. Table: Component · Weight · ${p.brand} · each competitor · Gap. Then the total, and ${F.compareLabel(p) ? 'the movement between the two periods with a GREEN/RED marker.' : 'the trend across the window.'}

e) TOXICITY. Table: Domain · Why it is flagged (PBN characteristics, link farm, hacked site, adult/gambling irrelevance, sitewide footer link, obvious paid network, spam score) · Severity · Evidence · Recommendation (ignore / monitor / disavow) · Reasoning. Then the toxic score, the proportion of the profile it represents, and — for anything marked disavow — the complete disavow file, ready to upload, with the justification for each line. Be conservative and say so: name what you deliberately did NOT disavow and why.

f) ANCHOR TEXT PROFILE. Distribution across branded, naked URL, generic, exact-match, partial-match and image anchors, for ${p.brand} and each competitor. Table: Anchor type · ${p.brand} % · each competitor % · Natural range for this category · Verdict. Flag any over-optimisation pattern explicitly, with the specific anchors and domains involved.

g) THE OPPORTUNITY MISSED. The links ${p.brand} could have had in this window and did not: publications that covered the category and did not mention it, competitor links from sources that would link to ${p.brand} too, unlinked brand mentions, broken pages on relevant sites where ${p.brand} has a replacement, resource pages and industry directories it is absent from, and category events, associations and awards it did not appear in. Table: Opportunity · Domain · Authority · Why it is winnable · Which competitors already have it · The approach · Effort · Priority. Be concrete: name the domains.

h) CONTENT QUALITY FOR LINKS. What ${p.brand} publishes that is actually linkable, what competitors publish that earns them links, and the specific assets ${p.brand} would need to build to earn the links in (g). Table: Asset type · Who links to this kind of thing · Est. links earnable · Effort · Priority.

i) THE OFF-PAGE FIX LIST. Table: Action · Targets · Expected links · Authority range · Effort · Owner · Sequence · Verification.`;

module.exports = {
  key: 'offpage_audit',
  run: (p, prior, progress, fp) => F.runAgent(
    { key: 'offpage_audit', title: 'Off-Page / Backlink Audit', system: SYSTEM, instruction }, p, prior, progress, fp)
};
