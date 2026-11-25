// The metrics engine. Every number in this application that describes what the
// brand's campaigns ACTUALLY did is computed here, in code, once per brief — and
// then quoted, never recomputed, by the agents, the dashboard and the exports.
//
// Why in code: models are fluent and bad at arithmetic across thousands of rows.
// Asked to derive a CPL from 3,490 ad-day rows, a model will produce a plausible
// number and then reason confidently from it. The sibling SEO Audit app learned
// this and moved every delta into code; this app does the same for every KPI.
//
// Every definition used here is written out in DEFINITIONS and shipped with the
// numbers, so a reader can check what "CPL" or "TOFL -> MOFL" meant in this audit.

// ---- helpers -----------------------------------------------------------------
const n = v => { const x = Number(v); return Number.isFinite(x) ? x : 0; };
const div = (a, b) => (b ? a / b : null);
const r1 = v => v == null ? null : Math.round(v * 10) / 10;
const r2 = v => v == null ? null : Math.round(v * 100) / 100;
const pct = (a, b) => b ? r2((a / b) * 100) : null;
const low = s => String(s || '').toLowerCase();
const sum = (rows, f) => rows.reduce((s, r) => s + n(typeof f === 'function' ? f(r) : r[f]), 0);
const groupBy = (rows, keyFn) => {
  const m = new Map();
  for (const r of rows) { const k = keyFn(r); if (!m.has(k)) m.set(k, []); m.get(k).push(r); }
  return m;
};
const daysBetween = (a, b) => Math.max(0, Math.round((new Date(b) - new Date(a)) / 86400000));
const addDays = (d, k) => { const x = new Date(d); x.setUTCDate(x.getUTCDate() + k); return x.toISOString().slice(0, 10); };

const DEFINITIONS = [
  ['CTR', 'clicks ÷ impressions'],
  ['Link CTR', 'link clicks ÷ impressions (Meta) — the click that leaves the platform'],
  ['CPC', 'spend ÷ link clicks where the platform reports link clicks (Meta), otherwise spend ÷ clicks'],
  ['CPM', 'spend ÷ impressions × 1,000'],
  ['CPL', 'spend ÷ platform-reported leads (Meta actions_lead; Google/LinkedIn conversions or leads)'],
  ['Click→lead CVR', 'leads ÷ link clicks (or clicks)'],
  ['Frequency', 'impressions ÷ unique reach, from the platform\'s own period-level de-duplicated reach'],
  ['Engagement rate', 'GA4 engaged sessions ÷ sessions'],
  ['Site CVR', 'GA4 key events (conversions) ÷ sessions'],
  ['Click→session match', 'GA4 paid-social sessions ÷ Meta link clicks — below ~70% usually means tracking loss, UTM gaps or bot clicks'],
  ['TOFL', 'media view: unique people reached (Meta de-duplicated reach); site view: GA4 sessions'],
  ['MOFL', 'media view: link clicks; site view: GA4 engaged sessions — so site TOFL→MOFL is the engagement rate'],
  ['BOFL', 'media view: platform outcomes (type stated per campaign); site view: GA4 key events, with a labelled proxy when key events are not configured'],
  ['Entry vs Exit', 'the first 14 days of the audit window vs the last 14 (first/last third when the window is under 42 days)'],
  ['Funnel stage of a campaign', 'from its objective (Awareness/Reach/Video → TOFL; Traffic/Engagement → MOFL; Leads/Sales/Conversions → BOFL), overridden by TOF/MOF/BOF or prospecting/retargeting markers in its name'],
  ['Audience type', 'from campaign/ad-set names: Retargeting (visitors, cart, engagers, RT/RMK), CRM / customer list (customer list, custom list, CRM), Lookalike (lookalike/LAL), otherwise Prospecting'],
  ['Influencer traffic', 'GA4 sessions whose source, medium or campaign carries influencer / creator / collab / KOL / ambassador / affiliate / UGC markers']
];

// ---- funnel stage classification ---------------------------------------------
function stageOf(objective, name) {
  const nm = low(name);
  if (/\b(tof|tofu|tofl|top[ _-]?funnel|awareness|reach|prospect)/.test(nm)) return 'TOFL';
  if (/\b(bof|bofu|bofl|bottom|convert|conversion|lead|sales|purchase|retarget|remarket|\brt\b|rmk)/.test(nm)) return 'BOFL';
  if (/\b(mof|mofu|mofl|consideration|engage|traffic|video)/.test(nm)) return 'MOFL';
  const o = low(objective);
  if (/(awareness|reach|brand|video_views|video views)/.test(o)) return 'TOFL';
  if (/(traffic|link_clicks|engagement|post_engagement|page_likes|app_installs|messages)/.test(o)) return 'MOFL';
  if (/(lead|conversion|sales|purchase|catalog|store_visits|outcome_sales|outcome_leads)/.test(o)) return 'BOFL';
  return 'Unclassified';
}
// Four audience types, not two. A "Customer List" campaign is a CRM audience —
// neither cold prospecting nor site retargeting — and calling it prospecting
// (as a two-way split did on a real account) hides the fact that most of the
// budget is being spent re-reaching people the brand already has.
function audienceType(...names) {
  const t = names.map(low).join(' ');
  if (/(retarget|remarket|\brt\b|rmk|visitor|website[ _-]?visit|\bcart\b|abandon|viewed|engager|\bwarm\b)/.test(t)) return 'Retargeting';
  if (/(customer[ _-]?list|custom[ _-]?list|\bcrm\b|existing[ _-]?(customer|lead)|lead[ _-]?list|custom[ _-]?aud)/.test(t)) return 'CRM / customer list';
  if (/(lookalike|\blal\b|similar)/.test(t)) return 'Lookalike';
  return 'Prospecting';
}
const isRetargeting = (...names) => audienceType(...names) !== 'Prospecting' && audienceType(...names) !== 'Lookalike';

// ---- paid media ---------------------------------------------------------------
// Conversion action types, most specific first. A campaign's OUTCOME is the
// first type in this list that it actually recorded — resolved per campaign,
// because one account can run a lead-form campaign next to a campaign that
// optimises for a custom pixel event. The chosen type is carried into every
// table so a reader can see what "a lead" meant for each campaign.
const OUTCOME_TYPES = [
  ['actions_lead', 'Meta lead (all lead types)'],
  ['actions_onsite_conversion_lead_grouped', 'Meta instant-form lead'],
  ['actions_offsite_conversion_fb_pixel_lead', 'Pixel Lead event'],
  ['actions_offsite_conversion_fb_pixel_complete_registration', 'Pixel CompleteRegistration'],
  ['actions_offsite_conversion_fb_pixel_purchase', 'Pixel Purchase'],
  ['actions_offsite_conversion_fb_pixel_custom', 'Custom pixel conversion (what it tracks is set in Events Manager — confirm it)'],
  ['actions_onsite_conversion_messaging_conversation_started_7d', 'Messaging conversation started'],
  ['leads', 'Platform leads'],
  ['conversions', 'Platform conversions']
];
function outcomeTypeFor(rows) {
  for (const [f] of OUTCOME_TYPES) if (rows.some(r => n(r[f]) > 0)) return f;
  return null;
}
const outcomeLabel = f => (OUTCOME_TYPES.find(([k]) => k === f) || [, 'none recorded'])[1];
function leadsOf(r) { return n(r.actions_lead) || n(r.leads) || 0; }
function clicksOf(r) { return n(r.link_clicks) || n(r.clicks); }

