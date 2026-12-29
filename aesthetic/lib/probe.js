// Starts the Python side — the Selenium design harness (probe/site_probe.py)
// and the reference discovery engine (refs/discover.py) — and relays their
// progress. Both write one JSON progress object per stdout line and their full
// result to a file; Stop kills the whole process group (Python + Chrome +
// chromedriver), so a stopped run leaves no browser running.
const { spawn, spawnSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const cancel = require('./cancel');

const PROBE = path.join(__dirname, '..', 'probe', 'site_probe.py');
const DISCOVER = path.join(__dirname, '..', 'refs', 'discover.py');
const SITECRAWL = path.join(__dirname, '..', 'refs', 'sitecrawl.py');
const BRANDSEARCH = path.join(__dirname, '..', 'refs', 'brandsearch.py');
const SHOOT = path.join(__dirname, '..', 'probe', 'shoot.py');

let PY = null, PYINFO = null;
/* The Python that drives Chrome — and so the architecture Chrome runs as.
   On Apple Silicon an Intel (x86_64) Python runs under Rosetta, and every
   Chrome it launches is translated too: JavaScript-heavy pages then run 20-100x
   slower, which looks exactly like a site that freezes the browser. So: the
   app's own virtualenv first, and a translated Python only if nothing native
   exists. Scrapy must be importable from the same interpreter. */
function python() {
  if (PY) return PY;
  const cands = [process.env.AP_PYTHON, path.join(__dirname, '..', '.venv', 'bin', 'python'),
    '/Library/Frameworks/Python.framework/Versions/Current/bin/python3', '/opt/homebrew/bin/python3',
    '/usr/local/bin/python3', '/usr/bin/python3', 'python3'].filter(Boolean);
  const probeCmd = [
    'import platform, subprocess, sys',
    'mods = {}',
    'for m in ("selenium", "scrapy"):',
    '    try:',
    '        mod = __import__(m); mods[m] = getattr(mod, "__version__", "?")',
    '    except Exception:',
    '        mods[m] = ""',
    't = "0"',
    'try:',
    '    t = subprocess.run(["sysctl", "-n", "sysctl.proc_translated"], capture_output=True, text=True).stdout.strip() or "0"',
    'except Exception:',
    '    pass',
    'print(mods["selenium"], mods["scrapy"], platform.machine(), t)'
  ].join('\n');
  let fallback = null;
  for (const c of cands) {
    try {
      const r = spawnSync(c, ['-c', probeCmd], { timeout: 25000 });
      if (r.status !== 0) continue;
      const [selenium, scrapy, machine, translated] = r.stdout.toString().trim().split(/\s+/);
      if (!selenium) continue;
      const info = { python: c, selenium, scrapy: scrapy || '', arch: machine, translated: translated === '1' };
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
    return { ok: true, python: PYINFO.python, selenium: PYINFO.selenium, scrapy: PYINFO.scrapy, arch: PYINFO.arch,
      translated: PYINFO.translated,
      warning: PYINFO.translated
        ? 'The Selenium Python runs under Rosetta (Intel emulation): Chrome will be 20-100x slower and heavy pages will look frozen. Install a native Python: python3 -m venv .venv && .venv/bin/pip install -r requirements.txt'
        : (!PYINFO.scrapy ? 'Scrapy is not installed in this Python — reference discovery will fall back to the browser sources only. Fix: .venv/bin/pip install -r requirements.txt' : null) };
  } catch (e) { return { ok: false, error: e.message }; }
}

/* Read a Python result. Both scripts write atomically (whole file or nothing)
   and the harness checkpoints `<out>.partial` after every page, so a process
   that dies mid-run still yields every page measured so far — flagged partial —
   instead of losing the lot. */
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

function spawnPy(script, args, out, deadline, onEvent, what) {
  return new Promise((resolve, reject) => {
    try { fs.unlinkSync(out); } catch { /* none */ }
    try { fs.unlinkSync(out + '.partial'); } catch { /* none */ }
    const child = spawn(python(), [script, ...args], {
      detached: true, stdio: ['ignore', 'pipe', 'pipe'],
      env: {
        ...process.env, PYTHONUNBUFFERED: '1',
        AP_ALLOW_PRIVATE: require('./guard').allowed() ? '1' : '0',
        // refs/websearch.py bills its searches to the app's OpenRouter key —
        // handed only to the two scripts that search.
        ...([BRANDSEARCH, DISCOVER].includes(script) ? { OPENROUTER_API_KEY: String(require('./config').get('openrouter_key') || '').trim() } : {}),
        // A simulated outage has to reach the Python side too, or the harness
        // would sail through one the rest of the app is pausing for.
        AP_SIMULATE_OFFLINE_UNTIL: (() => { const u = require('./online').simulatedUntil(); return u ? String(Math.round(u / 1000)) : ''; })()
      },
      cwd: path.dirname(script)
    });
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

/* Measure one site's design. `mode: 'light'` is what the reference corpus gets:
   the home page, both viewports, no state capture — affordable across 24 sites. */
function measure({ url, label = 'brand', dir, out, seeds = [], pages = 6, mobilePages = 2, mode = 'full',
                   scrollSteps = 12, stateLimit = 14, sectionShots = 6, deadline = 900 }, onEvent = () => {}) {
  const seedFile = path.join(dir, `${label}-seeds.json`);
  fs.writeFileSync(seedFile, JSON.stringify(seeds));
  const args = ['--url', url, '--out', out, '--dir', dir, '--label', label, '--seeds', seedFile,
    '--pages', String(pages), '--mobile-pages', String(mobilePages), '--mode', mode,
    '--scroll-steps', String(scrollSteps), '--state-limit', String(stateLimit),
    '--section-shots', String(sectionShots), '--deadline', String(deadline)];
  return spawnPy(PROBE, args, out, deadline + 180, onEvent, `Design harness for ${url}`);
}

/* Assemble the reference corpus for a category. */
function discover({ category, brand = '', out, target = 55, deadline = 480, competitors = [], galleryPages = 2, noBrowser = false }, onEvent = () => {}) {
  const args = ['--category', category, '--brand', brand, '--out', out, '--target', String(target),
    '--deadline', String(deadline), '--gallery-pages', String(galleryPages)];
  if (competitors.length) args.push('--competitors', competitors.join(','));
  if (noBrowser) args.push('--no-browser');
  return spawnPy(DISCOVER, args, out, deadline + 240, onEvent, 'Reference discovery');
}

/* The Scrapy content inventory: the WHOLE site, cheaply, so the agents know
   what content the design has to carry — not just what was on the eight pages
   the browser opened. */
function inventory({ url, out, limit = 300, depth = 4, deadline = 180 }, onEvent = () => {}) {
  return spawnPy(SITECRAWL, ['--url', url, '--out', out, '--limit', String(limit),
    '--depth', String(depth), '--deadline', String(deadline)], out, deadline + 120, onEvent, `Content inventory of ${url}`);
}

/* What the web says about the brand — the other half of "understand the brand
   fully". A handful of searches in a real browser, at human pace. */
function research({ brand, category = '', url = '', out, deadline = 180 }, onEvent = () => {}) {
  return spawnPy(BRANDSEARCH, ['--brand', brand, '--category', category, '--url', url, '--out', out,
    '--deadline', String(deadline)], out, deadline + 120, onEvent, `Brand research for ${brand}`);
}

/* Render local pages to JPEGs — the option previews that go into the report. */
function shoot({ jobs, dir, out, deadline = 420 }, onEvent = () => {}) {
  const jobsFile = path.join(dir, 'shot-jobs.json');
  fs.writeFileSync(jobsFile, JSON.stringify(jobs));
  return spawnPy(SHOOT, ['--jobs', jobsFile, '--out', out, '--deadline', String(deadline)],
    out, deadline + 120, onEvent, 'Preview rendering');
}

module.exports = { measure, discover, inventory, research, shoot, python, status };
