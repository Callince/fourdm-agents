// Apps Dashboard — one hub that lists every fourdm app as a clickable card.
// Click a card → opens that app (starting it first if it's down). Per-card Start / Stop / Logs controls.
// Sign-in with Google (allowed domains only); each user sees their department's apps, admins see all.
// Deployed (DASHBOARD_PUBLIC_URL set) it is also the gateway: apps live at https://<key>.<host> behind it.
// Zero external dependencies (Node 22+). macOS: launchd runs the apps; Windows/Linux: this process does.
const http = require('http');
const fs = require('fs');
const path = require('path');
const { execFile, spawn } = require('child_process');

const WIN = process.platform === 'win32', MAC = process.platform === 'darwin';
const UID = MAC ? process.getuid() : 0;
// Dashboard settings (Google client, admins, public URL) come from dashboard/.env. Read into CFG, not
// process.env, so these secrets are never handed to the apps the dashboard starts.
const readEnv = f => { try { return require('util').parseEnv(fs.readFileSync(f, 'utf8')); } catch { return {}; } };
const CFG = { ...process.env, ...readEnv(path.join(__dirname, '.env')) };
const PORT = CFG.PORT || 4700;
const HOME = require('os').homedir();
const ROOT = path.resolve(__dirname, '..'); // the AIAgents folder (~/AIAgents on the Mac, C:\AIAgents on Windows)
const LA = `${HOME}/Library/LaunchAgents`;

