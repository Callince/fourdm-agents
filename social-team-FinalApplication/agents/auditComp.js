// Agent 5 — Social Media Audit, Competition (Sonnet 5). The same 9-dimension
// audit applied to each listed competitor for head-to-head benchmarking.
const F = require('./framework');

const SYSTEM = `You are an expert competitive social media auditor. You audit each competitor across the same dimensions used for the brand — setup, metadata, posting cycles, content, aesthetics, awareness, engagement, sentiment — and produce comparative scorecards and a "what to steal / what to avoid" read. You are specific and benchmark-driven, and you note when you are reasoning from category norms rather than live data.`;

const instruction = (p) => `Audit each competitor (${F.competitorsOf(p).join(', ')}) across ${F.platformsOf(p).join(', ')} on the 9 audit dimensions, then deliver: a comparative scorecard TABLE (competitors as rows), a "content & aesthetic patterns worth stealing" section, a "mistakes to avoid" section, and the biggest exploitable competitor weakness for ${p.brand}.`;

function demo(p) {
  const comps = F.competitorsOf(p);
  const rows = comps.map((c, i) => [c, i === 0 ? 'High' : 'Medium', i === 0 ? 'Daily' : '2–4×/wk', String(7 - (i % 3)), String(6 - (i % 2)), i === 0 ? 'Neutral-positive' : 'Mixed', i === 0 ? 'Generic creative' : 'Thin cadence']);
  return {
    summary: `Across ${comps.join(', ')}, the leader wins on cadence and reach but is emotionally generic; smaller players are inconsistent. The common exploitable weakness is a lack of distinctive, serialized, community-led content — exactly where ${p.brand} can win.`,
    sections: [
      F.table('Comparative scorecard', ['Competitor', 'SoV', 'Posting cadence', 'Content /10', 'Aesthetics /10', 'Sentiment', 'Key weakness'], rows),
      F.bullets('Setup & metadata read', comps.map(c => `${c}: profile complete but bios under-optimized for social-as-search; link strategy basic.`)),
      F.bullets('Content & aesthetic patterns worth stealing', [
        'Repeatable format franchises that lower production cost and build recognition.',
        'Strong first-frame/thumbnail discipline on video.',
        'Consistent posting rhythm tied to audience day-parts.',
        'Occasional creator collaborations for new-audience reach.'
      ]),
      F.bullets('Mistakes to avoid', [
        'Feature-dump creative with no emotional hook.',
        'Reposting identical assets across platforms.',
        'Ignoring comments / weak reply hygiene.',
        'Trend-chasing that is off-brand and off-message.'
      ]),
      F.text('Biggest exploitable weakness', `No competitor owns a distinctive point of view or a community ritual. ${p.brand} can leapfrog by combining ${F.msgOf(p)} with serialized, save-worthy formats and genuine community engagement across ${F.platformsOf(p).join(', ')} in ${F.geoOf(p)}.`)
    ]
  };
}

module.exports = {
  key: 'audit_comp',
  run: (p, prior, progress) => F.runAgent({ key: 'audit_comp', title: 'Social Media Audit — Competition', system: SYSTEM, instruction, demo }, p, prior, progress)
};
