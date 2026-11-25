// The Figma connection.
//
// Two routes, because Figma exposes two and neither covers the other's ground:
//
//   MCP    Figma's own Model Context Protocol server — the desktop app's Dev
//          Mode server on http://127.0.0.1:3845/mcp, or the remote server at
//          https://mcp.figma.com/mcp. This is what reads a real selection, its
//          variables and its components. Spoken here directly over streamable
//          HTTP: initialize, tools/list, tools/call. No SDK, no dependency.
//   REST   api.figma.com with a personal access token — the fallback that works
//          whether or not the desktop app is running: file structure, styles,
//          published components, and posting a comment back onto a frame.
//
// What Aesthetic+ uses it FOR: pulling the brand's existing Figma design system
// in as a hard constraint (the type ramp and colour variables a designer has
// already agreed), and pushing the chosen direction's tokens back out so the
// design file and the site stop drifting apart.
const https = require('https');
const http = require('http');
const { URL } = require('url');
const online = require('./online');
const config = require('./config');

const DEFAULT_MCP = ['http://127.0.0.1:3845/mcp', 'https://mcp.figma.com/mcp'];
const UA = 'aesthetic-plus/1.0';

/* Figma is reached over the same internet as everything else, so a dropped
   connection here is a pause too. The local Dev Mode server is exempt: if
   127.0.0.1:3845 refuses, Figma is simply not running, and waiting for the
   internet would not change that. */
function request(url, opts = {}) {
  const local = /^https?:\/\/(127\.0\.0\.1|localhost|\[::1\])/i.test(String(url));
  if (local || opts.noWait) return requestOnce(url, opts);
  return online.withNetwork(() => requestOnce(url, opts), {
    where: `reaching ${String(url).slice(0, 70)}`,
    onLog: opts.onLog || (() => {}),
    tries: opts.networkTries || 3,
    maxMs: opts.networkMaxMs || 120000
  });
}

function requestOnce(url, { method = 'GET', headers = {}, body = null, timeout = 25000, accept = 'application/json' } = {}) {
  return new Promise((resolve, reject) => {
    let u;
    try { u = new URL(url); } catch (e) { return reject(new Error(`bad URL ${url}`)); }
    const mod = u.protocol === 'http:' ? http : https;
    const req = mod.request({
      hostname: u.hostname, port: u.port || (u.protocol === 'http:' ? 80 : 443), path: u.pathname + u.search, method,
      headers: { 'User-Agent': UA, Accept: accept, ...(body ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) } : {}), ...headers }
    }, res => {
      let out = ''; res.setEncoding('utf8');
      res.on('data', d => { out += d; if (out.length > 12e6) req.destroy(new Error('response too large')); });
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: out }));
    });
    req.setTimeout(timeout, () => req.destroy(new Error('timed out')));
    req.on('error', reject);
    if (body) req.write(body);
    req.end();
  });
}

// --------------------------------------------------------------- MCP ------
/* A streamable-HTTP MCP client, small enough to read.
   The server may answer a JSON-RPC POST with either application/json or an SSE
   stream; both are handled. The session id the server hands back on initialize
   must be echoed on every later call. */
class MCPClient {
  constructor(url) { this.url = url; this.session = null; this.id = 0; this.tools = null; }

  async rpc(method, params, { notify = false } = {}) {
    const payload = { jsonrpc: '2.0', method, ...(params ? { params } : {}), ...(notify ? {} : { id: ++this.id }) };
    const r = await request(this.url, {
      method: 'POST', body: JSON.stringify(payload),
      accept: 'application/json, text/event-stream',
      headers: { ...(this.session ? { 'Mcp-Session-Id': this.session } : {}), 'MCP-Protocol-Version': '2025-06-18' }
    });
    const sid = r.headers['mcp-session-id'];
    if (sid) this.session = sid;
    if (notify) return null;
    if (r.status === 404 || r.status === 405) throw new Error(`no MCP server at ${this.url} (HTTP ${r.status})`);
    if (r.status >= 400) throw new Error(`MCP HTTP ${r.status}: ${r.body.slice(0, 200)}`);
    const msg = parseRpc(r.body);
    if (!msg) throw new Error(`MCP returned no JSON-RPC message: ${r.body.slice(0, 200)}`);
    if (msg.error) throw new Error(`MCP error ${msg.error.code}: ${msg.error.message}`);
    return msg.result;
  }

