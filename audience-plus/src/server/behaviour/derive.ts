import "server-only";
import { tx, type Q } from "@/server/db";
import { parseExperienceSettings, type Channel } from "@/lib/experience";

/**
 * Science engine, step 1: raw behaviour → one row per session (bx_sessions) and per session × page
 * (bx_session_pages). Channel, device, conversion and lead linkage come from session_rollup and leads
 * (the Rollup Engine's outputs), never from event_raw.
 *
 * Incremental: sessions with page views received since the last successful run, plus every session
 * started in the last two days (so a session whose rollup row arrived late gets its channel).
 */

const PAID_MEDIUM = /^(cpc|ppc|paid|paid[_-]?social|paidsocial|paid[_-]?search|display|cpm|cpv|banner|retargeting|remarketing)$/i;
const SEARCH_HOST = /(^|\.)(google|bing|duckduckgo|yahoo|yandex|ecosia|baidu|naver|seznam|qwant|startpage|brave)\.[a-z.]{2,8}$/i;
const SEARCH_BRAVE = /(^|\.)search\.brave\.com$/i;

/**
 * Spec §4 rules in priority order. The collector already maps a gclid/fbclid on the landing URL to
 * utm_source google/meta + utm_medium cpc/paid_social, so a click ID lands in the paid branch.
 */
export function classifyChannel(s: { utm_source?: string | null; utm_medium?: string | null; referrer?: string | null }): Channel {
  let medium = (s.utm_medium ?? "").trim();
  // GA-style "(none)" / "none" / "direct" mediums mean no campaign at all.
  if (/^\(?(none|not set|direct)\)?$/i.test(medium)) medium = "";
  const source = /^\(?(direct|none|not set)\)?$/i.test((s.utm_source ?? "").trim()) ? "" : (s.utm_source ?? "").trim();
  if (medium && PAID_MEDIUM.test(medium)) return "paid";
  let host = "";
  try {
    host = s.referrer ? new URL(s.referrer).hostname.toLowerCase() : "";
  } catch {
    host = "";
  }
  const hasUtm = !!(source || medium);
  if (host && (SEARCH_HOST.test(host) || SEARCH_BRAVE.test(host)) && !hasUtm) return "seo";
  if (host && (SEARCH_HOST.test(host) || SEARCH_BRAVE.test(host)) && /^organic$/i.test(medium)) return "seo";
  if (!host && !hasUtm) return "direct";
  return "other";
}

type PV = { session_id: string; anon_id: string; pageview_id: string; path_t: string; ts_start: Date; dur_ms: number; bp: string; synthetic: boolean };
type EvAgg = { session_id: string; path_t: string; type: string; n: number; key_clicks: number };
type Sec = { session_id: string; section: string; visible_ms: number; words: number; is_key: boolean };
type Roll = {
  session_id: string; utm_source: string | null; utm_medium: string | null; utm_campaign: string | null; referrer: string | null; device: string | null;
  converted: boolean; form_submits: number; calc_uses: number; dealer_locator: number; comparisons: number; downloads: number; whatsapp: number;
};
type LeadRow = { id: string; anon_id: string; created_at: Date; qualified: boolean };

export type SessionFacts = {
  pages: { path_t: string; ts: number }[];
  durMs: number;
  events: { path_t: string; type: string; n: number; key_clicks: number }[];
  sections: { visible_ms: number; words: number; is_key: boolean }[];
  roll: Pick<Roll, "form_submits" | "calc_uses" | "dealer_locator" | "comparisons" | "downloads" | "whatsapp"> | null;
};

/** U-turns: pages a visitor left by going straight back to the page before, within 10 s. */
export function uturnPages(pages: { path_t: string; ts: number }[]): Set<string> {
  const out = new Set<string>();
  for (let i = 1; i + 1 < pages.length; i++) {
    if (pages[i + 1].path_t === pages[i - 1].path_t && pages[i].path_t !== pages[i - 1].path_t && pages[i + 1].ts - pages[i].ts < 10_000) out.add(pages[i].path_t);
  }
  return out;
}

/**
 * Engagement Quality Index (0–100), spec §5.3: key-section reach 30%, key interactions 30%,
 * page depth 15%, read depth 25%, minus 10 points per friction type present. Components with no
 * data (e.g. no tagged sections) are dropped and the rest re-weighted, so untagged sites still score.
 */
