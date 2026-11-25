// Report export: a real .docx (minimal OOXML in a stored zip, set in Newsreader and Inter with Georgia and Arial fallbacks) and a Markdown
// brief. The coverage meter prints on the first page of the social section.
import { fmtWindow } from './window.js';
import { LENSES } from './lenses.js';
import * as fmt from './fmt.js';

const CRC = (() => { const t = new Uint32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; })();
const crc32 = (b) => { let c = 0xffffffff; for (const x of b) c = CRC[(c ^ x) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };

function zip(files) {
  const parts = [], central = []; let off = 0;
  for (const [name, content] of files) {
    const data = Buffer.from(content, 'utf8'), nm = Buffer.from(name), crc = crc32(data);
    const h = Buffer.alloc(30); h.writeUInt32LE(0x04034b50, 0); h.writeUInt16LE(20, 4); h.writeUInt16LE(0, 6); h.writeUInt16LE(0, 8); h.writeUInt32LE(0, 10);
    h.writeUInt32LE(crc, 14); h.writeUInt32LE(data.length, 18); h.writeUInt32LE(data.length, 22); h.writeUInt16LE(nm.length, 26); h.writeUInt16LE(0, 28);
    parts.push(h, nm, data);
    const c = Buffer.alloc(46); c.writeUInt32LE(0x02014b50, 0); c.writeUInt16LE(20, 4); c.writeUInt16LE(20, 6); c.writeUInt16LE(0, 8); c.writeUInt16LE(0, 10); c.writeUInt32LE(0, 12);
    c.writeUInt32LE(crc, 16); c.writeUInt32LE(data.length, 20); c.writeUInt32LE(data.length, 24); c.writeUInt16LE(nm.length, 28); c.writeUInt32LE(0, 30); c.writeUInt32LE(0, 34); c.writeUInt32LE(0, 38); c.writeUInt32LE(off, 42);
    central.push(c, nm); off += 30 + nm.length + data.length;
  }
  const cd = Buffer.concat(central); const e = Buffer.alloc(22);
  e.writeUInt32LE(0x06054b50, 0); e.writeUInt16LE(files.length, 8); e.writeUInt16LE(files.length, 10); e.writeUInt32LE(cd.length, 12); e.writeUInt32LE(off, 16);
  return Buffer.concat([...parts, cd, e]);
}

const esc = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const run = (t, { b, i, size, color, font } = {}) => `<w:r><w:rPr>${font ? `<w:rFonts w:ascii="${font}" w:hAnsi="${font}"/>` : ''}${b ? '<w:b/>' : ''}${i ? '<w:i/>' : ''}${color ? `<w:color w:val="${color}"/>` : ''}${size ? `<w:sz w:val="${size}"/>` : ''}</w:rPr><w:t xml:space="preserve">${esc(t)}</w:t></w:r>`;
const para = (runs, { space = 120, rule } = {}) => `<w:p><w:pPr><w:spacing w:after="${space}"/>${rule ? '<w:pBdr><w:top w:val="single" w:sz="6" w:space="6" w:color="121212"/></w:pBdr>' : ''}</w:pPr>${runs}</w:p>`;
const pageBreak = '<w:p><w:r><w:br w:type="page"/></w:r></w:p>';
const STATUS_COLOR = { confirmed: '1E6B4F', disputed: '9A3B1F', 'single source': '5E5A54' };

// The insights brief as plain blocks, shared by .docx and .md: headings, points with
// evidence ids, and the evidence they cite (facts and claim cards) for an appendix.
export function insightBlocks(I) {
  if (!I) return null;
  const S = I.synth, R = I.rules, out = []; const cited = new Set();
  const H = (t) => out.push({ h: t }); const L = (t) => out.push({ label: t }); const P = (t, ev, why) => { (ev || []).forEach((e) => cited.add(e)); out.push({ p: t, why, ev: ev || [] }); }; const T = (t) => out.push({ t });
  const pc = (x) => Math.round(100 * x) + '%';
  H('The reading'); if (S?.headline) P(S.headline.text, S.headline.evidence); if (I.note) T(I.note);
  if (S?.risks?.length) { L('How it could escalate'); S.risks.forEach((x) => P(x.text, x.evidence)); }
  H('Key figures'); (I.keyNumbers || []).forEach((k) => P(`${k.value}: ${k.context.slice(0, 220)} (${k.status}; ${k.outletCount} outlet${k.outletCount === 1 ? '' : 's'}: ${k.outlets.slice(0, 4).join(', ')})`, [k.fact]));
  if (I.conflicts?.length) { L('Competing figures'); I.conflicts.forEach((c) => P(c.values.join(' against '), [c.fact])); }
  H('How it is spreading'); (S?.why_it_spread || []).forEach((x) => P(x.text, x.evidence)); [I.spread?.origin?.fact, ...(I.spread?.facts || [])].filter(Boolean).forEach((f) => P(I.facts.find((x) => x.id === f)?.text, [f]));
  H('Where it is spreading'); (I.where?.facts || []).forEach((f) => P(I.facts.find((x) => x.id === f)?.text, [f]));
  H('What is driving the spread'); (I.drivers || []).forEach((d) => P(`${d.name}: ${Math.round(100 * d.score)} of 100. ${d.basis}.`, [d.fact]));
  H('How social media is reacting'); (I.reaction?.facts || []).forEach((f) => P(I.facts.find((x) => x.id === f)?.text, [f]));
  (I.reaction?.types || []).forEach((t) => T(`${t.name[0].toUpperCase() + t.name.slice(1)}, ${pc(t.share)} of comments${t.examples[0] ? `: “${t.examples[0]}”` : ''}`));
  T('On the platforms covered, not the public at large. Tone is scored for English comments only.');
  H('Who the narrative favours, and who it hurts'); (S?.who_it_favours || []).forEach((x) => P(x.text, x.evidence));
  for (const [type, label] of [['person', 'Personalities'], ['organisation or brand', 'Brands and organisations']]) {
    const rows = (I.actors || []).filter((a) => a.type === type); if (!rows.length) continue; L(label);
    rows.forEach((a) => P(`${a.name}: ${a.verdict.toUpperCase()}. Tone in reports ${a.newsTone.toFixed(2)}${a.socialTone == null ? '' : `, in comments ${a.socialTone.toFixed(2)}`}; quoted voice ${pc(a.voice)}; ${a.news} claims, ${a.social} comments.`, [a.fact]));
  }
  H('Narratives and counter-narratives');
  if (I.narratives?.dominant) P(`Dominant: ${I.narratives.dominant.label}`, [I.narratives.dominant.fact]);
  (I.narratives?.counters || []).forEach((c) => P(`${c.kind[0].toUpperCase() + c.kind.slice(1)}: ${c.label}`, [c.fact]));
  const counter = S?.counter_narrative?.length ? S.counter_narrative : R?.counter || [];
  if (counter.length) { L(`Counter-narrative${I.perspective ? ' for ' + I.perspective : ''} (advisory)`); counter.forEach((x) => P(x.message, x.evidence, x.why)); }
  H('Key causes'); (S?.key_causes || []).forEach((x) => P(x.text, x.evidence)); (I.causes || []).forEach((c) => P(`Stated: “${c.text.slice(0, 240)}” (${c.status})`, [c.fact]));
  H('Communication strategy (advisory)');
  const st = S?.short_term?.length ? S.short_term : R?.short || [], lt = S?.long_term?.length ? S.long_term : R?.long || [];
  L('Next 72 hours'); st.forEach((x) => P(x.action, x.evidence, x.why));
  L('Weeks and months'); lt.forEach((x) => P(x.action, x.evidence, x.why));
  if (S?.watch_next?.length) { H('What to watch next'); S.watch_next.forEach((w) => P(w.signal + (w.why ? ` (${w.why})` : ''), [])); }
  T(`Measured in code from ${I.facts?.length || 0} facts and the story’s claim cards.${S ? ` Interpretation written from these facts; every point cites its evidence, and ${I.dropped?.length || 0} point${I.dropped?.length === 1 ? ' was' : 's were'} dropped in code for citing nothing or using a number not in its evidence.` : ''} Advisory sections are recommendations, not findings.`);
  const evidence = [...cited].filter(Boolean).sort((a, b) => (a[0] === b[0] ? (a[0] === 'F' ? +a.slice(1) - +b.slice(1) : a.localeCompare(b)) : a[0] === 'F' ? -1 : 1))
    .map((id) => ({ id, text: I.facts?.find((f) => f.id === id)?.text || I.claims?.[id]?.text || null, status: I.claims?.[id]?.status || null })).filter((e) => e.text);
  return { blocks: out, evidence };
}

export function docx({ story, lenses, sources, coverage, insights }) {
  // Newsreader for reading and headlines, Inter for labels: the app's own type. The font table below tells Word
  // to fall back to Georgia and Arial where these are not installed.
  const SERIF = 'Newsreader', DISPLAY = 'Newsreader', UI = 'Inter';
  const srcIdx = new Map(sources.map((s, i) => [s.id, i + 1]));
  let body = '';
  body += para(run('DIGIMARKS · STORY REPORT', { size: 16, color: '4D4A45', font: UI }));
  body += para(run(story.title || story.question, { size: 56, font: DISPLAY }), { space: 160 });
  body += para(run(`Question: ${story.question}`, { i: true, size: 22, font: SERIF, color: '4D4A45' }));
  const winTxt = story.plan?.fromDate ? `Window: ${fmtWindow(story.plan)} · ` : '';
  body += para(run(`${winTxt}Built ${fmt.dateTime(story.refreshed)} · ${story.data.counters?.documents || 0} documents from ${story.data.counters?.sources || 0} sources · ${story.data.counters?.claims || 0} claims`, { size: 18, font: UI, color: '4D4A45' }), { space: 320 });
  const ROMAN = ['I', 'II', 'III', 'IV', 'V', 'VI', 'VII', 'VIII', 'IX', 'X', 'XI', 'XII'];
  let n = 0;
  const IB = insightBlocks(insights);
  if (IB) {
    body += pageBreak + para(run('INSIGHTS BRIEF', { size: 18, font: UI, b: true }), { rule: true });
    if (insights.perspective) body += para(run(`Advice written for ${insights.perspective}.`, { i: true, size: 20, font: SERIF, color: '4D4A45' }));
    for (const b of IB.blocks) {
      if (b.h) body += para(run(b.h, { size: 30, font: DISPLAY }), { space: 80 });
      else if (b.label) body += para(run(b.label.toUpperCase(), { size: 15, font: UI, b: true, color: '4D4A45' }), { space: 60 });
      else if (b.t) body += para(run(b.t, { i: true, size: 18, font: SERIF, color: '4D4A45' }));
      else if (b.p) body += para(run(b.p, { size: 22, font: SERIF }) + (b.ev.length ? run('  [' + b.ev.join(', ') + ']', { size: 15, font: UI, color: '002FA7' }) : '') + (b.why ? run('  ' + b.why, { size: 18, font: UI, color: '4D4A45' }) : ''), { space: 100 });
    }
  }
  for (const l of LENSES) {
    const lens = lenses[l.id]; if (!lens) continue;
    if (l.id === 'social') {
      body += pageBreak + para(run(`${ROMAN[n++]}. ${l.name.toUpperCase()}`, { size: 18, font: UI, b: true }), { rule: true });
      body += para(run(coverage.summary, { b: true, size: 20, font: UI }));
      for (const r of coverage.rows) body += para(run(`${r.name}: ${r.state}`, { b: true, size: 18, font: UI }) + run(` — ${r.route}. ${r.target != null ? `Collected ${r.collected} of ${r.target} target. ` : ''}${r.zero || r.reason || ''} Excludes: ${r.excludes}.`, { size: 18, font: UI, color: '4D4A45' }), { space: 60 });
      body += para(run('The conversation described is the sample collected on the platforms covered. Social media users are not a representative sample of the population.', { i: true, size: 18, font: SERIF, color: '4D4A45' }), { space: 200 });
    } else body += para(run(`${ROMAN[n++]}. ${l.name.toUpperCase()}`, { size: 18, font: UI, b: true }), { rule: true });
    for (const s of lens.sentences) {
      if (s.label) { body += para(run(s.text, { i: true, size: 22, font: SERIF, color: '4D4A45' })); continue; }
      const refs = [...new Set((s.docs || []).map((d) => srcIdx.get(d)).filter(Boolean))].sort((a, b) => a - b);
      body += para((s.status && s.status !== 'conversation' ? run(s.status.toUpperCase() + '  ', { size: 15, font: UI, b: true, color: STATUS_COLOR[s.status] || '4D4A45' }) : '') + run(s.text, { size: 23, font: SERIF }) + (refs.length ? run(' [' + refs.join(', ') + ']', { size: 16, font: UI, color: '002FA7' }) : '') + (s.meta ? run('  · ' + s.meta, { size: 16, font: UI, color: '4D4A45' }) : ''));
    }
  }
  if (IB?.evidence.length) {
    body += pageBreak + para(run('EVIDENCE FOR THE INSIGHTS BRIEF', { size: 18, font: UI, b: true }), { rule: true });
    for (const e of IB.evidence) body += para(run(e.id + '  ', { b: true, size: 16, font: UI, color: '002FA7' }) + (e.status ? run(e.status.toUpperCase() + '  ', { size: 14, font: UI, b: true, color: STATUS_COLOR[e.status] || '4D4A45' }) : '') + run(e.text, { size: 18, font: SERIF }), { space: 60 });
  }
  body += pageBreak + para(run('SOURCES', { size: 18, font: UI, b: true }), { rule: true });
  sources.forEach((s, i) => { body += para(run(`${i + 1}. ${s.outlet}`, { b: true, size: 18, font: UI }) + run(` — ${s.title} (${fmt.dateTime(s.published)}) ${s.url}`, { size: 18, font: UI, color: '4D4A45' }), { space: 60 }); });
  body += para(run('Every sentence is traceable to the claim cards and documents cited. Claims are summarised and attributed, never reproduced; quotes are kept short and exact.', { i: true, size: 18, font: SERIF, color: '4D4A45' }));
  const doc = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${body}<w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1300" w:right="1300" w:bottom="1300" w:left="1300" w:header="700" w:footer="700" w:gutter="0"/></w:sectPr></w:body></w:document>`;
  const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
  const fontTable = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:fonts xmlns:w="${W}">`
    + `<w:font w:name="Newsreader"><w:altName w:val="Georgia"/><w:panose1 w:val="02040503050406030204"/><w:charset w:val="00"/><w:family w:val="roman"/><w:pitch w:val="variable"/></w:font>`
    + `<w:font w:name="Inter"><w:altName w:val="Arial"/><w:panose1 w:val="020B0502030000000004"/><w:charset w:val="00"/><w:family w:val="swiss"/><w:pitch w:val="variable"/></w:font></w:fonts>`;
  // Document defaults: Newsreader body text, so any run without its own font still reads in the house face.
  const styles = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:styles xmlns:w="${W}"><w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Newsreader" w:hAnsi="Newsreader" w:cs="Georgia"/><w:sz w:val="22"/><w:lang w:val="en-IN"/></w:rPr></w:rPrDefault><w:pPrDefault><w:pPr><w:spacing w:after="120" w:line="300" w:lineRule="auto"/></w:pPr></w:pPrDefault></w:docDefaults></w:styles>`;
  return zip([
    ['[Content_Types].xml', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/><Override PartName="/word/fontTable.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.fontTable+xml"/><Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/></Types>'],
    ['_rels/.rels', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>'],
    ['word/_rels/document.xml.rels', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/fontTable" Target="fontTable.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>'],
    ['word/document.xml', doc],
    ['word/fontTable.xml', fontTable],
    ['word/styles.xml', styles],
  ]);
}

export function markdown({ story, lenses, sources, coverage, insights }) {
  const srcIdx = new Map(sources.map((s, i) => [s.id, i + 1]));
  let md = `# ${story.title || story.question}\n\n*${story.question}*\n\n${story.plan?.fromDate ? `Window: ${fmtWindow(story.plan)}. ` : ''}Built ${fmt.dateTime(story.refreshed)}.\n\n`;
  const IB = insightBlocks(insights);
  if (IB) {
    md += `## Insights brief\n\n${insights.perspective ? `*Advice written for ${insights.perspective}.*\n\n` : ''}`;
    for (const b of IB.blocks) md += b.h ? `### ${b.h}\n\n` : b.label ? `**${b.label}**\n\n` : b.t ? `*${b.t}*\n\n` : `- ${b.p}${b.ev.length ? ` [${b.ev.join(', ')}]` : ''}${b.why ? ` (${b.why})` : ''}\n`;
    md += '\n';
  }
  for (const l of LENSES) {
    const lens = lenses[l.id]; if (!lens) continue;
    md += `## ${l.name}\n\n`;
    if (l.id === 'social') md += `**${coverage.summary}**\n\n` + coverage.rows.map((r) => `- ${r.name}: ${r.state}${r.target != null ? ` (${r.collected} of ${r.target})` : ''} — excludes ${r.excludes}`).join('\n') + '\n\n';
    for (const s of lens.sentences) {
      if (s.label) { md += `*${s.text}*\n\n`; continue; }
      const refs = [...new Set((s.docs || []).map((d) => srcIdx.get(d)).filter(Boolean))].sort((a, b) => a - b);
      md += `- ${s.status && s.status !== 'conversation' ? `**${s.status}** · ` : ''}${s.text}${refs.length ? ' [' + refs.join(', ') + ']' : ''}${s.meta ? ` _(${s.meta})_` : ''}\n`;
    }
    md += '\n';
  }
  if (IB?.evidence.length) md += '## Evidence for the insights brief\n\n' + IB.evidence.map((e) => `- **${e.id}**${e.status ? ` (${e.status})` : ''}: ${e.text}`).join('\n') + '\n\n';
  md += '## Sources\n\n' + sources.map((s, i) => `${i + 1}. ${s.outlet} — [${s.title}](${s.url}), ${fmt.dateTime(s.published)}`).join('\n') + '\n';
  return md;
}
