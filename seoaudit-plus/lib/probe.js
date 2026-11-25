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

function python() {
  if (!fs.existsSync(PY)) throw new Error(`Python venv missing at ${PY} — run ./service.sh setup`);
  return PY;
}

// Run a probe script; resolves with {code, stdout, stderr}. `onLine` receives
// each JSON progress line. `signal` (an object with .cancelled) stops it.
function run(script, args, { timeoutMs = 20 * 60e3, onLine = () => {}, cancel = null, env = {} } = {}) {
  return new Promise((resolve) => {
    const child = spawn(python(), ['-I', path.join(ROOT, 'probe', script), ...args], { cwd: ROOT, detached: true, env: { ...process.env, ...env, PYTHONUNBUFFERED: '1' } });
    children.add(child);
    let out = '', err = '', buf = '';
    const kill = () => { try { process.kill(-child.pid, 'SIGKILL'); } catch { /* gone */ } };
    const timer = setTimeout(kill, timeoutMs);
    const poll = cancel ? setInterval(() => { if (cancel.cancelled) kill(); }, 1000) : null;
    child.stdout.on('data', d => {
      out += d; buf += d;
      let i;
      while ((i = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, i); buf = buf.slice(i + 1);
        try { onLine(JSON.parse(line)); } catch { /* not a progress line */ }
      }
    });
    child.stderr.on('data', d => { err += d; if (err.length > 20000) err = err.slice(-20000); });
    child.on('close', code => {
      clearTimeout(timer); if (poll) clearInterval(poll); children.delete(child);
      resolve({ code, stdout: out.slice(-4000), stderr: err.slice(-4000), cancelled: !!(cancel && cancel.cancelled) });
    });
  });
}

function readJSONL(file) {
  if (!fs.existsSync(file)) return [];
  return fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).map(l => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);
}
const readJSON = (file, d = null) => { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return d; } };

async function crawl(url, dir, { max = 300, mode = 'full', onLine, cancel, timeoutS = 900, prev = null } = {}) {
  fs.mkdirSync(dir, { recursive: true });
  // The previous crawl is read before this one overwrites anything.
  let prevCopy = null;
  if (prev && fs.existsSync(prev)) {
    prevCopy = path.join(dir, 'prev-pages.jsonl'); if (path.resolve(prev) !== path.resolve(prevCopy)) fs.copyFileSync(prev, prevCopy);
    const ps = path.join(path.dirname(prev), 'summary.json'); if (fs.existsSync(ps)) fs.copyFileSync(ps, path.join(dir, 'prev-summary.json'));
  }
  const r = await run('crawl.py', ['--url', url, '--out', dir, '--max', String(max), '--mode', mode, '--timeout', String(timeoutS), ...(prevCopy ? ['--prev', prevCopy] : [])],
    { timeoutMs: (timeoutS + 120) * 1000, onLine, cancel });
  const pages = readJSONL(path.join(dir, 'pages.jsonl'));
  const summary = readJSON(path.join(dir, 'summary.json'), {});
  return { pages, summary, exit: r.code, stderr: r.code ? r.stderr : '' };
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

// The Python harness check spawns an interpreter that imports Selenium, Scrapy,
// docx, pptx and matplotlib (~5–9 s). It must never run inside a request: it is
// computed in the background at start-up and every 30 minutes, and requests read
// the cached answer.
let HEALTH = { ok: null, checking: true };
function checkHealth() {
  const { execFile } = require('child_process');
  try {
    execFile(python(), ['-c', 'import platform,selenium,scrapy,docx,pptx,openpyxl,matplotlib;print(platform.machine(),selenium.__version__,scrapy.__version__)'], { timeout: 60000 }, (err, out) => {
      if (err) { HEALTH = { ok: false, error: String(err.message).split('\n')[0] }; return; }
      const v = String(out).trim().split(' ');
      HEALTH = { ok: true, arch: v[0], selenium: v[1], scrapy: v[2], translated: v[0] !== 'arm64' && process.arch === 'arm64' };
    });
  } catch (e) { HEALTH = { ok: false, error: e.message.split('\n')[0] }; }
}
let healthT = null;
function health() {
  if (!healthT) { checkHealth(); healthT = setInterval(checkHealth, 30 * 60e3); healthT.unref(); }
  return HEALTH;
}

module.exports = { places, run, crawl, render, serp, readJSON, readJSONL, killAll, health, python, ROOT };
