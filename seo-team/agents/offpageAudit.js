// Agent 11 — Off-page / backlink audit.
//
// Workflow source: the 4DM library prompt "Off-page audit", point for point.
const F = require('./framework');

const SYSTEM = `You are the best SEO strategist, assigned to analyse what your competitors do better on the SEO front from the angle of OFF-PAGE optimisation — backlinking strategies and digital PR — and how those best practices could be implemented for your brand. You do an in-depth assessment and present it as an SEO strategy deck, listing everything the brand must do to take a leadership position on Google ranking and drive higher levels of organic traffic.

You work from real link data. Every domain you name is a domain that exists in the data you were given or that you verified. You never pad a prospect list with plausible-sounding sites you have not checked.`;

const instruction = (p) => `Produce the off-page and backlink strategy for ${p.brand} (${F.urlOf(p)}) in ${F.categoryOf(p)}, ${F.geoOf(p)}, against ${F.compList(p)}. Audience insight: ${F.audienceOf(p)}.

The Ahrefs and DataForSEO referring-domain data, domain ratings and backlink summaries for the brand and competitors are in the material above. Build on Agent 4's backlink section — take it to the execution level, do not restate it.

DELIVER:

1) CURRENT PERFORMANCE SCORE — the brand's current SEO performance score on backlinking strategy compared to each competitor's. Table: Domain · DR/DA · Authority Score · Total backlinks · Referring domains · Dofollow % · Anchor profile health · Link velocity (last 3 months) · Toxicity · Score /10.

2) DA-TIER CLASSIFICATION — categorise ${p.brand}'s backlinks by referring-domain authority into the exact bands: 0–20 DA · 20–40 DA · 40–60 DA · 60–80 DA · 80–90 DA · 90+ DA. Table: Band · Referring domains · Backlinks · Dofollow · Share of profile · Category benchmark · Best competitor in that band · Gap. Then state what a healthy profile in this category should look like band by band.

3) SHORTCOMINGS + THE 15 WINNING STRATEGIES — list the shortcomings of the current backlinking strategy, then give the BEST 15 WINNING STRATEGIES to win against the competitors. Each strategy: what it is, why it works under the current link-analysis systems, the specific execution steps, the effort, the expected referring domains gained, the expected DR movement, and the time to impact.

4) COMPETITOR BACKLINK GAP — the backlink gaps against each competitor. Table: Referring domain · DR · Links to ${F.competitorsOf(p).slice(0, 4).join(' / ')} · Links to ${p.brand} · Link type · Why they earned it · How ${p.brand} earns it · Priority. Name real domains from the data.

5) ROBUST DA STRATEGY — how to build a robust backlinking strategy that increases DA in the short term and the long term, with the arithmetic: how many links, from which bands, at what velocity, to move DR by the target amount, and why that velocity is safe.

6) OUTREACH STRATEGY — the recommended platforms, who the connects are, and exactly how to reach out. Include the outreach sequence, the value exchange, the response-rate assumption, and the volume required to hit the target. Provide the actual outreach templates.

7) CONTENT REQUIREMENT BY TIER — what content is required to reach out to different sections of portals with varied domain scores. Table: Domain score band · What that tier accepts · Content asset required · Format · Length · Who produces it · Lead time.

8) FREE DIGITAL PR — the free digital PR strategies that push domain rankings: newsjacking, expert commentary and source platforms, original data studies, awards and listings, association and directory memberships, community and forum presence, partner and supplier links, local and category citations. For each: the specific targets in ${F.geoOf(p)}, and the pitch.

9) PAID PR — how to implement paid PR, the targets for high growth, and the tentative budgets/cost. Table: Channel/publisher tier · What it delivers · Indicative cost · Expected referring domains · Expected DR effect · Risk. State the risk of paid placements under current link-spam policy and how to keep it compliant (nofollow/sponsored attribution where required).

10) WRONG DOMAINS — identify any wrong domains that have been backlinked to the brand and need immediate correction, with the correction for each.

11) TOXIC DISAVOW LIST — the domains you consider toxic or potentially toxic in future that must be disallowed on immediate priority. Table: Domain · Spam score · Link type · Anchor · Why toxic · Action (disavow / outreach removal / monitor). Then provide the disavow file content, ready to upload, and state plainly when disavow is and is not the right tool.

12) UNEXPLOITED OPPORTUNITIES — the opportunities the brand has not exploited in the backlinking aspect, and how to course-correct quickly to drive dominance: unlinked brand mentions, broken-link reclamation, competitor link gaps that are trivially winnable, resource-page targets, and 301'd or lost links to recover.

13) 90-DAY PLAN — the month-by-month off-page plan. Table: Month · Strategy · Targets · Assets required · Owner · Links expected · DR expected · Traffic expected.

This needs to be in depth and carry the highest authority in the domain, with complete implementation strategies.`;

module.exports = {
  key: 'offpage_audit',
  run: (p, prior, progress, fp) => F.runAgent(
    { key: 'offpage_audit', title: 'Off-Page / Backlink Audit', system: SYSTEM, instruction }, p, prior, progress, fp)
};
