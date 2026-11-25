import "server-only";
import { tx } from "./db";
import { generateNotice, hashString, type CustomRule } from "@/lib/taxonomy";

type Kpi = { key: string; label: string; value: number | null; prev: number | null; unit: "count" | "%"; spark: number[]; hint: string; href: string };

export async function overview(tenantId: string, days: number) {
  return tx([tenantId], async (q) => {
    const now = new Date();
    const from = new Date(now.getTime() - days * 864e5);
    const prevFrom = new Date(from.getTime() - days * 864e5);
    const P = [tenantId, from.toISOString(), now.toISOString(), prevFrom.toISOString()];

    const vis = (await q.one<{ cur: number; prev: number }>(
      `select count(distinct anon_id) filter (where started_at >= $2 and started_at < $3)::int cur,
              count(distinct anon_id) filter (where started_at >= $4 and started_at < $2)::int prev
         from session_rollup where tenant_id = $1 and started_at >= $4`, P))!;
    const eng = (await q.one<{ cur: number | null; prev: number | null }>(
      `select (sum(value) filter (where metric = 'engaged_sessions' and period_start >= $2) / nullif(sum(value) filter (where metric = 'sessions' and period_start >= $2), 0))::float cur,
              (sum(value) filter (where metric = 'engaged_sessions' and period_start < $2) / nullif(sum(value) filter (where metric = 'sessions' and period_start < $2), 0))::float prev
         from event_rollup where tenant_id = $1 and period = 'day' and dim_key = 'device' and metric in ('sessions','engaged_sessions') and period_start >= $4 and period_start < $3`, P))!;
    const leads = (await q.one<{ cur: number; prev: number }>(
      `select count(*) filter (where created_at >= $2 and created_at < $3)::int cur, count(*) filter (where created_at >= $4 and created_at < $2)::int prev
         from leads where tenant_id = $1 and created_at >= $4`, P))!;
    const hot = (await q.one<{ n: number }>(
      `select count(*)::int n from leads where tenant_id = $1 and score_band = 'hot' and status in ('new','assigned')`, [tenantId]))!;
    const sla = (await q.one<{ cur: number | null; prev: number | null }>(
      `select avg(case when first_contact_at is not null and first_contact_at <= sla_due_at then 1.0 else 0.0 end) filter (where assigned_at >= $2 and (first_contact_at is not null or sla_due_at < now()))::float cur,
              avg(case when first_contact_at is not null and first_contact_at <= sla_due_at then 1.0 else 0.0 end) filter (where assigned_at >= $4 and assigned_at < $2 and (first_contact_at is not null or sla_due_at < now()))::float prev
         from leads where tenant_id = $1 and assigned_at >= $4 and assigned_at < $3::timestamptz and sla_due_at is not null`, P))!;
    const reach = (await q.one<{ consented: number; total: number }>(
      `select count(*) filter (where has_marketing_consent)::int consented, count(*)::int total from visitor_features where tenant_id = $1`, [tenantId]))!;

    const daily = await q.q<{ d: string; sessions: number; visitors: number; conversions: number }>(
      `select to_char(period_start at time zone 'Asia/Kolkata', 'YYYY-MM-DD') d,
              sum(value) filter (where metric = 'sessions')::int sessions,
              sum(visitors) filter (where metric = 'sessions')::int visitors,
              sum(value) filter (where metric = 'conversions')::int conversions
         from event_rollup where tenant_id = $1 and period = 'day' and dim_key = '' and metric in ('sessions','conversions') and period_start >= $2
        group by 1 order by 1`, [tenantId, from.toISOString()]);
    const leadDaily = await q.q<{ d: string; n: number }>(
      `select to_char(created_at at time zone 'Asia/Kolkata', 'YYYY-MM-DD') d, count(*)::int n from leads where tenant_id = $1 and created_at >= $2 group by 1 order by 1`,
      [tenantId, from.toISOString()]);
    const engDaily = await q.q<{ d: string; r: number }>(
      `select to_char(period_start at time zone 'Asia/Kolkata', 'YYYY-MM-DD') d,
              (sum(value) filter (where metric = 'engaged_sessions') / nullif(sum(value) filter (where metric = 'sessions'), 0))::float r
         from event_rollup where tenant_id = $1 and period = 'day' and dim_key = 'device' and metric in ('sessions','engaged_sessions') and period_start >= $2
        group by 1 order by 1`, [tenantId, from.toISOString()]);

    const kpis: Kpi[] = [
      { key: "visitors", label: "Consented visitors", value: vis.cur, prev: vis.prev, unit: "count", spark: daily.map((d) => d.visitors ?? 0), hint: "Unique visitors who allowed analytics", href: "/audience" },
      { key: "engaged", label: "Engaged-session rate", value: eng.cur, prev: eng.prev, unit: "%", spark: engDaily.map((d) => d.r ?? 0), hint: "Sessions with 2+ pages or 60s+", href: "/research" },
      { key: "leads", label: "Leads", value: leads.cur, prev: leads.prev, unit: "count", spark: leadDaily.map((d) => d.n), hint: "Enquiries captured", href: "/leads" },
      { key: "hot", label: "Hot leads waiting", value: hot.n, prev: null, unit: "count", spark: [], hint: "Hot band, not yet contacted", href: "/leads" },
      { key: "sla", label: "Dealer SLA met", value: sla.cur, prev: sla.prev, unit: "%", spark: [], hint: "First contact within the dealer's SLA", href: "/leads?tab=leaderboard" },
      { key: "reach", label: "Activation-ready audience", value: reach.total ? reach.consented / reach.total : null, prev: null, unit: "%", spark: [], hint: `${reach.consented.toLocaleString("en-IN")} visitors consented to ad matching`, href: "/campaigns" },
    ];

    const channels = await q.q<{ label: string; value: number; conv: number }>(
      `select dim_value label, sum(value)::int value, 0 conv from event_rollup
        where tenant_id = $1 and period = 'day' and metric = 'sessions' and dim_key = 'utm_source' and period_start >= $2
        group by 1 order by 2 desc limit 7`, [tenantId, from.toISOString()]);
    const conv = await q.q<{ label: string; n: number }>(
      `select dim_value label, sum(value)::int n from event_rollup
        where tenant_id = $1 and period = 'day' and metric = 'conversions' and dim_key = 'utm_source' and period_start >= $2 group by 1`, [tenantId, from.toISOString()]);
    const convMap = new Map(conv.map((c) => [c.label, c.n]));
    channels.forEach((c) => (c.conv = convMap.get(c.label) ?? 0));
    // Cumulative funnel: everyone who reached a stage or went beyond it.
    const stageRows = await q.q<{ label: string; value: number }>(
      `select funnel_stage label, count(*)::int value from visitor_features where tenant_id = $1 group by 1`, [tenantId]);
    const order = ["aware", "engaged", "considering", "intent", "converted"];
    const byStage = new Map(stageRows.map((r) => [r.label, r.value]));
    const stages = stageRows.length ? order.map((label, i) => ({ label, value: order.slice(i).reduce((s, k) => s + (byStage.get(k) ?? 0), 0) })) : [];
    const recentLeads = await q.q(
      `select l.id, l.name, l.city, l.product_interest, l.status, l.combined_score::float, l.score_band, l.created_at, d.name dealer
         from leads l left join dealers d on d.id = l.dealer_id where l.tenant_id = $1 order by l.created_at desc limit 6`, [tenantId]);

    // ── alerts: stored + computed ──
    const stored = await q.q<{ id: string; kind: string; severity: string; title: string; detail: string | null; link: string | null; created_at: string }>(
      `select id, kind, severity, title, detail, link, created_at from alerts where tenant_id = $1 and resolved_at is null order by created_at desc limit 20`, [tenantId]);
    const computed: { id: string; kind: string; severity: string; title: string; detail: string; link: string }[] = [];
    const t = await q.one<{ name: string; cname_status: string; cname_host: string | null; is_demo: boolean; settings: { collection_mode?: string } | null }>(
      `select name, cname_status, cname_host, is_demo, settings from tenants where id = $1`, [tenantId]);
    const cfg = await q.one<{ enabled_categories: string[]; custom_rules: CustomRule[]; notice_overrides: Record<string, string>; notice_hash: string | null; banner: { contact?: string } }>(
      `select enabled_categories, custom_rules, notice_overrides, notice_hash, banner from tenant_event_config where tenant_id = $1`, [tenantId]);
    if (cfg && t) {
      const expected = hashString(generateNotice(t.name, cfg.enabled_categories, cfg.custom_rules, { ...cfg.notice_overrides, contact: cfg.banner?.contact }).text);
      if (expected !== cfg.notice_hash)
        computed.push({ id: "drift", kind: "consent_drift", severity: "critical", title: "Consent notice has drifted from what's tracked", detail: "The published notice no longer matches the enabled event categories. Republish it before collecting more data.", link: "/settings?tab=consent" });
    }
    // A brand that has chosen "I can't touch the site" has no tracking domain to verify, so the
    // alert would be permanent noise. Everything it feeds (leads, outcomes, activation) still runs.
    const noTag = t?.settings?.collection_mode === "none";
    if (t && t.cname_status !== "verified" && !t.is_demo && !noTag)
      computed.push({ id: "cname", kind: "domain", severity: "warning", title: "Tracking domain not verified", detail: `Point ${t.cname_host ?? "your id. subdomain"} at Audience+ and verify it — until then the identity cookie can't be first-party.`, link: "/settings?tab=setup" });
    const lastRollup = await q.one<{ finished_at: string | null; status: string }>(`select finished_at, status from rollup_runs where tenant_id = $1 order by started_at desc limit 1`, [tenantId]);
    if (lastRollup?.status === "failed")
      computed.push({ id: "rollup", kind: "rollup_failed", severity: "critical", title: "Latest rollup run failed", detail: "Dashboards may be stale. Check Settings → Data pipeline.", link: "/settings?tab=pipeline" });
    const newSeg = await q.q<{ id: string; name: string }>(`select id, name from segments where tenant_id = $1 and created_at > now() - interval '24 hours' order by created_at desc limit 2`, [tenantId]);
    newSeg.forEach((s) => computed.push({ id: `seg-${s.id}`, kind: "segment_ready", severity: "info", title: `New segment ready: ${s.name}`, detail: "Review it or sync it to an ad platform.", link: "/audience" }));
    const syncBad = await q.q<{ id: string; platform: string; status: string; last_error: string | null; name: string }>(
      `select d.id, d.platform, d.status, d.last_error, s.name from sync_destinations d join segments s on s.id = d.segment_id where d.tenant_id = $1 and d.status in ('error','blocked')`, [tenantId]);
    syncBad.forEach((s) => computed.push({ id: `sync-${s.id}`, kind: "sync_failed", severity: "critical", title: `${s.platform === "google_ads" ? "Google Ads" : s.platform === "meta" ? "Meta" : "LinkedIn"} sync ${s.status} for “${s.name}”`, detail: s.last_error ?? "Open Campaigns for details.", link: "/campaigns" }));
    const overdue = await q.one<{ n: number }>(`select count(*)::int n from leads where tenant_id = $1 and status = 'assigned' and first_contact_at is null and sla_due_at < now()`, [tenantId]);
    if (overdue && overdue.n > 0)
      computed.push({ id: "sla", kind: "sla_breach", severity: "warning", title: `${overdue.n} lead${overdue.n > 1 ? "s" : ""} past dealer SLA`, detail: "Escalation runs automatically; review the board.", link: "/leads" });

    // Day-1 quiet: a brand that has no data of its own yet is not "missing market data" — it hasn't
    // started. Informational alerts about optional outside vendors stay silent until there is
    // something of the brand's own to compare them against.
    // `any` is a reserved word in Postgres and cannot be a bare alias — aliasing it silently broke
    // this query, and the .catch() then hid the syntax error and suppressed these alerts for everyone.
    const firstParty = await q.one<{ has_data: boolean }>(
      `select (exists (select 1 from leads where tenant_id = $1)
            or exists (select 1 from session_rollup where tenant_id = $1)
            or exists (select 1 from visitors where tenant_id = $1)) as has_data`, [tenantId]);
    const brandNew = !firstParty?.has_data;
    const OPTIONAL_VENDOR_ALERTS = new Set(["s2s_market", "market_data", "mentions_no_source"]);
    const surfaced = stored.filter((a) => !(brandNew && a.severity === "info" && OPTIONAL_VENDOR_ALERTS.has(a.kind)));

    const sevRank: Record<string, number> = { critical: 0, warning: 1, info: 2 };
    const alerts = [...computed, ...surfaced.map((a) => ({ ...a, detail: a.detail ?? "", link: a.link ?? "" }))]
      .filter((a, i, arr) => arr.findIndex((b) => b.kind === a.kind && b.title === a.title) === i)
      .sort((a, b) => sevRank[a.severity] - sevRank[b.severity]);

    return {
      range: { from: from.toISOString(), to: now.toISOString(), days },
      kpis,
      trend: daily.map((d) => ({ label: d.d.slice(5), sessions: d.sessions ?? 0, conversions: d.conversions ?? 0 })),
      channels,
      stages,
      recentLeads,
      alerts,
      lastRollupAt: lastRollup?.finished_at ?? null,
    };
  });
}
