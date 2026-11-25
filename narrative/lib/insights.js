// Insights brief: what a communications or strategy desk needs to act on a
// story. Two layers, kept apart:
//
//  1. Measured, in code, from the story's own evidence: the key figures and
//     who reported them, how and where it spread, what is driving the spread,
//     how social media is reacting and what kind of comments are flowing, who
//     the narrative favours or hurts (people, brands and organisations),
//     narratives and counter-narratives, and the causes the sources state.
//     Every measured statement becomes a numbered fact (F1, F2, ...).
//  2. Interpreted, by a model, only from those facts and the claim cards:
//     why it spread, who it favours, the counter-narrative, and short- and
//     long-term communication pointers. Each point must cite facts or claims;
//     a point that cites nothing, cites an unknown id, or uses a number that is
//     not in what it cites is dropped in code. Without a model, the pointers
//     come from rules over the measured drivers.
import { withCost } from './ledger.js';
import { q, now, getSetting } from './db.js';
import { complete, hasLLM } from './llm.js';
import { sourceForHost, categoryFor, CATEGORIES } from './sources.js';
import { names, sentiment, numbers as findNumbers, normNum, tokens, keyset, jaccard } from './text.js';
import { matcher } from './watch.js';
import { chain, PLACES } from './geo.js';
import { modelSocial } from './socialmodel.js';
import { windowOf, inWindow as inW, fmtWindow } from './window.js';

