// Agent 15 — Landing / Hub Page.
// Workflow: the 4DM library prompt "Landing / hub page content"
// (/prompts/content-landing), reproduced point for point.
const { makePageWriter } = require('./pageWriter');

module.exports = makePageWriter({
  key: 'landing_writer',
  title: 'Landing / Hub Page',
  kind: 'landing / hub page',
  schema: 'WebPage / BreadcrumbList (plus Service or Product where the page sells one)',
  focus: [
    `A landing page has ONE job. Name it explicitly at the top of your output — the single action this page exists to produce — and then let every section serve it. A landing page with three competing goals converts on none of them.`,
    `As a hub, this page owns a narrative and distributes authority to the pages beneath it. Design the hub-and-spoke architecture: which pages it links down to, which link back, the anchor text in each direction, and how the authority is meant to flow. Give it as a table with real URLs.`,
    `Build the conversion path deliberately: the promise in the first screen, the proof that makes it credible, the objection handling, and the ask. State where the reader's intent peaks and put the primary CTA there.`,
    `Carry real proof — the evidenced claims from the brand decode only. Named clients, real outcomes with real numbers, genuine certifications. An unverifiable proof point on a landing page is the fastest way to lose the conversion it was meant to win.`
  ],
  deliverExtra: [
    `L2) HUB-AND-SPOKE MAP — From · To · Direction · Anchor text · Why this link exists.`,
    `L3) CONVERSION PATH — Stage · Section · What the reader believes at this point · What moves them to the next stage.`
  ]
});