  async connect() {
    const r = await this.rpc('initialize', {
      protocolVersion: '2025-06-18',
      capabilities: {},
      clientInfo: { name: 'Aesthetic+', version: '1.0.0' }
    });
    await this.rpc('notifications/initialized', {}, { notify: true }).catch(() => {});
    this.server = (r || {}).serverInfo || {};
    return this.server;
  }
  async list() {
    const r = await this.rpc('tools/list', {});
    this.tools = (r || {}).tools || [];
    return this.tools;
  }
  async call(name, args) {
    const r = await this.rpc('tools/call', { name, arguments: args || {} });
    const content = (r || {}).content || [];
    return { text: content.filter(c => c.type === 'text').map(c => c.text).join('\n'),
      images: content.filter(c => c.type === 'image').length, raw: r };
  }
}

/* The body is either a JSON-RPC object or an SSE stream of them. */
function parseRpc(body) {
  const s = String(body || '').trim();
  if (!s) return null;
  if (s.startsWith('{')) { try { return JSON.parse(s); } catch { /* fall through */ } }
  let last = null;
  for (const line of s.split('\n')) {
    const t = line.trim();
    if (!t.startsWith('data:')) continue;
    try { const j = JSON.parse(t.slice(5).trim()); if (j && (j.result || j.error)) last = j; } catch { /* partial */ }
  }
  return last;
}

async function mcpEndpoints() {
  const configured = (config.get('figma_mcp_url') || '').trim();
  return configured ? [configured, ...DEFAULT_MCP.filter(u => u !== configured)] : DEFAULT_MCP;
}

/* Try each endpoint in turn and report exactly what happened at each, because
   "Figma is not connected" is not an answer anyone can act on. */
async function mcpStatus() {
  const tried = [];
  for (const url of await mcpEndpoints()) {
    const c = new MCPClient(url);
    try {
      const info = await c.connect();
      const tools = await c.list();
      return { ok: true, url, server: info, tools: tools.map(t => ({ name: t.name, description: String(t.description || '').slice(0, 160) })), tried };
    } catch (e) {
      tried.push({ url, error: e.message.slice(0, 180) });
    }
  }
  return { ok: false, tried,
    hint: 'Open the Figma desktop app and turn on Dev Mode MCP (Preferences → Enable local MCP server) for 127.0.0.1:3845, or set a remote MCP URL in Settings. The REST route works without any of this if a Figma token is saved.' };
}

async function mcpCall(name, args) {
  for (const url of await mcpEndpoints()) {
    const c = new MCPClient(url);
    try {
      await c.connect();
      await c.list();
      if (!c.tools.find(t => t.name === name)) {
        return { ok: false, url, error: `this Figma MCP server does not offer a "${name}" tool`, tools: c.tools.map(t => t.name) };
      }
      const r = await c.call(name, args);
      return { ok: true, url, result: r };
    } catch (e) { /* try the next endpoint */ }
  }
  return { ok: false, error: 'no Figma MCP server answered' };
}

// -------------------------------------------------------------- REST ------
const fileKeyOf = link => {
  const m = /figma\.com\/(?:file|design|board|proto)\/([A-Za-z0-9]+)/.exec(String(link || ''));
  return m ? m[1] : (/^[A-Za-z0-9]{10,}$/.test(String(link || '').trim()) ? String(link).trim() : null);
};
const nodeIdOf = link => { const m = /node-id=([^&]+)/.exec(String(link || '')); return m ? decodeURIComponent(m[1]).replace(/-/g, ':') : null; };

async function rest(path, { method = 'GET', body = null } = {}) {
  const token = config.get('figma_token');
  if (!token) throw new Error('No Figma personal access token — add one in Settings (figd_…)');
  const r = await request(`https://api.figma.com${path}`, { method, headers: { 'X-Figma-Token': token }, body: body ? JSON.stringify(body) : null });
  let j = null; try { j = JSON.parse(r.body); } catch { /* not JSON */ }
  if (r.status >= 400) throw new Error(`Figma API ${r.status}: ${(j && (j.err || j.message)) || r.body.slice(0, 160)}`);
  return j;
}

