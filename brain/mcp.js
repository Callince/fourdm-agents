// The Brain — MCP client.
//
// Speaks the Model Context Protocol directly (JSON-RPC 2.0) over two transports:
//
//   http  — remote servers (Streamable HTTP). Auth via a header you supply.
//   stdio — locally installed servers, spawned as a child process. Auth via env.
//
// IMPORTANT — what this can and cannot do:
// The connectors attached to your claude.ai account are authenticated by OAuth
// bound to that account, and those tokens live on Anthropic's servers. This client
// cannot borrow them. It connects to the SAME underlying services using
// credentials you give it here. That is the only honest way to do this — anything
// else would mean replaying session tokens, which breaks the moment you re-auth.
const https = require('https');
const http = require('http');
const { spawn } = require('child_process');
const { db } = require('./db');
const oauth = require('./oauth');

db.exec(`
  CREATE TABLE IF NOT EXISTS connectors (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    name       TEXT NOT NULL UNIQUE,
    transport  TEXT NOT NULL DEFAULT 'http',   -- http|stdio
    url        TEXT,                            -- http
    command    TEXT,                            -- stdio
    args       TEXT DEFAULT '[]',               -- stdio, JSON array
    headers    TEXT DEFAULT '{}',               -- http, JSON object (auth goes here)
    env        TEXT DEFAULT '{}',               -- stdio, JSON object
    enabled    INTEGER DEFAULT 1,
    tools      TEXT DEFAULT '[]',               -- cached tools/list result
    last_error TEXT,
    last_check TEXT,
    created_at TEXT DEFAULT (datetime('now'))
  );
`);

/* ---------------------------------------------------------------------------
   Preset catalogue.
   These are starting points, not verified endpoints. Every vendor publishes its
   own MCP URL and auth scheme and they change; the Test button is the source of
   truth, not this table. Where a vendor ships an npx package, stdio is preferred
   because it avoids guessing a URL entirely.
--------------------------------------------------------------------------- */
// Every endpoint below was probed live. `auth: 'oauth'` means the vendor answered
// with an OAuth challenge AND accepted dynamic client registration — those are
// genuine one-click connects, no key to fetch.
const PRESETS = [
  {
    key: 'apify', name: 'Apify', transport: 'http', auth: 'oauth',
    url: 'https://mcp.apify.com',
    blurb: 'Web scraping and data extraction — 6,000+ ready-made scrapers.',
    verified: 'Confirmed: OAuth via console.apify.com.'
  },
  {
    key: 'dataforseo', name: 'DataForSEO', transport: 'http', auth: 'oauth',
    url: 'https://mcp.dataforseo.com/mcp',
    blurb: 'SERP data, keyword volumes, backlinks, on-page audits.',
    verified: 'Confirmed: OAuth via data.dataforseo.com.'
  },
  {
    key: 'semrush', name: 'Semrush', transport: 'http', auth: 'oauth',
    url: 'https://mcp.semrush.com/v1/mcp',
    blurb: 'Domain analytics, keyword research, competitor traffic.',
    verified: 'Confirmed: OAuth via api.semrush.com.'
  },
  {
    key: 'windsor', name: 'Windsor.ai', transport: 'http', auth: 'oauth',
    url: 'https://mcp.windsor.ai/',
    blurb: 'Ad spend and performance across 350+ marketing platforms.',
    verified: 'Confirmed: OAuth via mcp.windsor.ai.'
  },
  {
    key: 'figma', name: 'Figma', transport: 'http', auth: 'none',
    url: 'http://127.0.0.1:3845/mcp',
    blurb: 'Read designs, components and variables from open files.',
    verified: 'Local server — no key. Requires the Figma desktop app with Preferences → Enable local MCP server.'
  },
  {
    key: 'ahrefs', name: 'Ahrefs', transport: 'http', auth: 'oauth',
    url: 'https://api.ahrefs.com/mcp/mcp',
    blurb: 'Backlinks, organic keywords, site audits.',
    verified: 'Confirmed: OAuth via app.ahrefs.com.'
  },
  {
    key: 'wordpress', name: 'WordPress site', transport: 'http', auth: 'site',
    urlTemplate: 'https://{site}/wp-json/royal-mcp/v1/mcp',
    multi: true,
    blurb: 'Read and publish posts, pages, media, ACF, Elementor and WooCommerce.',
    verified: 'Your sites run the Royal MCP plugin, which exposes an MCP endpoint per site with OAuth — the same way they are connected in Claude. Add each site by domain; each becomes its own connector.'
  }
];

