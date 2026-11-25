// Local Lighthouse — the same engine Google's PageSpeed Insights runs, on this
// machine. Used when no PageSpeed key is configured (Google's keyless quota is
// exhausted), or for pages PageSpeed cannot reach. Lighthouse's default
// "simulated" throttling derives mobile metrics from a trace rather than by
// slowing the machine, so two runs side by side stay close to their solo numbers.
// The result has the same shape as psi.run(); only `source` differs, and CrUX
// field data is absent (that needs Google's API).
const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { shape, CATEGORIES } = require('./psi');
const cancel = require('./cancel');

const CLI = path.join(__dirname, '..', 'node_modules', 'lighthouse', 'cli', 'index.js');
const available = () => fs.existsSync(CLI);

function run(url, strategy = 'mobile') {
  return new Promise((resolve, reject) => {
    if (!available()) return reject(new Error('Lighthouse is not installed (npm install in ~/AIAgents/webtester)'));
    const out = path.join(os.tmpdir(), `wt-lh-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2)}.json`);
    const args = [CLI, url, '--quiet', '--output=json', `--output-path=${out}`, `--only-categories=${CATEGORIES.join(',')}`,
      '--chrome-flags=--headless=new --no-sandbox --disable-dev-shm-usage', '--max-wait-for-load=45000'];
    if (strategy === 'desktop') args.push('--preset=desktop');
    const child = spawn(process.execPath, args, { stdio: ['ignore', 'ignore', 'pipe'], detached: true });
    let err = '';
    child.stderr.on('data', d => { err = (err + d).slice(-2000); });
    const sig = cancel.signal();
    const kill = () => { try { process.kill(-child.pid, 'SIGKILL'); } catch { /* gone */ } };
    if (sig) sig.addEventListener('abort', kill, { once: true });
    const t = setTimeout(kill, 150000);
    child.on('close', code => {
      clearTimeout(t);
      if (sig) sig.removeEventListener('abort', kill);
      try {
        const lhr = JSON.parse(fs.readFileSync(out, 'utf8'));
        fs.unlinkSync(out);
        if (lhr.runtimeError && lhr.runtimeError.code) return reject(new Error(`Lighthouse: ${lhr.runtimeError.message || lhr.runtimeError.code}`));
        resolve(shape(lhr, url, strategy, { source: 'Lighthouse (local)' }));
      } catch (e) {
        reject(new Error(`Lighthouse failed for ${url}: ${err.split('\n').filter(Boolean).slice(-1)[0] || e.message}`));
      }
    });
  });
}

module.exports = { run, available };