const me = () => rest('/v1/me');

/* Read a Figma file's design system: its published text and colour styles, and
   its local variables where the account's plan exposes them. This is the
   constraint the six agents should design WITHIN when a brand already has a
   Figma library. */
async function readFile(link) {
  const key = fileKeyOf(link);
  if (!key) throw new Error('That does not look like a Figma file link');
  const file = await rest(`/v1/files/${key}?depth=2`);
  const styles = await rest(`/v1/files/${key}/styles`).catch(() => null);
  let variables = null, variablesNote = '';
  try { variables = await rest(`/v1/files/${key}/variables/local`); }
  catch (e) { variablesNote = `variables not readable: ${e.message}`; }

  const styleList = Object.values(file.styles || {}).map(s => ({ key: s.key, name: s.name, type: s.styleType, description: s.description || '' }));
  const published = ((styles || {}).meta || {}).styles || [];
  const vars = [];
  const meta = (variables || {}).meta || {};
  for (const v of Object.values(meta.variables || {})) {
    const coll = (meta.variableCollections || {})[v.variableCollectionId] || {};
    const modes = coll.modes || [];
    vars.push({ name: v.name, type: v.resolvedType, collection: coll.name || '',
      values: Object.entries(v.valuesByMode || {}).map(([modeId, val]) => ({
        mode: (modes.find(m => m.modeId === modeId) || {}).name || modeId,
        value: v.resolvedType === 'COLOR' && val && typeof val === 'object' && val.r != null
          ? '#' + [val.r, val.g, val.b].map(x => Math.round(x * 255).toString(16).padStart(2, '0')).join('')
          : val
      })) });
  }
  return { key, name: file.name, lastModified: file.lastModified, version: file.version,
    pages: (file.document && file.document.children || []).map(p => ({ id: p.id, name: p.name })),
    styles: styleList, publishedStyles: published.map(s => ({ name: s.name, type: s.style_type, description: s.description })),
    variables: vars, variablesNote,
    typography: styleList.filter(s => s.type === 'TEXT').map(s => s.name),
    colours: vars.filter(v => v.type === 'COLOR') };
}

/* Post the chosen direction onto the Figma file as a comment: the one write
   the REST API allows without a plugin, and the one a design team actually
   wants — the spec arriving where the design lives. */
async function comment(link, message) {
  const key = fileKeyOf(link);
  if (!key) throw new Error('That does not look like a Figma file link');
  const node = nodeIdOf(link);
  const body = { message: String(message).slice(0, 8000), ...(node ? { client_meta: { node_id: node, node_offset: { x: 0, y: 0 } } } : {}) };
  const r = await rest(`/v1/files/${key}/comments`, { method: 'POST', body });
  return { ok: true, id: r.id, url: `https://www.figma.com/file/${key}?comment-id=${r.id}` };
}

/* Writing a design INTO Figma.
 *
 * Figma's REST API cannot create nodes — there is no endpoint for it — so there
 * are exactly two honest routes, and this app ships both:
 *
 *   1. The plugin in figma-plugin/, which builds the file natively. It works on
 *      every plan, needs nothing running but Figma itself, and is the route
 *      that produces an editable, componentised, prototyped file.
 *   2. An MCP server that offers a WRITE tool. Figma's own server has grown
 *      these, but the tool names and their argument schemas are not stable
 *      across versions, so nothing is hardcoded: the server is asked what it
 *      offers, the best match is chosen, and its own schema decides which
 *      argument the brief is sent as.
 *
 * Anything else that claims to export to Figma is writing SVG — which imports
 * as flat artwork with no components, no styles and no prototype — or posting a
 * comment. Both are offered here too, under their real names.
 */
const WRITE_TOOLS = [
  { name: /^use_figma$/i, rank: 1 },
  { name: /generate_figma_design|create_design|generate_design/i, rank: 2 },
  { name: /create_new_file|create_file/i, rank: 3 },
  { name: /create_generative_plugin/i, rank: 4 }
];

