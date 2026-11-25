// Spawns the Python harness (Scrapy crawler, Selenium render + SERP probes,
// report renderer) and reads back their files.
//
// The interpreter is the app's own .venv (python.org universal2 → native
// arm64). An x86_64 Anaconda python runs under Rosetta and every Chrome it
// launches runs translated — 100x slower page loads were measured that way.
const fs = require('fs');
const path = require('path');
const { spawn, execFileSync } = require('child_process');

const ROOT = path.join(__dirname, '..');
const PY = process.env.SP_PYTHON || path.join(ROOT, '.venv', 'bin', 'python');
const children = new Set();

// The installed Chrome's version, so every probe (Scrapy and Selenium alike) announces the browser that
// is really there — read once, refreshed when Chrome updates itself (checked hourly).
let chromeVer = { v: '', at: 0 };
function chromeVersion() {
  if (chromeVer.v && Date.now() - chromeVer.at < 3600e3) return chromeVer.v;
  let v = '';
  try { v = execFileSync('/usr/bin/plutil', ['-extract', 'CFBundleShortVersionString', 'raw', '/Applications/Google Chrome.app/Contents/Info.plist'], { timeout: 5000 }).toString().trim(); } catch { /* not a Mac or no Chrome */ }
  if (!/^\d+\./.test(v)) { try { v = (execFileSync('google-chrome', ['--version'], { timeout: 5000 }).toString().match(/(\d+\.[\d.]+)/) || [])[1] || ''; } catch { v = ''; } }
  chromeVer = { v, at: Date.now() };
  return v;
}

function python() {
  if (!fs.existsSync(PY)) throw new Error(`Python venv missing at ${PY} — run ./service.sh setup`);
  return PY;
}

// Run a probe script; resolves with {code, stdout, stderr, ended}. `onLine` receives
// each JSON progress line. `cancel` (an object with .cancelled) stops it.
// Nothing a probe does can hold a run: Stop, the time limit, or `idleMs` with no
// output at all (a hung browser or reactor) end it. Ending is SIGTERM first, so the
// probe writes what it has (the crawler's summary.json), then SIGKILL 20 s later.
function run(script, args, { timeoutMs = 20 * 60e3, idleMs = 6 * 60e3, onLine = () => {}, cancel = null, env = {} } = {}) {
  return new Promise((resolve) => {
    const child = spawn(python(), ['-I', path.join(ROOT, 'probe', script), ...args], { cwd: ROOT, detached: true, env: { ...process.env, SP_CHROME_VERSION: chromeVersion(), ...env, PYTHONUNBUFFERED: '1' } });
    children.add(child);
    let out = '', err = '', buf = '', ended = '', lastOut = Date.now(), hard = null;
    const stop = why => {
      if (ended) return;
      ended = why;
      try { process.kill(-child.pid, 'SIGTERM'); } catch { /* gone */ }
      hard = setTimeout(() => { try { process.kill(-child.pid, 'SIGKILL'); } catch { /* gone */ } }, 20000);
    };
    const timer = setTimeout(() => stop('time limit'), timeoutMs);
    const poll = setInterval(() => {
      if (cancel && cancel.cancelled) stop('stopped');
      else if (Date.now() - lastOut > idleMs) stop(`no output for ${idleMs >= 60e3 ? `${Math.round(idleMs / 60e3)} min` : `${Math.round(idleMs / 1000)} s`}`);
    }, 1000);
    child.stdout.on('data', d => {
      lastOut = Date.now();
      out += d; buf += d;
      if (out.length > 40000) out = out.slice(-20000);
      let i;
      while ((i = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, i); buf = buf.slice(i + 1);
        try { onLine(JSON.parse(line)); } catch { /* not a progress line */ }
      }
    });
    child.stderr.on('data', d => { lastOut = Date.now(); err += d; if (err.length > 20000) err = err.slice(-20000); });
    const done = code => {
      clearTimeout(timer); clearTimeout(hard); clearInterval(poll); children.delete(child);
      resolve({ code, stdout: out.slice(-4000), stderr: err.slice(-4000), cancelled: !!(cancel && cancel.cancelled), ended });
    };
    child.on('close', done);
    // A spawn failure (missing interpreter, EMFILE) must resolve too, never leave the stage waiting.
    child.on('error', e => { err += String(e && e.message); done(-1); });
  });
}

function readJSONL(file) {
  if (!fs.existsSync(file)) return [];
  return fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).map(l => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);
}
const readJSON = (file, d = null) => { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return d; } };