// The full app roster (everything created so far + the AI Agents folder).
const APPS = [
  { key: 'seo-avatar',       name: 'SEO Avatar',        port: 4780, emoji: '🔎', desc: 'Automated SEO strategy builder',                 label: 'com.fourdm.seo-avatar',       dir: `${ROOT}/seo-avatar`,                  log: '/tmp/seo-avatar-service.log' },
  { key: 'brain',            name: 'The Brain',         port: 4790, emoji: '🧠', desc: '4-LLM composite cognition',                       label: 'com.fourdm.brain',            dir: `${ROOT}/brain`,             log: '/tmp/brain-service.log' },
  { key: 'social-team',      name: 'Social Team',       port: 4800, emoji: '📣', desc: 'Social strategy network (Anthropic)',             label: 'com.fourdm.social-team',      dir: `${ROOT}/social-team`,                 log: '/tmp/social-team-service.log' },
  { key: 'social-team-open', name: 'Social Team Open',  port: 4801, emoji: '📣', desc: 'Social strategy (OpenRouter + Anthropic)',        label: 'com.fourdm.social-team-open', dir: `${ROOT}/social-team-open`,            log: '/tmp/social-team-open-service.log' },
  { key: 'social-team-final', name: 'Power Social',     port: 4802, emoji: '⚡', desc: 'Social strategy — fully open-source (OpenRouter)',  label: 'com.fourdm.social-team-final', dir: `${ROOT}/social-team-FinalApplication`, log: '/tmp/social-team-final-service.log' },
  { key: 'performance-team', name: 'Performance Team',  port: 4810, emoji: '📈', desc: 'Performance marketing network',                   label: 'com.fourdm.performance-team', dir: `${ROOT}/performance-team`,  log: `${HOME}/Library/Logs/performance-team.log` },
  { key: 'seo-team',         name: 'SEO Team',          port: 4820, emoji: '🌐', desc: 'Organic-search network',                          label: 'com.fourdm.seo-team',         dir: `${ROOT}/seo-team`,          log: `${ROOT}/seo-team/data/service.log` },
  { key: 'content-team',     name: 'Content Team',      port: 4830, emoji: '✍️', desc: 'Content production network',                      label: 'com.fourdm.content-team',     dir: `${ROOT}/content-team`,      log: `${ROOT}/content-team/data/service.log` },
  { key: 'strategy-team',    name: 'Strategy Team',     port: 4840, emoji: '♟️', desc: 'Brand + digital strategy network',                label: 'com.fourdm.strategy-team',    dir: `${ROOT}/strategy-team`,     log: `${ROOT}/strategy-team/data/service.log` },
  { key: 'hireai',           name: 'HireAI',            port: 4860, emoji: '🧑‍💼', desc: 'Recruitment network',                             label: 'com.fourdm.hireai',           dir: `${ROOT}/hireai`,            log: `${HOME}/Library/Logs/hireai.log` },
  { key: 'seo-audit',        name: 'SEO Audit Team',    port: 4890, emoji: '🔬', desc: 'Organic-search audit network — period vs period', label: 'com.fourdm.seo-audit',        dir: `${ROOT}/seo-audit`,         log: `${ROOT}/seo-audit/data/service.log` },
  { key: 'rplus',            name: 'R+ AI',             port: 4900, emoji: '🟠', desc: 'Reddit reach & engagement strategy network',      label: 'com.fourdm.rplus',            dir: `${ROOT}/rplus`,             log: `${ROOT}/rplus/data/service.log` },
  { key: 'qplus',            name: 'Q+ AI',             port: 4920, emoji: '🔴', desc: 'Quora reach & engagement strategy network',       label: 'com.fourdm.qplus',            dir: `${ROOT}/qplus`,             log: `${ROOT}/qplus/data/service.log` },
  { key: 'webtester',        name: 'WebTester+',        port: 4940, emoji: '🧪', desc: 'Agentic website testing — 16 agents, Selenium + Google vitals + Builder', label: 'com.fourdm.webtester', dir: `${ROOT}/webtester`,         log: `${ROOT}/webtester/data/service.log` },
  { key: 'perfaudit',        name: 'Performance Audit+', port: 4950, emoji: '📊', desc: 'Performance marketing audit — 11 agents, KPIs computed in code, dashboards', label: 'com.fourdm.perfaudit', dir: `${ROOT}/perfaudit`,         log: `${ROOT}/perfaudit/data/service.log` },
  { key: 'audienceplus',     name: 'Audience+',         port: 4960, emoji: '🎯', desc: 'First-party audience intelligence + lead quality — CNAME identity, rollups, segments, dealer routing', label: 'com.fourdm.audience-plus', dir: `${ROOT}/audience-plus`,     log: `${ROOT}/audience-plus/data/service.log` },
  { key: 'aesthetic',        name: 'Aesthetic+',        port: 4970, emoji: '◩', desc: 'Look & feel redesign — 6 aspect agents, Selenium design harness + a 50-60 site award-winning reference corpus', label: 'com.fourdm.aesthetic', dir: `${ROOT}/aesthetic`,         log: `${ROOT}/aesthetic/data/service.log` },
  { key: 'seoplus',          name: 'SEO++',             port: 4995, emoji: '🔎', desc: 'SEO audit + remedy + work plan: 7 audits, keyword SOV across two periods, targets, SEO News & Google algorithm watch. Every run saves its reports to Downloads/SEO++ Reports/<Brand>/V<n>_<date>', links: [{ label: 'Reports', path: '/#/reports' }], folder: `${HOME}/Downloads/SEO++ Reports`, label: 'com.fourdm.seoplus', dir: `${ROOT}/seoplus`, log: `${ROOT}/seoplus/data/service.log` },
  { key: 'seoaudit',         name: 'SEOAudit++',        port: 5010, emoji: '🧭', desc: 'SEO++ on the private AI engine: same audits, keyword SOV, targets and reports, with an on-demand AI engine (asleep until needed), full data provenance and usage metering. Reports in Downloads/SEOAudit++ Reports', links: [{ label: 'Reports', path: '/#/reports' }], folder: `${HOME}/Downloads/SEOAudit++ Reports`, label: 'com.fourdm.seoaudit-plus', dir: `${ROOT}/seoaudit-plus`, log: `${ROOT}/seoaudit-plus/data/service.log` },
  { key: 'influencerplus',   name: 'influencer++',      port: 5020, emoji: '✨', desc: 'Influencer discovery & connect: Instagram, YouTube, TikTok, Facebook crawlers in any market, creators measured from their own posts, tiers, content synopsis, brand correlation and the optimal mix for the budget. Reports in Downloads/influencer++ Reports', links: [{ label: 'Reports', path: '/#/reports' }], folder: `${HOME}/Downloads/influencer++ Reports`, label: 'com.fourdm.influencer-plus', dir: `${ROOT}/influencer-plus`, log: `${ROOT}/influencer-plus/data/service.log` },
  { key: 'narrative',        name: 'DigiMarks',         port: WIN ? 5042 : 5040 /* Windows' own CDPSvc holds 5040 */, emoji: '👣', desc: 'Follows a brand\'s footprints across the digital ecosystem (news, social, search, video, reviews, AI answers) and pulls them into one sourced, decision-ready reading: stories with twelve verified lenses, brand scorecards with measured accuracy, tracked brands and reports', links: [{ label: 'Desk', path: '/#/desk' }], label: 'com.fourdm.narrative', dir: `${ROOT}/narrative`, log: `${ROOT}/narrative/data/service.log` },
  { key: 'narrative-modern', name: 'DigiMarks Modern',  port: 5041, emoji: '🛰️', desc: 'DigiMarks_modernDesign: a copy of DigiMarks with an agent-ops control room (live jobs, collection, spend, verifier and a streaming log). Own data copy; paid background jobs paused so it never spends twice', links: [{ label: 'Control room', path: '/#/ops' }], label: 'com.fourdm.narrative-modern', dir: `${ROOT}/narrative_modernDesign`, log: `${ROOT}/narrative_modernDesign/data/service.log` },
  { key: 'campaign-manager', name: 'Performance Campaign Manager', port: 5050, emoji: '🧭', desc: 'Agentic performance campaign planning: campaign brief → connect accounts (Windsor, direct, OAuth) → nine agents (brand, past campaigns, objective, competitors, budget, platform algorithms, cost benchmarks, architect, first-party funnel) → paid-media plan as .xlsx, a live GA4 + Search Console funnel, and a scikit-learn lead-classification dashboard', links: [{ label: 'Builder', path: '/builder' }], label: 'com.fourdm.campaign-manager', dir: `${ROOT}/campaign-manager`, log: `${ROOT}/campaign-manager/data/service.log` },
  { key: 'seo-campaign-manager', name: 'SEO Campaign Manager', port: 5070, emoji: '📈', desc: 'Agentic SEO campaign planning: campaign brief → connect accounts (Search Console + GA4 through Windsor, DataForSEO, Ahrefs, Apify) → 22 agents (brand, organic history, objective, competitors, algorithms, keyword selection, keyword analyser, backlinks, AI visibility, location, SEO to sales, on-page, technical and more) → month-wise work plan and a change document for manual staff, a Winning / Lost / Retention / AI keyword board over 30 or 60 days, and a live organic dashboard', links: [{ label: 'Builder', path: '/builder' }, { label: 'Keyword board', path: '/keywords' }, { label: 'Live', path: '/live' }], label: 'com.fourdm.seo-campaign-manager', dir: `${ROOT}/seo-campaign-manager`, log: `${ROOT}/seo-campaign-manager/data/service.log` },
  { key: 'strategy-builder', name: 'Strategy Builder', port: 5080, emoji: '🧠', desc: 'Agentic brand strategy for one brand or a group of up to five: strategy brief → 16 agents (brand understanding, brand audit, competitive track across national / local / global sets, category tracker with projections, platform-algorithm knowledge base, ten strategy builders — brand, technical, SEO, social, content, narrative, PR, design, creative ideas, brand winners — and one overall strategy) → Word, PowerPoint and Excel downloads', links: [{ label: 'Builder', path: '/builder' }, { label: 'Strategy', path: '/strategy' }], label: 'com.fourdm.strategy-builder', dir: `${ROOT}/strategy-builder`, log: `${ROOT}/strategy-builder/data/service.log` },
  { key: 'content-generation-manager', name: 'Content Generation Manager', port: 5130, emoji: '📝', desc: 'Agentic content production: content brief → connect the brand → fourteen agents write it, pass it through an AI check gate, proofread it and score it → a content score and Word / Excel downloads', links: [{ label: 'Builder', path: '/builder' }, { label: 'Score', path: '/score' }, { label: 'Downloads', path: '/downloads' }], label: 'com.fourdm.content-generation-manager', dir: `${ROOT}/content-generation-manager`, log: `${ROOT}/content-generation-manager/data/service.log` },
  { key: 'performance-audit-manager', name: 'Performance Audit Manager', port: 5100, emoji: '🩺', desc: 'A brand\'s full performance audit end to end: audit brief → connect accounts (Windsor) → an eleven-stage pipeline with gates, every number computed in Python → campaign forensics, audience and funnel, competitors with measured accuracy, the next campaign plan and a live dashboard', links: [{ label: 'Run the audit', path: '/builder' }, { label: 'Forensics', path: '/campaigns' }, { label: 'Live', path: '/dashboard' }], label: 'com.fourdm.performance-audit-manager', dir: `${ROOT}/performance-audit-manager`, log: `${ROOT}/performance-audit-manager/data/service.log` },
  { key: 'brand-measurement-manager', name: 'Brand Measurement Manager', port: 5140, emoji: '📏', desc: 'Measures what a brand\'s marketing achieved in any period you pick: campaigns and spend, funnel fill, which narratives work on which platform, website movement and who the audience is, segments and nurture, the brand connect score and SEO achievements → an insight council across model labs and Word, PowerPoint and Excel reports. Measurement only: it never changes an ad account or a site', links: [{ label: 'Overview', path: '/overview' }, { label: 'Insights', path: '/insights' }, { label: 'Reports', path: '/reports' }], label: 'com.fourdm.brand-measurement-manager', dir: `${ROOT}/brand-measurement-manager`, log: `${ROOT}/brand-measurement-manager/data/service.log` },
  { key: 'website-factory', name: 'Website Factory', port: 5090, emoji: '🏗️', desc: 'Agentic website builder: a short brief, then questions as it goes → research, strategy, design direction, copy, pictures and code → 18 release checks with automatic repair and your sign-off → ready-to-host site, Next.js, Astro or WordPress theme. Free draft, Express, Signature and Flagship, each with a spending cap', label: 'com.fourdm.website-factory', dir: `${ROOT}/website-factory`, log: `${ROOT}/website-factory/data/service.log` },
  { key: 'tvgrab',           name: 'tvgrab+',           port: 4980, emoji: '📺', desc: 'Scheduled TV-style screen grabs from YouTube channels, with brand L-band / Aston creatives placed on them', label: 'com.fourdm.tvgrab', dir: `${ROOT}/tvgrab`, log: `${ROOT}/tvgrab/data/service.log` }
];
const byKey = k => APPS.find(a => a.key === k);

