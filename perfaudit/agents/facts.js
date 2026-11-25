// Renders the measured snapshot as the MEASURED FACTS block of an agent prompt.
//
// Each agent receives the blocks its task needs (TOPICS), not the whole thing:
// the Influencer agent does not need thirty Search Console queries, and every
// block it does not need is prompt budget taken from the prior agents' work.
// The auditor, the gap analyser, the KPI checker and the fact checker read
// everything, because checking numbers is their job.
const fmt = v => v == null ? '—' : (typeof v === 'number' ? v.toLocaleString('en-IN', { maximumFractionDigits: 2 }) : String(v));
const pc = v => v == null ? '—' : `${fmt(v)}%`;

function table(title, cols, rows, limit = 25) {
  if (!rows || !rows.length) return '';
  const head = `${title}\n  ${cols.map(c => c[0]).join(' | ')}`;
  const body = rows.slice(0, limit).map(r => '  ' + cols.map(([, f]) => { const v = typeof f === 'function' ? f(r) : r[f]; return v == null ? '—' : fmt(v); }).join(' | '));
  return [head, ...body, rows.length > limit ? `  …${rows.length - limit} more rows` : ''].filter(Boolean).join('\n');
}

const TOPICS = {
  category:   ['provenance', 'headline', 'competitors_brief', 'search_brief', 'budget'],
  strategy:   ['provenance', 'headline', 'budget'],
  audit:      ['provenance', 'headline', 'plan', 'paid', 'site', 'search', 'funnel', 'budget', 'targets', 'definitions'],
  competition:['provenance', 'headline', 'competitors', 'paid_brief', 'search_brief'],
  audience:   ['provenance', 'headline', 'paid', 'site', 'funnel', 'leads', 'search_brief'],
  gaps:       ['provenance', 'headline', 'plan', 'paid', 'site', 'search', 'funnel', 'budget', 'targets', 'competitors_brief', 'leads', 'influencer'],
  efficiency: ['provenance', 'headline', 'plan', 'paid', 'site', 'funnel', 'competitors_brief', 'leads', 'budget'],
  kpi:        ['provenance', 'headline', 'plan', 'paid', 'funnel', 'budget', 'targets', 'site', 'definitions'],
  influencer: ['provenance', 'headline', 'influencer', 'site', 'leads'],
  leads:      ['provenance', 'headline', 'leads', 'paid', 'site', 'funnel'],
  verify:     ['provenance', 'headline', 'plan', 'paid', 'site', 'search', 'funnel', 'budget', 'targets', 'competitors', 'leads', 'influencer', 'definitions']
};

