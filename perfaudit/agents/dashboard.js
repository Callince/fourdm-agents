// The measured dashboard as exportable content — the same numbers the in-app
// dashboard shows, as document blocks (docx / pptx / pdf) and as spreadsheet
// sheets (xlsx). One definition of every table, used by both, so a downloaded
// file can never disagree with the screen.
const f = v => v == null ? '—' : (typeof v === 'number' ? v.toLocaleString('en-IN', { maximumFractionDigits: 2 }) : String(v));
const pc = v => v == null ? '—' : `${f(v)}%`;

// Each table: { id, title, sheet, columns: [[label, key|fn]], rows }
function tables(s) {
  if (!s) return [];
  const T = [];
  const add = (id, title, sheet, columns, rows, limit = 40) => {
    if (rows && rows.length) T.push({ id, title, sheet, columns: columns.map(c => c[0]), rows: rows.slice(0, limit).map(r => columns.map(([, k]) => typeof k === 'function' ? k(r) : f(r[k]))) });
  };
  const h = s.headline || {};
  // With several paid platforms, click-based rows (link clicks, CTR, CPC, CVR)
  // and reach do not add up — Meta counts link clicks, Google Ads counts clicks,
  // and only Meta reports reach. They were shown summed as "Link clicks".
  // Per-platform figures follow in each platform's own section.
  const multi = (s.paid || []).length > 1;
  add('headline', multi ? `Headline KPIs — all ${(s.paid || []).length} paid platforms combined` : 'Headline KPIs', 'Dashboard', [['Metric', 'm'], ['Value', 'v']], [
    ['Spend', f(h.spend)], ['Impressions', f(h.impressions)],
    ...(multi ? [] : [['Unique reach', f(h.reach)], ['Link clicks', f(h.clicks)]]),
    ['Platform outcomes (leads / conversions)', f(h.leads)],
    ...(multi ? [] : [['CTR', pc(h.ctr)], ['CPC', f(h.cpc)]]),
    ['CPM', f(h.cpm)], ['Cost per outcome (CPL)', f(h.cpl)],
    ...(multi ? [['Clicks, reach, CTR, CPC', 'Counted differently by each platform — see each platform section']] : [['Click → outcome CVR', pc(h.cvr)]]),
    ['Site sessions', f(h.sessions)],
    ['Engagement rate', pc(h.engagement_rate)], ['GA4 key events', f(h.conversions)], ['Organic search clicks', f(h.organic_clicks)]
  ].map(([m, v]) => ({ m, v })));
  if ((s.action_plan || []).length) add('action_plan', 'What the numbers say — ranked by money at stake', 'Action plan',
    [['#', 'n'], ['Area', 'a'], ['What the numbers show', 'h'], ['Evidence', 'e'], ['Fix', 'f'], ['Impact', 'i']],
    s.action_plan.map(it => ({ n: it.rank, a: it.area, h: it.headline, e: it.evidence, f: it.fix,
      i: it.impact ? `${it.impact.label} (${it.impact.basis})` : '' })));
  add('provenance', 'Data provenance — where every source came from', 'Dashboard', [['Source', 'source'], ['Read via', 'via'], ['Detail', 'detail']], s.provenance || []);
  const fn = s.funnel;
  if (fn) {
    const m = fn.stages.media, st = fn.stages.site;
    add('funnel', 'Funnel — TOFL → MOFL → BOFL', 'Dashboard', [['View', 'v'], ['TOFL', 'a'], ['MOFL', 'b'], ['BOFL', 'c'], ['TOFL→MOFL', 'd'], ['MOFL→BOFL', 'e']], [
      ...((fn.by_platform && fn.by_platform.length ? fn.by_platform : [{ name: 'Media', basis: 'reach → link clicks → outcomes', ...m }]).map(x =>
        ({ v: `${x.name} (${x.basis})`, a: f(x.TOFL), b: f(x.MOFL), c: f(x.BOFL), d: pc(x.TOFL_to_MOFL_pct), e: pc(x.MOFL_to_BOFL_pct) }))),
      { v: 'Site (sessions → engaged sessions → key events)', a: f(st.TOFL), b: f(st.MOFL), c: f(st.BOFL), d: pc(st.TOFL_to_MOFL_pct), e: pc(st.MOFL_to_BOFL_pct) }
    ]);
  }
  if (fn && fn.consistency && fn.consistency.length) add('consistency', 'Data consistency warnings', 'Dashboard', [['Warning', 'w']], fn.consistency.map(w => ({ w })));
  const b = s.budget || {};
  add('budget', 'Actual vs budgeted', 'Dashboard', [['Line', 'm'], ['Value', 'v']], b.planned ? [
    ['Planned', f(b.planned)], ['Spent', f(b.spent)], ['Utilisation', pc(b.utilisation_pct)], ['Days elapsed', `${b.elapsed_days} / ${b.window_days}`],
    ['Expected by now', f(b.expected_by_now)], ['Pacing', pc(b.pacing_pct)], ['Projected for the window', f(b.projected_full_window)]
  ].map(([m, v]) => ({ m, v })) : [{ m: 'Spent', v: f(b.spent) }, { m: 'Planned', v: b.note || '—' }]);
  add('targets', 'Actual vs target (targets from the strategy document)', 'Dashboard',
    [['KPI', 'metric'], ['Target', 'target'], ['Actual', 'actual'], ['Gap %', r => pc(r.gap_pct)], ['Status', 'status'], ['Where in document', 'source']], s.targets || []);

  for (const p of s.paid || []) {
    const P = p.platform.toUpperCase();
    // Google Ads reports clicks, not link clicks — a "Link clicks" column of zeros
    // beside its CTR and CPC read as though no one clicked.
    const clickCol = p.total.link_clicks ? ['Link clicks', 'link_clicks'] : ['Clicks', 'clicks'];
    add(`camp_${p.platform}`, `${P} — campaigns`, `${P.slice(0, 8)} campaigns`, [['Campaign', 'campaign'], ['Objective', 'objective'], ['Stage', 'stage'], ['Audience', 'audience'], ['Spend', 'spend'], ['Share %', 'spend_share'], ['Impr.', 'impressions'], ['Reach', 'reach'], ['Freq.', 'frequency'], clickCol, ['Outcomes', 'outcome'], ['Outcome type', 'outcome_type'], ['CTR %', 'ctr'], ['CPC', 'cpc'], ['CPM', 'cpm'], ['Cost / outcome', 'cpl'], ['CVR %', 'cvr']], p.campaigns);
    add(`adset_${p.platform}`, `${P} — ad sets`, `${P.slice(0, 8)} ad sets`, [['Campaign', 'campaign'], ['Ad set', 'adset'], ['Audience', 'audience'], ['Spend', 'spend'], clickCol, ['Outcomes', 'outcome'], ['CTR %', 'ctr'], ['CPC', 'cpc'], ['Cost / outcome', 'cpl']], p.adsets);
    add(`ads_${p.platform}`, `${P} — ads`, `${P.slice(0, 8)} ads`, [['Ad', 'ad'], ['Ad set', 'adset'], ['Spend', 'spend'], clickCol, ['Outcomes', 'outcome'], ['CTR %', 'ctr'], ['Cost / outcome', 'cpl']], p.ads);
    add(`stage_${p.platform}`, `${P} — spend by funnel stage`, `${P.slice(0, 8)} mix`, [['Stage', 'key'], ['Campaigns', 'campaigns'], ['Spend', 'spend'], ['Share %', 'spend_share'], ['Outcomes', 'outcome'], ['Cost / outcome', 'cpl']], p.stage_mix);
    add(`aud_${p.platform}`, `${P} — spend by audience type`, `${P.slice(0, 8)} mix`, [['Audience type', 'key'], ['Campaigns', 'campaigns'], ['Spend', 'spend'], ['Share %', 'spend_share'], ['Outcomes', 'outcome'], ['Cost / outcome', 'cpl']], p.targeting_mix);
    if (p.entry_exit) {
      const e = p.entry_exit;
      add(`ee_${p.platform}`, `${P} — Entry vs Exit (${e.window_days}-day windows)`, `${P.slice(0, 8)} entry-exit`, [['Metric', 'm'], ['Entry', 'a'], ['Exit', 'b'], ['Change', 'c']],
        ['cpc', 'cpm', 'cpl', 'ctr', 'link_ctr', 'cvr'].map(k => ({ m: k.toUpperCase().replace('_', ' '), a: /ctr|cvr/.test(k) ? pc(e.entry[k]) : f(e.entry[k]), b: /ctr|cvr/.test(k) ? pc(e.exit[k]) : f(e.exit[k]), c: pc(e.change_pct[k]) })));
    }
    add(`daily_${p.platform}`, `${P} — daily`, `${P.slice(0, 8)} daily`, [['Date', 'date'], ['Spend', 'spend'], ['Impr.', 'impressions'], clickCol, ['Outcomes', 'outcome'], ['CTR %', 'ctr'], ['CPC', 'cpc'], ['Cost / outcome', 'cpl']], p.daily, 400);
    add(`waste_${p.platform}`, `${P} — campaigns that spent with zero outcomes`, `${P.slice(0, 8)} mix`, [['Campaign', 'campaign'], ['Objective', 'objective'], ['Spend', 'spend'], ['Clicks', 'clicks']], p.zero_outcome_campaigns);
    add(`fatigue_${p.platform}`, `${P} — creative fatigue (link CTR down ≥20%)`, `${P.slice(0, 8)} mix`, [['Campaign', 'campaign'], ['CTR week 1 %', 'ctr_first_week'], ['CTR last week %', 'ctr_last_week'], ['Change %', 'ctr_change_pct'], ['CPL week 1', 'cpl_first_week'], ['CPL last week', 'cpl_last_week']], p.fatigue);
  }
  const g = s.site;
  if (g) {
    add('ga4_total', 'GA4 — site totals', 'GA4', [['Metric', 'm'], ['Value', 'v']], [
      ['Sessions', f(g.total.sessions)], ['Users (de-duplicated)', f(g.total.users)], ['New users', f(g.total.new_users)], ['Engaged sessions', f(g.total.engaged_sessions)],
      ['Engagement rate', pc(g.total.engagement_rate)], ['Key events', f(g.total.conversions)], ['Site CVR', pc(g.total.site_cvr)],
      ['Paid sessions without a campaign name', `${f(g.utm.paid_sessions_without_campaign)} (${pc(g.utm.paid_not_set_pct)})`],
      ...(g.conversion_proxy ? [['Conversion proxy', `${f(g.conversion_proxy.value)} — ${g.conversion_proxy.basis}`]] : []),
      ...(g.key_event_gap ? [['⚠ Tracking finding', g.key_event_gap]] : [])
    ].map(([m, v]) => ({ m, v })));
    const pcmp = s.platform_compare;
    if (pcmp && pcmp.available) add('google_vs_meta', 'GA4 vs Meta — the same activity counted twice', 'GA4 vs Meta',
      [['Measure', 'measure'], ['Meta', 'm'], ['GA4', 'g'], ['Verdict', 'v'], ['What it means', 'note']],
      pcmp.rows.map(r => ({ measure: r.measure, m: `${r.meta_label}: ${r.percent ? pc(r.meta) : f(r.meta)}`,
        g: `${r.google_label}: ${r.percent ? pc(r.google) : f(r.google)}`, v: r.verdict.toUpperCase(), note: r.note })));
    add('ga4_channels', 'GA4 — channels', 'GA4', [['Channel', 'channel'], ['Sessions', 'sessions'], ['Share %', 'share'], ['Engaged %', 'engagement_rate'], ['Key events', 'conversions'], ['CVR %', 'cvr']], g.channels);
    add('ga4_sm', 'GA4 — source / medium', 'GA4 source-medium', [['Source / medium', 'source_medium'], ['Channel', 'channel'], ['Sessions', 'sessions'], ['Engaged %', 'engagement_rate'], ['Key events', 'conversions'], ['CVR %', 'cvr']], g.source_medium);
    add('ga4_signals', 'GA4 — conversion-signal events', 'GA4', [['Event', 'event'], ['Count', 'count']], g.conversion_signals);
    add('ga4_lp', 'GA4 — landing pages', 'GA4 landing pages', [['Landing page', 'landing_page'], ['Sessions', 'sessions'], ['Engaged %', 'engagement_rate'], ['Key events', 'conversions'], ['CVR %', 'cvr']], g.landing_pages);
  }
  const q = s.search;
  if (q) {
    add('gsc_total', 'Search Console — totals', 'Search Console', [['Metric', 'm'], ['Value', 'v']], [
      ['Clicks', f(q.total.clicks)], ['Impressions', f(q.total.impressions)], ['CTR', pc(q.total.ctr)], ['Average position', f(q.total.avg_position)],
      ['Brand share of clicks', `${pc(q.brand_split.brand_share)} (${q.brand_split.note})`]
    ].map(([m, v]) => ({ m, v })));
    add('gsc_q', 'Search Console — top queries', 'Search Console', [['Query', 'query'], ['Clicks', 'clicks'], ['Impressions', 'impressions'], ['CTR %', 'ctr'], ['Position', 'position']], q.top_queries);
    add('gsc_sd', 'Search Console — striking distance (positions 8–20)', 'Search Console', [['Query', 'query'], ['Impressions', 'impressions'], ['Clicks', 'clicks'], ['Position', 'position']], q.striking_distance);
  }
  const comps = Object.entries(s.competitors || {});
  if (comps.length) add('competitors', 'Competitor ad activity in the window (ad libraries do not disclose spend; search figures are modelled)', 'Competitors',
    [['Advertiser', 'n'], ['Meta ads', 'm'], ['Meta active', 'a'], ['Offer-led %', 'o'], ['Top formats', 'fm'], ['Google ads', 'g'], ['Paid keywords (DFS)', 'pk'], ['Est. paid-traffic cost (DFS)', 'pc'], ['DR (Ahrefs)', 'dr']],
    comps.map(([n, c]) => ({
      n: `${n}${c.role === 'brand' ? ' (brand)' : ''}`, m: c.meta ? f(c.meta.ads) : 'not read', a: c.meta ? f(c.meta.active) : '—', o: c.meta ? `${c.meta.offerShare}%` : '—',
      fm: c.meta ? c.meta.formats.slice(0, 3).map(x => `${x.key} ${x.count}`).join(', ') : '—', g: c.google ? f(c.google.ads) : 'not read',
      pk: c.dfs ? f(c.dfs.paid.keywords) : '—', pc: c.dfs ? f(c.dfs.paid.est_cost) : '—', dr: c.ahrefs ? f(c.ahrefs.dr) : '—'
    })).map(o => o));
  const l = s.leads;
  if (l && l.ok) {
    add('leads_total', 'Lead file — quality summary (aggregates only)', 'Leads', [['Metric', 'm'], ['Value', 'v']], [
      ['Leads in window', f(l.leads_in_window)], ['Rows in file', f(l.rows_in_file)], ['Duplicates', `${f(l.duplicates)} (${pc(l.duplicate_pct)})`],
      ['Valid phone', pc(l.valid_phone_pct)], ['Valid email', pc(l.valid_email_pct)], ['No valid contact', pc(l.no_valid_contact_pct)],
      ...Object.entries(l.buckets || {}).map(([k, v]) => [`Status: ${k}`, `${f(v)} (${pc((l.bucket_pct || {})[k])})`])
    ].map(([m, v]) => ({ m, v })));
    add('leads_src', 'Lead quality by source', 'Leads', [['Source', 'key'], ['Leads', 'leads'], ['Qualified %', 'qualified_pct'], ['Converted %', 'converted_pct'], ['Junk %', 'junk_pct']], l.quality_by_source);
    add('leads_camp', 'Lead quality by campaign', 'Leads', [['Campaign', 'key'], ['Leads', 'leads'], ['Qualified %', 'qualified_pct'], ['Converted %', 'converted_pct'], ['Junk %', 'junk_pct']], l.quality_by_campaign);
    add('leads_city', 'Lead quality by city', 'Leads', [['City', 'key'], ['Leads', 'leads'], ['Qualified %', 'qualified_pct'], ['Converted %', 'converted_pct'], ['Junk %', 'junk_pct']], l.quality_by_city);
  }
  if (g && g.influencer) add('infl', 'Influencer-tagged traffic (GA4)', 'Influencer', [['Source / medium / campaign', 'source_medium_campaign'], ['Sessions', 'sessions'], ['Engaged %', 'engagement_rate'], ['Key events', 'conversions'], ['CVR %', 'cvr']], g.influencer.by);
  add('roster', 'Influencer roster matched to tracked traffic', 'Influencer', [['Name', 'name'], ['Platform', 'platform'], ['Handle', 'handle'], ['Fee', 'fee'], ['Sessions', 'tagged_sessions'], ['Key events', 'conversions'], ['Cost / session', 'cost_per_session'], ['Cost / conversion', 'cost_per_conversion'], ['Attributable', r => r.attributable ? 'yes' : 'no UTM match']], s.roster);
  add('definitions', 'Definitions used for every figure', 'Definitions', [['Term', 0], ['Definition', 1]], (s.definitions || []).map(d => ({ 0: d[0], 1: d[1] })).map(o => o), 60);
  return T;
}

function toBlocks(s) {
  if (!s) return [{ type: 'h1', text: 'Performance Dashboard' }, { type: 'p', text: 'No measured snapshot exists for this brief yet — refresh the data from the dashboard.' }];
  const blocks = [{ type: 'h1', text: 'Performance Dashboard — measured, computed in code' },
    { type: 'p', text: `Audit window ${s.window.from} → ${s.window.to} (${s.window.days} days). Snapshot built ${s.stored_at || s.built_at}. Every figure below was computed in code from the brand's own accounts, the public ad libraries and the lead file — and is the figure every agent section quotes.` }];
  for (const t of tables(s)) {
    blocks.push({ type: 'h3', text: t.title });
    blocks.push({ type: 'table', rows: [t.columns, ...t.rows] });
  }
  return blocks;
}

// Tables grouped by their sheet name, stacked with a title row between them.
function toSheets(s) {
  const by = new Map();
  for (const t of tables(s)) {
    if (!by.has(t.sheet)) by.set(t.sheet, []);
    const rows = by.get(t.sheet);
    if (rows.length) rows.push([]);
    rows.push([t.title]); rows.push(t.columns); rows.push(...t.rows);
  }
  return [...by.entries()];
}

module.exports = { tables, toBlocks, toSheets };