/* ---- JSON-RPC over Streamable HTTP --------------------------------------- */

function httpRpc(url, headers, body, sessionId) {
  const u = new URL(url);
  const lib = u.protocol === 'https:' ? https : http;
  const payload = JSON.stringify(body);
  return new Promise(resolve => {
    const req = lib.request({
      hostname: u.hostname, port: u.port || (u.protocol === 'https:' ? 443 : 80),
      path: u.pathname + u.search, method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        // Streamable HTTP servers may answer with either JSON or an SSE stream.
        'Accept': 'application/json, text/event-stream',
        'Content-Length': Buffer.byteLength(payload),
        ...(sessionId ? { 'Mcp-Session-Id': sessionId } : {}),
        ...headers
      },
      timeout: 120000
    }, res => {
      let data = '';
      res.on('data', d => data += d);
      res.on('end', () => {
        const sid = res.headers['mcp-session-id'] || sessionId;
        if (res.statusCode >= 400) {
          return resolve({ error: `HTTP ${res.statusCode}: ${data.slice(0, 300)}`, sessionId: sid });
        }
        // SSE framing: pull the JSON out of the last `data:` line.
        let text = data.trim();
        if (text.startsWith('event:') || text.startsWith('data:')) {
          const lines = text.split('\n').filter(l => l.startsWith('data:'));
          text = lines.length ? lines[lines.length - 1].slice(5).trim() : '';
        }
        if (!text) return resolve({ result: null, sessionId: sid });
        try { resolve({ ...JSON.parse(text), sessionId: sid }); }
        catch { resolve({ error: `Unparseable response: ${data.slice(0, 200)}`, sessionId: sid }); }
      });
    });
    req.on('error', e => resolve({ error: e.message }));
    req.on('timeout', () => { req.destroy(); resolve({ error: 'timeout' }); });
    req.write(payload);
    req.end();
  });
}

// One HTTP session: initialize → initialized → the calls you want.
// Some servers — Apify among them — rate-limit how often a client may open a
// session, not how often it may call a tool. A crawl opens one session to start
// the run, more to poll it and another to fetch the dataset, which is enough to
// trip the limit and return HTTP 429 mid-crawl. The server tells us how long to
// wait; honouring that is the difference between a crawl that works and one that
// silently returns nothing.
async function httpSession(conn, calls, attempt = 0) {
  // Failures are RETURNED here, not thrown, so the rate-limit check has to look
  // at the result rather than sit in a catch block.
  let r;
  try { r = await httpSessionOnce(conn, calls); }
  catch (e) { r = { error: String(e.message || e) }; }

  const msg = String(r?.error || '');
  if (attempt < 3 && /\b429\b|rate limit|too many requests/i.test(msg)) {
    const after = Number((msg.match(/"retryAfter"\s*:\s*(\d+)/) || [])[1]) || 20;
    await new Promise(res => setTimeout(res, Math.min(after, 60) * 1000 + 500));
    return httpSession(conn, calls, attempt + 1);
  }
  return r;
}

