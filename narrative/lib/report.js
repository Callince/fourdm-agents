// Scorecard reports as files: a designed .pdf (print HTML from tools/report.py, printed by headless
// Chrome) or a .docx (tools/report.py with python-docx). Any slice: the dashboard's filters, any set of
// sections, with or without the written reading, the action plan and an appendix of mentions.
import { spawn, spawnSync } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { tmpdir, homedir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { getSetting } from './db.js';
import { scorecardView, analysisFor, mentionsOf } from './scorecard.js';
import { cachedExplain, SECTIONS, basisOf } from './explain.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
export const REPORT_SECTIONS = SECTIONS.map(([k]) => k);
const NAMES = { score: 'The score', findings: 'What the numbers say', share_of_voice: 'Share of voice', channels: 'Every channel', time: 'Over time', narratives: 'Narratives', audience: 'Audience, places and language',
  drivers: 'What drives negativity', correlations: 'Correlations', crosstabs: 'Crosstabs', ai: 'AI answer engines', search: 'Google’s results page', words: 'Words and hashtags', outlets: 'Outlets and voices' };
const CHN = { news: 'News', pr: 'PR & press releases', official: 'Official', blogs: 'Blogs', websites: 'Websites', forums: 'Forums & reviews', 'owned site': 'Own website', 'owned social': 'Own social accounts', reviews: 'Reviews & ratings', messages: 'Messages to the brand', social: 'Social posts', comments: 'Comments', video: 'Video', reddit: 'Reddit', quora: 'Quora', search: 'Search', paid: 'Paid ads', ai: 'AI answers', podcast: 'Podcasts & audio' };
const DIM = { channel: 'Channel', platform: 'Platform', media: 'Media type', segment: 'Audience', geo: 'Place', lang: 'Language', narrative: 'Narrative', tone: 'Tone' };

let PY = null;
function python() {
  if (PY) return PY;
  const cands = [getSetting('python_path', ''), join(homedir(), 'opt/anaconda3/bin/python3'), '/opt/anaconda3/bin/python3', join(homedir(), 'anaconda3/bin/python3'), '/opt/homebrew/bin/python3', '/usr/local/bin/python3', 'python3'].filter(Boolean);
  for (const c of cands) if (spawnSync(c, ['-I', '-c', 'import docx, matplotlib'], { timeout: 20000 }).status === 0) return (PY = c);
  throw new Error('Reports need Python with python-docx and matplotlib (pip install python-docx matplotlib).');
}
const CHROME = ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/Applications/Chromium.app/Contents/MacOS/Chromium', '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge'];
const chrome = () => { const c = CHROME.find((p) => existsSync(p)); if (!c) throw new Error('PDF reports need Google Chrome (or Chromium or Edge) installed.'); return c; };

const run = (cmd, args, input, ms) => new Promise((resolve, reject) => {
  const p = spawn(cmd, args, { stdio: ['pipe', 'pipe', 'pipe'] }); let out = '', err = '';
  const t = setTimeout(() => { p.kill('SIGKILL'); reject(new Error(`${cmd.split('/').pop()} took longer than ${ms / 1000} seconds.`)); }, ms);
  p.stdout.on('data', (d) => { out += d; }); p.stderr.on('data', (d) => { err += d; });
  p.on('error', (e) => { clearTimeout(t); reject(e); });
  p.on('close', (code) => { clearTimeout(t); code === 0 ? resolve(out) : reject(new Error(err.trim().split('\n').filter((l) => !/Warning|warnings.warn/.test(l)).slice(-3).join(' ').slice(0, 400) || 'exit ' + code)); });
  if (input != null) p.stdin.end(input); else p.stdin.end();
});

const money = (x) => (x >= 1 ? '$' + x.toFixed(2) : x >= 0.01 ? '$' + x.toFixed(3) : '$' + x.toFixed(4));
const fmtDay = (d) => { const [y, m, dd] = d.split('-').map(Number); return `${dd} ${['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][m - 1]} ${y}`; };

// format: 'pdf' | 'docx'; sections: keys (default all); extras: 'plan', 'readings', 'mentions'.
export async function buildReport(id, { format = 'pdf', filters = {}, sections = null, extras = ['plan', 'readings', 'mentions'], mentions = 40 } = {}) {
  const v = scorecardView(id); if (!v) throw new Error('Scorecard not found');
  if (v.status !== 'ready') throw new Error('The scorecard is still being built.');
  const A = await analysisFor(id, filters); if (A.empty) throw new Error('No mentions match these filters, so there is nothing to report.');
  const secs = (sections?.length ? sections : REPORT_SECTIONS).filter((k) => REPORT_SECTIONS.includes(k));
  // A reading written from numbers that have since changed is left out, not printed as current.
  const X0 = cachedExplain(id, filters); const X = X0.state === 'ready' && X0.basis === basisOf(A) ? X0 : null;
  const narrLabel = (x) => A.narratives?.find((n) => n.id === x)?.label || x;
  const slice = Object.entries(filters).filter(([, x]) => x?.length).map(([k, x]) => `${DIM[k] || k}: ${x.map((y) => (k === 'narrative' ? narrLabel(y) : k === 'channel' ? CHN[y] || y : y)).join(', ')}`).join(' · ') || 'Everything (no filters)';
  const input = {
    format: format === 'docx' ? 'docx' : 'html', fontsDir: join(ROOT, 'public/fonts'), A, X: extras.includes('readings') || extras.includes('plan') ? (extras.includes('readings') ? X : X && { ...X, sections: {} }) : null,
    extras, sections: secs, serp: v.serp,
    mentions: extras.includes('mentions') ? mentionsOf(id, { ...filters, limit: mentions, sort: 'reach' }).rows : [],
    meta: { entity: v.entity, typeName: v.typeName, context: v.context, window: `${fmtDay(v.fromDate)} to ${fmtDay(v.toDate)}`, depth: v.depth.name, slice,
      sectionsLabel: secs.length === REPORT_SECTIONS.length ? `All ${secs.length} sections` : secs.map((k) => NAMES[k]).join(', '),
      generated: new Date().toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', day: 'numeric', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit' }), cost: money(v.cost.total) },
    method: [
      'Mentions come from one story build (news, PR, blogs, websites, social posts, comments, video, Reddit, Quora, forums) plus AI answer engines asked through their APIs, Google’s results page, the Meta and Google ad libraries, Apple Podcasts and Wikipedia page views, all within the dates above.',
      'Each mention was read for tone toward the subject (−1 to +1), stance, emotion, narrative and place. Tone is weighted by reach and source tier where shown as net tone.',
      'Scores, correlations, crosstabs, drivers and spikes are computed statistically from the mentions. Intervals are bootstrap (score) or Wilson (shares); p-values are chi-square or Fisher exact tests.',
      'Written readings are produced by AI from these numbers only; every figure was checked against the analysis and sentences carrying an unbacked figure were removed.',
      'No tool sees every mention: private groups, closed messaging apps and most of TikTok are out of reach. AI answers through APIs can differ from the consumer apps. Age and gender are not published for public posts and are not guessed.',
    ],
  };
  const dir = await mkdtemp(join(tmpdir(), 'narrative-report-'));
  try {
    const out = join(dir, input.format === 'docx' ? 'report.docx' : 'report.html'); input.out = out;
    await run(python(), ['-I', join(ROOT, 'tools/report.py')], JSON.stringify(input), 180000);
    let file = out;
    if (format === 'pdf') {
      file = join(dir, 'report.pdf');
      // Our own print page, on this machine: a separate throwaway profile, no network needed.
      const raw = join(dir, 'printed.pdf');
      await run(chrome(), ['--headless=new', '--disable-gpu', '--no-pdf-header-footer', '--no-first-run', '--no-default-browser-check', `--user-data-dir=${join(dir, 'chrome')}`, '--allow-file-access-from-files', '--virtual-time-budget=8000', `--print-to-pdf=${raw}`, 'file://' + out], null, 120000);
      // The file's properties name the report, not the renderer that printed it.
      await run(python(), ['-I', join(ROOT, 'tools/report.py')], JSON.stringify({ format: 'pdfmeta', in: raw, out: file, title: `${v.entity} · ${v.typeName} scorecard` }), 60000);
    }
    const buf = await readFile(file);
    const slug = (s) => String(s).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 50);
    const tag = Object.keys(filters).length ? '-' + slug(Object.values(filters).flat().join('-')) : '';
    const part = secs.length === REPORT_SECTIONS.length ? '' : '-' + (secs.length === 1 ? slug(NAMES[secs[0]]) : secs.length + '-sections');
    return { buf, name: `scorecard-${slug(v.entity)}${tag}${part}.${format === 'docx' ? 'docx' : 'pdf'}`, type: format === 'docx' ? 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' : 'application/pdf' };
  } finally { rm(dir, { recursive: true, force: true }).catch(() => {}); }
}
