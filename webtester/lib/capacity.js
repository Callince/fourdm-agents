// How many headless Chromes this machine can run at once without swapping.
//
// Measured on the 8 GB Mac this was built on: one heavy page loads in ~6s alone
// and ~50s when four Chromes load at once — not CPU or bandwidth, but memory:
// the machine was paging to swap. Past that point every extra browser makes the
// audit slower, not faster. So the parallelism is sized from memory that can
// actually be reclaimed (free + inactive + speculative pages), at ~0.8 GB per
// heavy-page Chrome, capped by CPU cores.
const { execSync } = require('child_process');
const os = require('os');

function reclaimableGB() {
  if (process.platform === 'darwin') {
    try {
      const out = execSync('vm_stat', { timeout: 3000 }).toString();
      const page = Number((out.match(/page size of (\d+)/) || [, 16384])[1]);
      const n = k => Number(((out.match(new RegExp(`Pages ${k}:\\s+(\\d+)`)) || [, 0])[1]));
      return (n('free') + n('inactive') + n('speculative')) * page / 1073741824;
    } catch { /* fall through */ }
  }
  return os.freemem() / 1073741824;
}

function browsers(max = 4) {
  const gb = reclaimableGB();
  const byMem = Math.floor((gb - 1.0) / 0.8);
  const byCpu = Math.max(1, Math.floor(os.cpus().length / 2));
  return { n: Math.max(1, Math.min(max, byMem, byCpu)), gb: Math.round(gb * 10) / 10 };
}

module.exports = { browsers, reclaimableGB };