// Brand Measurement Manager keeps which brands each person may open (its user_tenants). Admin reads and sets them there,
// calling it the way the gateway does: as the signed-in admin.
function bmmBrands(req, res, user) {
  const up = http.request({ host: '127.0.0.1', port: byKey('brand-measurement-manager').port, method: req.method, path: '/api/gateway/brands',
    headers: { 'content-type': 'application/json', 'x-forwarded-user': user.email, 'x-forwarded-admin': '1' } },
    r => { res.writeHead(r.statusCode, { 'Content-Type': 'application/json' }); r.pipe(res); });
  up.on('error', () => json(res, 502, { error: 'Brand Measurement Manager is not answering' }));
  req.pipe(up);
}
const onboard = require('./onboard/hub');

const json = (res, code, obj) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(obj)); };
const run = (cmd, args) => new Promise(resolve => execFile(cmd, args, { timeout: 25000 }, (e, so, se) => resolve({ ok: !e, out: so, err: se || (e && e.message) })));

// Is the app answering on its port?
function ping(port) {
  return new Promise(resolve => {
    const req = http.get({ host: '127.0.0.1', port, path: '/', timeout: 2500 }, r => { r.resume(); resolve(r.statusCode > 0); });
    req.on('error', () => resolve(false));
    req.on('timeout', () => { req.destroy(); resolve(false); });
  });
}

