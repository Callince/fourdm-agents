// probe/report.py xlsx: a sheet with coloured columns but no rows (e.g. no problem keywords)
// used to fail the whole download. Skipped where the Python venv is not installed.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const ROOT = path.join(__dirname, '..');
const PY = path.join(ROOT, '.venv', ...(process.platform === 'win32' ? ['Scripts', 'python.exe'] : ['bin', 'python']));

test('xlsx export: empty sheets with severity/bar/position columns still render', { skip: !fs.existsSync(PY) && 'no Python venv' }, () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sp-xlsx-'));
  const model = path.join(dir, 'm.json'), out = path.join(dir, 'r.xlsx');
  fs.writeFileSync(model, JSON.stringify({
    brand: 'B', domain: 'b.com', sections: [{ key: 'cover', title: 'Cover', blocks: [] }],
    sheets: [
      { name: 'Problem keywords', columns: ['a', 'b', 'c', 'd'], rows: [], severityCol: 0, barCol: 1, positionCol: 2 },
      { name: 'Findings', columns: ['a', 'sev'], rows: [['x', 'High']], severityCol: 1 },
    ],
  }));
  const r = spawnSync(PY, ['-I', path.join(ROOT, 'probe', 'report.py'), '--model', model, '--format', 'xlsx', '--out', out], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  assert.ok(fs.statSync(out).size > 0);
});