// Unrounded ratios. Anything that COMPARES two periods must use these: a
// change computed from display-rounded values is wrong (a CTR moving 0.47% ->
// 0.31% is -34.5%, but from the rounded 0.5 -> 0.3 it reads -40%).
function rawKpis(rows, { platform, outcomeField } = {}) {
  const spend = sum(rows, 'spend'), impressions = sum(rows, 'impressions'), clicks = sum(rows, 'clicks');
  const linkClicks = sum(rows, 'link_clicks');
  const leads = sum(rows, leadsOf);
  const conversions = sum(rows, 'conversions');
  // outcomeField: the conversion type resolved for this slice. Without one
  // (an aggregate across campaigns), the per-row resolved value is summed.
  const outcome = outcomeField ? sum(rows, outcomeField)
    : (rows.some(r => r._outcome != null) ? sum(rows, '_outcome') : (leads || conversions));
  const cc = linkClicks || clicks;
  const ratio = (a, b) => b ? a / b : null;
  return {
    spend, impressions, clicks, link_clicks: linkClicks, leads, conversions, outcome,
    ctr: ratio(clicks * 100, impressions), link_ctr: linkClicks ? ratio(linkClicks * 100, impressions) : null,
    cpc: ratio(spend, cc), cpm: ratio(spend * 1000, impressions), cpl: ratio(spend, outcome), cvr: ratio(outcome * 100, cc)
  };
}
function kpis(rows, opts = {}) {
  const k = rawKpis(rows, opts);
  return {
    spend: r2(k.spend), impressions: k.impressions, clicks: k.clicks, link_clicks: k.link_clicks,
    leads: k.leads, conversions: k.conversions,
    ctr: r2(k.ctr), link_ctr: r2(k.link_ctr), cpc: r2(k.cpc), cpm: r2(k.cpm), cpl: r2(k.cpl), cvr: r2(k.cvr),
    outcome: k.outcome
  };
}

function paidPlatform(platform, dayRows, campaignTotals, accountTotals, window) {
  const rows = (dayRows || []).map(r => ({ ...r }));
  if (!rows.length && !(accountTotals || []).length) return null;
  // Resolve each campaign's outcome type, then stamp every row with its
  // campaign's outcome value, so ad-set, ad, daily and entry/exit views all
  // count the same thing the campaign does.
  const typeByCampaign = new Map();
  for (const [name, rs] of groupBy(rows, r => r.campaign || '(no campaign name)')) typeByCampaign.set(name, outcomeTypeFor(rs));
  for (const r of rows) { const f = typeByCampaign.get(r.campaign || '(no campaign name)'); r._outcome = f ? n(r[f]) : 0; }
  const total = kpis(rows, { platform });
  const outcomeMix = [...typeByCampaign.values()].reduce((o, f) => { const k = outcomeLabel(f); o[k] = (o[k] || 0) + 1; return o; }, {});
  total.outcome_types = Object.entries(outcomeMix).map(([type, campaigns]) => ({ type, campaigns }));

  // De-duplicated reach / frequency from the period-level pulls.
  const acct = accountTotals && accountTotals.length ? accountTotals : null;
  if (acct) {
    total.reach = sum(acct, 'reach') || null;
    total.frequency = total.reach ? r2(sum(acct, 'impressions') / total.reach) : null;
  }
  const ctByName = new Map((campaignTotals || []).map(r => [r.campaign, r]));

  // Per campaign.
  const campaigns = [...groupBy(rows, r => r.campaign || '(no campaign name)')].map(([name, rs]) => {
    const k = kpis(rs, { platform });
    const dates = rs.map(r => r.date).filter(Boolean).sort();
    const objective = (rs.find(r => r.objective) || {}).objective || '';
    const ct = ctByName.get(name);
    const of = typeByCampaign.get(name);
    return {
      campaign: name, objective, stage: stageOf(objective, name),
      outcome_type: outcomeLabel(of),
      audience: audienceType(name, ...rs.map(r => r.adset_name || r.ad_group_name || '')),
      retargeting: isRetargeting(name, ...rs.map(r => r.adset_name || r.ad_group_name || '')),
      ...k,
      reach: ct ? n(ct.reach) || null : null,
      frequency: ct && n(ct.reach) ? r2(n(ct.impressions) / n(ct.reach)) : null,
      first_date: dates[0] || null, last_date: dates[dates.length - 1] || null,
      active_days: new Set(dates).size,
      spend_share: pct(k.spend, total.spend)
    };
  }).sort((a, b) => b.spend - a.spend);

  // Per ad set / ad group, and per ad.
  const setKey = r => r.adset_name || r.ad_group_name || r.adgroup_name || '';
  const adsets = [...groupBy(rows.filter(setKey), r => `${r.campaign}›${setKey(r)}`)].map(([k, rs]) => ({
    campaign: rs[0].campaign, adset: setKey(rs[0]), audience: audienceType(setKey(rs[0]), rs[0].campaign), retargeting: isRetargeting(setKey(rs[0]), rs[0].campaign), ...kpis(rs, { platform })
  })).sort((a, b) => b.spend - a.spend);
  const ads = [...groupBy(rows.filter(r => r.ad_name), r => `${r.campaign}›${setKey(r)}›${r.ad_name}`)].map(([k, rs]) => ({
    campaign: rs[0].campaign, adset: setKey(rs[0]), ad: rs[0].ad_name, ...kpis(rs, { platform })
  })).sort((a, b) => b.spend - a.spend);

  // Daily series.
  const daily = [...groupBy(rows.filter(r => r.date), r => r.date)].sort((a, b) => a[0] < b[0] ? -1 : 1)
    .map(([date, rs]) => ({ date, ...kpis(rs, { platform }) }));

  // Mixes.
  const mix = key => [...groupBy(campaigns, c => c[key] || 'Unclassified')]
    .map(([k, cs]) => {
      const spend = cs.reduce((s, c) => s + c.spend, 0), outcome = cs.reduce((s, c) => s + c.outcome, 0);
      return { key: k, campaigns: cs.length, spend: r2(spend), spend_share: pct(spend, total.spend), outcome, cpl: r2(div(spend, outcome)) };
    }).sort((a, b) => b.spend - a.spend);

  // Entry vs exit.
  const ee = entryExit(rows, window, platform);

  // Waste and concentration.
  const zeroOutcome = campaigns.filter(c => c.spend > 0 && !c.outcome);
  const top5 = campaigns.slice(0, 5);

  // Fatigue: campaigns whose link CTR fell materially from their own first week to their last.
  const fatigue = campaigns.filter(c => c.active_days >= 14).map(c => {
    const rs = rows.filter(r => r.campaign === c.campaign && r.date);
    const ds = [...new Set(rs.map(r => r.date))].sort();
    const first = rs.filter(r => ds.slice(0, 7).includes(r.date)), last = rs.filter(r => ds.slice(-7).includes(r.date));
    const a = rawKpis(first, { platform }), b = rawKpis(last, { platform });
    const ctrA = a.link_ctr ?? a.ctr, ctrB = b.link_ctr ?? b.ctr;
    return { campaign: c.campaign, ctr_first_week: r2(ctrA), ctr_last_week: r2(ctrB), ctr_change_pct: ctrA ? r1(((ctrB - ctrA) / ctrA) * 100) : null, cpl_first_week: r2(a.cpl), cpl_last_week: r2(b.cpl) };
  }).filter(f => f.ctr_change_pct != null && f.ctr_change_pct <= -20).sort((a, b) => a.ctr_change_pct - b.ctr_change_pct);

  // Day of week.
  const dow = [...groupBy(rows.filter(r => r.date), r => ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][new Date(r.date).getUTCDay()])]
    .map(([d, rs]) => ({ day: d, ...kpis(rs, { platform }) }));

  return {
    platform, total, campaigns, adsets: adsets.slice(0, 40), ads: ads.slice(0, 40),
    worst_ads: ads.filter(a => a.spend > 0).sort((a, b) => (b.cpl ?? Infinity) - (a.cpl ?? Infinity)).slice(0, 10),
    daily, objective_mix: mix('objective'), stage_mix: mix('stage'), targeting_mix: mix('audience'),
    entry_exit: ee,
    zero_outcome_campaigns: zeroOutcome.map(c => ({ campaign: c.campaign, spend: c.spend, clicks: c.clicks, objective: c.objective })),
    zero_outcome_spend: r2(zeroOutcome.reduce((s, c) => s + c.spend, 0)),
    zero_outcome_share: pct(zeroOutcome.reduce((s, c) => s + c.spend, 0), total.spend),
    top5_spend_share: pct(top5.reduce((s, c) => s + c.spend, 0), total.spend),
    top5_outcome_share: pct(top5.reduce((s, c) => s + c.outcome, 0), total.outcome),
    fatigue, day_of_week: dow,
    rows: rows.length
  };
}

