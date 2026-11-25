// Spawns the Python harness (Scrapy list miner, Selenium/HTTP profile reader,
// file extractor, report renderer) and reads back their files.
//
// The interpreter is the app's own .venv (python.org universal2 → native
// arm64). An x86_64 Anaconda python runs under Rosetta and every Chrome it
// launches runs translated — 100x slower page loads were measured that way.
const fs = require('fs');
const path = require('path');
const { spawn, execFileSync } = require('child_process');

const ROOT = path.join(__dirname, '..');
const WIN = process.platform === 'win32';
const PY = process.env.IP_PYTHON || path.join(ROOT, '.venv', ...(WIN ? ['Scripts', 'python.exe'] : ['bin', 'python']));
const children = new Set();
// The whole tree (Python + any Chrome Selenium started): a process group on Unix, taskkill /T on Windows.
const killTree = pid => { try { if (WIN) execFileSync('taskkill', ['/pid', String(pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true }); else process.kill(-pid, 'SIGKILL'); } catch { /* gone */ } };

function python() {
  if (!fs.existsSync(PY)) throw new Error(`Python venv missing at ${PY} — run ./service.sh setup`);
  return PY;
}

function run(script, args, { timeoutMs = 20 * 60e3, onLine = () => {}, cancel = null, env = {} } = {}) {
  return new Promise((resolve) => {
    const child = spawn(python(), ['-I', path.join(ROOT, 'probe', script), ...args], { cwd: ROOT, detached: true, windowsHide: true, env: { ...process.env, ...env, PYTHONUNBUFFERED: '1' } });
    children.add(child);
    let out = '', err = '', buf = '';
    const kill = () => killTree(child.pid);
    const timer = setTimeout(kill, timeoutMs);
    const poll = cancel ? setInterval(() => { if (cancel.cancelled) kill(); }, 1000) : null;
    child.stdout.on('data', d => {
      out += d; buf += d;
      let i;
      while ((i = buf.indexOf('\n')) >= 0) { const line = buf.slice(0, i); buf = buf.slice(i + 1); try { onLine(JSON.parse(line)); } catch { /* not a progress line */ } }
      if (out.length > 20000) out = out.slice(-20000);
    });
    child.stderr.on('data', d => { err += d; if (err.length > 20000) err = err.slice(-20000); });
    child.on('close', code => { clearTimeout(timer); if (poll) clearInterval(poll); children.delete(child); resolve({ code, stdout: out.slice(-4000), stderr: err.slice(-4000), cancelled: !!(cancel && cancel.cancelled) }); });
  });
}
const readJSON = (file, d = null) => { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return d; } };

async function lists(urls, dir, { cancel, timeoutS = 240 } = {}) {
  fs.mkdirSync(dir, { recursive: true });
  const inp = path.join(dir, 'list-urls.json'), out = path.join(dir, 'lists.json');
  fs.writeFileSync(inp, JSON.stringify(urls));
  const r = await run('lists.py', ['--urls', inp, '--out', out, '--timeout', String(timeoutS)], { timeoutMs: (timeoutS + 60) * 1000, cancel });
  return { ...readJSON(out, { pages: [], blocked: [] }), exit: r.code, stderr: r.code ? r.stderr : '' };
}
async function profiles(jobs, dir, { cancel, selenium = true, onLine } = {}) {
  fs.mkdirSync(dir, { recursive: true });
  const inp = path.join(dir, `profile-jobs-${Date.now()}.json`), out = inp.replace('jobs', 'out');
  fs.writeFileSync(inp, JSON.stringify(jobs));
  const r = await run('profiles.py', ['--jobs', inp, '--out', out, '--selenium', selenium ? '1' : '0'], { timeoutMs: Math.max(3, jobs.length * 0.25) * 60e3, cancel, onLine });
  return { ...readJSON(out, { profiles: [], stopped: {} }), exit: r.code };
}
async function extract(file) {
  const out = `${file}.extract.json`;
  const r = await run('extract.py', ['--file', file, '--out', out], { timeoutMs: 120000 });
  const j = readJSON(out, { text: '', error: r.stderr.split('\n').filter(Boolean).pop() || 'extraction failed' });
  try { fs.unlinkSync(out); } catch { /* */ }
  return j;
}

function killAll() { for (const c of children) killTree(c.pid); }
function health() {
  try {
    const v = execFileSync(python(), ['-c', 'import platform,selenium,scrapy,docx,pptx,openpyxl,matplotlib,pypdf;print(platform.machine(),selenium.__version__,scrapy.__version__)'], { timeout: 20000 }).toString().trim().split(' ');
    return { ok: true, arch: v[0], selenium: v[1], scrapy: v[2], translated: v[0] !== 'arm64' && process.arch === 'arm64' };
  } catch (e) { return { ok: false, error: e.message.split('\n')[0] }; }
}

module.exports = { run, lists, profiles, extract, readJSON, killAll, health, python, ROOT };