async function crawl(url, dir, { max = 300, mode = 'full', onLine, cancel, timeoutS = 900, prev = null, seeds = null } = {}) {
  fs.mkdirSync(dir, { recursive: true });
  // The previous crawl is read before this one overwrites anything.
  let prevCopy = null;
  if (prev && fs.existsSync(prev)) {
    prevCopy = path.join(dir, 'prev-pages.jsonl'); if (path.resolve(prev) !== path.resolve(prevCopy)) fs.copyFileSync(prev, prevCopy);
    const ps = path.join(path.dirname(prev), 'summary.json'); if (fs.existsSync(ps)) fs.copyFileSync(ps, path.join(dir, 'prev-summary.json'));
  }
  let seedFile = null;
  if (seeds && seeds.length) { seedFile = path.join(dir, 'seeds.json'); fs.writeFileSync(seedFile, JSON.stringify(seeds)); }
  // A summary from an earlier attempt in this folder must never pass for this one's.
  try { fs.rmSync(path.join(dir, 'summary.json'), { force: true }); } catch { /* none */ }
  // The crawler prints a progress line every ≤ 20 s, so 5 silent minutes means it is hung.
  const r = await run('crawl.py', ['--url', url, '--out', dir, '--max', String(max), '--mode', mode, '--timeout', String(timeoutS), ...(prevCopy ? ['--prev', prevCopy] : []), ...(seedFile ? ['--seeds', seedFile] : [])],
    { timeoutMs: (timeoutS + 120) * 1000, idleMs: 5 * 60e3, onLine, cancel });
  const pages = readJSONL(path.join(dir, 'pages.jsonl'));
  const summary = readJSON(path.join(dir, 'summary.json'), {});
  if (r.ended && !summary.reason) summary.reason = r.ended;
  return { pages, summary, exit: r.code, ended: r.ended, stderr: r.code ? r.stderr : '' };
}

async function render(urls, dir, { onLine, cancel, mobileHome = true } = {}) {
  fs.mkdirSync(dir, { recursive: true });
  const list = path.join(dir, 'render-urls.json');
  const out = path.join(dir, 'render.json');
  fs.writeFileSync(list, JSON.stringify(urls));
  const r = await run('render.py', ['--urls', list, '--out', out, ...(mobileHome ? ['--mobile-home'] : [])],
    { timeoutMs: Math.max(5, urls.length * 1.6) * 60e3, onLine, cancel });
  return { ...(readJSON(out, { pages: [] })), exit: r.code, stderr: r.code ? r.stderr : '' };
}

async function serp(queries, dir, { engine = 'bing', gl = 'in', hl = 'en', max = 30, onLine, cancel } = {}) {
  fs.mkdirSync(dir, { recursive: true });
  const list = path.join(dir, `serp-${engine}-queries.json`);
  const out = path.join(dir, `serp-${engine}.json`);
  fs.writeFileSync(list, JSON.stringify(queries));
  const r = await run('serp.py', ['--queries', list, '--out', out, '--engine', engine, '--gl', gl, '--hl', hl, '--max', String(max)],
    { timeoutMs: (max * 32 + 120) * 1000, onLine, cancel });
  return { ...(readJSON(out, { serps: [], status: {} })), exit: r.code };
}

// Google Business listings (Maps) + Google Shopping, current public state (probe/places.py).
// ~20 s per page (wait + reading time + human-paced gap); stops at the first block page.
async function places(jobs, dir, { onLine, cancel } = {}) {
  fs.mkdirSync(dir, { recursive: true });
  const list = path.join(dir, 'places-jobs.json'), out = path.join(dir, 'places.json');
  fs.writeFileSync(list, JSON.stringify(jobs));
  const r = await run('places.py', ['--jobs', list, '--out', out], { timeoutMs: (jobs.length * 40 + 120) * 1000, onLine, cancel });
  return { ...(readJSON(out, { results: [], status: {} })), exit: r.code };
}

function killAll() { for (const c of children) { try { process.kill(-c.pid, 'SIGKILL'); } catch { /* gone */ } } }
function health() {
  try {
    const v = execFileSync(python(), ['-c', 'import platform,selenium,scrapy,docx,pptx,openpyxl,matplotlib;print(platform.machine(),selenium.__version__,scrapy.__version__)'], { timeout: 20000 }).toString().trim().split(' ');
    return { ok: true, arch: v[0], selenium: v[1], scrapy: v[2], translated: v[0] !== 'arm64' && process.arch === 'arm64' };
  } catch (e) { return { ok: false, error: e.message.split('\n')[0] }; }
}

module.exports = { places, run, crawl, render, serp, readJSON, readJSONL, killAll, health, python, ROOT };