export function eqi(f: SessionFacts, frictionTypes: number): { eqi: number; keyReach: number | null; readDepth: number | null; keyActions: number } {
  const key = f.sections.filter((s) => s.is_key);
  const keyReach = key.length ? key.filter((s) => s.visible_ms > 0).length / key.length : null;
  const reads = f.sections.filter((s) => s.visible_ms > 0 && s.words >= 20).map((s) => Math.min(1, s.visible_ms / ((s.words / 200) * 60_000)));
  reads.sort((a, b) => a - b);
  const readDepth = reads.length ? (reads.length % 2 ? reads[reads.length >> 1] : (reads[reads.length / 2 - 1] + reads[reads.length / 2]) / 2) : null;
  const keyClicks = f.events.reduce((s, e) => s + (e.type === "click" ? e.key_clicks : 0), 0);
  const r = f.roll;
  const keyActions = keyClicks + (r ? r.calc_uses + r.dealer_locator + r.comparisons + r.downloads + r.whatsapp : 0);
  const parts: [number, number | null][] = [
    [0.3, keyReach],
    [0.3, Math.min(1, keyActions / 3)],
    [0.15, Math.min(1, f.pages.length / 5)],
    [0.25, readDepth],
  ];
  const avail = parts.filter(([, v]) => v !== null) as [number, number][];
  const wsum = avail.reduce((s, [w]) => s + w, 0);
  const base = wsum ? (100 * avail.reduce((s, [w, v]) => s + w * v, 0)) / wsum : 0;
  return { eqi: Math.max(0, Math.min(100, Math.round((base - 10 * frictionTypes) * 10) / 10)), keyReach, readDepth, keyActions };
}

const QUALIFIED = `('contacted','visit_scheduled','negotiation','won')`;

export async function deriveSessions(tenantId: string, opts: { full?: boolean } = {}) {
  const t0 = Date.now();
  const scope = [tenantId];
  const run = await tx(scope, (q) => q.one<{ id: string }>(`insert into rollup_runs (tenant_id, kind) values ($1,'behaviour') returning id`, [tenantId]));
  try {
    const since = opts.full
      ? "1970-01-01T00:00:00Z"
      : (await tx(scope, (q) => q.one<{ t: string }>(`select coalesce(max(started_at), '1970-01-01'::timestamptz)::text t from rollup_runs where tenant_id = $1 and kind = 'behaviour' and status = 'ok'`, [tenantId])))?.t ?? "1970-01-01T00:00:00Z";
    const n = await tx(scope, (q) => derive(q, tenantId, since));
    await tx(scope, (q) => q.q(`update rollup_runs set status = 'ok', finished_at = now(), events_processed = $2, duration_ms = $3 where id = $1`, [run!.id, n, Date.now() - t0]));
    return { sessions: n, ms: Date.now() - t0 };
  } catch (e) {
    await tx(scope, (q) => q.q(`update rollup_runs set status = 'failed', finished_at = now(), error = $2 where id = $1`, [run!.id, (e as Error).message.slice(0, 500)])).catch(() => {});
    throw e;
  }
}