function entryExit(rows, window, platform) {
  const dates = [...new Set(rows.map(r => r.date).filter(Boolean))].sort();
  if (dates.length < 6) return null;
  const from = window && window.from ? window.from : dates[0];
  const to = window && window.to ? window.to : dates[dates.length - 1];
  const span = daysBetween(from, to) + 1;
  const w = span >= 42 ? 14 : Math.max(2, Math.floor(span / 3));
  const entryEnd = addDays(from, w - 1), exitStart = addDays(to, -(w - 1));
  const entryRows = rows.filter(r => r.date >= from && r.date <= entryEnd);
  const exitRows = rows.filter(r => r.date >= exitStart && r.date <= to);
  const a = kpis(entryRows, { platform }), b = kpis(exitRows, { platform });
  const ra = rawKpis(entryRows, { platform }), rb = rawKpis(exitRows, { platform });
  const ch = (x, y) => (x == null || y == null || !x) ? null : r1(((y - x) / x) * 100);
  const metrics = ['spend', 'impressions', 'link_clicks', 'outcome', 'ctr', 'link_ctr', 'cpc', 'cpm', 'cpl', 'cvr'];
  return {
    window_days: w, entry: { from, to: entryEnd, ...a }, exit: { from: exitStart, to, ...b },
    change_pct: Object.fromEntries(metrics.map(m => [m, ch(ra[m], rb[m])])),
    per_day: { entry_spend: r2(a.spend / w), exit_spend: r2(b.spend / w), entry_outcome: r1(a.outcome / w), exit_outcome: r1(b.outcome / w) }
  };
}

// ---- GA4 ---------------------------------------------------------------------
function channelOf(source, medium, campaign) {
  const s = low(source), m = low(medium), c = low(campaign);
  if (/(influenc|creator|collab|kol|ambassador|affiliate|ugc|\binfl\b)/.test(`${s} ${m} ${c}`)) return 'Influencer / Affiliate';
  const social = /(facebook|fb|instagram|\big\b|meta|linkedin|twitter|x\.com|t\.co|youtube|tiktok|snapchat|pinterest|whatsapp|threads|reddit|quora)/.test(s);
  const paid = /(cpc|ppc|paid|cpm|cpv|cpa|ads?\b|display|banner|retarget|remarket|social_paid|paidsocial|paid_social)/.test(m);
  if (paid && social) return 'Paid Social';
  if (paid && /(google|bing|yahoo|duckduckgo|search)/.test(s)) return 'Paid Search';
  if (/(display|banner|programmatic|dv360|gdn)/.test(m)) return 'Display';
  if (paid) return 'Paid Other';
  if (m === 'organic') return 'Organic Search';
  if (social) return 'Organic Social';
  if (/(email|e-mail|newsletter|mail)/.test(`${s} ${m}`)) return 'Email';
  if (/(sms|whatsapp)/.test(`${s} ${m}`)) return 'Messaging';
  if (s === '(direct)' || m === '(none)') return 'Direct';
  if (m === 'referral') return 'Referral';
  return 'Other';
}

function ga4(traffic, totals, events, landing) {
  if (!(traffic || []).length && !(totals || []).length) return null;
  const rows = traffic || [];
  const t = (totals && totals.length) ? totals : null;
  const sessions = t ? sum(t, 'sessions') : sum(rows, 'sessions');
  const engaged = t ? sum(t, 'engaged_sessions') : sum(rows, 'engaged_sessions');
  const conv = t ? sum(t, 'conversions') : sum(rows, 'conversions');
  const total = {
    sessions, engaged_sessions: engaged, conversions: conv,
    users: t ? sum(t, 'totalusers') : null, new_users: t ? sum(t, 'newusers') : null,
    users_note: t ? 'de-duplicated by GA4 for the period' : 'not available without the period-level pull (row sums would double-count)',
    engagement_rate: pct(engaged, sessions), site_cvr: pct(conv, sessions)
  };
  // Shares divide by the sum of the rows being split, not by `sessions` above.
  // That total is GA4's own de-duplicated period figure, while each breakdown is
  // summed from date x source rows, and GA4 sessions do not add up exactly across
  // those rows. Measured: channel shares totalled 99.24% (Wagg n Dine) and 101.3%
  // (Komaki) against the period total. The total stays GA4's number; the shares
  // now always sum to 100.
  const rowSessions = sum(rows, 'sessions');
  const agg = (rs) => {
    const s = sum(rs, 'sessions'), e = sum(rs, 'engaged_sessions'), c = sum(rs, 'conversions');
    return { sessions: s, engaged_sessions: e, conversions: c, engagement_rate: pct(e, s), cvr: pct(c, s), share: pct(s, rowSessions || sessions) };
  };
  const withCh = rows.map(r => ({ ...r, channel: channelOf(r.source, r.medium, r.campaign) }));
  const channels = [...groupBy(withCh, r => r.channel)].map(([k, rs]) => ({ channel: k, ...agg(rs) })).sort((a, b) => b.sessions - a.sessions);
  const sourceMedium = [...groupBy(rows, r => `${r.source || '(none)'} / ${r.medium || '(none)'}`)].map(([k, rs]) => ({ source_medium: k, channel: channelOf(rs[0].source, rs[0].medium, rs[0].campaign), ...agg(rs) })).sort((a, b) => b.sessions - a.sessions).slice(0, 30);
  const campaigns = [...groupBy(rows.filter(r => r.campaign && !/^\(not set\)$|^\(direct\)$|^\(organic\)$|^\(referral\)$/i.test(r.campaign)), r => r.campaign)].map(([k, rs]) => ({ campaign: k, channel: channelOf(rs[0].source, rs[0].medium, k), ...agg(rs) })).sort((a, b) => b.sessions - a.sessions).slice(0, 30);
  const daily = [...groupBy(rows.filter(r => r.date), r => r.date)].sort((a, b) => a[0] < b[0] ? -1 : 1).map(([date, rs]) => ({ date, ...agg(rs) }));

  // UTM hygiene: how much paid traffic arrives with no campaign name at all.
  const paid = withCh.filter(r => /^Paid/.test(r.channel));
  const paidNotSet = paid.filter(r => !r.campaign || /\(not set\)/i.test(r.campaign));
  const influencer = withCh.filter(r => r.channel === 'Influencer / Affiliate');
  const influencerBy = [...groupBy(influencer, r => `${r.source || '(none)'} / ${r.medium || '(none)'} / ${r.campaign || '(not set)'}`)]
    .map(([k, rs]) => ({ source_medium_campaign: k, ...agg(rs) })).sort((a, b) => b.sessions - a.sessions);

  // Event funnel.
  const evMap = {};
  for (const e of (events || [])) evMap[low(e.event_name)] = (evMap[low(e.event_name)] || 0) + n(e.event_count);
  const STEPS = ['session_start', 'page_view', 'scroll', 'view_item', 'view_item_list', 'form_start', 'add_to_cart', 'begin_checkout', 'form_submit', 'generate_lead', 'contact', 'click_to_call', 'whatsapp_click', 'purchase', 'sign_up'];
  const eventFunnel = STEPS.filter(s => evMap[s]).map(s => ({ event: s, count: evMap[s] }));
  const topEvents = Object.entries(evMap).sort((a, b) => b[1] - a[1]).slice(0, 25).map(([event, count]) => ({ event, count }));

  // Conversion-SIGNAL events, identified by name. Measured on a real property:
  // GA4 reported 0 key events while form_submit fired 475,303 times and five
  // *_thankyou_page events fired. Zero key events next to real submissions is a
  // TRACKING finding (nothing marked as a key event, or the connector not
  // returning them) — never evidence of zero demand.
  const SIGNAL = /(thank|submit|generate_lead|lead|enquir|inquir|booking|book_|purchase|payment|checkout|register|sign_?up|contact|call|whatsapp|quote|demo|test_?ride)/;
  const NOT_SIGNAL = /(form_start|_start$|view_|click$|^click|scroll|page_view|visit$)/;
  const signals = Object.entries(evMap).filter(([e]) => SIGNAL.test(e) && !NOT_SIGNAL.test(e))
    .sort((a, b) => b[1] - a[1]).map(([event, count]) => ({ event, count }));
  // A thank-you page fires once per completed submission, so those are the
  // cleanest proxy; they are summed only with each other, never with form_submit.
  const thankyou = signals.filter(x => /thank/.test(x.event));
  const proxy = thankyou.length
    ? { basis: `sum of ${thankyou.length} thank-you-page event(s)`, value: thankyou.reduce((s2, x) => s2 + x.count, 0) }
    : (signals[0] ? { basis: `the "${signals[0].event}" event`, value: signals[0].count } : null);
  const keyEventGap = !conv && signals.length
    ? `GA4 reports 0 key events, yet ${signals.length} conversion-type event(s) fired (${signals.slice(0, 4).map(x => `${x.event} ${x.count.toLocaleString()}`).join(', ')}). Either no event is marked as a key event in GA4, or the connector is not returning key events. Conversion measurement is unconfigured or broken — a tracking finding, not zero demand.`
    : null;

  const landingPages = (landing || []).map(r => ({
    landing_page: r.landing_page, sessions: n(r.sessions), engaged_sessions: n(r.engaged_sessions), conversions: n(r.conversions),
    engagement_rate: pct(n(r.engaged_sessions), n(r.sessions)), cvr: pct(n(r.conversions), n(r.sessions))
  })).sort((a, b) => b.sessions - a.sessions).slice(0, 30);

  return {
    total, channels, source_medium: sourceMedium, campaigns, daily,
    utm: { paid_sessions: sum(paid, 'sessions'), paid_sessions_without_campaign: sum(paidNotSet, 'sessions'), paid_not_set_pct: pct(sum(paidNotSet, 'sessions'), sum(paid, 'sessions')) },
    influencer: { sessions: sum(influencer, 'sessions'), conversions: sum(influencer, 'conversions'), engagement_rate: pct(sum(influencer, 'engaged_sessions'), sum(influencer, 'sessions')), cvr: pct(sum(influencer, 'conversions'), sum(influencer, 'sessions')), by: influencerBy.slice(0, 25) },
    event_funnel: eventFunnel, top_events: topEvents, landing_pages: landingPages,
    conversion_signals: signals.slice(0, 20), conversion_proxy: proxy, key_event_gap: keyEventGap,
    paid_social_sessions: sum(withCh.filter(r => r.channel === 'Paid Social'), 'sessions'),
    paid_social_conversions: sum(withCh.filter(r => r.channel === 'Paid Social'), 'conversions')
  };
}

