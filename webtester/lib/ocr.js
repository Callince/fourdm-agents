// Text inside images, banners and video — read by an open-weight vision model.
//
// A misspelt word baked into a hero banner is invisible to every text-based
// checker and is the most expensive kind of error to fix (the design file has
// to be reopened and re-exported). So the largest images, CSS background
// banners, frames grabbed from on-page videos and YouTube thumbnails are sent
// to a vision-capable open-weight model (the "ocr" row in the Models panel),
// which transcribes them VERBATIM — including any mistakes — so the spelling
// and grammar agents can check them like any other copy.
const fs = require('fs');
const path = require('path');
const { request } = require('./net');
const { mapLimit } = require('./pool');
const llm = require('./llm');
const models = require('./models');
const cancel = require('./cancel');

const MIME = { jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp', gif: 'image/gif' };

function candidates(probe, dir, limit) {
  const out = [], seen = new Set();
  const add = x => { if (!seen.has(x.url) && out.length < limit) { seen.add(x.url); out.push(x); } };
  for (const f of probe.videoFrames || []) add({ kind: 'video-frame', url: f.video, file: path.join(dir, f.file), page: f.page, time: f.time, key: f.file });
  const imgs = [];
  for (const p of probe.pages || []) {
    const c = p.collect || {};
    for (const im of ((c.images || {}).imgs) || []) {
      if (!im.visible || !im.src || /^data:|\.svg(\?|$)|\.avif(\?|$)/i.test(im.src)) continue;
      const area = (im.w || 0) * (im.h || 0);
      if (area < 90000 && (im.w || 0) < 600) continue;
      imgs.push({ kind: im.fold ? 'banner' : 'image', url: im.src, page: p.url, area: area + (im.fold ? 2e6 : 0), alt: im.alt });
    }
    for (const bg of ((c.images || {}).bgs) || []) {
      if (/\.svg(\?|$)|\.avif(\?|$)/i.test(bg.src) || bg.w * bg.h < 150000) continue;
      imgs.push({ kind: 'banner', url: bg.src, page: p.url, area: bg.w * bg.h + (bg.fold ? 2e6 : 0) });
    }
    for (const e of ((c.videos || {}).embeds) || []) if (e.provider === 'YouTube' && e.videoId) imgs.push({ kind: 'video-thumbnail', url: `https://i.ytimg.com/vi/${e.videoId}/hqdefault.jpg`, page: p.url, area: 1e7 });
  }
  imgs.sort((a, b) => b.area - a.area).forEach(add);
  return out;
}

async function load(c) {
  if (c.file) return `data:image/jpeg;base64,${fs.readFileSync(c.file).toString('base64')}`;
  const r = await request(c.url, { as: 'buffer', timeout: 20000, maxBytes: 4.5e6 });
  if (r.status !== 200) throw new Error(`HTTP ${r.status}`);
  const ct = (r.headers['content-type'] || '').split(';')[0];
  const ext = (c.url.split('?')[0].match(/\.(\w+)$/) || [])[1];
  const mime = /^image\/(jpeg|png|webp|gif)$/.test(ct) ? ct : MIME[(ext || '').toLowerCase()];
  if (!mime) throw new Error(`unsupported image type ${ct || ext}`);
  return `data:${mime};base64,${r.body.toString('base64')}`;
}

async function readAll(probe, dir, { limit = 24, onLog = () => {} } = {}) {
  const list = candidates(probe, dir, limit);
  if (!list.length) return { items: [] };
  const model = models.modelFor('ocr');
  onLog(`OCR: reading text in ${list.length} images/banners/video frames with ${models.nameOf(model)}`);
  const loaded = await mapLimit(list, 4, async c => { try { return { ...c, data: await load(c) }; } catch (e) { return { ...c, error: e.message }; } });
  const ready = loaded.filter(x => x && x.data);
  const batches = [];
  for (let i = 0; i < ready.length; i += 4) batches.push(ready.slice(i, i + 4));
  let cost = 0;
  // A batch that fails on one provider is retried once on the next vision model
  // in the OCR shortlist before its images are marked unreadable.
  const backup = (models.rosterFor('ocr').find(m => m.id !== model) || {}).id;
  // The whole step is bounded (spelling and grammar wait for it): a slow
  // vision provider costs at most this long, not minutes per batch.
  const until = Date.now() + 150000;
  await mapLimit(batches, 3, async batch => {
    cancel.throwIfCancelled('reading image text');
    for (const m of [model, backup].filter(Boolean)) try {
      const left = until - Date.now();
      if (left < 20000) { batch.forEach(b => { if (b.text == null) b.error = b.error || 'OCR time limit reached'; }); return; }
      const r = await llm.chat({
        model: m, effort: 'low', temperature: 0, maxTokens: 3000, budgetMs: Math.min(90000, left), images: batch.map(b => b.data),
        system: 'You are a meticulous OCR engine. You transcribe text exactly as it appears — never correcting spelling, grammar or capitalisation, because the transcription is used to find mistakes.',
        user: `There are ${batch.length} images, numbered 1 to ${batch.length} in order. For each, transcribe ALL legible text exactly as written (keep original spelling, including errors; keep line breaks as " / "). Ignore text that is part of a logo only. Reply with JSON only: {"images":[{"n":1,"has_text":true,"text":"…"}]}`
      });
      cost += (r.usage && r.usage.cost) || 0;
      const j = llm.parseJSON(r.text) || {};
      for (const x of j.images || []) {
        const b = batch[(Number(x.n) || 0) - 1];
        if (b) { b.text = x.has_text === false ? '' : String(x.text || '').trim(); delete b.error; b.model = m; }
      }
      return;
    } catch (e) { if (e.cancelled) throw e; batch.forEach(b => { b.error = e.message; }); }
  });
  return { model, cost, items: loaded.filter(Boolean).map(({ data, ...rest }) => rest) };
}

module.exports = { readAll, candidates };
