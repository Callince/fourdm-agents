// Client documents: upload → whole-document read → understanding → brief suggestions → what the apps receive.
// Uses a stand-in model service, so it spends nothing.   node test/docs.test.js
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'onboard-docs-'));
process.env.ONBOARD_DATA = tmp;
process.env.ANTHROPIC_API_KEY = 'test-key';

// A minimal .zip writer (stored entries) to build Office files for the test.
function zip(files) {
  const parts = [], central = []; let off = 0;
  for (const [name, text] of Object.entries(files)) {
    const n = Buffer.from(name), d = Buffer.from(text);
    const lh = Buffer.alloc(30); lh.writeUInt32LE(0x04034b50, 0); lh.writeUInt16LE(20, 4); lh.writeUInt32LE(d.length, 18); lh.writeUInt32LE(d.length, 22); lh.writeUInt16LE(n.length, 26);
    const ch = Buffer.alloc(46); ch.writeUInt32LE(0x02014b50, 0); ch.writeUInt16LE(20, 6); ch.writeUInt32LE(d.length, 20); ch.writeUInt32LE(d.length, 24); ch.writeUInt16LE(n.length, 28); ch.writeUInt32LE(off, 42);
    parts.push(lh, n, d); central.push(ch, n); off += 30 + n.length + d.length;
  }
  const cd = Buffer.concat(central), end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(central.length / 2, 8); end.writeUInt16LE(central.length / 2, 10); end.writeUInt32LE(cd.length, 12); end.writeUInt32LE(off, 16);
  return Buffer.concat([...parts, cd, end]);
}
const p = (t, style) => `<w:p>${style ? `<w:pPr><w:pStyle w:val="${style}"/></w:pPr>` : ''}<w:r><w:t xml:space="preserve">${t}</w:t></w:r></w:p>`;
const filler = Array.from({ length: 1500 }, (_, i) => p(`Paragraph ${i + 1} about the scooter range, dealers &amp; service quality in the south.`)).join('');
const docx = zip({
  'word/document.xml': `<w:document><w:body>${p('Komaki Launch Brief', 'Title')}${p('Background', 'Heading1')}${p('Komaki sells electric scooters across India.')}
    <w:tbl><w:tr><w:tc>${p('Budget')}</w:tc><w:tc>${p('18 lakh')}</w:tc></w:tr><w:tr><w:tc>${p('Period')}</w:tc><w:tc>${p('Jan to Mar 2027')}</w:tc></w:tr></w:tbl>
    ${filler}${p('Appendix', 'Heading1')}${p('LAST-LINE-MARKER the final sentence of the document.')}</w:body></w:document>`,
  'word/footnotes.xml': `<w:footnotes><w:footnote>${p('Footnote: figures are for FY26.')}</w:footnote></w:footnotes>`
});
const sp = (t, ph) => `<p:sp><p:nvSpPr><p:nvPr>${ph ? `<p:ph type="${ph}"/>` : ''}</p:nvPr></p:nvSpPr><p:txBody><a:p><a:r><a:t>${t}</a:t></a:r></a:p></p:txBody></p:sp>`;
const rel = (id, type, target) => `<Relationship Id="${id}" Type="http://x/${type}" Target="${target}"/>`;
const pptx = zip({
  'ppt/presentation.xml': '<p:presentation><p:sldIdLst><p:sldId id="1" r:id="rId2"/><p:sldId id="2" r:id="rId1"/></p:sldIdLst></p:presentation>',
  'ppt/_rels/presentation.xml.rels': `<Relationships>${rel('rId1', 'slide', 'slides/slide1.xml')}${rel('rId2', 'slide', 'slides/slide2.xml')}</Relationships>`,
  'ppt/slides/slide1.xml': `<p:sld>${sp('Second in the deck', 'title')}${sp('Closing point')}</p:sld>`,
  'ppt/slides/slide2.xml': `<p:sld>${sp('First in the deck', 'title')}${sp('Opening point')}</p:sld>`,
  'ppt/slides/_rels/slide2.xml.rels': `<Relationships>${rel('rId1', 'notesSlide', '../notesSlides/notesSlide1.xml')}</Relationships>`,
  'ppt/notesSlides/notesSlide1.xml': `<p:notes>${sp('Say the budget is fixed.')}${sp('7', 'sldNum')}</p:notes>`
});