// Windows/Linux have no launchd: each app runs as a detached, hidden child with the same
// command its plist / service.sh used, logging to <app>/data/service.log.
// ponytail: no KeepAlive here — a crashed app stays down until Open/Start; add a watchdog if that bites.
if (!MAC) for (const a of APPS) a.log = path.join(a.dir, 'data', 'service.log');
// Credentials: ../.env (shared) then <app>/.env (that app's own keys win). Re-read on every start, so
// editing a .env and pressing Stop + Start on the card is enough — no dashboard restart needed.
function winCmd(a) {
  const port = String(a.port), env = { ...process.env, ...readEnv(path.join(ROOT, '.env')), ...readEnv(path.join(a.dir, '.env')), PORT: port,
    ...(gateway ? { APP_PUBLIC_URL: appUrl(a) } : {}) }; // deployed: the app's own https address (apps that check their Host header need it)
  // Windows venvs sit beside the Mac .venv as .venv-win; on Linux the server's own .venv is used as is.
  const py = WIN ? path.join(a.dir, '.venv-win', 'Scripts', 'python.exe') : path.join(a.dir, '.venv', 'bin', 'python');
  // Python harnesses default to .venv/bin/python, which is right on Linux; on Windows point them (Next.js apps' python/ side too) at .venv-win.
  if (WIN && fs.existsSync(py)) Object.assign(env, { SP_PYTHON: py, WT_PYTHON: py, IP_PYTHON: py, AP_PYTHON: py, AP_ENGINE_PYTHON: py, SCM_PYTHON: py, PCM_PYTHON: py, SB_PYTHON: py, BMM_PYTHON: py, CGM_PYTHON: py, PAM_PYTHON: py });
  if (fs.existsSync(path.join(a.dir, '.next'))) // Next.js: next start, localhost only (no login any more); cookie flags as in the Mac plists so the auto sign-in session works over http
    return [process.execPath, [path.join(a.dir, 'node_modules/next/dist/bin/next'), 'start', '-p', port, '-H', '127.0.0.1'],
      { ...env, NODE_ENV: 'production', AUDIENCE_INSECURE_COOKIES: '1', PCM_INSECURE_COOKIES: '1', SCM_INSECURE_COOKIES: '1', SB_INSECURE_COOKIES: '1', BMM_INSECURE_COOKIES: '1', CGM_INSECURE_COOKIES: '1', PAM_INSECURE_COOKIES: '1' }];
  if (fs.existsSync(path.join(a.dir, 'app', 'main.py'))) // FastAPI (website-factory)
    return [py, ['-m', 'uvicorn', 'app.main:app', '--host', '127.0.0.1', '--port', port], env];
  return [process.execPath, ['--max-http-header-size=262144', 'server.js'], env];
}
function winStart(a) {
  const [exe, args, env] = winCmd(a);
  fs.mkdirSync(path.dirname(a.log), { recursive: true });
  const out = fs.openSync(a.log, 'a');
  spawn(exe, args, { cwd: a.dir, env, detached: true, windowsHide: true, stdio: ['ignore', out, out] })
    .on('error', e => fs.appendFileSync(a.log, `[dashboard] could not start: ${e.message}\n`)).unref();
  fs.closeSync(out);
}
// Kill whatever is listening on the app's port (works even after the dashboard restarts).
async function winStop(port) {
  if (!WIN) return run('fuser', ['-k', '-n', 'tcp', String(+port)]); // Linux (psmisc)
  // Get-NetTCPConnection, not netstat: netstat misses dual-stack [::] listeners (Next.js, plain listen(PORT)).
  const { out } = await run('powershell', ['-NoProfile', '-Command', `Get-NetTCPConnection -LocalPort ${+port} -ErrorAction SilentlyContinue | ForEach-Object OwningProcess`]);
  const pids = new Set((out || '').split(/\s+/).filter(pid => +pid > 4)); // 0/4 = Idle/System
  for (const pid of pids) await run('taskkill', ['/PID', pid, '/T', '/F']);
}