/* The argument a tool wants the brief in. Its own inputSchema is the authority;
   the list is only the order of preference among the names that appear in it. */
const BRIEF_KEYS = ['prompt', 'instruction', 'instructions', 'description', 'brief', 'input', 'request', 'query', 'text', 'content'];

function briefArgs(tool, brief, name, extra = {}) {
  const schema = tool.inputSchema || tool.input_schema || {};
  const props = Object.keys(schema.properties || {});
  const required = schema.required || [];
  const args = {};
  const key = BRIEF_KEYS.find(k => props.includes(k)) || props.find(k => /prompt|desc|instr|brief|text/i.test(k));
  if (key) args[key] = brief;
  else args.prompt = brief;
  for (const [k, v] of Object.entries(extra)) if (props.includes(k) && v != null && v !== '') args[k] = v;
  const unfilled = [];
  for (const r of required) {
    if (args[r] != null) continue;
    const t = ((schema.properties || {})[r] || {}).type;
    if (t === 'string' && /name|title/i.test(r)) args[r] = name;
    else if (t === 'boolean') args[r] = false;
    else if (t === 'array') args[r] = [];
    // A required field whose meaning cannot be guessed — a file key, a node id —
    // is NOT filled with the brief. Sending a design brief as a fileKey fails
    // slower and less clearly than saying the tool needs that value.
    else unfilled.push(r);
  }
  return { args, key: key || 'prompt', props, required, unfilled };
}

/* Try every configured endpoint, find the best write tool it actually offers,
   and call it. Reports exactly which endpoint, which tool and which argument
   was used — "it didn't work" is not a usable answer for a designer. */
async function buildDesign(brief, { name = 'Design', dryRun = false, extra = {} } = {}) {
  const tried = [];
  for (const url of await mcpEndpoints()) {
    const c = new MCPClient(url);
    let tools;
    try { await c.connect(); tools = await c.list(); }
    catch (e) { tried.push({ url, error: e.message.slice(0, 160) }); continue; }
    const scored = [];
    for (const t of tools) {
      const m = WRITE_TOOLS.find(w => w.name.test(t.name));
      if (m) scored.push({ tool: t, rank: m.rank });
    }
    scored.sort((a, b) => a.rank - b.rank);
    if (!scored.length) {
      tried.push({ url, error: 'this server offers no tool that can create a design', tools: tools.map(t => t.name).slice(0, 25) });
      continue;
    }
    let chosen = null, blocked = [];
    for (const s2 of scored) {
      const b = briefArgs(s2.tool, brief, name, extra);
      if (b.unfilled.length) { blocked.push({ tool: s2.tool.name, needs: b.unfilled }); continue; }
      chosen = { tool: s2.tool, ...b };
      break;
    }
    if (!chosen) {
      tried.push({ url, error: `the write tools here need values this app cannot supply: ${blocked.map(b => `${b.tool} needs ${b.needs.join(', ')}`).join('; ')}`, blocked });
      continue;
    }
    const { tool, args, key, props } = chosen;
    if (dryRun) return { ok: true, dryRun: true, url, tool: tool.name, argument: key, properties: props, args, server: c.server };
    try {
      const r = await c.call(tool.name, args);
      return { ok: true, url, tool: tool.name, argument: key, server: c.server,
        result: String(r.text || '').slice(0, 4000), images: r.images };
    } catch (e) {
      tried.push({ url, tool: tool.name, error: e.message.slice(0, 220) });
    }
  }
  return { ok: false, tried,
    hint: 'No Figma MCP server here could create the file. The plugin route always works: open Figma → Plugins → Development → Import plugin from manifest, choose figma-plugin/manifest.json from this app, run it, and paste the payload link.' };
}

async function status() {
  const token = config.get('figma_token');
  const out = { token: { set: !!token }, mcp: null };
  if (token) {
    try { const u = await me(); out.token = { set: true, ok: true, email: u.email, handle: u.handle }; }
    catch (e) { out.token = { set: true, ok: false, error: e.message }; }
  }
  out.mcp = await mcpStatus();
  return out;
}

module.exports = { MCPClient, mcpStatus, mcpCall, buildDesign, briefArgs, status, readFile, comment, me, fileKeyOf, nodeIdOf, rest };