async function httpSessionOnce(conn, calls) {
  const headers = JSON.parse(conn.headers || '{}');

  // An OAuth token, if this connector was authorised by sign-in, takes precedence
  // over a manually pasted Authorization header. Refresh is handled inside bearer().
  const token = await oauth.bearer(conn);
  if (token) headers.Authorization = `Bearer ${token}`;
  const init = await httpRpc(conn.url, headers, {
    jsonrpc: '2.0', id: 1, method: 'initialize',
    params: {
      protocolVersion: '2025-06-18',
      capabilities: {},
      clientInfo: { name: 'the-brain', version: '1.0.0' }
    }
  });
  if (init.error) return { error: typeof init.error === 'string' ? init.error : JSON.stringify(init.error) };

  const sid = init.sessionId;
  await httpRpc(conn.url, headers, { jsonrpc: '2.0', method: 'notifications/initialized' }, sid);

  const out = [];
  let id = 2;
  for (const c of calls) {
    const r = await httpRpc(conn.url, headers, { jsonrpc: '2.0', id: id++, ...c }, sid);
    if (r.error) return { error: typeof r.error === 'string' ? r.error : (r.error.message || JSON.stringify(r.error)), partial: out };
    out.push(r.result);
  }
  return { results: out };
}

/* ---- JSON-RPC over stdio -------------------------------------------------- */

async function stdioSession(conn, calls) {
  const args = JSON.parse(conn.args || '[]');
  const env = { ...process.env, ...JSON.parse(conn.env || '{}') };

  return new Promise(resolve => {
    let child;
    try { child = spawn(conn.command, args, { env, stdio: ['pipe', 'pipe', 'pipe'] }); }
    catch (e) { return resolve({ error: `spawn failed: ${e.message}` }); }

    let buf = '', stderr = '', done = false;
    const pending = new Map();
    const results = [];
    let id = 2, idx = 0;

    const finish = r => { if (!done) { done = true; try { child.kill(); } catch {} resolve(r); } };
    const timer = setTimeout(() => finish({ error: `timeout — no response in 90s. stderr: ${stderr.slice(0, 300)}` }), 90000);

    const send = msg => { try { child.stdin.write(JSON.stringify(msg) + '\n'); } catch {} };

    const next = () => {
      if (idx >= calls.length) { clearTimeout(timer); return finish({ results }); }
      const c = calls[idx++];
      const rid = id++;
      pending.set(rid, true);
      send({ jsonrpc: '2.0', id: rid, ...c });
    };

    child.stdout.on('data', d => {
      buf += d.toString();
      let nl;
      while ((nl = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, nl).trim();
        buf = buf.slice(nl + 1);
        if (!line) continue;
        let msg; try { msg = JSON.parse(line); } catch { continue; }

        if (msg.id === 1) {                       // initialize reply
          send({ jsonrpc: '2.0', method: 'notifications/initialized' });
          return next();
        }
        if (pending.has(msg.id)) {
          pending.delete(msg.id);
          if (msg.error) { clearTimeout(timer); return finish({ error: msg.error.message || JSON.stringify(msg.error), partial: results }); }
          results.push(msg.result);
          return next();
        }
      }
    });

    child.stderr.on('data', d => { stderr += d.toString(); });
    child.on('error', e => { clearTimeout(timer); finish({ error: `${e.message}${stderr ? ' — ' + stderr.slice(0, 200) : ''}` }); });
    child.on('exit', code => {
      if (!done) { clearTimeout(timer); finish({ error: `server exited (${code}). stderr: ${stderr.slice(0, 300) || 'none'}` }); }
    });

    send({
      jsonrpc: '2.0', id: 1, method: 'initialize',
      params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'the-brain', version: '1.0.0' } }
    });
  });
}

const session = (conn, calls) => (conn.transport === 'stdio' ? stdioSession(conn, calls) : httpSession(conn, calls));

/* ---- public API ----------------------------------------------------------- */

