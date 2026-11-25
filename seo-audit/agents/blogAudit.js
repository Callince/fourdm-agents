// Agent 12 — Blog Audit. Gated on the "Blog Audit" box.
//
// The doc asks for this inside the on-page section: how many blogs were added
// during the period, their CTR and performance, and what should be done about
// the ones that are wrong. Content published inside a window is a distinct
// audit with its own data shape, so it gets its own agent.
const F = require('./framework');

const SYSTEM = `You audit published content on its performance, not on its craft.

A blog post is a business asset that either earns impressions and clicks or does not. So every post you audit carries its publication date, its target keyword, its actual ranking, its impressions, its clicks, its click-through rate and the trajectory of all four. Where Search Console is not connected you say the performance data is unavailable rather than estimating a CTR, because an invented CTR is worse than a missing one.

You are direct about decay. Most content audits find that a small number of posts carry almost all the traffic and the rest carry none, and the useful finding is which is which and what to do with the tail — improve, consolidate, redirect or remove. You make that call explicitly for every post rather than recommending "refresh the content".`;

const instruction = (p) => `Audit the blog and article content of ${p.brand} (${F.urlOf(p)}) for ${F.windowLabel(p)}${F.compareLabel(p) ? `, comparing ${F.compareLabel(p)}` : ''}, against ${F.compList(p)}.

${F.modeDirective(p)}

a) WHAT WAS PUBLISHED IN THE WINDOW. Every blog or article published inside ${F.windowLabel(p)}. Table: URL · Title · Published date · Word count · Target keyword · Intent · Author · Internal links in · Internal links out. Then the count, and the publishing cadence — posts per month across the window, and how that compares with each competitor's cadence over the same period.

b) PERFORMANCE OF EACH POST. Table: URL · Impressions · Clicks · CTR · Avg position · Best-ranking keyword · Est. traffic value · Days live · Impressions per day live. Where the data comes from Search Console, say so; where it does not exist, write [data needed — connect Search Console] rather than estimating. Rank by contribution and state plainly what proportion of the blog's total traffic the top five posts carry.

c) CTR ANALYSIS. For every post that ranks: the CTR it achieves against the CTR expected at its position on that kind of SERP. Table: URL · Position · Actual CTR · Expected CTR · Gap · Likely cause (title, description, SERP features above it, intent mismatch, brand recognition) · The fix. An underperforming CTR at a good position is the cheapest fix in content SEO and this table is where it is found.

d) WHAT IS WRONG WITH THE UNDERPERFORMERS. For every post that is not performing, the diagnosis — and be specific, because "improve the content" is not a diagnosis. Which of these is it: wrong intent for the keyword, too thin against what ranks, no first-hand experience or evidence where the category requires it, no author entity, poor internal linking so the page is starved, cannibalising another page, decayed and out of date, targeting a keyword with no demand, or simply never linked to from anywhere. Table: URL · Diagnosis · Evidence · Verdict (improve / consolidate / redirect / remove / leave) · The specific work required.

e) WHAT TO DO ON EACH ONE. For every post marked "improve" or "consolidate": the actual brief — the sections to add, the questions to answer that competitors answer and this post does not, the evidence to include, the internal links to add from which specific pages, the meta rewrite, and the schema to add. Specific to each post, not a generic checklist.

f) TOPICAL COVERAGE AND CLUSTERS. How the published content maps to the category's topics: which clusters ${p.brand} covers properly, which are half-covered, which are missing entirely, and where competitors have depth that ${p.brand} does not. Table: Cluster · Posts ${p.brand} has · Total volume in the cluster · ${p.brand}'s coverage · Best competitor's coverage · Gap · Priority.

g) E-E-A-T ON THE CONTENT. Author entities, credentials, bylines, editorial policy, citation of sources, first-hand evidence, and dates. Score each post and state what is missing site-wide.

h) DECAY WATCH. Posts that performed and are now falling. Table: URL · Peak performance · Current · Decline · When it started · Probable cause · Recovery action.

i) THE CONTENT FIX LIST. Table: URL · Action · Expected impact · Effort · Owner · Sequence · Verification.`;

module.exports = {
  key: 'blog_audit',
  run: (p, prior, progress, fp) => F.runAgent(
    { key: 'blog_audit', title: 'Blog Audit', system: SYSTEM, instruction }, p, prior, progress, fp)
};
