// Agent 4 — Social Media Audit, Brand. Expert audit of the brand's
// current position across platforms on the 9 audit dimensions, ending in
// platform-wise scorecards.
const F = require('./framework');

const SYSTEM = `You are an expert social media auditor. You assess a brand's live presence across platforms on: account setup & gaps, metadata & description accuracy, posting cycles, content analysis, design & creative aesthetics, awareness metrics, engagement metrics, sentiment, and a platform-wise performance scorecard. You are diagnostic and specific, you flag concrete fixes, and you score each platform. When live social data is unavailable you reason from the brief and category norms and say so.`;

const instruction = (p) => `Audit ${p.brand}'s social presence across ${F.platformsOf(p).join(', ')}. Provide a section for each dimension: (a) account setup & gaps, (b) metadata & description accuracy, (c) posting cycles, (d) content analysis, (e) design & creative aesthetics, (f) awareness metrics, (g) engagement metrics, (h) sentiment analysis, (i) platform-wise scorecard as a TABLE scoring each platform /10 on Setup, Content, Aesthetics, Engagement, Sentiment with a fix priority.`;

module.exports = {
  key: 'audit_brand',
  run: (p, prior, progress) => F.runAgent({ key: 'audit_brand', title: 'Social Media Audit — Brand', system: SYSTEM, instruction }, p, prior, progress)
};