async function derive(q: Q, tenantId: string, since: string): Promise<number> {
  await q.q(
    `create temp table _bx_touched on commit drop as
       select distinct session_id from bx_pageviews where tenant_id = $1 and (received_at >= $2 or ts_start > now() - interval '2 days')`,
    [tenantId, since],
  );
  const ids = (await q.q<{ session_id: string }>(`select session_id from _bx_touched`)).map((r) => r.session_id);
  if (!ids.length) return 0;
  // Never call sys()-based helpers inside a tx (PGlite serialises transactions): read settings here.
  const settings = await q.one<{ experience: unknown }>(`select settings->'experience' as experience from tenants where id = $1`, [tenantId]);
  const keyList = parseExperienceSettings(settings?.experience).keySections;

  const pvs = await q.q<PV>(
    `select session_id, anon_id, pageview_id, path_t, ts_start, dur_ms, bp, synthetic from bx_pageviews
      where tenant_id = $1 and session_id in (select session_id from _bx_touched) order by session_id, ts_start`,
    [tenantId],
  );
  const evs = await q.q<EvAgg>(
    `select session_id, path_t, type, sum(n)::int n, count(*) filter (where selector like '%data-ap-key%')::int key_clicks
       from bx_events where tenant_id = $1 and session_id in (select session_id from _bx_touched) group by 1,2,3`,
    [tenantId],
  );
  const secs = await q.q<Sec>(
    `select session_id, section, max(visible_ms)::int visible_ms, max(words)::int words, bool_or(is_key) is_key
       from bx_sections where tenant_id = $1 and session_id in (select session_id from _bx_touched) group by 1,2`,
    [tenantId],
  );
  const rolls = await q.q<Roll>(
    `select session_id, utm_source, utm_medium, utm_campaign, referrer, device, converted, form_submits, calc_uses, dealer_locator, comparisons, downloads, whatsapp
       from session_rollup where tenant_id = $1 and session_id in (select session_id from _bx_touched)`,
    [tenantId],
  );
  const leads = await q.q<LeadRow>(
    `select l.id, l.anon_id, l.created_at, (l.status in ${QUALIFIED} or coalesce(o.converted, false)) qualified
       from leads l left join deal_outcomes o on o.lead_id = l.id
      where l.tenant_id = $1 and l.anon_id in (select distinct anon_id from bx_pageviews where tenant_id = $1 and session_id in (select session_id from _bx_touched))`,
    [tenantId],
  );

  const by = <T extends { session_id: string }>(rows: T[]) => {
    const m = new Map<string, T[]>();
    for (const r of rows) (m.get(r.session_id) ?? m.set(r.session_id, []).get(r.session_id)!).push(r);
    return m;
  };
  const pvBy = by(pvs), evBy = by(evs), secBy = by(secs);
  const rollBy = new Map(rolls.map((r) => [r.session_id, r]));
  const leadsBy = new Map<string, LeadRow[]>();
  for (const l of leads) (leadsBy.get(l.anon_id) ?? leadsBy.set(l.anon_id, []).get(l.anon_id)!).push(l);
  const keySet = new Set(keyList);

  const sessRows: Record<string, unknown>[] = [];
  const pageRows: Record<string, unknown>[] = [];
  for (const sid of ids) {
    const list = pvBy.get(sid);
    if (!list?.length) continue;
    const first = list[0];
    const roll = rollBy.get(sid) ?? null;
    const pages = list.map((p) => ({ path_t: p.path_t, ts: new Date(p.ts_start).getTime() }));
    const startMs = pages[0].ts;
    const endMs = Math.max(...list.map((p) => new Date(p.ts_start).getTime() + p.dur_ms));
    const events = evBy.get(sid) ?? [];
    const sections = (secBy.get(sid) ?? []).map((s) => ({ ...s, is_key: keySet.size ? keySet.has(s.section) : s.is_key }));
    const uturns = uturnPages(pages);
    const count = (type: string) => events.filter((e) => e.type === type).reduce((s, e) => s + e.n, 0);
    const rage = count("rage"), dead = count("dead"), err = count("error_click");
    const fieldPages = new Set(events.filter((e) => e.type === "field").map((e) => e.path_t));
    const formAbandon = fieldPages.size > 0 && (roll ? roll.form_submits === 0 : true);
    const frictionTypes = [rage > 0, dead > 0, err > 0, uturns.size > 0, formAbandon].filter(Boolean).length;
    const facts: SessionFacts = { pages, durMs: endMs - startMs, events, sections, roll };
    const score = eqi(facts, frictionTypes);
    const channel = roll ? classifyChannel(roll) : "other";
    const device = roll?.device ?? (first.bp === "mobile" ? "mobile" : first.bp === "tablet" ? "tablet" : "desktop");
    const lead = (leadsBy.get(first.anon_id) ?? []).find((l) => {
      const t = new Date(l.created_at).getTime();
      return t >= startMs - 60_000 && t <= endMs + 30 * 60_000;
    });
    const converted = !!roll?.converted || !!lead;
    const qualified = !!lead?.qualified;
    sessRows.push({
      session_id: sid, anon_id: first.anon_id, started_at: new Date(startMs).toISOString(), channel,
      source: roll?.utm_source ?? null, medium: roll?.utm_medium ?? null, campaign: roll?.utm_campaign ?? null,
      landing_t: pages[0].path_t, device, pages: list.length, dur_s: Math.round((endMs - startMs) / 1000),
      rage, dead, err, uturn: uturns.size, form_abandon: formAbandon, key_actions: score.keyActions,
      key_reach: score.keyReach, read_depth: score.readDepth, eqi: score.eqi, converted, lead_id: lead?.id ?? null, qualified,
      synthetic: list.some((p) => p.synthetic),
    });
    const per = new Map<string, number>();
    for (const p of list) per.set(p.path_t, (per.get(p.path_t) ?? 0) + 1);
    for (const [path_t, views] of per) {
      const pe = events.filter((e) => e.path_t === path_t);
      pageRows.push({
        session_id: sid, path_t, started_at: new Date(startMs).toISOString(), channel, device, views, is_landing: path_t === pages[0].path_t,
        rage: pe.some((e) => e.type === "rage"), dead: pe.some((e) => e.type === "dead"), err: pe.some((e) => e.type === "error_click"),
        uturn: uturns.has(path_t), fab: formAbandon && fieldPages.has(path_t), conv: converted, qualified, eqi: score.eqi,
        synthetic: list.some((p) => p.synthetic),
      });
    }
  }

  const has_replay = `exists (select 1 from bx_replay_chunks c where c.tenant_id = $1 and c.session_id = x.session_id)`;
  for (let i = 0; i < sessRows.length; i += 500) {
    await q.q(
      `insert into bx_sessions (tenant_id, session_id, anon_id, started_at, channel, source, medium, campaign, landing_t, device, pages, dur_s,
                                rage, dead, err, uturn, form_abandon, key_actions, key_reach, read_depth, eqi, converted, lead_id, qualified, has_replay, synthetic, updated_at)
       select $1, x.session_id, x.anon_id, x.started_at, x.channel, x.source, x.medium, x.campaign, x.landing_t, x.device, x.pages, x.dur_s,
              x.rage, x.dead, x.err, x.uturn, x.form_abandon, x.key_actions, x.key_reach, x.read_depth, x.eqi, x.converted, x.lead_id, x.qualified, ${has_replay}, x.synthetic, now()
         from jsonb_to_recordset($2::jsonb) as x(session_id text, anon_id text, started_at timestamptz, channel text, source text, medium text, campaign text,
              landing_t text, device text, pages int, dur_s int, rage int, dead int, err int, uturn int, form_abandon boolean, key_actions int,
              key_reach real, read_depth real, eqi real, converted boolean, lead_id uuid, qualified boolean, synthetic boolean)
       on conflict (tenant_id, session_id) do update set
         anon_id = excluded.anon_id, started_at = excluded.started_at, channel = excluded.channel, source = excluded.source, medium = excluded.medium,
         campaign = excluded.campaign, landing_t = excluded.landing_t, device = excluded.device, pages = excluded.pages, dur_s = excluded.dur_s,
         rage = excluded.rage, dead = excluded.dead, err = excluded.err, uturn = excluded.uturn, form_abandon = excluded.form_abandon,
         key_actions = excluded.key_actions, key_reach = excluded.key_reach, read_depth = excluded.read_depth, eqi = excluded.eqi,
         converted = excluded.converted, lead_id = excluded.lead_id, qualified = excluded.qualified, has_replay = excluded.has_replay,
         synthetic = excluded.synthetic, updated_at = now()`,
      [tenantId, JSON.stringify(sessRows.slice(i, i + 500))],
    );
  }
  await q.q(`delete from bx_session_pages where tenant_id = $1 and session_id in (select session_id from _bx_touched)`, [tenantId]);
  for (let i = 0; i < pageRows.length; i += 1000) {
    await q.q(
      `insert into bx_session_pages (tenant_id, session_id, path_t, started_at, channel, device, views, is_landing, rage, dead, err, uturn, fab, conv, qualified, eqi, synthetic)
       select $1, x.* from jsonb_to_recordset($2::jsonb) as x(session_id text, path_t text, started_at timestamptz, channel text, device text, views int,
              is_landing boolean, rage boolean, dead boolean, err boolean, uturn boolean, fab boolean, conv boolean, qualified boolean, eqi real, synthetic boolean)`,
      [tenantId, JSON.stringify(pageRows.slice(i, i + 1000))],
    );
  }
  return sessRows.length;
}