const list = () => db.prepare('SELECT * FROM connectors ORDER BY name').all()
  .map(c => ({
    ...c,
    args: JSON.parse(c.args || '[]'), headers: JSON.parse(c.headers || '{}'),
    env: JSON.parse(c.env || '{}'), tools: JSON.parse(c.tools || '[]'),
    oauth: oauth.status(c)
  }));

const get = id => {
  const c = db.prepare('SELECT * FROM connectors WHERE id = ?').get(id);
  return c || null;
};

function upsert(c) {
  const row = {
    name: String(c.name || '').trim(),
    transport: c.transport === 'stdio' ? 'stdio' : 'http',
    url: c.url || null,
    command: c.command || null,
    args: JSON.stringify(c.args || []),
    headers: JSON.stringify(c.headers || {}),
    env: JSON.stringify(c.env || {}),
    enabled: c.enabled === false ? 0 : 1
  };
  if (!row.name) throw new Error('name is required');
  if (row.transport === 'http' && !row.url) throw new Error('url is required for http transport');
  if (row.transport === 'stdio' && !row.command) throw new Error('command is required for stdio transport');

  if (c.id) {
    db.prepare(`UPDATE connectors SET name=?, transport=?, url=?, command=?, args=?, headers=?, env=?, enabled=? WHERE id=?`)
      .run(row.name, row.transport, row.url, row.command, row.args, row.headers, row.env, row.enabled, c.id);
    return c.id;
  }
  const info = db.prepare(`INSERT INTO connectors(name,transport,url,command,args,headers,env,enabled) VALUES(?,?,?,?,?,?,?,?)`)
    .run(row.name, row.transport, row.url, row.command, row.args, row.headers, row.env, row.enabled);
  return Number(info.lastInsertRowid);
}

const remove = id => db.prepare('DELETE FROM connectors WHERE id = ?').run(id);

// Connect, list tools, cache them. This is the Test button.
async function probe(id) {
  const conn = get(id);
  if (!conn) throw new Error('unknown connector');

  const r = await session(conn, [{ method: 'tools/list', params: {} }]);
  const stamp = new Date().toISOString();

  if (r.error) {
    db.prepare('UPDATE connectors SET last_error=?, last_check=?, tools=? WHERE id=?').run(r.error, stamp, '[]', id);
    return { ok: false, error: r.error };
  }
  const tools = (r.results?.[0]?.tools || []).map(t => ({
    name: t.name, description: t.description || '', schema: t.inputSchema || {}
  }));
  db.prepare('UPDATE connectors SET last_error=NULL, last_check=?, tools=? WHERE id=?')
    .run(stamp, JSON.stringify(tools), id);
  return { ok: true, count: tools.length, tools };
}

async function callTool(connectorId, toolName, args) {
  const conn = get(connectorId);
  if (!conn) return { error: 'unknown connector' };
  if (!conn.enabled) return { error: 'connector disabled' };

  const r = await session(conn, [{ method: 'tools/call', params: { name: toolName, arguments: args || {} } }]);
  if (r.error) return { error: r.error };

  const res = r.results?.[0];
  // MCP returns content blocks; flatten the text for injection into a prompt.
  const text = (res?.content || [])
    .map(b => b.type === 'text' ? b.text : `[${b.type}]`)
    .join('\n').trim();

  const payload = text || JSON.stringify(res);
  return { text: payload, isError: !!res?.isError || looksLikeError(payload) };
}

