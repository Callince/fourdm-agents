// Guards added for the public deployment and the review fixes: each fails if its bug comes back.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { isPrivate, attachment } = require('../lib/http');
const { readJSONL } = require('../lib/probe');

test('isPrivate: loopback, private, metadata and IPv6-local are refused; public addresses pass', () => {
  for (const ip of ['127.0.0.1', '10.1.2.3', '172.16.0.1', '172.31.255.1', '192.168.1.1', '169.254.169.254', '100.64.0.1', '0.0.0.0', '::1', '::ffff:127.0.0.1', 'fd00::1', 'fe80::1'])
    assert.equal(isPrivate(ip), true, ip);
  for (const ip of ['8.8.8.8', '172.32.0.1', '100.128.0.1', '168.144.125.165', '2606:4700::1111'])
    assert.equal(isPrivate(ip), false, ip);
});

test('attachment: names with dashes, rupees, quotes and Devanagari make a valid download header', () => {
  const name = `SEO++_Dukes-India-–-Biscuits,-Haldiram's "₹" नमकीन_V2.xlsx`;
  const h = attachment(name);
  assert.doesNotThrow(() => require('http').validateHeaderValue('Content-Disposition', h));
  assert.match(h, /^attachment; filename="[\x20-\x7e]+"; filename\*=UTF-8''[A-Za-z0-9%._~!+,-]+$/);
  assert.equal(decodeURIComponent(h.split("UTF-8''")[1]), name, 'browser gets the real name back');
});

test('readJSONL: chunked read keeps multi-byte characters across 1 MB boundaries and skips a cut-off last line', () => {
  const f = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'sp-jsonl-')), 'pages.jsonl');
  // Pad so a "₹" (3 bytes) straddles the 1 MB chunk edge.
  const pad = 'x'.repeat((1 << 20) - 30);
  const rows = [{ url: 'a', t: pad }, { url: 'b', t: '₹ é देवनागरी' }, null, { url: 'c' }];
  fs.writeFileSync(f, rows.map(r => JSON.stringify(r)).join('\n') + '\n{"url":"cut');
  const got = readJSONL(f);
  assert.deepEqual(got.map(r => r.url), ['a', 'b', 'c']);
  assert.equal(got[1].t, '₹ é देवनागरी');
});
