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
  const agg = (rs) => {
    const s = sum(rs, 'sessions'), e = sum(rs, 'engaged_sessions'), c = sum(rs, 'conversions');
    return { sessions: s, engaged_sessions: e, conversions: c, engagement_rate: pct(e, s), cvr: pct(c, s), share: pct(s, sessions) };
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
  const allPaid = paid.reduce((o, p) => {
    o.spend += p.total.spend; o.impressions += p.total.impressions; o.clicks += (p.total.link_clicks || p.total.clicks); o.outcome += p.total.outcome;
    if (p.total.reach) o.reach += p.total.reach;
    return o;
  }, { spend: 0, impressions: 0, clicks: 0, outcome: 0, reach: 0 });

  // Every stage-to-stage rate must compare like with like. The media view runs
  // on PEOPLE then ACTIONS (reach → link clicks → sessions → outcomes); impressions
  // are left out of the bars because impressions → reach is just 1/frequency. The
  // site view runs entirely on SESSIONS, so TOFL → MOFL is the engagement rate
  // rather than engaged sessions divided by users, which mixed two units.
  const media = [
    allPaid.reach ? { stage: 'Unique reach (de-duplicated)', value: allPaid.reach } : { stage: 'Impressions (no de-duplicated reach)', value: allPaid.impressions },
    { stage: 'Link clicks', value: allPaid.clicks },
    { stage: 'Paid-social sessions (GA4)', value: site ? site.paid_social_sessions : null },
    { stage: 'Platform outcomes', value: allPaid.outcome }
  ];
  const tofl = allPaid.reach || null, mofl = allPaid.clicks || null, bofl = allPaid.outcome || null;
  const siteT = site ? site.total.sessions : null;
  const siteM = site ? site.total.engaged_sessions : null, siteB = site ? site.total.conversions : null;
  return {
    media: media.filter(x => x.value != null),
    site: site ? [
      { stage: 'Sessions', value: siteT },
      { stage: 'Engaged sessions', value: siteM },
      { stage: 'Key events', value: siteB }
    ] : [],
    site_proxy: site && site.conversion_proxy ? site.conversion_proxy : null,
    media_rates: {
      ctr_to_click: pct(allPaid.clicks, allPaid.impressions),
      click_to_session_match: site && meta ? pct(site.paid_social_sessions, meta.total.link_clicks) : null,
      click_to_lead: pct(allPaid.outcome, allPaid.clicks)
    },
    stages: {
      media: { TOFL: tofl, MOFL: mofl, BOFL: bofl, TOFL_to_MOFL_pct: pct(mofl, tofl), MOFL_to_BOFL_pct: pct(bofl, mofl) },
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

module.exports = { build, kpis, rawKpis, audienceType, OUTCOME_TYPES, outcomeTypeFor, stageOf, isRetargeting, channelOf, parseMoney, compareTargets, DEFINITIONS, entryExit };