// Stand-in model service: records what it was sent, streams back a reading.
const seen = [];
const reading = { document_type: 'Client brief', title: 'Komaki Launch Brief', one_line: 'Launch brief for an electric scooter brand.', summary: 'A brief.',
  sections: [{ heading: 'Background', where: 'start', points: ['Sells electric scooters'] }], key_facts: [{ topic: 'Budget', fact: '18 lakh', where: 'table' }], numbers: [{ what: 'Budget', value: '18 lakh', where: 'table' }],
  brief_fields: [{ key: 'brand', value: 'Komaki', evidence: 'Komaki sells electric scooters', where: 'Background' }, { key: 'budget', value: '18 lakh', evidence: 'Budget | 18 lakh', where: 'table' },
    { key: 'platforms', value: 'instagram, YouTube, Snapchat', evidence: 'x', where: '' }, { key: 'cms', value: 'Joomla', evidence: 'x', where: '' }, { key: 'display', value: 'yes', evidence: 'x', where: '' }, { key: 'not_a_field', value: 'x', evidence: '', where: '' }],
  open_questions: ['Which cities?'], cautions: [] };
const model = http.createServer((req, res) => {
  let b = ''; req.on('data', d => b += d); req.on('end', () => {
    seen.push({ headers: req.headers, body: JSON.parse(b) });
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    const ev = o => res.write(`event: ${o.type}\ndata: ${JSON.stringify(o)}\n\n`);
    ev({ type: 'message_start', message: { usage: { input_tokens: 50000 } } });
    const t = JSON.stringify(reading);
    for (let i = 0; i < t.length; i += 37) ev({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: t.slice(i, i + 37) } });
    ev({ type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 2000 } });
    res.end();
  });
});

