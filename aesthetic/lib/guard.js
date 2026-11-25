// Private-address guard (SSRF protection).
//
// A website auditor fetches whatever URL it is given — and follows redirects.
// Deployed on a server, that would let anyone point it at the machine's own
// admin ports, the office network, or a cloud metadata endpoint
// (169.254.169.254 hands out credentials). Every target, every redirect hop and
// every URL the crawler or link checker fetches is resolved and refused if it
// lands on a loopback, private, link-local, carrier-grade-NAT or metadata
// address. Chrome gets the same ranges as blocked URL patterns.
//
// Auditing a local development site (http://localhost:3000) is a legitimate
// use on a developer's own machine: Settings → "Allow private addresses" (or
// AP_ALLOW_PRIVATE=1) turns the guard off. It is OFF only by explicit choice.
const dns = require('dns').promises;
const net = require('net');

let allowOverride = null;                 // set by server from Settings
const allowed = () => allowOverride != null ? allowOverride : process.env.AP_ALLOW_PRIVATE === '1';
function setAllowPrivate(v) { allowOverride = !!v; }

function isPrivateIp(ip) {
  if (net.isIPv4(ip)) {
    const [a, b] = ip.split('.').map(Number);
    return a === 0 || a === 10 || a === 127 || (a === 100 && b >= 64 && b <= 127) || (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 192 && b === 0) || (a === 198 && (b === 18 || b === 19)) || a >= 224;
  }
  if (net.isIPv6(ip)) {
    const x = ip.toLowerCase();
    if (x === '::' || x === '::1') return true;
    if (x.startsWith('::ffff:')) return isPrivateIp(x.slice(7));
    return /^(fc|fd|fe8|fe9|fea|feb|ff)/.test(x);
  }
  return false;
}

const cache = new Map();                  // hostname -> { bad, at }
async function hostIsPrivate(hostname) {
  const h = String(hostname || '').replace(/^\[|\]$/g, '').toLowerCase();
  if (!h) return true;
  if (h === 'localhost' || h.endsWith('.localhost') || h.endsWith('.local') || h.endsWith('.internal') || h === 'metadata.google.internal') return true;
  if (net.isIP(h)) return isPrivateIp(h);
  const c = cache.get(h);
  if (c && Date.now() - c.at < 300000) return c.bad;
  let bad = false;
  try { bad = (await dns.lookup(h, { all: true })).some(a => isPrivateIp(a.address)); }
  catch { bad = false; }                  // unresolvable: the request itself will fail and be reported
  cache.set(h, { bad, at: Date.now() });
  return bad;
}

/* Throws when the URL may not be fetched. */
async function assertPublic(url) {
  if (allowed()) return;
  let u; try { u = new URL(url); } catch { throw Object.assign(new Error(`Not a valid URL: ${url}`), { blockedTarget: true }); }
  if (!/^https?:$/.test(u.protocol)) throw Object.assign(new Error(`Only http(s) addresses can be audited (${u.protocol})`), { blockedTarget: true });
  if (await hostIsPrivate(u.hostname)) {
    throw Object.assign(new Error(`${u.hostname} is a private or internal address — refused (enable "Allow private addresses" in Settings to audit a local development site)`), { blockedTarget: true });
  }
}

// Chrome: the same ranges, as URL patterns (defence in depth — Chrome
// resolves names itself, so this covers literal addresses and local names).
const CHROME_BLOCK = ['*://localhost*', '*://127.*', '*://10.*', '*://192.168.*', '*://169.254.*', '*://0.0.0.0*', '*://[::1]*',
  '*://metadata.google.internal*', '*://*.internal/*', ...Array.from({ length: 16 }, (_, i) => `*://172.${16 + i}.*`)];

module.exports = { assertPublic, hostIsPrivate, isPrivateIp, setAllowPrivate, allowed, CHROME_BLOCK };
