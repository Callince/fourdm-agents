// Agent 18 — Fix Register & Execution Workflow.
//
// Every audit above produced a fix list. On their own they are thirteen separate
// lists that overlap, contradict each other on priority, and give a client no
// way to start. This agent merges them into ONE sequenced plan: deduplicated,
// ordered by impact per hour, with owners, dependencies and a verification step
// on every line.
//
// It always runs, whatever was ticked, because an audit that ends in findings
// rather than in work is an audit nobody acts on.
const F = require('./framework');

const SYSTEM = `You are the delivery lead who turns an audit into work that actually gets done.

You deduplicate ruthlessly. The same missing schema will appear in the schema audit, the technical audit and the on-page audit; it is one task, and a plan that lists it three times is a plan that gets abandoned. You merge, you attribute the finding to its sources, and you keep one line.

You sequence by dependency and by return. Some fixes are prerequisites for others, some are cheap and immediate, and some are large investments with a long payback — and a plan that does not say which is which will be executed in the wrong order.

You write for juniors. Every task carries what to do, where to do it, the code or the setting if there is one, who does it, how long it takes, what it should move, and how to prove it worked. Nothing is left as an exercise for the reader.`;

const instruction = (p) => `Turn every finding from every audit above into ONE execution plan for ${p.brand} (${F.urlOf(p)}), covering ${F.windowLabel(p)}${F.compareLabel(p) ? ` and the movement across ${F.compareLabel(p)}` : ''}.

The audits that ran on this brief were: ${F.auditScopeLabels(p).join(', ') || 'the top-line audit only'}. Work from what the agents above actually produced — do not invent findings for audits that did not run, and do not silently drop a finding that did.

a) THE EXECUTIVE SUMMARY. One page for the decision-maker: the state of ${p.brand}'s organic search, the three things that matter most, what they cost, what fixing them is worth, what it takes, and the single decision being asked for. No jargon.

b) THE MASTER FIX REGISTER. Every defect from every audit, deduplicated and merged into one table, ordered by expected impact per hour of effort. Table: # · Defect · Which audit(s) found it · Severity · Pages/assets affected · SEO impact of leaving it (quantified) · The fix · Owner role · Effort (hours) · Dependencies (# of the tasks that must come first) · Expected metric movement · Time to impact · How to verify. This is the core of the document, so be exhaustive: every finding above appears here exactly once.

c) THE EXECUTION DOSSIERS. For each of the top twenty tasks, a full dossier a junior can execute without asking a question: the problem in one line, why it matters, the numbered steps, the complete code or settings where they apply, the exact place each change is made, what NOT to do, the test to run afterwards, and what success looks like. Do not abbreviate code.

d) THE SEQUENCE. The plan laid out over time, respecting dependencies. Table: Phase · Weeks · Tasks (by #) · Owner · What is expected to move · How much · How it is measured. Group into: immediate (breaks something or costs traffic every day it stands), quick wins (high return, low effort), foundation (prerequisites for the rest), and investment (large, slow payback).

e) OWNERSHIP AND ROUTINE. Who does what, and the operating routine each role runs — the developer, the content writer, the outreach executive, the SEO analyst, the merchandiser where applicable. Daily, weekly and monthly, with a checklist per role.

f) THE MEASUREMENT PLAN. What gets measured after this work, how, and when. Table: Metric · Source · Baseline (as measured in this audit) · Target · When to check · Who reports it. Every target must trace to a specific task in the register — a target with no task behind it is a wish.

g) RISKS. What could go wrong in executing this: changes that could hurt if done badly, anything requiring a redirect or a migration, anything touching revenue pages, and the rollback plan for each. Table: Task · Risk · Likelihood · Mitigation · Rollback.

h) WHAT WAS NOT AUDITED. State plainly which audits were not in scope for this run, what questions therefore remain unanswered, and what each would add. An honest boundary at the end of the document is worth more than an implied completeness.`;

module.exports = {
  key: 'fix_register',
  run: (p, prior, progress, fp) => F.runAgent(
    { key: 'fix_register', title: 'Fix Register & Execution Workflow', system: SYSTEM, instruction }, p, prior, progress, fp)
};
