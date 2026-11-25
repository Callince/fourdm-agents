// Starts the Python Selenium harness (probe/site_probe.py) and relays its
// progress. The harness writes one JSON progress object per stdout line and the
// full result to a file; Stop kills the whole process group (Python + Chrome +
// chromedriver), so a stopped audit leaves no browser running.
const { spawn, spawnSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const cancel = require('./cancel');

const SCRIPT = path.join(__dirname, '..', 'probe', 'site_probe.py');

// launchd starts services with a bare PATH, so the Python that has Selenium is
// found explicitly rather than trusted to be first on PATH.
let PY = null, PYINFO = null;
/* The Python that drives Chrome — and so the architecture Chrome runs as.
   On Apple Silicon an Intel (x86_64) Python runs under Rosetta, and every
   Chrome it launches is translated too: JavaScript-heavy pages then run 20–100×
   slower (allbirds.com: 110 s to DOMContentLoaded instead of 0.8 s), which
   looks exactly like a site that freezes the browser. So: the app's own
   virtualenv first, and a translated Python only if nothing native exists. */
function python() {
  if (PY) return PY;
  const cands = [process.env.WT_PYTHON, path.join(__dirname, '..', '.venv', 'bin', 'python'), '/Library/Frameworks/Python.framework/Versions/Current/bin/python3',
    '/opt/homebrew/bin/python3', '/usr/local/bin/python3', path.join(os.homedir(), 'opt/anaconda3/bin/python3'), path.join(os.homedir(), 'anaconda3/bin/python3'),
    '/usr/bin/python3', 'python3'].filter(Boolean);
  const probeCmd = 'import selenium, platform, subprocess, sys\nt = "0"\ntry:\n    t = subprocess.run(["sysctl", "-n", "sysctl.proc_translated"], capture_output=True, text=True).stdout.strip() or "0"\nexcept Exception:\n    pass\nprint(selenium.__version__, platform.machine(), t)';
  let fallback = null;
  for (const c of cands) {
    try {
      const r = spawnSync(c, ['-c', probeCmd], { timeout: 20000 });
      if (r.status !== 0) continue;
      const [ver, machine, translated] = r.stdout.toString().trim().split(/\s+/);
      const info = { python: c, selenium: ver, arch: machine, translated: translated === '1' };
      if (!info.translated) { PY = c; PYINFO = info; return c; }
      if (!fallback) fallback = info;
    } catch { /* next */ }
  }
  if (fallback) { PY = fallback.python; PYINFO = fallback; return PY; }
  throw new Error('No Python with Selenium found. Create one with: python3 -m venv .venv && .venv/bin/pip install -r requirements.txt');
}
function status() {
  try {
    python();
    return { ok: true, python: PYINFO.python, selenium: PYINFO.selenium, arch: PYINFO.arch, translated: PYINFO.translated,
      warning: PYINFO.translated ? 'The Selenium Python runs under Rosetta (Intel emulation): Chrome will be 20–100× slower and heavy pages will look frozen. Install a native Python: python3 -m venv .venv && .venv/bin/pip install -r requirements.txt' : null };
  } catch (e) { return { ok: false, error: e.message }; }
}

/* Read the harness's result. The harness writes it atomically (whole file or
   nothing) and checkpoints `<out>.partial` after every page, so if the process
   dies mid-run every page measured so far is still used — flagged partial —
   instead of the audit failing on the last page's problem. */
function readResult(out, what, code, err) {
  const tail = String(err || '').split('\n').filter(l => l.trim()).slice(-4).join(' | ').slice(0, 600);
  for (const [file, partial] of [[out, false], [out + '.partial', true]]) {
    if (!fs.existsSync(file)) continue;
    try {
      const r = JSON.parse(fs.readFileSync(file, 'utf8'));
      if (partial) { r.partial = true; r.partialReason = `${what} stopped early (exit ${code})${tail ? ': ' + tail : ''}`; }
      return r;
    } catch { /* try the next */ }
  }
  throw new Error(`${what} exited (${code}) without a result: ${tail || 'no error output'}`);
}

function spawnProbe(script, args, out, deadline, onEvent, what) {
  return new Promise((resolve, reject) => {
    try { fs.unlinkSync(out); } catch { /* none */ }
    try { fs.unlinkSync(out + '.partial'); } catch { /* none */ }
    const child = spawn(python(), [script, ...args], { detached: true, stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, PYTHONUNBUFFERED: '1', WT_ALLOW_PRIVATE: require('./guard').allowed() ? '1' : '0' }, cwd: path.dirname(script) });
    let buf = '', err = '';
    child.stdout.on('data', d => {
      buf += d; const lines = buf.split('\n'); buf = lines.pop();
      for (const l of lines) { try { onEvent(JSON.parse(l)); } catch { /* not a progress line */ } }
    });
    child.stderr.on('data', d => { err = (err + d).slice(-4000); });
    const sig = cancel.signal();
    const kill = () => { try { process.kill(-child.pid, 'SIGKILL'); } catch { try { child.kill('SIGKILL'); } catch { /* gone */ } } };
    if (sig) sig.addEventListener('abort', kill, { once: true });
    const hard = setTimeout(kill, (deadline + 300) * 1000);
    child.on('close', code => {
      clearTimeout(hard);
      if (sig) sig.removeEventListener('abort', kill);
      if (sig && sig.aborted) return reject(Object.assign(new Error('Stopped by the user'), { cancelled: true }));
      try { resolve(readResult(out, what, code, err)); } catch (e) { reject(e); }
    });
  });
}