// ---- Search Console ---------------------------------------------------------------
function gsc(daily, queries, pages, brand) {
  if (!(daily || []).length && !(queries || []).length) return null;
  const clicks = sum(daily || queries, 'clicks'), impressions = sum(daily || queries, 'impressions');
  const wpos = (rs) => { const im = sum(rs, 'impressions'); return im ? r1(rs.reduce((s, r) => s + n(r.position) * n(r.impressions), 0) / im) : null; };
  const tokens = low(brand).split(/[^a-z0-9]+/).filter(t => t.length >= 3);
  const isBrand = q => tokens.length && tokens.some(t => low(q).includes(t));
  const qs = (queries || []).map(r => ({ query: r.query, clicks: n(r.clicks), impressions: n(r.impressions), ctr: pct(n(r.clicks), n(r.impressions)), position: r1(n(r.position)) }));
  const brandQ = qs.filter(q => isBrand(q.query)), nonBrand = qs.filter(q => !isBrand(q.query));
  const bucket = (lo, hi) => qs.filter(q => q.position >= lo && q.position < hi);
  return {
    total: { clicks, impressions, ctr: pct(clicks, impressions), avg_position: wpos(daily && daily.length ? daily : queries) },
    daily: (daily || []).map(r => ({ date: r.date, clicks: n(r.clicks), impressions: n(r.impressions), position: r1(n(r.position)) })).sort((a, b) => a.date < b.date ? -1 : 1),
    top_queries: qs.sort((a, b) => b.clicks - a.clicks).slice(0, 30),
    top_pages: (pages || []).map(r => ({ page: r.page, clicks: n(r.clicks), impressions: n(r.impressions), ctr: pct(n(r.clicks), n(r.impressions)), position: r1(n(r.position)) })).sort((a, b) => b.clicks - a.clicks).slice(0, 30),
    brand_split: {
      brand_clicks: sum(brandQ, 'clicks'), nonbrand_clicks: sum(nonBrand, 'clicks'),
      brand_share: pct(sum(brandQ, 'clicks'), sum(qs, 'clicks')), note: `brand = query contains ${tokens.join(' / ') || 'the brand name'}`
    },
    position_buckets: [['1–3', 1, 4], ['4–10', 4, 11], ['11–20', 11, 21], ['21+', 21, 1e9]].map(([label, a, b]) => {
      const rs = bucket(a, b); return { positions: label, queries: rs.length, impressions: sum(rs, 'impressions'), clicks: sum(rs, 'clicks') };
    }),
    // Page-2 queries with real demand — the cheapest organic wins available.
    striking_distance: qs.filter(q => q.position >= 8 && q.position <= 20 && q.impressions >= 100).sort((a, b) => b.impressions - a.impressions).slice(0, 20)
  };
}

