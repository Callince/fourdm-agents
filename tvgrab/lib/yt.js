// YouTube lookups over plain HTTP. ytInitialData is embedded in the page HTML, so
// a GET takes ~1 s where a Selenium page load takes 35-85 s (learned in Golu).
const UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Safari/537.36';
const HEADERS = { 'User-Agent': UA, 'Accept-Language': 'en-IN,en;q=0.9', Cookie: 'SOCS=CAI; CONSENT=YES+1' };

async function get(url, ms = 15000) {
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), ms);
  try {
    const r = await fetch(url, { headers: HEADERS, signal: ctl.signal, redirect: 'follow' });
    if (!r.ok) throw new Error(`YouTube answered ${r.status}`);
    return { html: await r.text(), url: r.url };
  } finally { clearTimeout(t); }
}

// Pull a JSON object that follows `marker` out of HTML by brace matching.
function blob(html, marker) {
  const i = html.indexOf(marker);
  if (i < 0) return null;
  const j = html.indexOf('{', i);
  let depth = 0, str = false, esc = false;
  for (let k = j; k < html.length; k++) {
    const c = html[k];
    if (str) { if (esc) esc = false; else if (c === '\\') esc = true; else if (c === '"') str = false; continue; }
    if (c === '"') str = true;
    else if (c === '{') depth++;
    else if (c === '}' && --depth === 0) { try { return JSON.parse(html.slice(j, k + 1)); } catch { return null; } }
  }
  return null;
}
function walk(n, f) {
  if (Array.isArray(n)) n.forEach(x => walk(x, f));
  else if (n && typeof n === 'object') { f(n); for (const v of Object.values(n)) walk(v, f); }
}
const text = t => !t ? '' : t.simpleText || (t.runs || []).map(r => r.text).join('') || t.content || '';
const https = u => !u ? '' : u.startsWith('//') ? 'https:' + u : u;

// Channel search (YouTube's "Channels" filter).
async function searchChannels(q) {
  const { html } = await get('https://www.youtube.com/results?search_query=' + encodeURIComponent(q) + '&sp=EgIQAg%253D%253D');
  const data = blob(html, 'var ytInitialData');
  const out = [];
  walk(data, n => {
    if (!n.channelRenderer) return;
    const c = n.channelRenderer;
    // YouTube reuses these two fields: subscriberCountText now holds the @handle
    const a = text(c.subscriberCountText), b = text(c.videoCountText);
    const handle = [a, b].find(s => s.startsWith('@')) || (c.navigationEndpoint?.browseEndpoint?.canonicalBaseUrl || '').replace(/^\//, '');
    const subs = [a, b].find(s => /subscriber/i.test(s)) || '';
    out.push({
      id: c.channelId, title: text(c.title), handle, subs,
      thumb: https((c.thumbnail?.thumbnails || []).slice(-1)[0]?.url),
      desc: text(c.descriptionSnippet).slice(0, 160),
      verified: JSON.stringify(c.ownerBadges || []).includes('VERIFIED'),
    });
  });
  return out.slice(0, 10);
}

// Is the channel live right now? Returns { live, videoId, title } (never throws).
async function liveStatus(channelId) {
  try {
    const { html } = await get(`https://www.youtube.com/channel/${channelId}/live`);
    const pr = blob(html, 'var ytInitialPlayerResponse');
    const vd = pr && pr.videoDetails;
    if (vd && vd.isLive) return { live: true, videoId: vd.videoId, title: vd.title };
    return { live: false };
  } catch (e) { return { live: false, error: e.message }; }
}

async function latestUpload(channelId) {
  const { html } = await get(`https://www.youtube.com/channel/${channelId}/videos`);
  const m = html.match(/"videoId":"([\w-]{11})"/);
  return m ? m[1] : null;
}

// What should a session open? source: auto | live | uploads
async function resolveTarget(sch) {
  if (sch.source !== 'uploads') {
    const ls = await liveStatus(sch.channel_id);
    if (ls.live) return { url: `https://www.youtube.com/watch?v=${ls.videoId}`, live: true, title: ls.title };
    if (sch.source === 'live') return { url: null, reason: 'channel is not live right now' };
  }
  const vid = await latestUpload(sch.channel_id).catch(() => null);
  // the uploads playlist (UU…) autoplays one video after another, like a channel feed
  const list = 'UU' + String(sch.channel_id).slice(2);
  if (vid) return { url: `https://www.youtube.com/watch?v=${vid}&list=${list}`, live: false };
  return { url: `https://www.youtube.com/channel/${sch.channel_id}/videos`, live: false };
}

module.exports = { searchChannels, liveStatus, resolveTarget, blob };