// Not every server sets isError. DataForSEO in particular returns an upstream
// 402 as a *successful* call whose body is the error string, which would then be
// handed to every region inside a block headed "real data — prefer it over
// assumption", and would count as grounding for a confident answer.
//
// The test is deliberately narrow: a short payload that is nothing but an error.
// A long report that happens to discuss 404s or failed pages is real data and
// must not be discarded.
function looksLikeError(text) {
  const t = String(text || '').trim();
  if (!t || t.length > 300) return false;
  // Anchored to the start on purpose. An audit report that says "42 pages
  // returning 404 errors and 7 with 500 server error responses" is real data and
  // discarding it would be worse than the bug this guards against.
  return /^\s*(error|exception)\b/i.test(t)
      || /^\s*HTTP\s+error!?\s*status:?\s*[45]\d\d/i.test(t)
      || /^\s*(401|402|403|429|5\d\d)\b[^\n]{0,30}\b(payment required|unauthori[sz]ed|forbidden|rate limit|too many requests|server error|internal error)\b/i.test(t)
      || /^\s*\{\s*"error"\s*:/.test(t)
      || /\bHTTP\s+error!?\s*status:?\s*[45]\d\d\s*$/i.test(t);
}


// Every enabled tool across every connector, flattened for the model to choose from.
function availableTools() {
  const out = [];
  for (const c of list()) {
    if (!c.enabled) continue;
    for (const t of c.tools) {
      out.push({ connectorId: c.id, connector: c.name, name: t.name, description: t.description, schema: t.schema });
    }
  }
  return out;
}

// Building the tool list hits the DB and JSON-parses every connector's schema.
// Within a single request the planner, gather and content-research passes all
// ask for it — caching for a minute turns three rebuilds into one.
let _toolCache = { at: 0, list: null };
function cachedTools() {
  if (_toolCache.list && Date.now() - _toolCache.at < 60000) return _toolCache.list;
  _toolCache = { at: Date.now(), list: availableTools() };
  return _toolCache.list;
}

// The whole 258-tool catalogue is ~30,000 tokens, and it was being sent verbatim
// on every planner and gather call — the single largest cost in the app. Almost
// none of those tools are relevant to any one query. This scores each tool by
// keyword overlap with the request and returns only the top slice, cutting the
// menu roughly five-fold with no loss of reach: a query that needs a tool
// mentions the thing that tool is for.
//
// Returns { menu, tools } — the menu's [i] indices map into the RETURNED tools
// array, so callers must resolve picks against that, not the full catalogue.
const _stop = new Set(('the a an and or of to for in on at is are with from that this what which give me get show tell about your you our their his her its can could would should how why when where who into over under').split(' '));

function toolMenu(query, { limit = 55, desc = 150, params = 300 } = {}) {
  const all = cachedTools();
  if (all.length <= limit) return { menu: renderMenu(all, desc, params), tools: all };

  const words = [...new Set((String(query || '').toLowerCase().match(/[a-z0-9]{3,}/g) || [])
    .filter(w => !_stop.has(w)))];

  const scored = all.map(t => {
    const hay = `${t.connector} ${t.name} ${t.description}`.toLowerCase();
    let score = 0;
    for (const w of words) if (hay.includes(w)) score += 1;
    // The Apify scrapers and the web/SERP tools are the ones that actually read
    // the open web; keep them reachable even when the query's words match the
    // SEO metric tools better.
    if (/apify|rag-web|google-places|serp_|reddit|instagram/i.test(`${t.connector} ${t.name}`)) score += 1.5;
    return { t, score };
  }).sort((a, b) => b.score - a.score);

  // Take the top `limit`. If the query matched almost nothing (a vague brief),
  // the top slice is still a sensible cross-section rather than empty.
  const tools = scored.slice(0, limit).map(s => s.t);
  return { menu: renderMenu(tools, desc, params), tools };
}

function renderMenu(tools, desc = 150, params = 300) {
  return tools.map((t, i) => {
    const req = t.schema?.required || [];
    return `[${i}] ${t.connector} / ${t.name} — ${String(t.description).slice(0, desc)}` +
      (req.length ? `\n     REQUIRED (omitting any fails the call): ${req.join(', ')}` : '') +
      `\n     params: ${JSON.stringify(t.schema?.properties || {}).slice(0, params)}`;
  }).join('\n');
}

module.exports = { PRESETS, list, get, upsert, remove, probe, callTool,
                   availableTools, cachedTools, toolMenu };