// ---- the funnel -------------------------------------------------------------------
function funnel(paid, site) {
  const meta = paid.find(p => p.platform === 'facebook');

  // One media funnel PER PLATFORM. Summed across platforms, the old funnel read
  // reach 3,24,251 (Meta only — Google Ads reports no reach) → clicks 54,027
  // (Meta link clicks + Google Ads clicks) = "16.66%": Google Ads clicks divided
  // by Meta reach, a rate of nothing. Meta alone is 12,637 / 3,24,251 = 3.90%.
  // Each platform now runs on its own counts, from reach where it reports reach,
  // from impressions where it does not; stage-to-stage rates never cross a
  // platform. The site view runs entirely on SESSIONS, so its TOFL → MOFL is
  // the engagement rate.
  const NAME = { facebook: 'Meta Ads', google_ads: 'Google Ads', linkedin: 'LinkedIn Ads', tiktok: 'TikTok Ads', bing: 'Microsoft Ads' };
  const GA4_CHANNEL = { facebook: 'Paid Social', tiktok: 'Paid Social', linkedin: 'Paid Social', google_ads: 'Paid Search', bing: 'Paid Search' };
  const chSessions = name => {
    const c = site && (site.channels || []).find(x => x.channel === name);
    return c ? c.sessions : null;
  };
  const by_platform = paid.map(p => {
    const t = p.total;
    const hasReach = !!t.reach;
    const top = hasReach ? t.reach : t.impressions;
    const click = t.link_clicks || t.clicks;
    const ch = GA4_CHANNEL[p.platform];
    return {
      platform: p.platform, name: NAME[p.platform] || p.platform,
      basis: `${hasReach ? 'reach' : 'impressions'} → ${t.link_clicks ? 'link clicks' : 'clicks'} → outcomes`,
      stages: [
        { stage: hasReach ? 'Unique reach (de-duplicated)' : 'Impressions (no reach reported)', value: top },
        { stage: t.link_clicks ? 'Link clicks' : 'Clicks', value: click },
        ...(ch && site ? [{ stage: `${ch} sessions (GA4)`, value: chSessions(ch) }] : []),
        { stage: 'Platform outcomes', value: t.outcome }
      ].filter(x => x.value != null),
      TOFL: top || null, MOFL: click || null, BOFL: t.outcome || null,
      TOFL_to_MOFL_pct: pct(click, top), MOFL_to_BOFL_pct: pct(t.outcome, click)
    };
  });
  // The primary funnel keeps the old single-funnel fields working: Meta when it
  // is connected (the only platform with de-duplicated reach), else the first.
  const primary = by_platform.find(f => f.platform === 'facebook') || by_platform[0] || null;
  const siteT = site ? site.total.sessions : null;
  const siteM = site ? site.total.engaged_sessions : null, siteB = site ? site.total.conversions : null;
  return {
    media: primary ? primary.stages : [],
    by_platform,
    site: site ? [
      { stage: 'Sessions', value: siteT },
      { stage: 'Engaged sessions', value: siteM },
      { stage: 'Key events', value: siteB }
    ] : [],
    site_proxy: site && site.conversion_proxy ? site.conversion_proxy : null,
    media_rates: {
      platform: primary ? primary.name : null,
      ctr_to_click: primary ? pct(primary.MOFL, paid.find(p => p.platform === primary.platform).total.impressions) : null,
      click_to_session_match: site && meta ? pct(site.paid_social_sessions, meta.total.link_clicks) : null,
      click_to_lead: primary ? primary.MOFL_to_BOFL_pct : null
    },
    stages: {
      media: primary
        ? { platform: primary.name, basis: primary.basis, TOFL: primary.TOFL, MOFL: primary.MOFL, BOFL: primary.BOFL, TOFL_to_MOFL_pct: primary.TOFL_to_MOFL_pct, MOFL_to_BOFL_pct: primary.MOFL_to_BOFL_pct }
        : { TOFL: null, MOFL: null, BOFL: null, TOFL_to_MOFL_pct: null, MOFL_to_BOFL_pct: null },
      site: { TOFL: siteT, MOFL: siteM, BOFL: siteB, TOFL_to_MOFL_pct: pct(siteM, siteT), MOFL_to_BOFL_pct: pct(siteB, siteM) }
    },
    // Two sources can only be compared when they measure the same population.
    // Measured on a real account: GA4 paid-social sessions were 10.6x the Meta
    // link clicks, because the GA4 selection spanned 12 properties and caught
    // paid-social traffic far beyond the one ad account. A click->session
    // "match" of 1,062% is not a finding about the funnel — it is a finding
    // about the account selection, and it is reported as that.
    consistency: (() => {
      const out = [];
      if (meta && site && meta.total.link_clicks && site.paid_social_sessions > meta.total.link_clicks * 1.5)
        out.push(`GA4 paid-social sessions (${Math.round(site.paid_social_sessions).toLocaleString()}) are ${(site.paid_social_sessions / meta.total.link_clicks).toFixed(1)}x the Meta link clicks (${meta.total.link_clicks.toLocaleString()}). GA4 is measuring more than the selected ad account — several properties, or paid social from other ad accounts. The click-to-session match cannot be trusted until the GA4 property and the ad account describe the same traffic.`);
      if (meta && site && meta.total.leads === 0 && meta.total.outcome > 0 && site.total.conversions === 0 && !site.conversion_proxy)
        out.push('Neither the ad platform nor GA4 records a standard lead; outcomes rest on a custom conversion only.');
      return out;
    })(),
    tracking: meta && site ? {
      meta_leads: meta.total.leads, ga4_paid_social_conversions: site.paid_social_conversions,
      lead_capture_gap_pct: meta.total.leads ? pct(meta.total.leads - site.paid_social_conversions, meta.total.leads) : null,
      note: 'Meta leads counted on-platform (lead forms) never reach GA4; a large gap is expected with instant forms and is a finding only for website-conversion campaigns.'
    } : null
  };
}

// ---- budget and targets -------------------------------------------------------------
// "₹12,00,000", "12 lakh", "1.2 cr", "$40k" → a number in the stated currency.
function parseMoney(s) {
  const t = low(s).replace(/,/g, '').trim();
  if (!t) return null;
  const m = t.match(/([\d.]+)\s*(cr|crore|crores|l|lac|lakh|lakhs|k|thousand|m|mn|million)?/);
  if (!m) return null;
  let v = Number(m[1]);
  const u = m[2] || '';
  if (/^(cr|crore)/.test(u)) v *= 1e7; else if (/^(l|lac|lakh)/.test(u)) v *= 1e5;
  else if (/^(k|thousand)/.test(u)) v *= 1e3; else if (/^(m|mn|million)/.test(u)) v *= 1e6;
  return Number.isFinite(v) ? v : null;
}

function budget(plannedText, paid, window, asOf) {
  const planned = parseMoney(plannedText);
  const spent = paid.reduce((s, p) => s + p.total.spend, 0);
  if (!planned) return { planned: null, spent: r2(spent), note: plannedText ? `could not read a number from "${plannedText}"` : 'no planned budget given in the brief' };
  const span = daysBetween(window.from, window.to) + 1;
  const end = asOf && asOf < window.to ? asOf : window.to;
  const elapsed = Math.min(span, daysBetween(window.from, end) + 1);
  const expected = planned * (elapsed / span);
  return {
    planned: r2(planned), spent: r2(spent), utilisation_pct: pct(spent, planned),
    elapsed_days: elapsed, window_days: span, expected_by_now: r2(expected),
    pacing_pct: pct(spent, expected), projected_full_window: r2(elapsed ? spent * (span / elapsed) : null)
  };
}

// Targets come from Agent 2's "KPI targets" table (read from the strategy
// document). Matched to measured actuals by metric name, in code.
const TARGET_KEYS = [
  ['cpl', /\bcpl\b|cost per lead/i], ['cpc', /\bcpc\b|cost per click/i], ['cpm', /\bcpm\b|cost per (1,?000|mille|thousand)/i],
  ['ctr', /\bctr\b|click[- ]through/i], ['cvr', /\bcvr\b|conversion rate|lead rate/i], ['leads', /^leads?\b|number of leads|lead volume|total leads/i],
  ['spend', /spend|budget/i], ['impressions', /impressions/i], ['reach', /\breach\b/i], ['cpa', /\bcpa\b|cost per (acquisition|conversion|sale)/i],
  ['sessions', /sessions|website visits|traffic/i], ['frequency', /frequency/i]
];
const HIGHER_IS_BETTER = new Set(['ctr', 'cvr', 'leads', 'impressions', 'reach', 'sessions']);
function compareTargets(targetRows, actual) {
  const out = [];
  for (const row of targetRows || []) {
    const label = String(row.metric || row[0] || '').trim();
    const raw = String(row.target || row[1] || '').trim();
    if (!label || !raw) continue;
    const hit = TARGET_KEYS.find(([, re]) => re.test(label));
    const key = hit ? hit[0] : null;
    const tv = /%/.test(raw) ? Number(raw.replace(/[^0-9.]/g, '')) : parseMoney(raw);
    const av = key != null ? actual[key] : null;
    let status = 'not measurable';
    let gap = null;
    if (key && tv != null && av != null) {
      gap = r1(((av - tv) / tv) * 100);
      const good = HIGHER_IS_BETTER.has(key) ? av >= tv : av <= tv;
      status = good ? 'ON / BEAT TARGET' : (Math.abs(gap) <= 10 ? 'NEAR TARGET (±10%)' : 'MISSED');
    } else if (key && av == null) status = 'no measured actual';
    out.push({ metric: label, target: raw, measured_key: key, actual: av, gap_pct: gap, status, source: row.source || row[4] || '' });
  }
  return out;
}

