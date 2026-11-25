// Per-agent crawling. Every agent gets its own crawl plan so the model receives
// the actual source material it needs to reason about — real profiles, real job
// postings, real employer-review pages — not a generic blob.
//
// The heavy lifting lives in talent.js (Apify). This module decides WHAT each
// agent should look at, runs it within a budget, and returns one text block plus
// the list of sources that produced it.
//
// Everything is capped and memoized per (mandate, updated_at, agent) so a run
// never re-crawls, and the whole layer no-ops without an Apify token.
const talent = require('./talent');
const cancel = require('./cancel');
const ledger = require('./ledger');
const pool = require('./pool');

const enabled = () => talent.enabled();

// ---- budget ------------------------------------------------------------------
// Crawling is billable, so every plan is bounded. These are per-agent ceilings.
const BUDGET = {
  sitePages: 14,          // pages per company site crawl
  compSitePages: 5,       // pages per competitor site
  webResults: 4,          // pages per open-web search
  webQueries: 6,          // searches per agent
  competitors: 4,         // competitors crawled per agent
  profilesPerSearch: 25,  // LinkedIn profiles per search pass
  searchPasses: 5,        // LinkedIn search passes for the Churner
  oversample: 3,          // profiles to source per shortlist slot — not every profile survives screening
  maxProfiles: 140,       // hard ceiling on profiles pulled for one agent
  validateProfiles: 15,   // candidates deep-validated socially
  postsPerProfile: 8,
  jobRows: 40,            // job-portal rows per query
  charsPerAgent: 90000    // total crawl text injected into one agent
};

// Run independent jobs concurrently, bounded. The crawl used to do every site,
// every search, every job query and the SERP strictly one after another — and
// they do not depend on each other at all, so most of an agent's wall-clock was
// spent waiting on one socket while fifteen others sat idle. Capped rather than
// unbounded because Apify rate-limits, and a burst of forty parallel actor runs
// fails slower than six at a time succeeds.
async function pooled(items, worker, limit = 6) {
  const out = new Array(items.length);
  let next = 0;
  const run = async () => {
    for (;;) {
      const i = next++;
      if (i >= items.length || cancel.aborted()) return;
      try { out[i] = await worker(items[i], i); } catch (e) { out[i] = { __error: e }; }
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, run));
  return out;
}

