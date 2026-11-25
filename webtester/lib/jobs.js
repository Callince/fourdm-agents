// Live job registry — progress logs, per-agent status, Stop, and the SSE fan-out
// the dashboard listens to. Logs are also appended to data/audits/<id>/run.log
// so a finished audit keeps its full narration.
const fs = require('fs');
const path = require('path');
const cancel = require('./cancel');

const jobs = new Map();          // id -> { controller, log:[], listeners:Set, state }

function start(id, dir, fn) {
  const controller = new AbortController();
  const job = { id, dir, controller, log: [], listeners: new Set(), state: { phase: 'starting', agents: {} }, started: Date.now(), running: true };
  jobs.set(id, job);
  const promise = cancel.runWith({ signal: controller.signal }, () => fn(job)).finally(() => {
    job.running = false;
    push(id, { type: 'end' });
    setTimeout(() => { if (!jobs.get(id) || !jobs.get(id).running) jobs.delete(id); }, 10 * 60000);
  });
  promise.catch(() => { /* reported by fn itself */ });
  return job;
}

function push(id, ev) {
  const job = jobs.get(id);
  if (!job) return;
  const data = `data: ${JSON.stringify(ev)}\n\n`;
  for (const res of job.listeners) { try { res.write(data); } catch { job.listeners.delete(res); } }
}

function log(id, text, kind = 'info') {
  const job = jobs.get(id);
  const line = { t: Date.now(), text, kind };
  if (job) {
    const elapsed = Math.round((Date.now() - job.started) / 1000);
    line.elapsed = elapsed;
    job.log.push(line);
    if (job.log.length > 2000) job.log.shift();
    try { fs.appendFileSync(path.join(job.dir, 'run.log'), `[${String(Math.floor(elapsed / 60)).padStart(2, '0')}:${String(elapsed % 60).padStart(2, '0')}] ${text}\n`); } catch { /* disk */ }
  }
  push(id, { type: 'log', ...line });
}

function setState(id, patch) {
  const job = jobs.get(id);
  if (!job) return;
  if (patch.agents) { job.state.agents = { ...job.state.agents, ...patch.agents }; delete patch.agents; }
  Object.assign(job.state, patch);
  push(id, { type: 'state', state: job.state });
}

function subscribe(id, res) {
  const job = jobs.get(id);
  res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' });
  if (!job) { res.write(`data: ${JSON.stringify({ type: 'end', idle: true })}\n\n`); return res.end(); }
  res.write(`data: ${JSON.stringify({ type: 'snapshot', log: job.log.slice(-300), state: job.state, running: job.running })}\n\n`);
  job.listeners.add(res);
  const ping = setInterval(() => { try { res.write(': ping\n\n'); } catch { /* closed */ } }, 20000);
  res.on('close', () => { clearInterval(ping); job.listeners.delete(res); });
}

const stop = id => { const j = jobs.get(id); if (j && j.running) { j.controller.abort(); return true; } return false; };
const isRunning = id => !!(jobs.get(id) && jobs.get(id).running);
const running = () => [...jobs.values()].filter(j => j.running).map(j => j.id);

module.exports = { start, log, setState, subscribe, stop, isRunning, running };