// ---- build everything ------------------------------------------------------------
function build({ datasets = {}, window, brand, plannedBudget, competitors = null, leads = null, targets = null, asOf }) {
  const d = k => datasets[k] || [];
  const paid = [];
  const platforms = [['facebook', 'facebook.campaigns', 'facebook.campaign_totals', 'facebook.account_totals'],
    ['google_ads', 'google_ads.campaigns'], ['linkedin', 'linkedin.campaigns'], ['tiktok', 'tiktok.campaigns'], ['bing', 'bing.campaigns']];
  for (const [p, day, ct, at] of platforms) {
    const m = paidPlatform(p, d(day), ct ? d(ct) : null, at ? d(at) : null, window);
    if (m) paid.push(m);
  }
  const site = ga4(d('googleanalytics4.traffic'), d('googleanalytics4.totals'), d('googleanalytics4.events'), d('googleanalytics4.landing'));
  const search = gsc(d('searchconsole.daily'), d('searchconsole.queries'), d('searchconsole.pages'), brand);
  const fun = funnel(paid, site);

  const allSpend = paid.reduce((s, p) => s + p.total.spend, 0);
  const allImpr = paid.reduce((s, p) => s + p.total.impressions, 0);
  const allClicks = paid.reduce((s, p) => s + (p.total.link_clicks || p.total.clicks), 0);
  const allOutcome = paid.reduce((s, p) => s + p.total.outcome, 0);
  const headline = {
    spend: r2(allSpend), impressions: allImpr, reach: paid.reduce((s, p) => s + (p.total.reach || 0), 0) || null,
    clicks: allClicks, leads: allOutcome,
    ctr: pct(allClicks, allImpr), cpc: r2(div(allSpend, allClicks)), cpm: r2(div(allSpend * 1000, allImpr)),
    cpl: r2(div(allSpend, allOutcome)), cvr: pct(allOutcome, allClicks),
    sessions: site ? site.total.sessions : null, engagement_rate: site ? site.total.engagement_rate : null,
    conversions: site ? site.total.conversions : null, site_cvr: site ? site.total.site_cvr : null,
    organic_clicks: search ? search.total.clicks : null
  };
  const actualForTargets = {
    cpl: headline.cpl, cpc: headline.cpc, cpm: headline.cpm, ctr: headline.ctr, cvr: headline.cvr, leads: headline.leads,
    spend: headline.spend, impressions: headline.impressions, reach: headline.reach, cpa: headline.cpl,
    sessions: headline.sessions, frequency: (paid.find(p => p.platform === 'facebook') || { total: {} }).total.frequency ?? null
  };
  return {
    window, brand, built_at: new Date().toISOString(),
    headline, paid, site, search, funnel: fun,
    budget: budget(plannedBudget, paid, window, asOf || new Date().toISOString().slice(0, 10)),
    targets: targets ? compareTargets(targets, actualForTargets) : null,
    actual_for_targets: actualForTargets,
    competitors, leads,
    definitions: DEFINITIONS
  };
}

// ---- Google vs Meta ------------------------------------------------------------
// The same visit and the same conversion, counted twice: once by Meta when the ad
// is clicked, once by GA4 when the visitor lands. The gap between the two is a
// finding in itself — measured on real accounts:
//   Wagg n Dine: 12,637 Meta link clicks, 39 GA4 Paid Social sessions, 5,782
//     Organic Social sessions. Meta traffic arriving untagged.
//   Komaki: 357,118 link clicks, 433,300 Paid Social sessions — GA4 counting
//     more visits than Meta ever sent.
// Neither was visible while Meta and GA4 figures sat in one unlabelled strip.
//
// Only like is compared with like: Meta link clicks against GA4 PAID SOCIAL
// sessions (never total sessions, which include organic and direct), and Meta
// outcomes against Paid Social key events.
//
// ponytail: the verdict bands are a heuristic — sessions normally land at
// roughly 60–100% of link clicks. They label a gap; they do not diagnose it.
// Tune CLICK_BANDS if a client's landing pages legitimately behave otherwise.
const CLICK_BANDS = { broken: 0.30, lossy: 0.70, over: 1.15 };

function comparePlatforms(s) {
  const meta = (s.paid || []).find(p => p.platform === 'facebook');
  const g = s.site;
  if (!meta || !g) {
    return { available: false,
      reason: !meta ? 'Meta Ads is not connected for this brief.' : 'GA4 is not connected for this brief.' };
  }
  const ch = name => (g.channels || []).find(c => c.channel === name) || { sessions: 0, conversions: 0 };
  const ratio = (a, b) => (b > 0 ? Math.round((a / b) * 1000) / 1000 : null);
  const pct = (a, b) => (b > 0 ? Math.round((a / b) * 10000) / 100 : null);

  const clicks = meta.total.link_clicks || 0;
  const paidSocial = ch('Paid Social');
  const organicSocial = ch('Organic Social');
  const outcomes = meta.total.outcome || 0;
  const keyEvents = paidSocial.conversions || 0;

  const rows = [];

  // 1. Clicks that became site visits.
  const vr = ratio(paidSocial.sessions, clicks);
  // Meta-sourced sessions GA4 filed as organic. On Wagg n Dine the ads WERE
  // tagged — "ig / WnD-Traffic-Sec-Aud", "fb / WnD-Traffic-Sec-Aud" — but with
  // the audience name as utm_medium instead of a paid medium, so GA4 read them as
  // organic. Name the actual medium rather than guessing the tags are missing.
  const misfiled = (g.source_medium || [])
    .filter(r => r.channel === 'Organic Social')
    .map(r => { const [src, ...m] = String(r.source_medium || '').split(' / '); return { src: src.trim(), medium: m.join(' / ').trim(), sessions: r.sessions || 0 }; })
    .filter(r => /^(fb|ig|facebook|instagram|meta|an|msg)$/i.test(r.src) && r.medium && !/^(\(none\)|\(not set\)|referral|social)$/i.test(r.medium));
  const misfiledSessions = misfiled.reduce((a, r) => a + r.sessions, 0);
  const media = [...new Set(misfiled.map(r => r.medium))].slice(0, 2);

  let visits;
  if (!clicks) visits = { verdict: 'none', note: 'Meta recorded no link clicks in this window.' };
  else if (vr < CLICK_BANDS.broken) {
    visits = { verdict: 'broken',
      note: `Only ${pct(paidSocial.sessions, clicks)}% of Meta link clicks arrive as Paid Social in GA4.` +
        (misfiledSessions
          ? ` ${misfiledSessions.toLocaleString('en-IN')} sessions from fb/ig arrive tagged utm_medium "${media.join('", "')}" — the audience name, not a paid medium such as "paid_social" or "cpc" — so GA4 files Meta ad traffic as Organic Social. The tags exist; the medium value is wrong.`
          : organicSocial.sessions > clicks * 0.1
            ? ` GA4 shows ${organicSocial.sessions.toLocaleString('en-IN')} Organic Social sessions — Meta traffic is likely arriving without a paid utm_medium and being filed as organic.`
            : ' Check UTM tagging on the ads and whether the landing page loads before visitors leave.') };
  } else if (vr < CLICK_BANDS.lossy) {
    visits = { verdict: 'lossy', note: `${pct(paidSocial.sessions, clicks)}% of clicks become visits — more drop-off than usual between the click and the page loading.` };
  } else if (vr <= CLICK_BANDS.over) {
    visits = { verdict: 'aligned', note: `${pct(paidSocial.sessions, clicks)}% of clicks become visits — within the normal range.` };
  } else {
    visits = { verdict: 'over',
      note: `GA4 records ${vr.toFixed(2)}× as many Paid Social sessions as Meta sent clicks. Traffic from other sources is being tagged as paid social, or several GA4 properties are being counted together — the two cannot be reconciled as-is.` };
  }
  rows.push({ key: 'visits', measure: 'Clicks → site visits',
    meta_label: 'Link clicks', meta: clicks,
    google_label: 'Paid Social sessions', google: paidSocial.sessions,
    difference: paidSocial.sessions - clicks, ratio: vr, ...visits });

  // 2. Conversions.
  let conv;
  if (!outcomes && !keyEvents) conv = { verdict: 'none', note: 'Neither platform recorded a conversion.' };
  else if (!g.total.conversions) {
    conv = { verdict: 'unmeasured',
      note: 'GA4 key events read zero for the whole property, so GA4 cannot confirm any Meta conversion. See the tracking finding.' };
  } else {
    const cr = ratio(keyEvents, outcomes);
    conv = { verdict: cr === null ? 'none' : (cr < 0.5 ? 'broken' : cr > 1.5 ? 'over' : 'aligned'),
      note: cr === null ? 'Meta recorded no outcomes.'
        : `GA4 confirms ${pct(keyEvents, outcomes)}% of the conversions Meta claims. Meta counts view-through and cross-device conversions GA4 cannot see, so some gap is expected.` };
  }
  rows.push({ key: 'conversions', measure: 'Conversions',
    meta_label: 'Outcomes', meta: outcomes,
    google_label: 'Paid Social key events', google: keyEvents,
    difference: keyEvents - outcomes, ratio: ratio(keyEvents, outcomes), ...conv });

  // 3. Conversion rate, each on its own base.
  const metaCvr = meta.total.cvr;
  const gaCvr = pct(keyEvents, paidSocial.sessions);
  rows.push({ key: 'cvr', measure: 'Conversion rate',
    meta_label: 'Outcomes ÷ clicks', meta: metaCvr,
    google_label: 'Key events ÷ sessions', google: gaCvr,
    difference: gaCvr === null || metaCvr == null ? null : Math.round((gaCvr - metaCvr) * 100) / 100,
    ratio: null, percent: true,
    verdict: conv.verdict === 'unmeasured' ? 'unmeasured' : 'info',
    note: 'Different bases — a click is not a session — so compare the direction, not the digits.' });

  // Google traffic Meta cannot see at all — context, not a comparison.
  const google_only = [ch('Paid Search'), ch('Organic Search')]
    .map((c, i) => ({ channel: i ? 'Organic Search' : 'Paid Search', sessions: c.sessions || 0, key_events: c.conversions || 0 }))
    .filter(c => c.sessions);

  return { available: true, rows, google_only,
    worst: rows.find(r => r.verdict === 'broken' || r.verdict === 'over') || null };
}