(async () => {
  await new Promise(r => model.listen(0, '127.0.0.1', r));
  process.env.ONBOARD_ANTHROPIC_URL = `http://127.0.0.1:${model.address().port}`;
  const hub = require('../onboard/hub');
  const srv = http.createServer((req, res) => hub.handle(req, res, new URL(req.url, 'http://localhost')));
  await new Promise(r => srv.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${srv.address().port}/api/onboard`;
  const call = async (method, url, body, raw) => { const r = await fetch(base + url, { method, headers: raw || !body ? {} : { 'content-type': 'application/json' }, body: raw ? body : body ? JSON.stringify(body) : undefined }); return { status: r.status, json: await r.json().catch(() => null), res: r }; };
  const wait = async (cid, fid) => { for (let i = 0; i < 100; i++) { const c = (await call('GET', '/clients/' + cid)).json; const f = c.files.find(x => x.id === fid); if (f.ai && f.ai.status !== 'working') return f; await new Promise(r => setTimeout(r, 50)); } throw new Error('understanding never finished'); };

  const c = (await call('POST', '/clients', { fields: { brand: 'Komaki' }, tools: ['strategy'] })).json;

  // Word: every paragraph, the table, the footnote and the very last line are read.
  let r = await call('POST', `/clients/${c.id}/files?name=Launch%20brief.docx&kind=doc`, docx, true);
  assert.strictEqual(r.status, 200, JSON.stringify(r.json));
  let f = r.json.files.find(x => x.kind === 'doc');
  assert.strictEqual(f.read.unit, 'section'); assert.ok(f.read.words > 15000, 'whole document counted');
  assert.deepStrictEqual(f.read.outline, ['Komaki Launch Brief', 'Background', 'Appendix']);
  const text = await (await fetch(`${base}/clients/${c.id}/files/${f.id}/text`)).text();
  assert.ok(text.includes('# Komaki Launch Brief') && text.includes('| Budget | 18 lakh |') && text.includes('dealers & service') && text.includes('Paragraph 1500 ') && text.includes('LAST-LINE-MARKER') && text.includes('Footnote: figures are for FY26.'), 'full text with structure');

  // Understanding: the whole text reaches the model; suggestions are checked against the form.
  f = await wait(c.id, f.id);
  assert.strictEqual(f.ai.status, 'done', f.ai.error);
  const sent = seen[0].body;
  assert.strictEqual(sent.model, 'claude-opus-5-5'); assert.strictEqual(sent.stream, true);
  assert.strictEqual(sent.output_config.format.type, 'json_schema'); assert.strictEqual(seen[0].headers['x-api-key'], 'test-key');
  const prompt = sent.messages[0].content.map(b => b.text).join('');
  assert.ok(prompt.includes('Paragraph 1 ') && prompt.includes('Paragraph 1500 ') && prompt.includes('LAST-LINE-MARKER'), 'nothing cut from what the model reads');
  const byKey = Object.fromEntries(f.ai.brief_fields.map(s => [s.key, s.value]));
  assert.deepStrictEqual(byKey, { brand: 'Komaki', budget: '18 lakh', platforms: ['Instagram', 'YouTube'], display: true }, 'bad options and unknown fields dropped');
  assert.strictEqual(f.ai.costUsd, 0.24);
  assert.ok(fs.readFileSync(path.join(tmp, 'files', c.id, f.id + '.notes.md'), 'utf8').includes('## Section by section'));

  // What a team app is given: notes first, then the full text in parts it will not truncate.
  const ctx = hub._test.makeCtx({ id: 'r1', tool: 'strategy', steps: [], gaps: [], warnings: [] }, (await call('GET', '/clients/' + c.id)).json, require('../onboard/tools').byKey('strategy'));
  const parts = ctx.docParts(f);
  assert.ok(parts[0].notes && parts[0].name === 'Launch brief - reading notes.md');
  assert.ok(parts.length >= 3 && parts.slice(1).every(x => x.data.length <= 56000));
  assert.strictEqual(parts.slice(1).map(x => x.data.toString()).join('\n').replace(/\s+/g, ' '), text.replace(/\s+/g, ' '), 'parts add up to the whole text');

  // PowerPoint: deck order (not file order), titles, speaker notes; slide numbers in notes ignored.
  r = await call('POST', `/clients/${c.id}/files?name=Deck.pptx&kind=doc`, pptx, true);
  f = r.json.files.find(x => x.name === 'Deck.pptx');
  assert.strictEqual(f.read.count, 2); assert.deepStrictEqual(f.read.outline, ['1. First in the deck', '2. Second in the deck']);
  const deck = await (await fetch(`${base}/clients/${c.id}/files/${f.id}/text`)).text();
  assert.ok(/## Slide 1: First in the deck\n\n- Opening point\n\nSpeaker notes:\nSay the budget is fixed\.\n\n## Slide 2: Second in the deck\n\n- Closing point$/.test(deck), deck);
  await wait(c.id, f.id);

  // Refusals: wrong types, old formats, broken files. Removing a document removes everything kept for it.
  assert.strictEqual((await call('POST', `/clients/${c.id}/files?name=a.xlsx&kind=doc`, Buffer.from('x'), true)).status, 400);
  assert.ok(/save it as/i.test((await call('POST', `/clients/${c.id}/files?name=old.doc&kind=doc`, Buffer.from('x'), true)).json.error));
  assert.ok(/password|not a readable/i.test((await call('POST', `/clients/${c.id}/files?name=bad.docx&kind=doc`, Buffer.from('not a zip at all'), true)).json.error));
  await call('DELETE', `/clients/${c.id}/files/${f.id}`);
  assert.ok(!fs.readdirSync(path.join(tmp, 'files', c.id)).some(n => n.startsWith(f.id)));

  srv.close(); model.close(); fs.rmSync(tmp, { recursive: true, force: true });
  console.log('client documents: all checks passed');
  process.exit(0);
})().catch(e => { console.error(e); process.exit(1); });
