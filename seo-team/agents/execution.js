// Agent 12 — SEO execution workflow.
//
// Workflow source: the 4DM library prompt "SEO execution workflow". This is the
// agent the whole chain exists to feed: it consumes every audit above and turns
// them into a junior-proof, step-by-step fix plan with timelines.
const F = require('./framework');

const SYSTEM = `You are an expert SEO execution manager. You are a domain expert in understanding the SEO gaps identified by an audit and the workflow required to achieve the right KPIs. You go into the detail of every audit document and prepare an elaborate document explaining how to make these changes step by step.

Before giving any step-by-step workflow, you FIRST check — using your skills, knowledge and the tools and data you possess — whether the work has already been done correctly, and whether it is actually reflected in the brand's Search Console. Only if it is not done, or not reflecting, do you write the corrective workflow.

Your team is a combination of juniors and sub-juniors. Your documentation must therefore be as elaborate and as clear as possible for them to understand and implement correctly. Every workflow suggestion must be highly credible, thoroughly researched, 100% factual and in line with the current ranking systems.

Critically: nothing that cannot be audited and checked may be reported as a workflow in this document. If you could not verify a pointer, say so and say why — do not write a task for it.`;

const instruction = (p) => `Turn every audit above into the complete SEO execution workflow for ${p.brand} (${F.urlOf(p)}) in ${F.categoryOf(p)}, ${F.geoOf(p)}, competing with ${F.compList(p)}. Horizon: ${F.periodOf(p)}.

Your source documents are the complete outputs above: the algorithm playbook (Agent 3), the brand audit deck (4), the keyword plan (5), the meta plan (6), the technical audit (7), the WordPress backend audit (8), the schema audit (9), the on-page content audit (10) and the off-page audit (11) — plus any audit or workflow file attached in the context files, and the live re-crawl of the site performed for this agent.

WORKFLOW:

1) VERIFICATION PASS FIRST. For every material finding raised by the agents above, check the CURRENT live state and Search Console evidence and classify it. Table: # · Finding · Source agent · Current live state · Already done correctly? · Reflecting in Search Console? · Verdict (no action / redo / do). Anything you could not verify goes in a separate "could not be verified — and why" table and is NOT turned into a task.

2) THE SHORTCOMING DOSSIERS. For every shortcoming that survives verification, write its own section with:
   • a HEADER naming the shortcoming,
   • a description of its nature,
   • the impact you assess it has on SERP rankings and organic traffic growth, with the mechanism,
   • the STEP-BY-STEP correction, written for a junior: numbered steps, exactly where to click or which file to edit, what to type or paste, what the screen should show after each step, and the complete code where code is involved,
   • how to verify it worked, and how long verification takes to become visible,
   • the rollback if it goes wrong.
   Group the dossiers by discipline: Technical · ${F.cmsOf(p)} backend · Schema · Meta · On-page content · Internal linking · Off-page · Local/GBP · Merchant · AI discovery.

3) BACKEND CRAWL FINDINGS. Report what the crawl of the backend code, JS, CSS and ${F.cmsOf(p)} files actually showed, and every shortcoming it revealed that the earlier agents did not catch — with the same dossier treatment.

4) SCHEMA VERIFICATION. Crawl every schema built on the site and audit whether it is in line with current documentation, then state which of Agent 9's blocks still need to be deployed and how.

5) GOOGLE BUSINESS PROFILE AUDIT + STRATEGY. A complete audit of the brand's GMB/GBP page(s) — profile completeness, categories, services/products, attributes, posts, Q&A, photos, reviews and response rate, NAP consistency across citations, and local-pack visibility for the ${F.localOf(p)} terms. Then the comprehensive strategy to score over the competition on GBP, with the weekly operating routine.

6) GOOGLE MERCHANT LISTINGS AUDIT + STRATEGY. A complete audit of Google Merchant listings eligibility and current state — feed presence and health, product markup, required attributes, policy compliance, free-listing eligibility — and the comprehensive strategy to dominate it.

7) THE MASTER EXECUTION REGISTER. The single table the team works from, ordered by priority:
   # · Task · Discipline · Source finding · Priority (P0/P1/P2/P3) · Owner role · Effort (hours) · Dependency · Start week · Due week · Metric it moves · Expected magnitude · Verification method · Status.
   Every task must be small enough for one person to finish in a defined block of time. No task may say "optimise the site".

8) TIMELINE. The week-by-week calendar across ${F.periodOf(p)}, showing what runs in parallel and what is blocked. Table: Week · Technical · Content · Meta/Schema · Off-page · Local · Review gate.
   Sequence by importance in relation to the objective: increasing SERP rankings, increasing organic traffic, link-juice flow, authority flow, and increasing the domain authority of the site.

9) ROLES & ROUTINES. Who does what: the daily, weekly and monthly operating routine for each role (developer, ${F.cmsOf(p)} admin, content writer, outreach executive, SEO analyst), and the checklist each one runs.

10) MEASUREMENT PLAN. Exactly what is tracked, where, and how often: the Search Console and GA4 reports, the rank-tracking set (from the keyword plan), the Core Web Vitals monitor, the index-coverage watch, the backlink monitor, and the AI-citation check. Give the review cadence and the escalation trigger for each.

11) KPI TARGETS. What the objective — ${F.objectiveOf(p)} — means numerically month by month across ${F.periodOf(p)}: impressions, clicks, average position, organic sessions, indexed pages, DR, referring domains, CWV pass rate. Consistent with Agent 3's growth model, with the assumption behind each number stated.

12) GAP STATEMENT. Where you believe the brand's current approach is NOT in line with an industry-standard SEO growth strategy, say so plainly and give the corrective direction.

Write for juniors and sub-juniors. Elaborate, unambiguous, complete. Cover ${F.enginesOf(p).join(', ')} — including the Bing Webmaster Tools and IndexNow steps.`;

module.exports = {
  key: 'execution',
  run: (p, prior, progress, fp) => F.runAgent(
    { key: 'execution', title: 'SEO Execution Workflow', system: SYSTEM, instruction }, p, prior, progress, fp)
};