const pct = (x) => `${Math.round(100 * x)}%`;
const share = (n, d) => (d ? n / d : 0);
const CAT = Object.fromEntries(CATEGORIES.map((c) => [c.id, c.name]));
const LANG = { en: 'English', hi: 'Hindi', ta: 'Tamil', te: 'Telugu', kn: 'Kannada', ml: 'Malayalam', mr: 'Marathi', bn: 'Bengali', gu: 'Gujarati', pa: 'Punjabi', or: 'Odia', as: 'Assamese', ur: 'Urdu' };
const ORG = /\b(ltd|limited|corp|corporation|bank|ministry|department|party|congress|bjp|aap|dmk|aiadmk|tmc|government|govt|metro|board|council|company|inc|group|police|court|commission|authority|university|trust|corporation|railways?|airlines?|motors|foods|limited|association|union|federation|india|bmrcl|ksrtc|rbi|sebi)\b/i;
const CAUSAL = /\b(because|due to|after|following|amid|as a result|triggered|led to|blamed|owing to|in the wake of|sparked|prompted|on account of)\b/i;
const COMMENT_TYPES = [
  ['demands', /\b(should|must|need to|demand|rollback|roll back|resign|withdraw|reverse|scrap|ban)\b/i],
  ['blame', /\b(blame|fault|responsible|failure|failed|incompetent|corrupt|loot|scam)\b/i],
  ['questions', /\?|\b(why|how come|what about|anyone know)\b/i],
  ['support', /\b(good move|well done|support|agree|welcome|great|finally|thank)\b/i],
  ['doubt or misinformation flags', /\b(fake|false|rumou?r|hoax|misleading|propaganda|not true|lie)\b/i],
  ['humour and sarcasm', /\b(lol|lmao|haha|joke|meme|clown|😂|🤣)\b/i],
  ['personal impact', /\b(i pay|my (salary|commute|family|kids)|we (pay|can't|cannot)|daily|every day|middle class|poor)\b/i],
];

// ---------- load
function load(storyId) {
  const s = q('SELECT id, question, title, plan, data, refreshed FROM stories WHERE id=?').get(storyId); if (!s) return null;
  const data = JSON.parse(s.data || '{}'), plan = JSON.parse(s.plan || '{}');
  const claims = q('SELECT id,text,speaker,numbers,quote,kind,stance,evidence,origins,status,published,sub_narrative,primary_source,relevance,roles,opinion FROM claims WHERE story_id=?').all(storyId)
    .map((c) => ({ ...c, numbers: JSON.parse(c.numbers || '[]'), evidence: JSON.parse(c.evidence || '[]') }));
  const docs = q('SELECT d.id, d.host, d.url, d.title, d.published, d.lang, d.wire_credit, d.source_id, d.body, sd.role FROM story_documents sd JOIN documents d ON d.id=sd.document_id WHERE sd.story_id=?').all(storyId);
  // Only on-topic, de-duplicated posts; automated voices stay out of tone (see lib/pulse.js).
  const social = q("SELECT id, platform, author, text, posted, engagement, sentiment, stance, emotion, lang, source_type, ctype, scored FROM social_items WHERE story_id=? AND COALESCE(relevant,1)=1 AND dup_of IS NULL AND COALESCE(source_type,'') NOT IN ('news account','repeat poster','web page')").all(storyId);
  const geo = q('SELECT axis, item_id, place_id, confidence FROM item_geo WHERE story_id=?').all(storyId);
  const tracker = q('SELECT id FROM tracked WHERE story_id=?').get(storyId);
  const watch = tracker ? q('SELECT type, kind, platform, reach FROM watch_items WHERE tracker_id=?').all(tracker.id) : [];
  // Everything is measured inside the story's window (the user's dates).
  const W = windowOf(plan);
  return { s, data, plan, W, claims, docs: W.set ? docs.filter((d) => !d.published || inW(d.published, W)) : docs, social: W.set ? social.filter((x) => x.platform === 'google' || inW(x.posted, W)) : social, geo, watch };
}

// ---------- measure
export function measure(storyId) {
  const L = load(storyId); if (!L) return null;
  const { s, data, plan, W, claims, docs, social, geo, watch } = L;
  const facts = []; const F = (text, extra = {}) => { const id = 'F' + (facts.length + 1); facts.push({ id, text, ...extra }); return id; };
  const docById = new Map(docs.map((d) => [d.id, d]));
  const outletOf = (docId) => { const d = docById.get(docId); return d ? sourceForHost(d.host)?.name || d.host.replace(/^www\./, '') : null; };
  // Only claims about this story (lib/relevance.js); stories built before the engine keep all their claims.
  const graded = claims.some((c) => c.relevance);
  const body = claims.filter((c) => c.kind !== 'headline' && c.kind !== 'social' && (!graded || ['central', 'supporting'].includes(c.relevance)));
  // Posts found by keyword search can be off-topic ("metro" in Jakarta). Keep posts that match the
  // story's terms the way the desk does; YouTube comments sit under matched videos, so they stay.
  const terms = [...(plan.entities || []).map((t) => ({ term: t, kind: 'entity' })), ...(plan.keywords || []).map((t) => ({ term: t, kind: 'keyword' })), ...(plan.indic || []).map((t) => ({ term: t, kind: 'native' })), ...(plan.hashtags || []).map((t) => ({ term: '#' + t.replace(/^#/, ''), kind: 'hashtag' }))];
  const onTopic = terms.length ? matcher(terms) : () => true;
  const relevant = social.filter((x) => (x.platform === 'youtube' && !String(x.id).startsWith('ytv:')) || onTopic(x.text));
  const offTopic = social.length - relevant.length;
  const audience = relevant.filter((x) => !String(x.id).startsWith('ytv:'));
  const videos = relevant.filter((x) => String(x.id).startsWith('ytv:'));

  // 1. Key figures: every number the reports carry, who carried it, and how firm it is.
  const figs = new Map();
  const YEAR = /^(19|20)\d{2}$/; const hasUnit = (v) => /%|per ?cent|crore|lakh|₹|rs\.?|km|kg|tonnes?|mw|gw|million|billion|seats?|votes?|deaths?|cases?/i.test(v);
  for (const c of body) for (let v of c.numbers) {
    v = v.replace(/[,.;:]+$/, ''); const k = normNum(v);
    if (YEAR.test(k) || (!hasUnit(v) && k.replace(/\D/g, '').length < 3)) continue; const f = figs.get(k) || { value: v, claims: [], outlets: new Set(), status: 'single source', first: Infinity };
    f.claims.push(c); for (const e of c.evidence) { const o = outletOf(e.doc); if (o) f.outlets.add(o); }
    if (c.status === 'confirmed' || (c.status === 'disputed' && f.status === 'single source')) f.status = c.status;
    f.first = Math.min(f.first, c.published || Infinity); figs.set(k, f);
  }
  const keyNumbers = [...figs.values()].sort((a, b) => hasUnit(b.value) - hasUnit(a.value) || b.outlets.size - a.outlets.size || b.claims.length - a.claims.length).slice(0, 12).map((f) => {
    const ctx = [...f.claims].sort((a, b) => b.origins - a.origins || a.text.length - b.text.length)[0];
    const id = F(`The figure ${f.value} appears in ${f.claims.length} claim${f.claims.length > 1 ? 's' : ''} from ${f.outlets.size} outlet${f.outlets.size === 1 ? '' : 's'} (${f.status}): “${ctx.text.slice(0, 220)}”`, { claims: f.claims.slice(0, 3).map((c) => c.id) });
    return { fact: id, value: f.value, context: ctx.text, claim: ctx.id, status: f.status, outlets: [...f.outlets].slice(0, 6), outletCount: f.outlets.size, first: Number.isFinite(f.first) ? f.first : null };
  });
  // Competing figures: the same kind of measure, different values, inside one narrative.
  const unit = (v) => (/%|per ?cent/i.test(v) ? '%' : /crore/i.test(v) ? 'crore' : /lakh/i.test(v) ? 'lakh' : /₹|rs\.?/i.test(v) ? 'rupees' : null);
  // Competing figures: two claims about the same measure (near-identical wording once the
  // numbers are removed) that give different values of the same unit.
  const conflicts = []; const strip = (t) => keyset(t.replace(/[\d₹.,%]+/g, ' '));
  const withNums = body.filter((c) => c.numbers.some(unit));
  for (let i = 0; i < withNums.length && conflicts.length < 6; i++) for (let j = i + 1; j < withNums.length; j++) {
    const a = withNums[i], b = withNums[j]; if (a.sub_narrative !== b.sub_narrative) continue;
    const ua = a.numbers.filter(unit), ub = b.numbers.filter(unit);
    const pairs = ua.flatMap((x) => ub.filter((y) => unit(x) === unit(y) && normNum(x) !== normNum(y)).map((y) => [x, y]));
    if (!pairs.length || jaccard(strip(a.text), strip(b.text)) < 0.45) continue;
    if (ua.some((x) => ub.some((y) => normNum(x) === normNum(y)))) continue;
    const [x, y] = pairs[0];
    conflicts.push({ unit: unit(x), values: [x, y], claims: [a.id, b.id], fact: F(`Two reports of the same measure differ: “${a.text.slice(0, 160)}” against “${b.text.slice(0, 160)}”.`, { claims: [a.id, b.id] }) });
    break;
  }

  // 2. How it spread.
  // Timing is measured on the current burst: reports within the story window of the latest one.
  // Older reports the crawl followed back to are background, counted separately.
  const latest = Math.max(0, ...docs.map((d) => d.published || 0)); const windowMs = W.set ? W.to - W.from : Math.max(3, (plan.windowDays || 7) * 2) * 86400e3;
  const background = docs.filter((d) => d.published && d.published < latest - windowMs);
  const inWindow = [...docs].filter((d) => d.published && d.published >= latest - windowMs).sort((a, b) => a.published - b.published);
  const onTopicDocs = inWindow.filter((d) => onTopic(d.title));
  const byTime = onTopicDocs.length >= 3 ? onTopicDocs : inWindow;
  const outletsSeen = []; for (const d of byTime) { const o = sourceForHost(d.host)?.name || d.host; if (!outletsSeen.find((x) => x.o === o)) outletsSeen.push({ o, t: d.published }); }
  const t0 = byTime[0]?.published; const tN = (n) => (outletsSeen[n - 1] && t0 ? (outletsSeen[n - 1].t - t0) / 3600e3 : null);
  const rootNode = data.spread?.nodes?.find((n) => n.id === data.spread.root);
  const wireDocs = docs.filter((d) => d.wire_credit).length; const synd = (data.spread?.edges || []).filter((e) => e.why === 'republishes').length;
  const cats = {}; for (const d of docs) { const k = categoryFor(d); cats[k] = (cats[k] || 0) + 1; }
  const langs = {}; for (const d of docs) { const k = d.lang || 'en'; langs[k] = (langs[k] || 0) + 1; }
  const outletCounts = {}; for (const d of docs) { const o = sourceForHost(d.host)?.name || d.host.replace(/^www\./, ''); outletCounts[o] = (outletCounts[o] || 0) + 1; }
  const hourly = {}; for (const d of byTime) { const h = Math.floor(d.published / 3600e3); hourly[h] = (hourly[h] || 0) + 1; }
  const peak = Object.entries(hourly).sort((a, b) => b[1] - a[1])[0];
  const spread = {
    origin: byTime[0] ? (() => { const d = byTime[0]; const o = sourceForHost(d.host)?.name || d.host.replace(/^www\./, ''); return { label: o, title: d.title, published: d.published, kind: d.role, fact: F(`The current wave of coverage starts with ${o}: “${d.title.slice(0, 160)}” (${new Date(d.published).toISOString().slice(0, 16).replace('T', ' ')} UTC).${background.length ? ` ${background.length} older reports, the earliest from ${new Date(Math.min(...background.map((x) => x.published))).toISOString().slice(0, 10)}, are background.` : ''}`) }; })() : null,
    tree: rootNode ? { root: rootNode.label, explicitShare: data.spread.explicitShare } : null, background: background.length,
    reports: docs.length, outlets: outletsSeen.length,
    hoursTo5: tN(5), hoursTo10: tN(10),
    peak: peak ? { at: +peak[0] * 3600e3, n: peak[1] } : null,
    wireShare: share(wireDocs, docs.length), syndicated: synd,
    categories: Object.entries(cats).sort((a, b) => b[1] - a[1]).map(([k, n]) => ({ id: k, name: CAT[k] || k, n, share: share(n, docs.length) })),
    languages: Object.entries(langs).sort((a, b) => b[1] - a[1]).map(([k, n]) => ({ id: k, name: LANG[k] || k, n, share: share(n, docs.length) })),
    amplifiers: Object.entries(outletCounts).sort((a, b) => b[1] - a[1]).slice(0, 8).map(([name, n]) => ({ name, n })),
  };
  spread.facts = [
    F(`${docs.length} reports from ${outletsSeen.length} outlets are in the evidence; ${wireDocs} (${pct(spread.wireShare)}) carry wire copy and ${synd} republish another report.`),
    spread.hoursTo5 != null && F(`The story reached 5 outlets ${spread.hoursTo5.toFixed(1)} hours after the first report${spread.hoursTo10 != null ? ` and 10 outlets after ${spread.hoursTo10.toFixed(1)} hours` : ''}.`),
    spread.categories.length && F(`By source type: ${spread.categories.slice(0, 6).map((c) => `${c.name} ${c.n}`).join(', ')}.`),
    spread.languages.length && F(`By language: ${spread.languages.slice(0, 6).map((l) => `${l.name} ${l.n} (${pct(l.share)})`).join(', ')}.`),
    spread.peak && F(`Coverage peaked at ${spread.peak.n} reports in one hour (${new Date(spread.peak.at).toISOString().slice(0, 13).replace('T', ' ')}:00 UTC).`),
  ].filter(Boolean);

  // 3. Where: places the reports are about, and places the talkers are from (state level).
  const stateOf = (pid) => chain(pid).find((p) => p.level === 'state')?.name || chain(pid).find((p) => p.level === 'country')?.name;
  const cityOf = (pid) => chain(pid).find((p) => p.level === 'city')?.name;
  const keepIds = new Set(relevant.map((x) => String(x.id)));
  const tallyGeo = (axis, fn) => { const m = new Map(); const seen = new Set(); for (const g of geo.filter((x) => x.axis === axis && (axis === 'about' || keepIds.has(String(x.item_id))))) { const k = fn(g.place_id); if (!k || seen.has(g.item_id + k)) continue; seen.add(g.item_id + k); m.set(k, (m.get(k) || 0) + 1); } return [...m].sort((a, b) => b[1] - a[1]).slice(0, 8).map(([name, n]) => ({ name, n })); };
  const where = { aboutStates: tallyGeo('about', stateOf), aboutCities: tallyGeo('about', cityOf), fromStates: tallyGeo('from', stateOf) };
  where.facts = [
    where.aboutStates.length && F(`Reports are about: ${where.aboutStates.slice(0, 5).map((p) => `${p.name} (${p.n})`).join(', ')}.`),
    where.aboutCities.length && F(`Cities named most: ${where.aboutCities.slice(0, 5).map((p) => `${p.name} (${p.n})`).join(', ')}.`),
    where.fromStates.length && F(`Of the posts that could be placed, they come from: ${where.fromStates.slice(0, 5).map((p) => `${p.name} (${p.n})`).join(', ')}.`),
  ].filter(Boolean);

  // 5. Social reaction (measured before drivers, which use it).
  const n = audience.length;
  const emo = {}; for (const x of audience) emo[x.emotion] = (emo[x.emotion] || 0) + 1;
  const stance = {}; for (const x of audience) stance[x.stance] = (stance[x.stance] || 0) + 1;
  const scored = audience.filter((x) => x.scored || (x.lang || 'en') === 'en');
  const mood = scored.length ? scored.reduce((a, x) => a + x.sentiment, 0) / scored.length : 0;
  // Comment types: the model's reading when posts were classified, else patterns.
  const modelTyped = audience.filter((x) => x.ctype && x.ctype !== 'off-topic');
  const types = modelTyped.length >= Math.max(5, audience.length * 0.5)
    ? Object.entries(modelTyped.reduce((m, x) => ((m[x.ctype] = (m[x.ctype] || 0) + 1), m), {})).map(([name, c]) => { const of = modelTyped.filter((x) => x.ctype === name); return { name, n: c, share: share(c, n), examples: of.sort((a, b) => b.engagement - a.engagement).slice(0, 2).map((x) => x.text.slice(0, 160)) }; }).sort((a, b) => b.n - a.n)
    : COMMENT_TYPES.map(([name, re]) => { const of = audience.filter((x) => re.test(x.text)); return { name, n: of.length, share: share(of.length, n), examples: of.sort((a, b) => b.engagement - a.engagement).slice(0, 2).map((x) => x.text.slice(0, 160)) }; }).filter((t) => t.n).sort((a, b) => b.n - a.n);
  const tf = new Map(); const GENERIC = /^(this|that|they|them|their|there|have|will|with|from|what|when|were|been|just|like|about|people|https?|www|com)$/;
  for (const x of audience) for (const w of new Set([...(x.text.match(/#[\p{L}\p{N}_]{3,}/gu) || []).map((h) => h.toLowerCase()), ...tokens(x.text).filter((w) => w.length > 3 && !/^\d/.test(w) && !GENERIC.test(w))])) tf.set(w, (tf.get(w) || 0) + 1);
  const themes = [...tf].filter(([, c]) => c >= 2).sort((a, b) => b[1] - a[1]).slice(0, 6).map(([term]) => ({ term })).map((t) => { const of = audience.filter((x) => x.text.toLowerCase().includes(t.term.toLowerCase())); const en = of.filter((x) => (x.lang || 'en') === 'en'); return { term: t.term, n: of.length, share: share(of.length, n), tone: en.length ? en.reduce((a, x) => a + x.sentiment, 0) / en.length : null, example: of.sort((a, b) => b.engagement - a.engagement)[0]?.text.slice(0, 160) || null }; });
  const t = now(); const last24 = audience.filter((x) => x.posted > t - 86400e3).length, prev24 = audience.filter((x) => x.posted <= t - 86400e3 && x.posted > t - 172800e3).length;
  const reaction = { n, mood, scored: scored.length, positive: scored.filter((x) => x.sentiment > 0.15).length, negative: scored.filter((x) => x.sentiment < -0.15).length,
    emotions: Object.entries(emo).sort((a, b) => b[1] - a[1]).map(([k, v]) => ({ k, n: v, share: share(v, n) })), stance: Object.entries(stance).sort((a, b) => b[1] - a[1]).map(([k, v]) => ({ k, n: v, share: share(v, n) })),
    types, themes, last24, prev24, platforms: (data.social?.platforms || []), channels: data.social?.channels || null };
  // The modelled universe leads: the collected sample is too small to decide on by itself.
  let M = null; try { M = modelSocial(s.id); } catch {}
  // Balanced collection: shares weight every platform equally (Settings → Apify → balance).
  if (M?.ok && M.equal && getSetting('social_balance', 'equal') === 'equal') M = { ...M, dims: M.equal.dims, validation: { ...M.validation, ...M.equal.validation, met: M.equal.validation.met } };
  const MP = (dim, k) => M?.dims?.[dim]?.rows.find((r) => r.key === k);
  if (M?.ok) reaction.model = { universe: M.universe, accuracy: M.validation.accuracy, met: M.validation.met, outcome: M.validation.outcome, platforms: M.platforms.map((p) => ({ key: p.key, est: p.est, lo: p.lo, hi: p.hi })), tone: M.dims.tone?.rows, stance: M.dims.stance?.rows, emotion: M.dims.emotion?.rows?.slice(0, 5), observed: M.observed };
  const R = (x) => Math.round(x).toLocaleString('en-IN');
  reaction.facts = n ? [
    M?.ok && F(`Modelled to the universe of public posts on the covered platforms: about ${R(M.universe.est)} posts and comments (95% interval ${R(M.universe.lo)} to ${R(M.universe.hi)}), from ${R(M.observed)} collected; the model is ${pct(M.validation.accuracy)} accurate in a split-half back-test${M.validation.met ? '' : ', below the 90% target, so indicative'}.`),
    M?.ok && MP('tone', 'negative') && F(`Modelled tone: ${pct(MP('tone', 'negative').est)} negative (${pct(MP('tone', 'negative').lo)} to ${pct(MP('tone', 'negative').hi)}), ${pct(MP('tone', 'positive')?.est || 0)} positive, ${pct(MP('tone', 'neutral')?.est || 0)} neutral.`),
    M?.ok && M.dims.stance?.rows.length && F(`Modelled stance: ${M.dims.stance.rows.map((r) => `${({ supports: 'support', disputes: 'dispute', questions: 'questions', discusses: 'neutral' })[r.key] || r.key} ${pct(r.est)}`).join(', ')}.`),
    offTopic && F(`${offTopic} of the ${social.length} posts collected by keyword were off-topic and are excluded.`),
    F(`${n} public ${n === 1 ? 'comment or post was' : 'comments and posts were'} collected on the platforms covered and are on topic; of the ${scored.length} in English, ${reaction.negative} read negative and ${reaction.positive} positive (mean tone ${mood.toFixed(2)} on a −1 to 1 scale).`),
    types.length && F(`Comment types: ${types.slice(0, 5).map((x) => `${x.name} ${pct(x.share)}`).join(', ')}.`),
    reaction.emotions.length && F(`Emotions in comments: ${reaction.emotions.slice(0, 4).map((x) => `${x.k} ${pct(x.share)}`).join(', ')}.`),
    themes.length && F(`Recurring terms in comments: ${themes.map((x) => `“${x.term}” (${x.n})`).join(', ')}.`),
    F(`${last24} comments in the last 24 hours against ${prev24} the day before.`),
    reaction.channels?.videos && F(`${reaction.channels.videos} YouTube videos carry the story with ${reaction.channels.views.toLocaleString('en-IN')} views: ${reaction.channels.byType.filter((x) => x.videos).map((x) => `${x.key}s ${x.videos} videos, ${x.views.toLocaleString('en-IN')} views`).join('; ')}.`),
  ].filter(Boolean) : [F('No public comments were collected for this story on the platforms covered.')];

  // 4. What is driving the spread: each driver measured, scored 0 to 1, with its basis.
  const primary = docs.filter((d) => d.role === 'primary').length + body.filter((c) => c.primary_source).length;
  const disputed = share(body.filter((c) => c.status === 'disputed').length, body.length);
  const heat = share((emo.anger || 0) + (emo.fear || 0), n);
  const regional = share(docs.filter((d) => (d.lang || 'en') !== 'en').length, docs.length);
  const tvShare = share(cats.tv || 0, docs.length);
  const bViews = reaction.channels?.byType.find((x) => x.key === 'broadcaster')?.views || 0;
  const iViews = reaction.channels?.byType.find((x) => x.key === 'influencer')?.views || 0;
  const reactionClaims = share(body.filter((c) => /\b(slammed|hit out|attacked|criticised|criticized|demanded|protest|opposition|welcomed|hailed)\b/i.test(c.text)).length, body.length);
  const infl = watch.filter((w) => ['influencer_mention', 'brand_collab', 'influencer_story'].includes(w.type)).length;
  const drivers = [
    { id: 'wire', name: 'Wire syndication', score: Math.min(1, spread.wireShare + share(synd, docs.length)), basis: `${pct(spread.wireShare)} of reports carry PTI, ANI, IANS or other wire copy; ${synd} republish another report` },
    { id: 'tv', name: 'Broadcaster amplification', score: Math.min(1, tvShare * 2 + Math.log10(1 + bViews) / 8), basis: `${pct(tvShare)} of reports are from TV channels’ sites${bViews ? `; broadcaster videos have ${bViews.toLocaleString('en-IN')} views` : ''}` },
    { id: 'regional', name: 'Regional-language pickup', score: Math.min(1, regional * 1.5), basis: `${pct(regional)} of reports are in Indian languages other than English` },
    { id: 'controversy', name: 'Contested facts', score: Math.min(1, disputed * 3), basis: `${pct(disputed)} of claims are disputed between sources` },
    { id: 'reaction', name: 'Political and public reaction', score: Math.min(1, reactionClaims * 3), basis: `${pct(reactionClaims)} of claims report reactions: criticism, protest, welcome` },
    { id: 'emotion', name: 'Emotional charge on social', score: Math.min(1, heat * 2), basis: n ? `${pct(heat)} of comments express anger or fear` : 'no comments collected' },
    { id: 'influencers', name: 'Influencer and creator amplification', score: Math.min(1, Math.log10(1 + iViews) / 7 + share(infl, Math.max(1, watch.length))), basis: `${iViews ? `influencer videos have ${iViews.toLocaleString('en-IN')} views` : 'no influencer videos found'}${watch.length ? `; ${infl} of ${watch.length} desk mentions are influencer posts, stories or collaborations` : ''}` },
    { id: 'official', name: 'Official and primary sources', score: Math.min(1, primary / 5), basis: `${primary} primary documents or statements are in the evidence` },
  ].sort((a, b) => b.score - a.score);
  for (const d of drivers) d.fact = F(`Driver: ${d.name}: ${d.basis}.`);

  // 6. Who the narrative favours or hurts: people, brands and organisations.
  const cand = new Map();
  const PLACE_NAMES = new Set([...PLACES.values()].map((p) => p.name.toLowerCase()));
  const TITLE = /^(Prime Minister|Chief Minister|Deputy Chief Minister|Union Minister|Minister|Mr\.?|Mrs\.?|Ms\.?|Dr\.?|Shri|Smt\.?|CM|MLA|MP|President|Governor|Justice)\s+/;
  const GENERIC_ACTOR = /^(minister|chief minister|government|govt|police|court|official|officials|opposition|centre|state|india|union|ministry|department|corporation|metro|city|people)$/i;
  const bump = (name, how) => { name = name.trim().replace(TITLE, '').replace(TITLE, ''); if (/^[A-Z]{3,}$/.test(name) && PLACE_NAMES.has(name.toLowerCase())) return;
    if (name.length < 3 || /^(The|This|That|But|And)\b/.test(name) || GENERIC_ACTOR.test(name) || PLACE_NAMES.has(name.toLowerCase())) return; const c = cand.get(name) || { name, how: new Set() }; c.how.add(how); cand.set(name, c); };
  for (const e of plan.entities || []) bump(e, 'question');
  for (const c of body) { if (c.speaker) bump(c.speaker, 'speaker'); for (const nm of names(c.text)) bump(nm, 'named'); }
  const quotes = body.filter((c) => c.kind === 'quote' && c.speaker);
  const clean = (x) => (x || '').replace(TITLE, '').replace(TITLE, '').trim().toLowerCase();
  // A person is someone quoted, given a title, or reported as saying something; anything else must look like an organisation.
  const personish = (nm) => { const e = nm.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); return body.some((c) => clean(c.speaker).includes(nm.toLowerCase())) || body.some((c) => new RegExp(`(Minister|Mr\\.?|Mrs\\.?|Ms\\.?|Dr\\.?|Shri|Smt\\.?|leader|CM|MLA|MP)\\s+(\\p{Lu}\\p{L}+\\s+)?${e}|${e},?\\s+(said|says|told|added|alleged|claimed)`, 'u').test(c.text)); };
  // A bare surname folds into the full name it belongs to.
  for (const a of [...cand.values()]) if (!a.name.includes(' ')) { const full = [...cand.values()].find((b) => b !== a && b.name.endsWith(' ' + a.name)); if (full) { for (const h of a.how) full.how.add(h); cand.delete(a.name); } }
  const actors = [...cand.values()].map((a) => {
    const re = new RegExp(`(?<![\\p{L}])${a.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![\\p{L}])`, 'iu');
    const inNews = body.filter((c) => re.test(c.text) || clean(c.speaker).includes(a.name.toLowerCase()));
    const inSocial = audience.filter((x) => re.test(x.text));
    if (inNews.length + inSocial.length < 3) return null;
    const newsTone = inNews.length ? inNews.reduce((s2, c) => s2 + sentiment(c.text), 0) / inNews.length : 0;
    const socEn = inSocial.filter((x) => (x.lang || 'en') === 'en');
    const socialTone = socEn.length ? socEn.reduce((s2, x) => s2 + x.sentiment, 0) / socEn.length : null;
    const voice = share(quotes.filter((c) => clean(c.speaker).includes(a.name.toLowerCase())).length, quotes.length);
    const disputedAbout = inNews.filter((c) => c.status === 'disputed').length;
    const net = socialTone == null ? newsTone : 0.5 * newsTone + 0.5 * socialTone;
    const type = ORG.test(a.name) || /^[A-Z]{2,6}$/.test(a.name) ? 'organisation or brand' : personish(a.name) ? 'person' : null;
    if (!type) return null;
    const verdict = net >= 0.12 ? 'plus' : net <= -0.12 ? 'hit' : 'mixed';
    return { name: a.name, type, news: inNews.length, social: inSocial.length, newsTone, socialTone, net, voice, disputedAbout, verdict, claims: inNews.sort((x, y) => y.origins - x.origins).slice(0, 3).map((c) => c.id) };
  }).filter(Boolean).sort((a, b) => b.news + b.social - (a.news + a.social)).slice(0, 14);
  for (const a of actors) a.fact = F(`${a.name} (${a.type}): in ${a.news} claims and ${a.social} comments; tone in reports ${a.newsTone.toFixed(2)}${a.socialTone != null ? `, in comments ${a.socialTone.toFixed(2)}` : ''}; ${pct(a.voice)} of quoted voice; reading: ${a.verdict}.`, { claims: a.claims });
  const favours = actors.filter((a) => a.verdict === 'plus').sort((a, b) => b.net + b.voice - (a.net + a.voice))[0] || null;
  const hurts = actors.filter((a) => a.verdict === 'hit').sort((a, b) => a.net - b.net)[0] || null;

  // 7. Narratives and counter-narratives.
  // The narrative map (lib/narrativemap.js) when present: thesis, who pushes it, traction and momentum.
  const narr = (data.narratives || []).map((x) => ({ id: x.id, label: x.label, kind: x.kind, type: x.type || null, thesis: x.thesis || null, proponents: x.proponents || [], size: x.size, confirmed: x.confirmed, disputed: x.disputed, outlets: x.outlets?.length || 0, lead: x.leadText, leadClaim: x.lead,
    social: x.social || null, momentum: x.momentum || null, dominance: x.dominance ?? null, opposes: x.opposes || null }));
  const dominant = data.narrativeMap ? narr[0] || null : narr.filter((x) => x.kind === 'core').sort((a, b) => b.size - a.size)[0] || narr[0] || null;
  const counters = narr.filter((x) => x !== dominant && (x.kind === 'contested' || x.disputed > 0 || x.kind === 'reaction' || x.opposes)).slice(0, 5);
  const desc = (x) => `${x.thesis ? x.thesis + ' ' : ''}${x.proponents.length ? `Pushed by ${x.proponents.slice(0, 3).join(', ')}. ` : ''}${x.size} claims from ${x.outlets} outlets, ${x.confirmed} confirmed, ${x.disputed} disputed${x.social?.n ? `; ${x.social.n} public posts (${Math.round(100 * x.social.share)}% of the conversation)` : ''}${x.momentum ? `; ${x.momentum}` : ''}.`;
  if (dominant) dominant.fact = F(`The dominant narrative is “${dominant.label}”. ${desc(dominant)} Lead claim: “${(dominant.lead || '').slice(0, 200)}”`, { claims: [dominant.leadClaim] });
  for (const c of counters) c.fact = F(`A ${c.type || c.kind} narrative, “${c.label}”. ${desc(c)} Lead claim: “${(c.lead || '').slice(0, 200)}”`, { claims: [c.leadClaim] });
  for (const x of narr) if (!x.fact && x.thesis) x.fact = F(`Narrative “${x.label}”. ${desc(x)}`, { claims: [x.leadClaim] });

  // 8. Causes the sources state.
  const coreIds = new Set((data.narratives || []).filter((x) => x.kind === 'core').map((x) => x.id));
  const causes = body.filter((c) => CAUSAL.test(c.text) && (coreIds.has(c.sub_narrative) || onTopic(c.text))).sort((a, b) => b.origins - a.origins).slice(0, 8).map((c) => ({ claim: c.id, text: c.text, status: c.status, origins: c.origins, fact: F(`Stated cause (${c.status}, ${c.origins} origin${c.origins === 1 ? '' : 's'}): “${c.text.slice(0, 240)}”`, { claims: [c.id] }) }));

  // Desk watch, when the story is tracked: what kind of content is carrying it.
  const watchTypes = {}; for (const w of watch) watchTypes[w.type] = (watchTypes[w.type] || 0) + 1;
  const watchFact = watch.length ? F(`The narrative desk has tracked ${watch.length} mentions: ${Object.entries(watchTypes).sort((a, b) => b[1] - a[1]).map(([k, v]) => `${k.replace(/_/g, ' ')} ${v}`).join(', ')}.`) : null;

  return { story: { id: s.id, question: s.question, title: s.title, refreshed: s.refreshed }, window: { fromDate: W.fromDate, toDate: W.toDate, set: W.set, label: fmtWindow(W) }, facts, keyNumbers, conflicts, spread, where, drivers, reaction, actors, favours, hurts,
    narratives: { dominant, counters, all: narr }, causes, watch: watch.length ? { total: watch.length, types: watchTypes, fact: watchFact } : null,
    claimIndex: Object.fromEntries(body.map((c) => [c.id, { text: c.text, status: c.status }])) };
}

// ---------- rules: pointers that follow from the measured drivers when no model is available
function rulePointers(M, perspective) {
  const who = perspective || M.hurts?.name || 'the organisation most affected';
  const top = M.drivers.filter((d) => d.score >= 0.25);
  const short = [], long = [], counter = [];
  const has = (id) => top.find((d) => d.id === id);
  if (has('controversy') || M.conflicts.length) short.push({ action: `Publish the primary data behind the disputed figures${M.conflicts[0] ? ` (${M.conflicts[0].values.join(' vs ')})` : ''}, with the method, in one place.`, evidence: [has('controversy')?.fact, M.conflicts[0]?.fact].filter(Boolean) });
  if (has('wire')) short.push({ action: 'Brief the wire desks (PTI, ANI, IANS) with a one-page fact sheet; most outlets are carrying wire copy, so a correction there travels furthest.', evidence: [has('wire').fact] });
  if (has('regional')) { const l = M.spread.languages.filter((x) => x.id !== 'en').slice(0, 3).map((x) => x.name).join(', '); short.push({ action: `Issue the statement in ${l || 'the regional languages carrying the story'} as well as English.`, evidence: [has('regional').fact, M.spread.facts[3]].filter(Boolean) }); }
  if (has('tv')) short.push({ action: `Offer a spokesperson to the TV channels already running it (${M.spread.amplifiers.slice(0, 3).map((a) => a.name).join(', ')}).`, evidence: [has('tv').fact] });
  if (has('emotion')) short.push({ action: 'Acknowledge the grievance before the facts: the comments are angry or afraid, and facts alone read as dismissive.', evidence: [has('emotion').fact] });
  const qs = M.reaction.types.find((x) => x.name === 'questions');
  if (qs && qs.share >= 0.15) short.push({ action: 'Answer the questions people are asking in a short public FAQ, pinned where the conversation is.', evidence: [M.reaction.facts[1]].filter(Boolean) });
  if (has('influencers')) short.push({ action: 'Share the facts with the creators already covering it; do not pay for counter-content, which reads as a campaign.', evidence: [has('influencers').fact] });
  if (M.narratives.counters[0]) counter.push({ message: `Engage the existing counter-narrative (“${M.narratives.counters[0].label}”) where it is factually supported, rather than inventing a new one.`, evidence: [M.narratives.counters[0].fact] });
  if (M.causes[0]) counter.push({ message: `Address the stated cause directly: “${M.causes[0].text.slice(0, 140)}”.`, evidence: [M.causes[0].fact] });
  long.push({ action: `Keep this narrative on the desk and watch whether ${who} moves from “${M.actors.find((a) => a.name === who)?.verdict || 'mixed'}”; review the tone weekly.`, evidence: [M.actors.find((a) => a.name === who)?.fact].filter(Boolean) });
  if (has('regional')) long.push({ action: 'Build standing relationships with the regional-language outlets that carried it; they pick up the next story first.', evidence: [has('regional').fact] });
  if (has('official')) long.push({ action: 'Keep primary documents public and current; stories anchored on primary sources spread on facts, not interpretation.', evidence: [has('official').fact] });
  return { headline: null, short, long, counter, who };
}

// ---------- interpret (model), then verify every point in code
// Evidence ids (c1a2b3c4d, F12) are not figures.
const NUM_IN = (s) => findNumbers(s.replace(/\b(c[0-9a-f]{8}|F\d+)\b/g, ' ')).map((x) => normNum(x.value));
function verifyPoints(points, M, textKey) {
  const known = new Map([...M.facts.map((f) => [f.id, f.text]), ...Object.entries(M.claimIndex).map(([k, v]) => [k, v.text])]);
  const kept = [], dropped = [];
  for (const p of points || []) {
    const ev = (p.evidence || []).filter((e) => known.has(e));
    const text = [p[textKey], p.why].filter(Boolean).join(' ');
    if (!ev.length) { dropped.push({ ...p, reason: 'cites no known fact or claim' }); continue; }
    const pool = ev.map((e) => known.get(e)).join(' '); const poolNums = new Set(NUM_IN(pool));
    const bad = NUM_IN(text).filter((x) => !poolNums.has(x));
    if (bad.length) { dropped.push({ ...p, reason: 'number not in cited evidence: ' + bad.join(', ') }); continue; }
    kept.push({ ...p, evidence: ev });
  }
  return { kept, dropped };
}

const SCHEMA = { type: 'object', additionalProperties: false, required: ['headline', 'why_it_spread', 'who_it_favours', 'key_causes', 'risks', 'counter_narrative', 'short_term', 'long_term', 'watch_next'], properties: {
  headline: { type: 'object', additionalProperties: false, required: ['text', 'evidence'], properties: { text: { type: 'string' }, evidence: { type: 'array', items: { type: 'string' } } } },
  why_it_spread: { type: 'array', items: { type: 'object', additionalProperties: false, required: ['text', 'evidence'], properties: { text: { type: 'string' }, evidence: { type: 'array', items: { type: 'string' } } } } },
  who_it_favours: { type: 'array', items: { type: 'object', additionalProperties: false, required: ['text', 'evidence'], properties: { text: { type: 'string' }, evidence: { type: 'array', items: { type: 'string' } } } } },
  key_causes: { type: 'array', items: { type: 'object', additionalProperties: false, required: ['text', 'evidence'], properties: { text: { type: 'string' }, evidence: { type: 'array', items: { type: 'string' } } } } },
  risks: { type: 'array', items: { type: 'object', additionalProperties: false, required: ['text', 'evidence'], properties: { text: { type: 'string' }, evidence: { type: 'array', items: { type: 'string' } } } } },
  counter_narrative: { type: 'array', items: { type: 'object', additionalProperties: false, required: ['message', 'why', 'evidence'], properties: { message: { type: 'string' }, why: { type: 'string' }, evidence: { type: 'array', items: { type: 'string' } } } } },
  short_term: { type: 'array', items: { type: 'object', additionalProperties: false, required: ['action', 'why', 'evidence'], properties: { action: { type: 'string' }, why: { type: 'string' }, evidence: { type: 'array', items: { type: 'string' } } } } },
  long_term: { type: 'array', items: { type: 'object', additionalProperties: false, required: ['action', 'why', 'evidence'], properties: { action: { type: 'string' }, why: { type: 'string' }, evidence: { type: 'array', items: { type: 'string' } } } } },
  watch_next: { type: 'array', items: { type: 'object', additionalProperties: false, required: ['signal', 'why'], properties: { signal: { type: 'string' }, why: { type: 'string' } } } },
} };

async function interpret(M, perspective, runId) {
  const brief = {
    story: M.story.title || M.story.question, question: M.story.question, advise_for: perspective || null,
    facts: M.facts.map((f) => `${f.id}: ${f.text}`),
    claims: Object.entries(M.claimIndex).slice(0, 60).map(([id, c]) => `${id} [${c.status}]: ${c.text.slice(0, 260)}`),
  };
  const sys = `You are a senior strategic communications analyst. You write an insights brief for a communications desk from measured facts (F-numbers) and sourced claim cards (c-ids).
Rules:
- Every point must cite the fact or claim ids it rests on in "evidence". Cite only ids given to you. A point without evidence is discarded.
- Use only numbers that appear in the facts or claims you cite. Never estimate, extrapolate or invent figures, names, dates or quotes.
- Say "on the platforms covered" when describing social media; comments are not a representative sample of the public.
- Be directional and specific: name who, where, which outlets, which audiences. No generic advice ("be transparent", "engage stakeholders") unless tied to a cited fact.
- headline: the single most decision-relevant reading of this story, one or two sentences.
- why_it_spread: the mechanisms (who carried it, in which languages and places, what made it travel), 3-5 points.
- who_it_favours: who gains and who is hurt, people and brands or organisations, 2-5 points.
- key_causes: what caused the story and what is causing the spread, 2-5 points.
- risks: how it could escalate, 2-4 points.
- counter_narrative: 2-4 factual counter-messages${perspective ? ` for ${perspective}` : ' for the party most hurt'}, each with why it would work.
- short_term: 3-6 actions for the next 72 hours; long_term: 3-5 actions for the coming weeks and months. Each with why.
- watch_next: 3-5 signals that would change the picture.
Keep each point under 45 words. Return compact JSON (no indentation, no code fence), exactly this shape (arrays may hold several items):
{"headline":{"text":"","evidence":["F1"]},"why_it_spread":[{"text":"","evidence":["F2","c..."]}],"who_it_favours":[{"text":"","evidence":[]}],"key_causes":[{"text":"","evidence":[]}],"risks":[{"text":"","evidence":[]}],"counter_narrative":[{"message":"","why":"","evidence":[]}],"short_term":[{"action":"","why":"","evidence":[]}],"long_term":[{"action":"","why":"","evidence":[]}],"watch_next":[{"signal":"","why":""}]}`;
  const r = await complete('escalate', [{ role: 'system', content: sys }, { role: 'user', content: JSON.stringify(brief) }], { schema: SCHEMA, maxTokens: 6000, runId, budget: 0.08 });
  return { out: r.json, model: r.model, cost: r.cost };
}

// ---------- build and persist
q(`CREATE TABLE IF NOT EXISTS insights (story_id TEXT PRIMARY KEY, built INTEGER, perspective TEXT, data TEXT, cost REAL)`).run();
export function buildInsights(storyId, opts = {}) { return withCost({ story: storyId, stage: 'insights' }, () => buildInsightsInner(storyId, opts)); }
async function buildInsightsInner(storyId, { perspective = null } = {}) {
  const M = measure(storyId); if (!M) return null;
  const rules = rulePointers(M, perspective);
  let synth = null, model = null, cost = 0, dropped = [], note = null;
  if (hasLLM() && M.facts.length >= 5) {
    try {
      const runId = Number(q("INSERT INTO runs(story_id,kind,started,status) VALUES(?,?,?,'running')").run(storyId, 'insights', now()).lastInsertRowid);
      const r = await interpret(M, perspective, runId); model = r.model; cost = r.cost;
      synth = {}; const o = r.out;
      const one = (k, list, key = 'text') => { const v = verifyPoints(list, M, key); synth[k] = v.kept; dropped.push(...v.dropped.map((d) => ({ section: k, ...d }))); };
      one('headline', [o.headline]); synth.headline = synth.headline[0] || null;
      one('why_it_spread', o.why_it_spread); one('who_it_favours', o.who_it_favours); one('key_causes', o.key_causes); one('risks', o.risks);
      one('counter_narrative', o.counter_narrative, 'message'); one('short_term', o.short_term, 'action'); one('long_term', o.long_term, 'action');
      synth.watch_next = (o.watch_next || []).slice(0, 6);
      q("UPDATE runs SET finished=?, status='done', cost=?, model=? WHERE id=?").run(now(), cost, model, runId);
    } catch (e) { note = 'The model synthesis was unavailable (' + e.message + '); the pointers below follow from the measured drivers.'; }
  } else note = hasLLM() ? 'Too little evidence for a model synthesis; the pointers below follow from the measured drivers.' : 'No model key: the pointers below follow from the measured drivers, by rule.';
  const out = { ...M, perspective, rules, synth, model, cost, dropped, note, built: now() };
  delete out.claimIndex;
  out.claims = Object.fromEntries(Object.entries(M.claimIndex));
  q('INSERT INTO insights(story_id,built,perspective,data,cost) VALUES(?,?,?,?,?) ON CONFLICT(story_id) DO UPDATE SET built=excluded.built, perspective=excluded.perspective, data=excluded.data, cost=excluded.cost')
    .run(storyId, out.built, perspective, JSON.stringify(out), cost);
  return out;
}
const building = new Map();
export function insightsStatus(storyId) { return building.has(storyId); }
// Measured layer at once; the model synthesis builds in the background.
// The brief is rewritten (a Claude Haiku call) only when the conversation has really changed since it
// was written: at least 25 posts or 10% more or fewer. Smaller top-ups leave it as it is.
export function invalidateInsightsIfChanged(storyId) {
  const row = q('SELECT data FROM insights WHERE story_id=?').get(storyId); if (!row) return false;
  let old = 0; try { old = JSON.parse(row.data || '{}').reaction?.n || 0; } catch {}
  const cur = q("SELECT COUNT(*) n FROM social_items WHERE story_id=? AND COALESCE(relevant,1)=1 AND dup_of IS NULL AND id NOT LIKE 'ytv:%'").get(storyId).n;
  if (Math.abs(cur - old) >= Math.max(25, 0.1 * old)) { q('DELETE FROM insights WHERE story_id=?').run(storyId); return true; }
  return false;
}
export function startInsights(storyId, opts = {}) {
  if (!building.has(storyId)) building.set(storyId, buildInsights(storyId, opts).finally(() => building.delete(storyId)));
  return building.get(storyId);
}
export function cachedInsights(storyId) { const r = q('SELECT data FROM insights WHERE story_id=?').get(storyId); return r ? JSON.parse(r.data) : null; }

// For reports: the current brief if there is one; otherwise build it (up to a
// minute), else the measured layer with rule-based pointers.
export async function insightsForExport(storyId) {
  const story = q('SELECT refreshed FROM stories WHERE id=?').get(storyId); if (!story) return null;
  const fresh = () => { const c = cachedInsights(storyId); return c && c.story?.refreshed === story.refreshed ? c : null; };
  if (fresh()) return fresh();
  const p = startInsights(storyId, { perspective: cachedInsights(storyId)?.perspective || null });
  await Promise.race([p.catch(() => null), new Promise((r) => setTimeout(r, 60000))]);
  if (fresh()) return fresh();
  const M = measure(storyId); if (!M) return null;
  return { ...M, claims: M.claimIndex, rules: rulePointers(M, null), synth: null, note: 'The model synthesis was still being written when this report was made; the pointers follow from the measured drivers, by rule.' };
}