// ---- What the numbers say: the ranked action plan ------------------------------
// The dashboard had every number and explained none of them. On Wagg n Dine
// (1–16 Sep) the top of the page showed two pale findings, while ₹1,98,189 of a
// ₹2,50,000 plan sat unspent, Google Ads cost ₹5,157 an outcome against Meta's
// ₹93.92, and one campaign produced 92% of Meta's leads — all in tables lower
// down. Each item here is: the amount at stake, the evidence, the fix, and — only
// where the arithmetic is defensible — an ESTIMATE of the effect, labelled so.
//
// Rules, not prose: every figure is computed here from the snapshot, so the
// dashboard, the agents and the export quote the same numbers.
//
// ponytail: fixed thresholds (80% budget use, 3x cost gap, 5 outcomes to judge a
// campaign). They decide what is worth surfacing, not what is true; tune here.
const PLAN = { budgetUse: 80, costGap: 3, minOutcomes: 5 };
const NAMES = { facebook: 'Meta Ads', google_ads: 'Google Ads', linkedin: 'LinkedIn Ads', tiktok: 'TikTok Ads', bing: 'Microsoft Ads' };
// Traffic / awareness campaigns are bought for clicks or reach, not leads; judging
// them on cost per lead would call every one of them a failure.
const NOT_FOR_LEADS = /traffic|link_clicks|reach|awareness|video|youtube|engagement|brand|(^|[-_ ])BA[-_ ]/i;
const isAwareness = c => /reach|awareness|video|youtube|brand|(^|[-_ ])BA[-_ ]/i.test(`${c.objective || ''} ${c.campaign || ''}`);
const isTraffic = c => /traffic|link_clicks/i.test(`${c.objective || ''} ${c.campaign || ''}`);
// Long campaign lists are unreadable as evidence: the top three by spend, then a count.
const topThree = (cs, fmt) => {
  const sorted = [...cs].sort((a, b) => (b.spend || 0) - (a.spend || 0));
  return sorted.slice(0, 3).map(fmt).join(' · ') + (sorted.length > 3 ? ` · +${sorted.length - 3} more` : '');
};