const R = {
  provenance(s) {
    const lines = ['DATA PROVENANCE — where each first-party source came from, and what could not be read:'];
    for (const x of s.provenance || []) lines.push(`  · ${x.source}: ${x.via}${x.detail ? ` — ${x.detail}` : ''}`);
    const bad = (s.diagnostics || []).filter(d => !d.ok);
    if (bad.length) { lines.push('  Failed reads (anything that depended on these is NOT measured):'); for (const d of bad.slice(0, 20)) lines.push(`    ✗ ${d.source}: ${d.error || d.code}`); }
    for (const nt of s.notes || []) lines.push(`  note: ${nt}`);
    return lines.join('\n');
  },
  headline(s) {
    const h = s.headline || {};
    const paid = s.paid || [];
    const window = `audit window ${s.window.from} → ${s.window.to} (${s.window.days} days)`;
    const site = `  site sessions ${fmt(h.sessions)} · engagement rate ${pc(h.engagement_rate)} · GA4 key events ${fmt(h.conversions)} · site CVR ${pc(h.site_cvr)} · organic search clicks ${fmt(h.organic_clicks)}`;
    const name = { facebook: 'Meta Ads', google_ads: 'Google Ads', linkedin: 'LinkedIn Ads', tiktok: 'TikTok Ads', bing: 'Microsoft Ads' };
    if (paid.length <= 1) {
      return `HEADLINE — ${window}${paid[0] ? `, ${name[paid[0].platform] || paid[0].platform} only` : ''}:
  spend ${fmt(h.spend)} · impressions ${fmt(h.impressions)} · unique reach ${fmt(h.reach)} · link clicks ${fmt(h.clicks)} · platform outcomes (leads/conversions, type per campaign below) ${fmt(h.leads)}
  CTR ${pc(h.ctr)} · CPC ${fmt(h.cpc)} · CPM ${fmt(h.cpm)} · CPL ${fmt(h.cpl)} · click→lead ${pc(h.cvr)}
${site}`;
    }
    // Several platforms. The combined line used to read "impressions 11,00,021 ·
    // unique reach 3,24,251 · link clicks 54,027": Meta's link clicks added to
    // Google Ads' clicks and called link clicks, and Meta-only reach beside
    // combined impressions. Every agent quoted it, and one compared a
    // competitor's Meta impressions against it. Each platform now has its own
    // line, and the combined line holds only what adds up across platforms.
    const per = paid.map(p => {
      const t = p.total;
      const clicks = t.link_clicks ? `link clicks ${fmt(t.link_clicks)} · link CTR ${pc(t.link_ctr)}` : `clicks ${fmt(t.clicks)} · CTR ${pc(t.ctr)}`;
      return `  ${name[p.platform] || p.platform}: spend ${fmt(t.spend)} · impressions ${fmt(t.impressions)} · ${t.reach ? `unique reach ${fmt(t.reach)} · ` : 'reach not reported · '}${clicks} · CPC ${fmt(t.cpc)} · CPM ${fmt(t.cpm)} · outcomes ${fmt(t.outcome)} · CPL ${fmt(t.cpl)}`;
    }).join('\n');
    return `HEADLINE — ${window}, ${paid.length} paid platforms.
BY PLATFORM — quote these when writing about any one platform:
${per}
ALL PLATFORMS COMBINED — only totals that add up across platforms:
  spend ${fmt(h.spend)} · impressions ${fmt(h.impressions)} · outcomes ${fmt(h.leads)} · CPM ${fmt(h.cpm)} · CPL ${fmt(h.cpl)}
  RULES: combined impressions are NOT one platform's impressions — never compare them with a single platform or a competitor's Meta figures. Reach is not additive across platforms and is quoted per platform only. Platforms count clicks differently (Meta link clicks vs Google Ads clicks), so there is no combined link-click count, CTR, CPC or click→lead rate — use each platform's own.
${site}`;
  },
  paid(s) {
    const out = [];
    for (const p of s.paid || []) {
      const t = p.total;
      out.push(`PAID — ${p.platform.toUpperCase()} (${p.rows} rows): spend ${fmt(t.spend)} · impr ${fmt(t.impressions)} · reach ${fmt(t.reach)} · freq ${fmt(t.frequency)} · ${t.link_clicks ? `link clicks ${fmt(t.link_clicks)}` : `clicks ${fmt(t.clicks)} (this platform reports no link clicks)`} · outcomes ${fmt(t.outcome)} · CTR ${pc(t.ctr)} · link CTR ${pc(t.link_ctr)} · CPC ${fmt(t.cpc)} · CPM ${fmt(t.cpm)} · cost/outcome ${fmt(t.cpl)} · CVR ${pc(t.cvr)}`);
      if (t.outcome_types && t.outcome_types.length) out.push(`  What counts as an outcome ("lead") here — resolved per campaign from the conversion actions it actually recorded: ${t.outcome_types.map(o => `${o.type} (${o.campaigns} campaign${o.campaigns === 1 ? '' : 's'})`).join('; ')}. Always say which type a CPL refers to.`);
      out.push(table('  Campaigns (by spend)', [['campaign', 'campaign'], ['objective', 'objective'], ['stage', 'stage'], ['audience', 'audience'], ['spend', 'spend'], ['share%', 'spend_share'], ['impr', 'impressions'], ['reach', 'reach'], ['freq', 'frequency'], ['link clk', 'link_clicks'], ['outcomes', 'outcome'], ['outcome type', 'outcome_type'], ['CTR%', 'ctr'], ['CPC', 'cpc'], ['CPM', 'cpm'], ['cost/outcome', 'cpl'], ['CVR%', 'cvr'], ['days', 'active_days'], ['first', 'first_date'], ['last', 'last_date']], p.campaigns, 30));
      out.push(table('  Ad sets / ad groups (top by spend)', [['campaign', 'campaign'], ['ad set', 'adset'], ['audience', 'audience'], ['spend', 'spend'], ['link clk', 'link_clicks'], ['leads', 'outcome'], ['CTR%', 'ctr'], ['CPC', 'cpc'], ['CPL', 'cpl'], ['CVR%', 'cvr']], p.adsets, 25));
      out.push(table('  Ads (top by spend)', [['ad', 'ad'], ['ad set', 'adset'], ['spend', 'spend'], ['link clk', 'link_clicks'], ['leads', 'outcome'], ['CTR%', 'ctr'], ['CPL', 'cpl']], p.ads, 20));
      out.push(table('  Worst ads by CPL (with spend)', [['ad', 'ad'], ['campaign', 'campaign'], ['spend', 'spend'], ['leads', 'outcome'], ['CPL', 'cpl']], p.worst_ads, 10));
      out.push(table('  Spend by FUNNEL STAGE', [['stage', 'key'], ['campaigns', 'campaigns'], ['spend', 'spend'], ['share%', 'spend_share'], ['leads', 'outcome'], ['CPL', 'cpl']], p.stage_mix));
      out.push(table('  By audience type', [['type', 'key'], ['campaigns', 'campaigns'], ['spend', 'spend'], ['share%', 'spend_share'], ['leads', 'outcome'], ['CPL', 'cpl']], p.targeting_mix));
      out.push(table('  By objective', [['objective', 'key'], ['spend', 'spend'], ['share%', 'spend_share'], ['leads', 'outcome'], ['CPL', 'cpl']], p.objective_mix));
      if (p.entry_exit) {
        const e = p.entry_exit;
        out.push(`  ENTRY vs EXIT (${e.window_days}-day windows): entry ${e.entry.from}→${e.entry.to} | exit ${e.exit.from}→${e.exit.to}
    CPC ${fmt(e.entry.cpc)} → ${fmt(e.exit.cpc)} (${pc(e.change_pct.cpc)}) · CPM ${fmt(e.entry.cpm)} → ${fmt(e.exit.cpm)} (${pc(e.change_pct.cpm)}) · CPL ${fmt(e.entry.cpl)} → ${fmt(e.exit.cpl)} (${pc(e.change_pct.cpl)})
    CTR ${pc(e.entry.ctr)} → ${pc(e.exit.ctr)} (${pc(e.change_pct.ctr)}) · CVR ${pc(e.entry.cvr)} → ${pc(e.exit.cvr)} (${pc(e.change_pct.cvr)}) · spend/day ${fmt(e.per_day.entry_spend)} → ${fmt(e.per_day.exit_spend)} · leads/day ${fmt(e.per_day.entry_outcome)} → ${fmt(e.per_day.exit_outcome)}`);
      }
      out.push(`  Waste: ${p.zero_outcome_campaigns.length} campaign(s) spent ${fmt(p.zero_outcome_spend)} (${pc(p.zero_outcome_share)} of spend) with ZERO leads${p.zero_outcome_campaigns.length ? ': ' + p.zero_outcome_campaigns.slice(0, 8).map(c => `${c.campaign} (${fmt(c.spend)}, ${c.objective || 'no objective'})`).join('; ') : ''}`);
      out.push(`  Concentration: top 5 campaigns = ${pc(p.top5_spend_share)} of spend and ${pc(p.top5_outcome_share)} of leads.`);
      if (p.fatigue.length) out.push(table('  Creative fatigue (link CTR fell ≥20% first week → last week)', [['campaign', 'campaign'], ['CTR wk1', 'ctr_first_week'], ['CTR last', 'ctr_last_week'], ['change%', 'ctr_change_pct'], ['CPL wk1', 'cpl_first_week'], ['CPL last', 'cpl_last_week']], p.fatigue));
      out.push(table('  Day of week', [['day', 'day'], ['spend', 'spend'], ['leads', 'outcome'], ['CTR%', 'ctr'], ['CPL', 'cpl']], p.day_of_week));
    }
    return out.filter(Boolean).join('\n') || 'PAID: no ad-platform data was read for this brand (see provenance).';
  },
  paid_brief(s) {
    return (s.paid || []).map(p => `PAID — ${p.platform}: spend ${fmt(p.total.spend)}, ${p.campaigns.length} campaigns, CPL ${fmt(p.total.cpl)}, CTR ${pc(p.total.ctr)}; stage mix ${p.stage_mix.map(m => `${m.key} ${pc(m.spend_share)}`).join(', ')}; audiences ${p.targeting_mix.map(m => `${m.key} ${pc(m.spend_share)}`).join(', ')}`).join('\n') || 'PAID: none read.';
  },
  site(s) {
    const g = s.site; if (!g) return 'SITE (GA4): not read for this brand (see provenance).';
    const t = g.total;
    return [
      `SITE — GA4: sessions ${fmt(t.sessions)} · users ${fmt(t.users)} (${t.users_note}) · new users ${fmt(t.new_users)} · engaged sessions ${fmt(t.engaged_sessions)} · engagement rate ${pc(t.engagement_rate)} · key events ${fmt(t.conversions)} · site CVR ${pc(t.site_cvr)}`,
      table('  By channel (classification rule in the definitions)', [['channel', 'channel'], ['sessions', 'sessions'], ['share%', 'share'], ['engaged%', 'engagement_rate'], ['key events', 'conversions'], ['CVR%', 'cvr']], g.channels),
      table('  Source / medium', [['source / medium', 'source_medium'], ['channel', 'channel'], ['sessions', 'sessions'], ['engaged%', 'engagement_rate'], ['key events', 'conversions'], ['CVR%', 'cvr']], g.source_medium, 20),
      table('  UTM campaigns', [['campaign', 'campaign'], ['channel', 'channel'], ['sessions', 'sessions'], ['engaged%', 'engagement_rate'], ['key events', 'conversions'], ['CVR%', 'cvr']], g.campaigns, 20),
      `  UTM hygiene: ${fmt(g.utm.paid_sessions_without_campaign)} of ${fmt(g.utm.paid_sessions)} paid sessions (${pc(g.utm.paid_not_set_pct)}) arrive with no campaign name.`,
      g.key_event_gap ? `  ⚠ TRACKING FINDING: ${g.key_event_gap}` : '',
      ...(s.platform_compare && s.platform_compare.available ? [
        '  GA4 vs META — the same visits and conversions counted by both platforms (computed in code; quote, do not recompute):',
        ...s.platform_compare.rows.map(r =>
          `    ${r.measure}: Meta ${r.meta_label} ${r.percent ? pc(r.meta) : fmt(r.meta)} | GA4 ${r.google_label} ${r.percent ? pc(r.google) : fmt(r.google)} | ${r.verdict.toUpperCase()} — ${r.note}`)
      ] : []),
      table('  Conversion-signal events (by name)', [['event', 'event'], ['count', 'count']], g.conversion_signals, 15),
      g.conversion_proxy ? `  Site conversion PROXY: ${fmt(g.conversion_proxy.value)} (${g.conversion_proxy.basis}) — a labelled proxy, not a GA4 key-event count.` : '',
      table('  Event funnel', [['event', 'event'], ['count', 'count']], g.event_funnel),
      table('  Landing pages', [['page', 'landing_page'], ['sessions', 'sessions'], ['engaged%', 'engagement_rate'], ['key events', 'conversions'], ['CVR%', 'cvr']], g.landing_pages, 15)
    ].filter(Boolean).join('\n');
  },
  search(s) {
    const q = s.search; if (!q) return 'SEARCH CONSOLE: not read for this brand (see provenance).';
    return [
      `SEARCH CONSOLE: clicks ${fmt(q.total.clicks)} · impressions ${fmt(q.total.impressions)} · CTR ${pc(q.total.ctr)} · avg position ${fmt(q.total.avg_position)} · brand share of clicks ${pc(q.brand_split.brand_share)} (${q.brand_split.note})`,
      table('  Position buckets', [['positions', 'positions'], ['queries', 'queries'], ['impressions', 'impressions'], ['clicks', 'clicks']], q.position_buckets),
      table('  Top queries', [['query', 'query'], ['clicks', 'clicks'], ['impr', 'impressions'], ['CTR%', 'ctr'], ['pos', 'position']], q.top_queries, 20),
      table('  Striking distance (pos 8–20, ≥100 impressions)', [['query', 'query'], ['impr', 'impressions'], ['clicks', 'clicks'], ['pos', 'position']], q.striking_distance, 15),
      table('  Top pages', [['page', 'page'], ['clicks', 'clicks'], ['impr', 'impressions'], ['pos', 'position']], q.top_pages, 12)
    ].filter(Boolean).join('\n');
  },
  search_brief(s) { const q = s.search; return q ? `SEARCH CONSOLE: ${fmt(q.total.clicks)} clicks, avg position ${fmt(q.total.avg_position)}, brand share ${pc(q.brand_split.brand_share)}.` : 'SEARCH CONSOLE: not read.'; },
  funnel(s) {
    const f = s.funnel; if (!f) return '';
    const m = f.stages.media, st = f.stages.site;
    return [
      'FUNNEL (definitions below; computed in code):',
      ...((f.by_platform && f.by_platform.length ? f.by_platform : [{ name: 'Paid media', basis: 'reach → link clicks → outcomes', ...m }]).map(x =>
        `  MEDIA — ${x.name} (${x.basis}): TOFL ${fmt(x.TOFL)} → MOFL ${fmt(x.MOFL)} → BOFL ${fmt(x.BOFL)} | TOFL→MOFL ${pc(x.TOFL_to_MOFL_pct)} · MOFL→BOFL ${pc(x.MOFL_to_BOFL_pct)}`)),
      ...((f.by_platform || []).length > 1 ? ['  Each media funnel is one platform on its own counts. Never add one platform\'s clicks to another platform\'s reach, or quote a cross-platform TOFL→MOFL rate — the platforms count reach and clicks differently.'] : []),
      `  SITE:  TOFL sessions ${fmt(st.TOFL)} → MOFL engaged sessions ${fmt(st.MOFL)} → BOFL key events ${fmt(st.BOFL)} | TOFL→MOFL ${pc(st.TOFL_to_MOFL_pct)} (= engagement rate) · MOFL→BOFL ${pc(st.MOFL_to_BOFL_pct)}${f.site_proxy ? ` · conversion proxy ${fmt(f.site_proxy.value)} (${f.site_proxy.basis}) → proxy MOFL→BOFL ${pc(st.MOFL ? Math.round(f.site_proxy.value / st.MOFL * 10000) / 100 : null)}` : ''}`,
      `  Rates${f.media_rates.platform ? ` (${f.media_rates.platform})` : ''}: CTR ${pc(f.media_rates.ctr_to_click)} · click→session match ${pc(f.media_rates.click_to_session_match)} · click→lead ${pc(f.media_rates.click_to_lead)}`,
      ...(f.consistency || []).map(c => `  ⚠ DATA CONSISTENCY: ${c}`),
      f.tracking ? `  Tracking: Meta leads ${fmt(f.tracking.meta_leads)} vs GA4 paid-social key events ${fmt(f.tracking.ga4_paid_social_conversions)} (gap ${pc(f.tracking.lead_capture_gap_pct)}). ${f.tracking.note}` : ''
    ].filter(Boolean).join('\n');
  },
  plan(s) {
    const items = s.action_plan || [];
    if (!items.length) return '';
    return ['WHAT THE NUMBERS SAY — ranked by money at stake, computed in code. Quote these figures; build on them, do not recompute or contradict them. Items marked ESTIMATE are projections, not measurements.',
      ...items.map(it => `  ${it.rank}. [${it.area}] ${it.headline}\n     Evidence: ${it.evidence}\n     Fix: ${it.fix}${it.impact ? `\n     Impact: ${it.impact.label} (${it.impact.basis})` : ''}`)
    ].join('\n');
  },
  budget(s) {
    const b = s.budget || {};
    if (!b.planned) return `BUDGET: spent ${fmt(b.spent)} — ${b.note}.`;
    return `BUDGET: planned ${fmt(b.planned)} · spent ${fmt(b.spent)} (${pc(b.utilisation_pct)} utilised) · ${b.elapsed_days}/${b.window_days} days elapsed · expected by now ${fmt(b.expected_by_now)} · pacing ${pc(b.pacing_pct)} · projected for the full window ${fmt(b.projected_full_window)}`;
  },
  targets(s) {
    if (!s.targets || !s.targets.length) return 'TARGETS: none extracted yet (Agent 2 reads them from the strategy document).';
    return table('ACTUAL vs TARGET (targets from the strategy document via Agent 2; comparison computed in code)', [['metric', 'metric'], ['target', 'target'], ['actual', 'actual'], ['gap%', 'gap_pct'], ['status', 'status'], ['where in doc', 'source']], s.targets, 40);
  },
  competitors(s) {
    const out = ['COMPETITOR ACTIVITY in the audit window — from the public ad libraries and search tools. Ad libraries do NOT disclose spend; DataForSEO/Ahrefs paid figures are MODELLED estimates, not spend.'];
    for (const [name, c] of Object.entries(s.competitors || {})) {
      out.push(`— ${name}${c.role === 'brand' ? ' (THE BRAND)' : ''}${c.url ? ` · ${c.url}` : ''}`);
      if (c.meta) {
        const m = c.meta;
        out.push(`  Meta: ${m.ads} ads (${m.active} active; ${m.matchedToPage ? `${m.matchedToPage} on its own page` : 'keyword matches, not page-verified'}) · formats ${m.formats.map(x => `${x.key} ${x.count}`).join(', ')} · platforms ${m.platforms.slice(0, 5).map(x => `${x.key} ${x.count}`).join(', ')} · CTAs ${m.ctas.map(x => `${x.key} ${x.count}`).join(', ')} · landing stage ${m.stages.map(x => `${x.key} ${x.count}`).join(', ')} · offer-led ${m.offerShare}% · first ${m.firstSeen || '—'} last ${m.lastSeen || '—'}`);
        if (m.themes.length) out.push(`    themes: ${m.themes.map(t => `${t.term} (${t.ads})`).join(', ')}`);
        for (const a of m.longestRunning) out.push(`    long-running: ${a.days}d · ${a.format} · ${a.cta || 'no CTA'} · ${a.stage} · "${a.copy}"`);
      } else out.push('  Meta: not read');
      if (c.google) {
        const g = c.google;
        out.push(`  Google: ${g.ads} ads · formats ${g.formats.map(x => `${x.key} ${x.count}`).join(', ')} · surfaces ${g.platforms.map(x => `${x.key} ${x.count}`).join(', ')} · landing stage ${g.stages.map(x => `${x.key} ${x.count}`).join(', ')}`);
        if (g.themes.length) out.push(`    themes: ${g.themes.map(t => `${t.term} (${t.ads})`).join(', ')}`);
      } else out.push('  Google Ads Transparency: not read');
      if (c.dfs) out.push(`  Search (DataForSEO, modelled): organic ${fmt(c.dfs.organic.keywords)} kw / ETV ${fmt(c.dfs.organic.etv)} · PAID ${fmt(c.dfs.paid.keywords)} kw / ETV ${fmt(c.dfs.paid.etv)} / est. paid-traffic cost ${fmt(c.dfs.paid.est_cost)}`);
      if (c.paid_keywords && c.paid_keywords.length) out.push(`    buying: ${c.paid_keywords.slice(0, 12).map(k => `${k.keyword} (${fmt(k.volume)}/mo, CPC ${fmt(k.cpc)})`).join('; ')}`);
      if (c.ahrefs) out.push(`  Ahrefs (modelled): DR ${fmt(c.ahrefs.dr)} · organic traffic ${fmt(c.ahrefs.orgTraffic)} · paid traffic ${fmt(c.ahrefs.paidTraffic)} · paid keywords ${fmt(c.ahrefs.paidKeywords)}`);
    }
    return out.join('\n');
  },
  competitors_brief(s) {
    return 'COMPETITOR ACTIVITY (summary): ' + Object.entries(s.competitors || {}).map(([n, c]) =>
      `${n}: Meta ${c.meta ? `${c.meta.ads} ads, ${c.meta.offerShare}% offer-led` : 'n/a'}; Google ${c.google ? `${c.google.ads} ads` : 'n/a'}${c.dfs ? `; paid kw ${fmt(c.dfs.paid.keywords)}` : ''}`).join(' · ');
  },
  leads(s) {
    const l = s.leads;
    if (!l) return 'LEAD FILE: none uploaded — lead QUALITY cannot be measured; lead QUANTITY comes from the ad platforms only.';
    if (!l.ok) return `LEAD FILE: could not be read — ${l.error}`;
    const b = l.bucket_pct || {};
    return [
      `LEAD FILE (${l.file}; aggregates only — no personal data was shared): ${fmt(l.leads_in_window)} leads in the window of ${fmt(l.rows_in_file)} rows · duplicates ${fmt(l.duplicates)} (${pc(l.duplicate_pct)}) · valid phone ${pc(l.valid_phone_pct)} · valid email ${pc(l.valid_email_pct)} · no valid contact ${pc(l.no_valid_contact_pct)}`,
      `  Status buckets: ${Object.entries(l.buckets || {}).map(([k, v]) => `${k} ${fmt(v)} (${pc(b[k])})`).join(' · ') || 'no status column'}`,
      l.unmapped_statuses.length ? `  Statuses the mapping did not recognise (treat as unknown, do not guess): ${l.unmapped_statuses.map(x => `"${x.key}" ${x.count}`).join(', ')}` : '',
      `  Columns detected: ${Object.entries(l.columns).map(([k, v]) => `${k}="${v}"`).join(', ')}`,
      table('  Quality by source', [['source', 'key'], ['leads', 'leads'], ['qualified%', 'qualified_pct'], ['converted%', 'converted_pct'], ['junk%', 'junk_pct']], l.quality_by_source),
      table('  Quality by campaign', [['campaign', 'key'], ['leads', 'leads'], ['qualified%', 'qualified_pct'], ['converted%', 'converted_pct'], ['junk%', 'junk_pct']], l.quality_by_campaign, 20),
      table('  Quality by city', [['city', 'key'], ['leads', 'leads'], ['qualified%', 'qualified_pct'], ['converted%', 'converted_pct'], ['junk%', 'junk_pct']], l.quality_by_city, 15),
      table('  By product / interest', [['product', 'key'], ['leads', 'count']], l.by_product, 12),
      table('  By owner', [['owner', 'key'], ['leads', 'count']], l.by_owner, 12)
    ].filter(Boolean).join('\n');
  },
  influencer(s) {
    const g = s.site;
    const out = [];
    if (g && g.influencer) {
      const i = g.influencer;
      out.push(`INFLUENCER-TAGGED TRAFFIC (GA4, by UTM markers): ${fmt(i.sessions)} sessions · engaged ${pc(i.engagement_rate)} · ${fmt(i.conversions)} key events · CVR ${pc(i.cvr)}`);
      out.push(table('  By source / medium / campaign', [['utm', 'source_medium_campaign'], ['sessions', 'sessions'], ['engaged%', 'engagement_rate'], ['key events', 'conversions'], ['CVR%', 'cvr']], i.by, 25));
      if (!i.sessions) out.push('  No influencer-tagged sessions were found. Either no influencer activity ran, or it ran without UTM tags — in which case it is invisible to measurement, which is itself the finding.');
    } else out.push('INFLUENCER TRAFFIC: GA4 not read.');
    if (s.roster && s.roster.length) out.push(table('INFLUENCER ROSTER from the brief, matched to UTM traffic in code', [['name', 'name'], ['platform', 'platform'], ['handle', 'handle'], ['fee', 'fee'], ['sessions', 'tagged_sessions'], ['key events', 'conversions'], ['cost/session', 'cost_per_session'], ['cost/conv', 'cost_per_conversion'], ['attributable', r => r.attributable ? 'yes' : 'NO UTM MATCH']], s.roster, 60));
    else out.push('INFLUENCER ROSTER: none supplied on the brief.');
    return out.filter(Boolean).join('\n');
  },
  definitions(s) { return 'DEFINITIONS used for every figure above:\n' + (s.definitions || []).map(([k, v]) => `  · ${k}: ${v}`).join('\n'); }
};

function factsFor(snap, agentKey) {
  if (!snap) return '';
  const topics = TOPICS[agentKey] || TOPICS.audit;
  const body = topics.map(t => (R[t] ? R[t](snap) : '')).filter(Boolean).join('\n\n');
  return `MEASURED FACTS — computed IN CODE from the brand's own accounts, the public ad libraries and the search tools, for the audit window. These are the audit's numbers. QUOTE THEM; DO NOT RECOMPUTE, RE-ROUND OR RE-DERIVE THEM. A figure you need that is not here is either "not measured" (say so and name the missing source from DATA PROVENANCE) or a labelled estimate.\n\n${body}`;
}

module.exports = { factsFor, TOPICS };