// Ensure the launchd service is loaded + running; wait for it to answer.
async function ensureUp(a) {
  if (await ping(a.port)) return true;
  if (!MAC) winStart(a);
  else {
    await run('/usr/bin/brctl', ['download', a.dir]).catch(() => {});           // pull files back from iCloud if evicted
    await run('launchctl', ['bootstrap', `gui/${UID}`, `${LA}/${a.label}.plist`]).catch(() => {}); // load if not loaded (RunAtLoad starts it)
    await run('launchctl', ['enable', `gui/${UID}/${a.label}`]).catch(() => {});
    await run('launchctl', ['kickstart', `gui/${UID}/${a.label}`]).catch(() => {}); // start if loaded-but-stopped
  }
  for (let i = 0; i < 40; i++) { await new Promise(r => setTimeout(r, 750)); if (await ping(a.port)) return true; }
  return false;
}

// The hub starts an app when the user implements a run on it (clearing any Stop marker, as Open does).
onboard.setEnsureUp(async key => {
  const a = byKey(key); if (!a) return false;
  fs.rmSync(path.join(require('os').homedir(), '.config/fourdm/stopped', a.label), { force: true });
  return ensureUp(a);
});

const { createAuth } = require('./auth');
const { createGateway } = require('./gateway');
const auth = createAuth({ file: path.join(__dirname, 'data', 'auth.sqlite'), env: CFG, appKeys: () => APPS.map(a => a.key) });
const gateway = auth.gateway ? createGateway({ auth, byKey, ensureUp }) : null;
const appUrl = a => gateway ? `https://${a.key}.${auth.baseHost}` : `http://localhost:${a.port}`;
const page = (res, name) => { res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' }); fs.createReadStream(path.join(__dirname, 'public', name)).pipe(res); };
const go = (res, to) => { res.writeHead(302, { Location: to }); res.end(); };
const tail = (f, n) => { try { return fs.readFileSync(f, 'utf8').split('\n').slice(-n).join('\n'); } catch { return '(no log yet)'; } };

const server = http.createServer({ maxHeaderSize: 262144 }, async (req, res) => {
  if (gateway) { const key = gateway.keyOf(req.headers.host); if (key) return gateway.handle(req, res, key); } // <app>.<host> → that app
  const u = new URL(req.url, `http://localhost:${PORT}`);
  const p = u.pathname;
  try {
    // Caddy asks before issuing a certificate (on-demand TLS): only the dashboard host and real app subdomains get one.
    if (p === '/api/tls-allowed') { const d = String(u.searchParams.get('domain') || '').toLowerCase();
      return json(res, d === auth.baseHost || (gateway && byKey(gateway.keyOf(d))) ? 200 : 404, {}); }
    if (p === '/login') return page(res, 'login.html');
    // Anything that changes state must come from this page itself (app subdomains count as same-site for cookies).
    if (req.method !== 'GET' && req.headers.origin && new URL(req.headers.origin).host !== req.headers.host) return json(res, 403, { error: 'Cross-origin request refused' });
    const user = auth.sessionUser(req);
    if (await auth.handle(req, res, u, user)) return; // /auth/*, /api/me, /api/admin/*
    if (p === '/api/admin/bmm-brands' && user?.isAdmin) return bmmBrands(req, res, user);
    if (!user || (!user.department && !user.isAdmin)) {
      if (p.startsWith('/api/')) return json(res, 401, { error: user ? 'Pick your department first' : 'Sign in first' });
      return go(res, user ? '/login#department' : '/login?next=' + encodeURIComponent(req.url));
    }
    if (p === '/api/apps') {
      const mine = new Set(auth.allowedKeys(user)), isAdmin = user.isAdmin;
      const out = await Promise.all(APPS.filter(a => mine.has(a.key)).map(async a => ({ key: a.key, name: a.name, port: a.port, emoji: a.emoji, desc: a.desc, url: appUrl(a),
        links: a.links || [], folder: isAdmin && !gateway && a.folder ? true : false, depts: auth.deptsOf(a.key), up: await ping(a.port) })));
      return json(res, 200, out);
    }
    const lg = p.match(/^\/api\/apps\/([a-z0-9-]+)\/log$/);
    if (lg) { const a = byKey(lg[1]);
      if (!user.isAdmin) return json(res, 403, { error: 'Admins only' }); if (!a) return json(res, 404, { error: 'unknown app' });
      res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' });
      return res.end(`${a.name} — last 300 lines of its log (refresh for newer)\n\n${tail(a.log, 300)}`); }
    const m = p.match(/^\/api\/apps\/([a-z0-9-]+)\/(open|start|stop|terminal|folder)$/);
    if (m && req.method === 'POST') {
      const a = byKey(m[1]); if (!a) return json(res, 404, { error: 'unknown app' });
      const act = m[2];
      if (!auth.canSee(user, a.key)) return json(res, 403, { error: "Your department can't use this app" });
      if (act !== 'open' && act !== 'start' && !user.isAdmin) return json(res, 403, { error: 'Admins only' });
      // A marker tells fourdm-watchdog this app was stopped on purpose, so it
      // does not "revive" it (it used to re-bootstrap stopped apps within ~4 min).
      const STOPPED = path.join(require('os').homedir(), '.config/fourdm/stopped');
      if (act === 'stop') {
        fs.mkdirSync(STOPPED, { recursive: true }); fs.writeFileSync(path.join(STOPPED, a.label), new Date().toISOString());
        // Explicit exit: bootout so KeepAlive can't relaunch it (stays down until Start).
        if (!MAC) await winStop(a.port);
        else await run('launchctl', ['bootout', `gui/${UID}/${a.label}`]).catch(() => {});
        return json(res, 200, { ok: true, up: false });
      }
      // Open the app's output folder (e.g. SEO++ reports) in Finder.
      if (act === 'folder') {
        if (!a.folder) return json(res, 404, { error: 'no folder for this app' });
        fs.mkdirSync(a.folder, { recursive: true });
        await run(WIN ? 'explorer' : 'open', [a.folder]).catch(() => {});
        return json(res, 200, { ok: true, folder: a.folder });
      }
      if (act === 'terminal') {
        // Open a Terminal window tailing this app's live log.
        if (WIN) {
          await run('cmd', ['/c', 'start', '', 'powershell', '-NoExit', '-Command', `Write-Host '${a.name} - live log (port ${a.port})'; Get-Content -Wait -Tail 80 -LiteralPath '${a.log}'`]);
          return json(res, 200, { ok: true });
        }
        const script = [
          '-e', 'tell application "Terminal" to activate',
          '-e', `tell application "Terminal" to do script "clear; echo '${a.name} — live log (port ${a.port}). Ctrl-C to detach.'; tail -n 80 -f '${a.log}'"`
        ];
        await run('osascript', script).catch(() => {});
        return json(res, 200, { ok: true });
      }
      // open / start → ensure it's running, return the URL to open.
      fs.rmSync(path.join(STOPPED, a.label), { force: true });
      const up = await ensureUp(a);
      return json(res, 200, { ok: up, up, url: appUrl(a) });
    }

    // Client onboarding hub (drives tools across departments): admins only.
    if (p.startsWith('/api/onboard')) return user.isAdmin ? onboard.handle(req, res, u) : json(res, 403, { error: 'Admins only' });
    if (p === '/admin' || p === '/onboard') return user.isAdmin ? page(res, p === '/admin' ? 'admin.html' : 'onboard.html') : go(res, '/');

    // static (single-file dashboard from /public)
    let file = path.join(__dirname, 'public', p === '/' ? 'index.html' : p);
    const base = path.join(__dirname, 'public');
    if (!file.startsWith(base) || !fs.existsSync(file)) file = path.join(base, 'index.html');
    const type = file.endsWith('.css') ? 'text/css' : file.endsWith('.js') ? 'text/javascript' : 'text/html';
    res.writeHead(200, { 'Content-Type': type });
    fs.createReadStream(file).pipe(res);
  } catch (e) {
    json(res, 500, { error: e.message });
  }
});

if (require.main === module && process.argv[2] === '--login-link') {
  // Emergency / first-time access without Google: anyone with a shell on this machine is trusted.
  const email = String(process.argv[3] || '').toLowerCase();
  if (!/^[^@\s]+@[^@\s]+$/.test(email)) { console.error('usage: node server.js --login-link you@fourdm.com'); process.exit(1); }
  console.log(`One-time sign-in link for ${email} (valid 10 minutes):\n${auth.createLoginLink(email)}`);
} else if (require.main === module) {
  server.on('error', e => { if (e.code === 'EADDRINUSE') { console.error(`Port ${PORT} in use — exiting.`); process.exit(0); } console.error(e.message); process.exit(1); });
  process.on('uncaughtException', e => console.error('Uncaught:', e && e.stack || e));
  if (gateway) server.on('upgrade', gateway.upgrade); // WebSockets to apps go through the same login + department check
  // Deployed, only Caddy (on this machine) talks to the dashboard; locally it listens as before.
  server.listen(PORT, gateway ? '127.0.0.1' : undefined, () => {
    console.log(`[${new Date().toISOString()}] Apps Dashboard → ${auth.publicUrl}${gateway ? ` (gateway for *.${auth.baseHost})` : ''}`);
    // launchd starts every app at login on the Mac; on Windows/Linux the dashboard does it at boot (skipping ones you Stopped).
    const STOPPED = path.join(HOME, '.config/fourdm/stopped');
    if (!MAC) for (const a of APPS) if (!fs.existsSync(path.join(STOPPED, a.label))) ensureUp(a);
  });
}
module.exports = { APPS };