function actionPlan(s) {
  // Whole rupees for budgets, paise for unit costs — a ₹1.09 click is not "₹1".
  const inr = v => '₹' + (Math.abs(v) < 100 ? Number(v).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) : Math.round(v).toLocaleString('en-IN'));
  const share = (a, b2) => Math.round(pct(a, b2) || 0);
  const num = v => Math.round(v).toLocaleString('en-IN');
  const items = [];
  const paid = s.paid || [];

  // 1. Budget left unspent.
  const b = s.budget || {};
  if (b.planned && b.utilisation_pct != null && b.utilisation_pct < PLAN.budgetUse) {
    const left = b.planned - b.spent;
    const over = b.elapsed_days >= b.window_days;
    items.push({ area: 'Budget', stake: left, severity: 'high',
      headline: `${inr(left)} of the ${inr(b.planned)} plan ${over ? 'was never spent' : 'is unspent'}`,
      evidence: `${inr(b.spent)} spent — ${b.utilisation_pct}% of plan — with ${b.elapsed_days} of ${b.window_days} days gone${over ? '. The window has closed.' : `; pacing ${b.pacing_pct}%.`}`,
      fix: over ? 'Confirm whether the plan was cut or delivery failed; if the budget still stands, carry it into the next window on the best-performing campaign below.'
                : 'Raise daily budgets on the campaign with the lowest cost per lead; the window will close under-delivered at this pace.' });
  }

  // 2. Platforms buying outcomes at very different prices.
  const withOut = paid.filter(p => p.total.outcome >= 1 && p.total.spend > 0);
  if (withOut.length > 1) {
    const sorted = [...withOut].sort((a, b2) => a.total.cpl - b2.total.cpl);
    const cheap = sorted[0], dear = sorted[sorted.length - 1];
    const gap = dear.total.cpl / cheap.total.cpl;
    if (gap >= PLAN.costGap) {
      const est = Math.round(dear.total.spend / cheap.total.cpl);
      items.push({ area: NAMES[dear.platform] || dear.platform, stake: dear.total.spend, severity: 'high',
        headline: `${NAMES[dear.platform] || dear.platform} costs ${Math.round(gap)}× more per outcome than ${NAMES[cheap.platform] || cheap.platform}`,
        evidence: `${NAMES[dear.platform] || dear.platform}: ${inr(dear.total.spend)} → ${num(dear.total.outcome)} outcomes (${inr(dear.total.cpl)} each). ${NAMES[cheap.platform] || cheap.platform}: ${inr(cheap.total.spend)} → ${num(cheap.total.outcome)} (${inr(cheap.total.cpl)} each).`,
        fix: `Check that ${NAMES[dear.platform] || dear.platform} is counting real leads before judging it; then move budget from its zero-outcome lead campaigns to the ${NAMES[cheap.platform] || cheap.platform} lead campaigns.`,
        impact: { value: est, label: `≈${num(est)} outcomes for the same ${inr(dear.total.spend)} at the ${NAMES[cheap.platform] || cheap.platform} cost per outcome`, basis: 'ESTIMATE — assumes that cost per outcome holds at higher spend; it usually rises.' } });
    }
  }

  // 3. Lead campaigns that produced nothing; awareness spend reported on its own terms.
  const ga4Prov = (s.provenance || []).find(x => x.source === 'GA4');
  const ga4Auto = ga4Prov && /auto-matched/i.test(ga4Prov.detail || '');
  for (const p of paid) {
    const P = NAMES[p.platform] || p.platform;
    const cs = (p.campaigns || []).filter(c => c.spend > 0 && !c.outcome);
    const dead = cs.filter(c => !isAwareness(c) && !isTraffic(c));
    const deadSpend = dead.reduce((a, c) => a + c.spend, 0);
    // Material only: ₹360 on a ₹40-lakh account is not a problem worth ranking.
    if (deadSpend >= 1000 && share(deadSpend, p.total.spend) >= 1) {
      items.push({ area: P, stake: deadSpend, severity: 'high',
        headline: `${inr(deadSpend)} on ${P} lead campaigns produced no outcome`,
        evidence: topThree(dead, c => `${c.campaign}: ${inr(c.spend)}`) + ` — ${share(deadSpend, p.total.spend)}% of ${P} spend, 0 outcomes.`,
        fix: 'Pause them, or check their conversion setup: a lead campaign with spend and no recorded lead is either failing or not reporting.' });
    }
    const aware = cs.filter(isAwareness);
    const awareSpend = aware.reduce((a, c) => a + c.spend, 0);
    if (awareSpend > 0 && share(awareSpend, p.total.spend) >= 10) {
      const imp = aware.reduce((a, c) => a + (c.impressions || 0), 0);
      items.push({ area: P, stake: awareSpend, severity: 'info',
        headline: `${inr(awareSpend)} on ${P} awareness / video — not built for leads`,
        evidence: topThree(aware, c => `${c.campaign}: ${inr(c.spend)}`) + ` — ${share(awareSpend, p.total.spend)}% of ${P} spend, ${num(imp)} impressions${imp ? ` at ${inr(awareSpend / imp * 1000)} CPM` : ''}, 0 leads (expected for this objective).`,
        fix: 'Judge it on reach, view rate and CPM, not leads. If the goal is leads, move this budget to a lead campaign.' });
    }
  }

  // 4. Where the results actually come from: scale the best, fix what cannot be seen.
  for (const p of paid) {
    const P = NAMES[p.platform] || p.platform;
    const lead = (p.campaigns || []).filter(c => c.outcome >= PLAN.minOutcomes && c.spend > 0 && !isAwareness(c) && !isTraffic(c));
    if (lead.length && p.total.outcome) {
      const best = [...lead].sort((a, c) => a.cpl - c.cpl)[0];
      const outShare = share(best.outcome, p.total.outcome), spendShare = share(best.spend, p.total.spend);
      if (outShare >= spendShare + 20) {
        items.push({ area: P, stake: best.spend, severity: 'opportunity',
          headline: `${best.campaign} delivers ${outShare}% of ${P} results on ${spendShare}% of its spend`,
          evidence: `${inr(best.spend)} → ${num(best.outcome)} outcomes at ${inr(best.cpl)} each, against ${inr(p.total.cpl)} for ${P} as a whole.`,
          fix: 'Scale it in steps of 20–30% a week while its cost per outcome holds, funded from the campaigns flagged above.' });
      }
    }
    // Traffic bought for clicks the site cannot see.
    const traffic = (p.campaigns || []).filter(c => isTraffic(c) && c.spend > 0);
    const cmp = s.platform_compare;
    if (p.platform === 'facebook' && traffic.length && cmp && cmp.available) {
      const v = cmp.rows.find(r => r.key === 'visits');
      if (v && (v.verdict === 'broken' || v.verdict === 'lossy')) {
        const t = traffic.reduce((a, c) => ({ spend: a.spend + c.spend, clicks: a.clicks + (c.link_clicks || 0) }), { spend: 0, clicks: 0 });
        const utm = (v.note.match(/[\d,]+ sessions from fb\/ig arrive tagged utm_medium [^—]+/) || [])[0];
        const nAcc = (s.windsor_accounts_used && (s.windsor_accounts_used.facebook || []).length) || 0;
        items.push({ area: P, stake: t.spend, severity: 'high',
          headline: `${inr(t.spend)} of traffic campaigns bought ${num(t.clicks)} clicks the site cannot attribute`,
          evidence: `${traffic.length} traffic campaign${traffic.length > 1 ? 's' : ''} (${topThree(traffic, c => c.campaign)}): ${num(t.clicks)} link clicks at ${inr(t.spend / Math.max(t.clicks, 1))} each. GA4 shows ${num(v.google)} Paid Social sessions against ${num(v.meta)} Meta link clicks.` +
            (utm ? ` ${utm.trim()} instead of a paid medium, so GA4 files them as Organic Social.` : '') +
            (ga4Auto ? ` GA4 here is one auto-matched property against ${nAcc > 1 ? nAcc + ' ad accounts' : 'the ad account'}, so the size of the gap is uncertain — the utm_medium problem is not.` : ''),
          fix: 'Set utm_medium=paid_social on every Meta ad (keep the audience name in utm_content), then judge these campaigns on the sessions and engagement they deliver.' });
      }
    }
  }

  // 5. Conversions happening but not counted.
  const g = s.site;
  if (g && g.key_event_gap && g.conversion_proxy) {
    const ev = (g.conversion_signals || [])[0];
    items.push({ area: 'Measurement', stake: null, severity: 'high',
      headline: `${num(g.conversion_proxy.value)} form completions are not counted as conversions`,
      evidence: `GA4 key events: 0. Conversion events that did fire: ${(g.conversion_signals || []).slice(0, 3).map(x => `${x.event} ${num(x.count)}`).join(', ')}.`,
      fix: `In GA4 → Admin → Events, mark "${ev ? ev.event : 'the thank-you event'}" as a key event, then import it into Google Ads as a conversion so bidding optimises to real leads.`,
      impact: { value: g.conversion_proxy.value, label: `${num(g.conversion_proxy.value)} conversions a window become visible to GA4 and to ad bidding`, basis: `MEASURED — ${g.conversion_proxy.basis}.` } });
  }

  // 6. What cannot be judged at all.
  const blind = [];
  if (!(s.search && s.search.total)) blind.push('organic search (Search Console not readable)');
  if (!(s.leads && s.leads.ok)) blind.push('lead quality (no lead file attached)');
  if (!(s.targets && s.targets.length)) blind.push('performance against plan (no KPI targets from a strategy document)');
  if (blind.length) {
    items.push({ area: 'Coverage', stake: null, severity: 'info',
      headline: `${blind.length} part${blind.length > 1 ? 's' : ''} of the audit cannot be measured`,
      evidence: blind.join(' · ') + '.',
      fix: 'Connect Search Console with a Full user, attach the CRM lead export, and attach the strategy document so targets can be checked.' });
  }

  // Rank: high-severity by rupees at stake, then opportunities, then the rest.
  const order = { high: 0, opportunity: 1, info: 2 };
  items.sort((a, c) => (order[a.severity] - order[c.severity]) || ((c.stake || 0) - (a.stake || 0)));
  return items.map((it, i) => ({ rank: i + 1, ...it }));
}

module.exports = { build, kpis, rawKpis, audienceType, OUTCOME_TYPES, outcomeTypeFor, stageOf, isRetargeting, channelOf, parseMoney, compareTargets, comparePlatforms, funnel, actionPlan, DEFINITIONS, entryExit };
