// Shared test helpers: an isolated data directory and the hostile fixture site.
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');

// Tests never touch the real database or audits.
if (!process.env.WT_DATA_DIR) process.env.WT_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'wt-test-'));
process.env.WT_ALLOW_PRIVATE = '1';          // the fixture is served on 127.0.0.1

const FIXTURE = path.join(__dirname, 'fixture');
const TYPES = { '.html': 'text/html; charset=utf-8', '.txt': 'text/plain', '.png': 'image/png' };

/* Serve test/fixture on a free port. Returns { url, close }. */
function serveFixture() {
  return new Promise(resolve => {
    const srv = http.createServer((req, res) => {
      const u = new URL(req.url, 'http://x');
      let p = decodeURIComponent(u.pathname);
      if (p.endsWith('/')) p += 'index.html';
      const file = path.normalize(path.join(FIXTURE, p));
      if (!file.startsWith(FIXTURE) || !fs.existsSync(file)) { res.writeHead(404, { 'Content-Type': 'text/html' }); return res.end('<h1>Not found</h1>'); }
      res.writeHead(200, { 'Content-Type': TYPES[path.extname(file)] || 'application/octet-stream' });
      fs.createReadStream(file).pipe(res);
    });
    srv.listen(0, '127.0.0.1', () => resolve({ url: `http://127.0.0.1:${srv.address().port}/`, close: () => new Promise(r => srv.close(r)) }));
  });
}

module.exports = { serveFixture, FIXTURE };