const clip = (s, n) => { const t = String(s || '').replace(/\n{3,}/g, '\n\n').trim(); return t.length > n ? `${t.slice(0, n)} …[truncated]` : t; };
const hostOf = u => { try { return new URL(/^https?:\/\//i.test(u) ? u : `https://${u}`).hostname; } catch { return ''; } };

const geoOf = m => (m.locations || []).join(', ');
const compsOf = m => (m.competitors || []).slice(0, BUDGET.competitors);
// Competitor LinkedIn company URLs, when discovery found them — these turn the
// competitor bench search from a fuzzy text match into an exact filter.
function competitorCompanyUrls(m) {
  const ch = m.competitor_handles && typeof m.competitor_handles === 'object' ? m.competitor_handles : {};
  return Object.values(ch).map(h => h && h.linkedin).filter(u => u && /linkedin\.com\/company/i.test(u));
}

// Job-portal access the user declared on the mandate. Only portals they say they
// have access to are queried — we never pretend to have a seat we don't.
const portals = m => (m.portal_access && typeof m.portal_access === 'object') ? m.portal_access : {};

// ---- per-agent plans ---------------------------------------------------------
function planFor(agentKey, m, opts = {}) {
  const role = m.role_title || '';
  const geo = geoOf(m);
  const comps = compsOf(m);
  const domain = m.job_domain || '';
  const industry = m.industry || '';

  switch (agentKey) {
    case 'background_research':
      return {
        sites: [
          { label: `${m.company} website`, url: m.url, pages: BUDGET.sitePages },
          { label: `${m.company} careers page`, url: m.careers_url, pages: 8 }
        ],
        compSites: comps.map(c => ({ label: `${c} — careers & about`, name: c })),
        searches: [
          `${m.company} employee reviews culture attrition`,
          `${m.company} glassdoor ambitionbox rating salaries`,
          `${industry || domain} hiring trends attrition compensation ${geo}`,
          `${role} talent availability supply demand ${geo}`,
          `${industry || domain} employer branding EVP ${geo}`,
          `${m.company} layoffs funding growth headcount news`
        ],
        jobs: [`${role}`],
        serp: `${role} jobs ${geo}`
      };

    case 'super_chro':
      return {
        searches: [
          `${role} hiring strategy sourcing channels ${geo}`,
          `${role} compensation benchmark ${geo} ${new Date().getFullYear()}`,
          `${domain || industry} employee value proposition what candidates want ${geo}`,
          `${role} interview process assessment best practice`,
          `${industry} offer acceptance rate counter-offer trends ${geo}`
        ],
        jobs: [`${role}`]
      };

    case 'talent_churner':
      return {
        linkedinPlan: talent.searchPlan(m, {
          competitorCompanyUrls: opts.competitorUrls || competitorCompanyUrls(m),
          altTitles: altTitlesFor(m)
        }),
        searches: [
          `${role} ${geo} linkedin profile`,
          `${role} conference speakers community ${geo}`,
          `${domain} open source github contributors ${geo}`,
          `${role} awards recognition ${industry} ${geo}`
        ],
        jobs: [role, ...(m.must_have_skills || []).slice(0, 1)].filter(Boolean),
        serp: `"${role}" ${geo} ${comps[0] || ''} linkedin`.trim()
      };

    case 'social_validator':
      return { validate: true };

    case 'competitors_eye': {
      const urls = opts.competitorUrls || competitorCompanyUrls(m);
      return {
        compSites: comps.map(c => ({ label: `${c} — careers, team & leadership`, name: c })),
        linkedinPlan: [{
          label: 'Competitor bench — who holds this role there now',
          spec: {
            companies: urls,
            titles: [role, ...altTitlesFor(m)].filter(Boolean).slice(0, 6),
            query: urls.length ? role : `${role} ${comps.slice(0, 3).join(' OR ')}`.trim(),
            locations: (m.locations || []).slice(0, 4),
            seniorityIds: talent.seniorityIds(`${m.seniority} ${role}`),
            functionIds: talent.functionIds(domain, role)
          }
        }],
        searches: [
          `${comps[0] || industry} ${role} salary compensation ${geo}`,
          `${comps.slice(0, 3).join(' ')} employee salaries levels ${geo}`,
          `${industry} ${role} salary benchmark report ${geo} ${new Date().getFullYear()}`,
          `${comps[0] || industry} attrition hiring team size ${geo}`
        ],
        jobs: comps.slice(0, 2).map(c => `${role} ${c}`)
      };
    }

    case 'scorer':
      // The Scorer reasons over the chain, not over fresh source material — one
      // benchmark check is all it needs to sanity-test the comp calls.
      return { searches: [`${role} salary band ${geo} ${new Date().getFullYear()}`] };

    default:
      return {};
  }
}

// Plausible alternative titles for the same job — different companies name the
// same role differently, and a single title filter silently hides half the pool.
function altTitlesFor(m) {
  const r = String(m.role_title || '').toLowerCase();
  const out = new Set();
  const add = (...t) => t.forEach(x => out.add(x));
  if (/engineer|developer|swe/.test(r)) add('Software Engineer', 'Software Development Engineer', 'Backend Engineer', 'Full Stack Engineer');
  if (/data scien/.test(r)) add('Machine Learning Engineer', 'Applied Scientist', 'Data Science Manager');
  if (/product manager|\bpm\b/.test(r)) add('Product Manager', 'Senior Product Manager', 'Product Owner', 'Group Product Manager');
  if (/marketing/.test(r)) add('Marketing Manager', 'Brand Manager', 'Growth Manager', 'Head of Marketing');
  if (/sales|business development/.test(r)) add('Sales Manager', 'Account Executive', 'Business Development Manager', 'Key Account Manager');
  if (/finance|account/.test(r)) add('Finance Manager', 'Financial Controller', 'FP&A Manager');
  if (/hr|human resource|talent|recruit/.test(r)) add('HR Business Partner', 'Talent Acquisition Manager', 'Head of HR', 'HRBP');
  if (/operations|supply/.test(r)) add('Operations Manager', 'Supply Chain Manager', 'Plant Manager');
  if (/design/.test(r)) add('Product Designer', 'UX Designer', 'Design Lead');
  // Seniority-shifted variants of the actual title — but only where they name a
  // job someone actually holds. Blindly prefixing produced "Senior Head of
  // Digital Marketing" and "Lead Head of Digital Marketing", which filter the
  // search down to nobody.
  const base = String(m.role_title || '').trim();
  const alreadySenior = /\b(head|chief|vp|vice president|director|president|cxo|c[a-z]o)\b/i.test(base);
  if (base && !alreadySenior) {
    add(`Senior ${base}`, `Lead ${base}`);
  }
  if (base) {
    const stem = base.replace(/^(senior|sr\.?|lead|principal|head of|group)\s+/i, '').trim();
    if (stem && stem.toLowerCase() !== base.toLowerCase()) add(stem);
    if (stem && !alreadySenior) add(`Head of ${stem}`);
  }
  return [...out].filter(t => t && t.toLowerCase() !== r).slice(0, 8);
}

// Resolve each talent competitor's LinkedIn COMPANY URL.
//
// This matters more than it looks. The people-search actor's `currentCompanies`
// filter accepts full LinkedIn company URLs and nothing else: without them the
// competitor-bench pass degrades to a fuzzy name match ("Bru OR Nescafe"), which
// LinkedIn does not treat as a company filter at all — and the bench comes back
// nearly empty. Page discovery on the form finds these when it can; when it
// can't (a brand whose site sits under a parent company, most often), this
// scoped search is the second chance.
async function resolveCompanyUrls(m, progress = () => {}) {
  const known = competitorCompanyUrls(m);
  const have = new Set(known.map(u => u.toLowerCase()));
  const out = [...known];
  const named = compsOf(m);
  if (out.length >= named.length) return out;
  for (const name of named) {
    if (out.length >= named.length) break;
    // Skip a competitor we already resolved on the form.
    const ch = (m.competitor_handles || {})[name] || {};
    if (ch.linkedin && /linkedin\.com\/company/i.test(ch.linkedin)) continue;
    try {
      progress(26, `Resolving the LinkedIn page for ${name}…`);
      const rows = await talent.serp(`"${name}" ${m.industry || ''} site:linkedin.com/company`.trim(), geoOf(m));
      const hit = (rows || []).map(r => r.url)
        .find(u => u && /linkedin\.com\/company\/[^/?]+/i.test(u));
      if (hit) {
        const clean = hit.split('?')[0].replace(/\/+$/, '');
        if (!have.has(clean.toLowerCase())) { out.push(clean); have.add(clean.toLowerCase()); }
      }
    } catch { /* this competitor stays unresolved; the fallback query covers it */ }
  }
  return out;
}

// How many profiles this mandate needs in front of the model. Oversampled,
// because most sourced profiles do not survive screening — asking for exactly
// the shortlist size guarantees a short shortlist.
function profileTarget(m) {
  const asked = Number(String(m.shortlist_size || '').replace(/\D/g, '')) || 25;
  return Math.min(BUDGET.maxProfiles, Math.max(30, asked * BUDGET.oversample));
}

// Write a crawl's scraped profiles into the pool. Idempotent per person, so it
// is safe to call on both the fresh and the memoized path.
function savePool(mandateId, result) {
  const rows = (result && result.scraped) || [];
  if (!rows.length) return;
  try {
    const byPass = {};
    for (const r of rows) (byPass[r._pass || ''] ||= []).push(r);
    for (const [pass, list] of Object.entries(byPass)) pool.save(mandateId, list, pass);
  } catch { /* the pool is additive — never fail a crawl over it */ }
}

// ---- runner ------------------------------------------------------------------
const cache = new Map();   // `${mandateId}:${updated_at}:${agent}` → { text, sources }

async function crawlForAgent(agentKey, m, progress = () => {}) {
  if (!enabled()) return { text: '', sources: [], stats: { profiles: 0, target: 0 } };
  const ck = `${m.id}:${m.updated_at || ''}:${agentKey}`;
  if (cache.has(ck)) {
    const hit = cache.get(ck);
    savePool(m.id, hit);   // idempotent — a re-run must not lose the raw pool
    return hit;
  }

  // The competitor-bench pass is worthless without real LinkedIn company URLs,
  // so resolve them before the plan is built rather than degrading silently.
  let competitorUrls;
  if (agentKey === 'talent_churner' || agentKey === 'competitors_eye') {
    try { competitorUrls = await resolveCompanyUrls(m, progress); } catch { competitorUrls = undefined; }
  }

  const plan = planFor(agentKey, m, { competitorUrls });
  const parts = [], sources = [];
  const stats = { profiles: 0, target: 0, unresolvedCompetitors: 0,
    linkedinSearches: 0, webSearches: 0, pagesCrawled: 0, sitesCrawled: 0,
    jobPostings: 0, postsRead: 0, commentsRead: 0, serpQueries: 0 };
  // Every profile this crawl retrieved, kept so the pool can be written from the
  // result rather than only from inside the search loop — a memoized crawl must
  // still land in the pool, or a second run silently loses the raw list.
  const scraped = [];
  if (competitorUrls) stats.unresolvedCompetitors = Math.max(0, compsOf(m).length - competitorUrls.length);
  let budget = BUDGET.charsPerAgent;

  const push = (label, body, sourceNote) => {
    if (!body || budget <= 0) return;
    const block = `### ${label}\n${clip(body, Math.min(budget, BUDGET.charsPerAgent))}`;
    parts.push(block);
    budget -= block.length;
    sources.push(sourceNote || label);
  };
  const pushDocs = (label, docs) => {
    if (!docs.length) return;
    stats.pagesCrawled += docs.length;
    push(label, docs.map(d => `[${d.title || d.url}] ${d.url}\n${d.text}`).join('\n\n'),
      `${label} (${docs.length} page${docs.length > 1 ? 's' : ''}, crawled)`);
  };

  // 1) LinkedIn people search — the primary source for the sourcing agents.
  //
  // Every pass widens itself when it comes up short (see talent.RELAX), and the
  // passes keep running until the profile target is met. Returning a handful of
  // profiles for a 30-person mandate is a sourcing failure, not a market fact,
  // and the difference between the two has to be established by actually trying.
  const passes = (plan.linkedinPlan || []).slice(0, BUDGET.searchPasses);
  if (passes.length) {
    const target = profileTarget(m);
    stats.target = target;
    const seen = new Set();
    const perPass = Math.ceil(target / passes.length);
    // Large pools are rendered compactly — 90 full-length profiles do not fit a
    // 64k-context model, and a trimmed profile the model can see beats a rich
    // one it never receives.
    const mode = target > 45 ? 'compact' : 'full';

    for (const pass of passes) {
      if (budget <= 0 || stats.profiles >= target) break;
      const want = Math.max(perPass, Math.min(target - stats.profiles, BUDGET.profilesPerSearch));
      try {
        progress(30, `LinkedIn — ${pass.label} (${stats.profiles}/${target} profiles)…`);
        const { profiles, steps } = await talent.linkedinSearchWiden(pass.spec, {
          want, perCall: BUDGET.profilesPerSearch
        });
        stats.linkedinSearches += steps.length;
        const fresh = profiles.filter(p => {
          const k = String(p.profile_url || p.name).toLowerCase();
          if (seen.has(k)) return false;
          seen.add(k); return true;
        });
        stats.profiles += fresh.length;
        // Everything scraped goes on the record, whether or not the Churner
        // later puts them forward — the pool is the evidence behind its cut.
        for (const f of fresh) scraped.push({ ...f, _pass: pass.label });
        // The audit trail of what was tried — so the agent can distinguish
        // "this market is thin" from "these filters were too narrow".
        const trail = steps.map(st => `${st.rung}: ${st.error ? `failed (${st.error})` : `${st.found}`}`).join(' · ');
        if (fresh.length) {
          push(`LinkedIn people search — ${pass.label} (${fresh.length} profiles)`,
            fresh.map((p, i) => talent.renderProfile(p, i, mode)).join('\n\n'),
            `LinkedIn search: ${pass.label} — ${fresh.length} profiles [${trail}]`);
        } else {
          sources.push(`LinkedIn search "${pass.label}": no new profiles [${trail}]`);
        }
      } catch (e) { sources.push(`LinkedIn search "${pass.label}" skipped (${e.message})`); }
    }

    sources.push(stats.profiles >= target
      ? `Sourcing target met: ${stats.profiles} profiles retrieved for a shortlist of ${m.shortlist_size || '?'}`
      : `Sourcing target NOT met: ${stats.profiles} profiles retrieved against a target of ${target} (shortlist of ${m.shortlist_size || '?'} × ${BUDGET.oversample} oversample) — every search pass was widened to its limit`);
    if (stats.unresolvedCompetitors) {
      sources.push(`${stats.unresolvedCompetitors} talent competitor(s) had no resolvable LinkedIn company page — their bench was searched by name instead, which is materially weaker`);
    }
  }

  // 2) Social validation — posts and comments for the people already in the
  //    ledger. This is the Social Validator's actual evidence base.
  if (plan.validate) {
    const cands = ledger.list(m.id).filter(c => c.profile_url).slice(0, BUDGET.validateProfiles);
    const urls = cands.map(c => c.profile_url);
    if (urls.length) {
      try {
        progress(34, `Reading what ${urls.length} shortlisted people publish…`);
        const posts = await talent.linkedinPosts(urls, BUDGET.postsPerProfile);
        stats.postsRead += posts.length;
        if (posts.length) {
          const byAuthor = {};
          for (const p of posts) (byAuthor[p.author_url || p.author || '?'] ||= []).push(p);
          const body = Object.entries(byAuthor).map(([who, list]) => {
            const c = cands.find(x => (x.profile_url || '').toLowerCase().includes(String(who).toLowerCase().split('/in/').pop() || '~'));
            const head = c ? `${c.name} — ${c.profile_url}` : who;
            return `${head}\n${list.slice(0, BUDGET.postsPerProfile).map(p =>
              `  · [${p.posted || 'undated'}]${p.repost ? ' (repost)' : ''} ${p.text}${p.reactions ? ` — ${p.reactions} reactions, ${p.comments || 0} comments` : ''}`).join('\n')}`;
          }).join('\n\n');
          push(`Published activity of the shortlist (${posts.length} posts)`, body, `LinkedIn posts: ${urls.length} profiles`);
        }
      } catch (e) { sources.push(`LinkedIn posts skipped (${e.message})`); }

      try {
        progress(44, 'Reading what they engage with…');
        const comments = await talent.linkedinComments(urls, 8);
        stats.commentsRead += comments.length;
        if (comments.length) {
          push(`Engagement of the shortlist (${comments.length} comments)`,
            comments.map(c => `  · ${c.author_url}: "${c.text}"${c.on_post ? ` — on: ${c.on_post}` : ''}`).join('\n'),
            `LinkedIn comments: ${urls.length} profiles`);
        }
      } catch (e) { sources.push(`LinkedIn comments skipped (${e.message})`); }

      // Open-web check on the top few — one per candidate, all at once.
      const top = cands.slice(0, 6);
      if (top.length && budget > 0) {
        progress(58, `Verifying the public record for ${top.length} candidates…`);
        const checks = await pooled(top, async (c) => ({
          name: c.name,
          hits: await talent.searchWeb(
            `"${c.name}" ${c.current_company || ''} ${m.job_domain || ''} award OR speaker OR publication OR patent OR interview`.trim(), 3)
        }), 5);
        for (const r of checks) {
          if (!r || r.__error || budget <= 0) continue;
          if (r.hits.length) pushDocs(`Public record — ${r.name}`, r.hits);
        }
      }
    } else {
      sources.push('No candidate profile URLs in the ledger yet — run The Talent Churner first.');
    }
  }

  // 3) Company and competitor sites — all independent, so all at once.
  const siteJobs = [
    ...(plan.sites || []).filter(x => x.url).map(x => ({ kind: 'own', ...x })),
    ...(plan.compSites || []).map(x => ({ kind: 'comp', ...x }))
  ];
  if (siteJobs.length && budget > 0) {
    progress(26, `Crawling ${siteJobs.length} site(s)…`);
    const done = await pooled(siteJobs, async (job) => {
      let url = job.url;
      if (!url && job.kind === 'comp') {
        const known = (m.competitor_handles || {})[job.name] || {};
        url = known.website;
        if (!url) {
          const hits = await talent.searchWeb(`${job.name} careers official site`, 1);
          url = hits[0] && hits[0].url;
        }
      }
      if (!url) return null;
      return { label: job.label, docs: await talent.crawlSite(url, job.pages || BUDGET.compSitePages) };
    }, 4);
    for (const d of done) {
      if (!d) continue;
      if (d.__error) { sources.push(`Site crawl skipped (${d.__error.message})`); continue; }
      stats.sitesCrawled++;
      pushDocs(d.label, d.docs);
    }
  }

  // 4) Job-portal market read. Read for talent-market intelligence — who is
  //    hiring this profile, at what band, for what money, on which skills — not
  //    as a vacancy list.
  // 4–6) Job portals, open-web research and the SERP. All independent of each
  // other and of the site crawls above, so they run as one concurrent batch
  // instead of a queue — this is the single largest saving in the whole crawl.
  const pa = portals(m);
  const batch = [
    ...(pa.naukri ? (plan.jobs || []).slice(0, 3).map(q => ({ type: 'jobs', q })) : []),
    ...(plan.searches || []).slice(0, BUDGET.webQueries).map(q => ({ type: 'web', q })),
    ...(plan.serp ? [{ type: 'serp', q: plan.serp }] : [])
  ];
  if (batch.length && budget > 0) {
    progress(56, `Researching ${batch.length} source(s) in parallel…`);
    const results = await pooled(batch, async (job) => {
      if (job.type === 'jobs') {
        const rows = await talent.naukriMarket(job.q, geoOf(m), BUDGET.jobRows);
        return { ...job, rows };
      }
      if (job.type === 'web') return { ...job, docs: await talent.searchWeb(job.q, BUDGET.webResults) };
      return { ...job, rows: await talent.serp(job.q, geoOf(m)) };
    }, 6);

    for (const r of results) {
      if (!r) continue;
      if (r.__error) { sources.push(`Research skipped (${r.__error.message})`); continue; }
      if (budget <= 0) break;
      if (r.type === 'jobs') {
        stats.jobPostings += r.rows.length;
        if (r.rows.length) {
          push(`Talent-market read — Naukri, "${r.q}" (${r.rows.length} live postings)`,
            `${talent.renderJobs(r.rows)}\n\nRead this as market signal: who competes for this profile, the experience bands they ask for, the disclosed money and the skills in demand.`,
            `Naukri market: "${r.q}" (${r.rows.length} postings)`);
        }
      } else if (r.type === 'web') {
        stats.webSearches++;
        pushDocs(`Web research — "${r.q}"`, r.docs);
      } else {
        stats.serpQueries++;
        if (r.rows.length) {
          push(`Search landscape for "${r.q}"`,
            r.rows.slice(0, 12).map(x => `  - ${x.title} — ${x.url}`).join('\n'), `SERP: "${r.q}"`);
        }
      }
    }
  }

  const result = { text: parts.join('\n\n'), sources, stats, scraped };
  cache.set(ck, result);
  savePool(m.id, result);
  return result;
}

module.exports = { crawlForAgent, planFor, altTitlesFor, competitorCompanyUrls, resolveCompanyUrls, profileTarget, enabled, BUDGET };