// The responsive device matrix (probe/responsive.py).
function responsive({ pages, label = 'brand', dir, out, workers = 4, fullPages = 2, deadline = 600, fast = false, careful = false }, onEvent = () => {}) {
  const pagesFile = path.join(dir, `${label}-responsive-pages.json`);
  fs.writeFileSync(pagesFile, JSON.stringify(pages));
  return spawnProbe(path.join(__dirname, '..', 'probe', 'responsive.py'),
    ['--pages', pagesFile, '--out', out, '--dir', dir, '--label', label, '--workers', String(workers), '--full-pages', String(fullPages), '--deadline', String(deadline), ...(fast ? ['--fast'] : []), ...(careful ? ['--careful'] : [])],
    out, deadline, onEvent, 'Responsive test');
}

// The site sweep: a light Selenium check of every page (probe/site_probe.py --sweep).
function sweep({ url, urls, label = 'brand', dir, out, workers = 2, deadline = 240, limit = 300, discover = true, fast = false, careful = false, robots = [] }, onEvent = () => {}) {
  const listFile = path.join(dir, `${label}-sweep-urls.json`);
  fs.writeFileSync(listFile, JSON.stringify(urls));
  const robotsFile = path.join(dir, `${label}-robots.json`);
  fs.writeFileSync(robotsFile, JSON.stringify(robots || []));
  return spawnProbe(SCRIPT, ['--url', url, '--out', out, '--dir', dir, '--label', label, '--sweep', listFile, '--sweep-limit', String(limit),
    '--workers', String(workers), '--deadline', String(deadline), ...(discover ? ['--discover'] : []), ...(fast ? ['--fast'] : []), ...(careful ? ['--careful'] : []), '--robots', robotsFile],
    out, deadline, onEvent, 'Site sweep');
}

function run({ url, label, dir, out, seeds = [], pages = 30, mobilePages = 3, coveragePages = 4, shotPages = 8, forms = 'safe', formsLimit = 8, testEmail, videos = 4, deadline = 2400, workers = 1, mobileParallel = false, fast = false, robots = [], journeys = true }, onEvent = () => {}) {
  const seedFile = path.join(dir, `${label}-seeds.json`);
  fs.writeFileSync(seedFile, JSON.stringify(seeds));
  const robotsFile = path.join(dir, `${label}-robots.json`);
  fs.writeFileSync(robotsFile, JSON.stringify(robots || []));
  const args = ['--url', url, '--out', out, '--dir', dir, '--label', label, '--seeds', seedFile,
    '--pages', String(pages), '--mobile-pages', String(mobilePages), '--coverage-pages', String(coveragePages), '--shot-pages', String(shotPages),
    '--forms', forms, '--forms-limit', String(formsLimit), '--videos', String(videos), '--deadline', String(deadline), '--workers', String(workers), '--robots', robotsFile];
  if (mobileParallel) args.push('--mobile-parallel');
  if (fast) args.push('--fast');
  if (!journeys) args.push('--no-journeys');
  if (testEmail) args.push('--test-email', testEmail);
  return spawnProbe(SCRIPT, args, out, deadline + 120, onEvent, `Selenium probe for ${url}`);
}

module.exports = { run, responsive, sweep, python, status };
