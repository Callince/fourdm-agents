import "server-only";
import { BIGQUERY_SCOPE, ConnectError, GOOGLE_READ_SCOPES, bearer, ga4KeyEvents, googleHttp, parseServiceAccountKey, serviceAccountToken } from "./google";
import type { Ga4PathRow } from "./normalize";

/**
 * GA4 BigQuery export — used automatically (the user's decision 3).
 *
 * When Google access exists for the brand (an OAuth sign-in, or a service-account key), every pull:
 *   1. asks the Analytics Admin API for the GA4 property's BigQuery link (bigQueryLinks.list);
 *   2. runs ONE read-only query over <project>.analytics_<property id>.events_* through BigQuery's
 *      REST API for the page paths of organic sessions;
 *   3. stores the result in ga4_paths with source = 'bigquery'.
 * When any step cannot be done, `bigQueryPaths` returns { ok: false, why } with the exact reason and
 * the caller reconstructs the flow from aggregates instead (source = 'reconstructed'). The user never
 * has to do anything in either case.
 *
 * NOT exercised against live Google in this build (no OAuth client, no linked property). The SQL
 * builder and the response parser are unit-tested with canned responses (scripts/s1-test.mts).
 */

type J = Record<string, unknown>;
export type BqLink = { project: string; dataset: string; location: string | null; daily: boolean; streaming: boolean };

/** bigQueryLinks.list → the links, with the dataset name GA4 always uses (analytics_<property id>). Pure parser exported for the tests. */
export function parseBigQueryLinks(json: J | null, propertyId: string): BqLink[] {
  return ((json?.bigqueryLinks as J[] | undefined) ?? [])
    .map((l) => ({
      project: String(l.project ?? "").replace(/^projects\//, ""),
      dataset: `analytics_${propertyId}`,
      location: l.datasetLocation ? String(l.datasetLocation) : null,
      daily: !!l.dailyExportEnabled || !!l.freshDailyExportEnabled,
      streaming: !!l.streamingExportEnabled,
    }))
    .filter((l) => l.project);
}

export async function listBigQueryLinks(token: string, propertyId: string): Promise<BqLink[]> {
  const r = await googleHttp(`https://analyticsadmin.googleapis.com/v1alpha/properties/${encodeURIComponent(propertyId)}/bigQueryLinks?pageSize=50`, { headers: bearer(token), timeoutMs: 30_000 });
  if (!r.ok) {
    const msg = String(((r.json?.error ?? {}) as J).message ?? `HTTP ${r.status}`).slice(0, 200);
    if (r.status === 403) throw new ConnectError("the Google account has no permission to read this GA4 property's BigQuery link", "It needs the Viewer role on the GA4 property and the Google Analytics Admin API enabled.", 403);
    throw new ConnectError(`the BigQuery link could not be read (${msg})`, undefined, r.status);
  }
  return parseBigQueryLinks(r.json, propertyId);
}

export type PathsSqlOpts = {
  project: string; dataset: string; from: string; to: string; keyEvents: string[];
  /** How a session is recognised as organic: the export's own session channel (newer exports), or the collected medium / search-engine referrer. */
  organic: "last_click" | "collected";
  maxSteps?: number; limit?: number;
};

const SEARCH_ENGINES = "google|bing|yahoo|duckduckgo|yandex|baidu|ecosia|brave|naver";

/**
 * The one query this app runs on the export. Read-only (a single SELECT). Every identifier and
 * literal is validated before it is placed in the text — nothing user-typed reaches the SQL.
 *
 * Result columns: landing_page, step, from_page, to_page, sessions, conversions
 *   step 1 = landing page → second page; to_page '(exit)' = the session ended on from_page;
 *   conversions = sessions on that edge that fired a key event at any point.
 */
export function pathsSql(o: PathsSqlOpts): string {
  if (!/^[A-Za-z0-9][A-Za-z0-9.:_-]{0,120}$/.test(o.project)) throw new ConnectError("the BigQuery project id has an unexpected form");
  if (!/^analytics_\d{1,20}$/.test(o.dataset)) throw new ConnectError("the BigQuery dataset name has an unexpected form");
  const day = (d: string) => {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(d)) throw new ConnectError("the date range has an unexpected form");
    return d.replace(/-/g, "");
  };
  const keys = o.keyEvents.filter((k) => /^[A-Za-z0-9_]{1,80}$/.test(k));
  const converted = keys.length ? `event_name IN (${keys.map((k) => `'${k}'`).join(", ")})` : "FALSE";
  const steps = Math.max(1, Math.min(o.maxSteps ?? 4, 8));
  const limit = Math.max(100, Math.min(o.limit ?? 5000, 20000));
  const param = (k: string, t: "string_value" | "int_value") => `(SELECT value.${t} FROM UNNEST(event_params) WHERE key = '${k}')`;
  const organic =
    o.organic === "last_click"
      ? "session_traffic_source_last_click.cross_channel_campaign.default_channel_group = 'Organic Search'"
      : `(collected_traffic_source.gclid IS NULL AND IFNULL(LOWER(collected_traffic_source.manual_medium), '') NOT IN ('cpc', 'ppc', 'paid', 'paidsearch', 'display', 'email', 'social') AND (LOWER(collected_traffic_source.manual_medium) = 'organic' OR REGEXP_CONTAINS(IFNULL(${param("page_referrer", "string_value")}, ''), r'^https?://([a-z0-9-]+\\.)*(${SEARCH_ENGINES})\\.[a-z.]+/')))`;
  return `-- Content Generation Manager: page paths of organic sessions (read-only)
WITH ev AS (
  SELECT user_pseudo_id,
         ${param("ga_session_id", "int_value")} AS sid,
         event_timestamp AS ts,
         event_name,
         REGEXP_EXTRACT(${param("page_location", "string_value")}, r'^https?://[^/?#]+([^?#]*)') AS path,
         ${organic} AS is_organic
  FROM \`${o.project}.${o.dataset}.events_*\`
  WHERE _TABLE_SUFFIX BETWEEN '${day(o.from)}' AND '${day(o.to)}'
),
sess AS (
  SELECT user_pseudo_id, sid, LOGICAL_OR(IFNULL(is_organic, FALSE)) AS organic, LOGICAL_OR(${converted}) AS converted
  FROM ev WHERE sid IS NOT NULL AND user_pseudo_id IS NOT NULL
  GROUP BY user_pseudo_id, sid
),
pv AS (
  SELECT e.user_pseudo_id, e.sid, e.ts, IF(e.path IS NULL OR e.path = '', '/', e.path) AS path,
         LAG(IF(e.path IS NULL OR e.path = '', '/', e.path)) OVER (PARTITION BY e.user_pseudo_id, e.sid ORDER BY e.ts) AS prev
  FROM ev e JOIN sess s ON s.user_pseudo_id = e.user_pseudo_id AND s.sid = e.sid
  WHERE s.organic AND e.event_name = 'page_view'
),
steps AS (
  SELECT user_pseudo_id, sid, path,
         ROW_NUMBER() OVER (PARTITION BY user_pseudo_id, sid ORDER BY ts) AS step,
         FIRST_VALUE(path) OVER (PARTITION BY user_pseudo_id, sid ORDER BY ts) AS landing_page,
         LEAD(path) OVER (PARTITION BY user_pseudo_id, sid ORDER BY ts) AS next_path
  FROM pv WHERE prev IS NULL OR prev != path
)
SELECT st.landing_page, st.step, st.path AS from_page, IFNULL(st.next_path, '(exit)') AS to_page,
       COUNT(*) AS sessions, COUNTIF(s.converted) AS conversions
FROM steps st JOIN sess s ON s.user_pseudo_id = st.user_pseudo_id AND s.sid = st.sid
WHERE st.step <= ${steps}
GROUP BY landing_page, step, from_page, to_page
ORDER BY sessions DESC
LIMIT ${limit}`;
}

/** BigQuery's {schema:{fields}, rows:[{f:[{v}]}]} → plain objects. Pure — exported for the tests. */
export function parseBigQueryRows(json: J | null): Record<string, string | null>[] {
  const fields = (((json?.schema ?? {}) as J).fields as J[] | undefined)?.map((f) => String(f.name)) ?? [];
  return ((json?.rows as J[] | undefined) ?? []).map((r) => {
    const cells = (r.f as J[] | undefined) ?? [];
    return Object.fromEntries(fields.map((name, i) => [name, cells[i]?.v == null ? null : String(cells[i].v)]));
  });
}

/** Query rows → ga4_paths rows. Pure — exported for the tests. Rows without a from_page or with no sessions are dropped. */
export function toPathRows(rows: Record<string, string | null>[], from: string, to: string): Ga4PathRow[] {
  const out: Ga4PathRow[] = [];
  for (const r of rows) {
    const sessions = Number(r.sessions ?? 0);
    const step = Number(r.step ?? 0);
    if (!r.from_page || !(sessions > 0) || !(step >= 1)) continue;
    out.push({ from_date: from, to_date: to, channel: "Organic Search", landing_page: (r.landing_page ?? "").slice(0, 500), step, from_page: r.from_page.slice(0, 500), to_page: (r.to_page ?? "(exit)").slice(0, 500), sessions, conversions: Math.min(sessions, Number(r.conversions ?? 0) || 0) });
  }
  return out;
}

class BqError extends Error {
  constructor(message: string, public status: number, public reason: string) {
    super(message);
  }
}

/** jobs.query, then getQueryResults until the job completes and every page is read. */
export async function bqQuery(token: string, link: Pick<BqLink, "project" | "location">, sql: string, opts: { maxRows?: number; waitMs?: number } = {}): Promise<Record<string, string | null>[]> {
  const base = `https://bigquery.googleapis.com/bigquery/v2/projects/${encodeURIComponent(link.project)}`;
  const fail = (r: { status: number; json: J | null }): never => {
    const e = (r.json?.error ?? {}) as J;
    const first = ((e.errors as J[] | undefined) ?? [])[0] ?? {};
    throw new BqError(String(e.message ?? `HTTP ${r.status}`).slice(0, 300), r.status, String(first.reason ?? e.status ?? ""));
  };
  let r = await googleHttp(`${base}/queries`, {
    method: "POST", headers: bearer(token), timeoutMs: 90_000,
    body: JSON.stringify({ query: sql, useLegacySql: false, timeoutMs: 60_000, maxResults: 5000, ...(link.location ? { location: link.location } : {}) }),
  });
  if (!r.ok) fail(r);
  const ref = (r.json?.jobReference ?? {}) as J;
  const jobUrl = (page?: string) => `${base}/queries/${encodeURIComponent(String(ref.jobId ?? ""))}?${new URLSearchParams({ timeoutMs: "60000", maxResults: "5000", ...(ref.location ? { location: String(ref.location) } : {}), ...(page ? { pageToken: page } : {}) })}`;
  const deadline = Date.now() + (opts.waitMs ?? 6 * 60_000);
  while (r.json?.jobComplete === false) {
    if (Date.now() > deadline) throw new BqError("the query did not finish in time", 504, "timeout");
    r = await googleHttp(jobUrl(), { headers: bearer(token), timeoutMs: 90_000 });
    if (!r.ok) fail(r);
  }
  const errs = (r.json?.errors as J[] | undefined) ?? [];
  if (errs.length) throw new BqError(String(errs[0].message ?? "the query failed").slice(0, 300), 400, String(errs[0].reason ?? ""));
  const rows = parseBigQueryRows(r.json);
  const schema = r.json?.schema;
  let page = String(r.json?.pageToken ?? "");
  while (page && rows.length < (opts.maxRows ?? 20000)) {
    const n = await googleHttp(jobUrl(page), { headers: bearer(token), timeoutMs: 90_000 });
    if (!n.ok) fail(n);
    rows.push(...parseBigQueryRows({ ...n.json, schema: n.json?.schema ?? schema }));
    page = String(n.json?.pageToken ?? "");
  }
  return rows;
}

export type BqOutcome =
  | { ok: true; rows: Ga4PathRow[]; link: BqLink; via: "oauth" | "direct"; organicBy: "last_click" | "collected"; keyEvents: string[]; notes: string[] }
  | { ok: false; why: string; fix?: string; link?: BqLink; via?: "oauth" | "direct" };

/** Injected so this module needs no database and can be tested: how to get a Google token for each route. */
export type GoogleTokens = { oauth?: () => Promise<string>; serviceAccountJson?: string | null };

const whyOf = (e: unknown) => (e instanceof ConnectError ? e.message : e instanceof BqError ? e.message : `unexpected error (${String((e as Error).message ?? e).slice(0, 120)})`);

/**
 * Find the property's export and read organic session paths from it. Never throws: when the export
 * cannot be used the answer says exactly why.
 */
export async function bigQueryPaths(tokens: GoogleTokens, propertyId: string, from: string, to: string, log: (line: string) => void = () => {}): Promise<BqOutcome> {
  if (!/^\d{4,20}$/.test(propertyId)) return { ok: false, why: `the GA4 property id “${propertyId}” is not a numeric property id, so its BigQuery dataset cannot be named` };
  const attempts: { via: "oauth" | "direct"; token: () => Promise<string> }[] = [];
  if (tokens.oauth) attempts.push({ via: "oauth", token: tokens.oauth });
  if (tokens.serviceAccountJson) attempts.push({ via: "direct", token: async () => serviceAccountToken(parseServiceAccountKey(tokens.serviceAccountJson!), [...GOOGLE_READ_SCOPES, BIGQUERY_SCOPE]) });
  if (!attempts.length)
    return { ok: false, why: "there is no Google sign-in or service-account key for this brand — Windsor.ai does not expose the BigQuery export", fix: "Nothing is required. To get exact paths, add Google access on the GA4 card (OAuth sign-in or a service-account key); the export is then found and used by itself." };

  let last: BqOutcome = { ok: false, why: "the export could not be reached" };
  for (const a of attempts) {
    const who = a.via === "oauth" ? "the signed-in Google account" : "the service account";
    try {
      const token = await a.token();
      const links = await listBigQueryLinks(token, propertyId);
      if (!links.length) {
        last = { ok: false, via: a.via, why: "this GA4 property has no BigQuery link — the export is not switched on in GA4 (Admin → Product links → BigQuery links)", fix: "Nothing is required. If the brand switches the export on in GA4, it is picked up on the next pull; history starts from the day it is switched on." };
        continue;
      }
      const link = links.find((l) => l.daily) ?? links[0];
      if (!link.daily && link.streaming) log(`BigQuery: the link exports the streaming (intraday) tables only — daily tables may be missing`);
      let keyEvents: string[] = [];
      const notes: string[] = [];
      try {
        keyEvents = await ga4KeyEvents(token, propertyId);
      } catch {
        notes.push("The property's key events could not be listed, so conversions on the paths are not counted (they are unknown, not zero)");
      }
      let rows: Record<string, string | null>[] | null = null;
      let organicBy: "last_click" | "collected" = "last_click";
      try {
        rows = await bqQuery(token, link, pathsSql({ project: link.project, dataset: link.dataset, from, to, keyEvents, organic: "last_click" }));
      } catch (e) {
        // Exports created before the session-scoped traffic source existed do not have the column.
        if (e instanceof BqError && /session_traffic_source_last_click|unrecognized name|field name .* does not exist/i.test(e.message)) {
          organicBy = "collected";
          notes.push("This export has no session channel column, so organic sessions are recognised by the collected medium (“organic”) or a search-engine referrer");
          rows = await bqQuery(token, link, pathsSql({ project: link.project, dataset: link.dataset, from, to, keyEvents, organic: "collected" }));
        } else throw e;
      }
      const paths = toPathRows(rows, from, to);
      if (!paths.length) {
        last = { ok: false, via: a.via, link, why: `the export (${link.project}.${link.dataset}) holds no organic page views between ${from} and ${to} — it may have been switched on only recently` };
        continue;
      }
      return { ok: true, rows: paths, link, via: a.via, organicBy, keyEvents, notes };
    } catch (e) {
      const msg = whyOf(e);
      const st = e instanceof BqError || e instanceof ConnectError ? e.status : undefined;
      if (e instanceof BqError && (st === 403 || /access denied|permission/i.test(msg)))
        last = { ok: false, via: a.via, why: `${who} is not allowed to query the export in BigQuery (${msg.slice(0, 160)})`, fix: a.via === "oauth" ? "Sign in again with Google so BigQuery read access is granted, using an account that has BigQuery Data Viewer and BigQuery Job User on the project." : "Give the service account BigQuery Data Viewer and BigQuery Job User on the project that holds the export." };
      else if (e instanceof BqError && (st === 404 || /not found/i.test(msg))) last = { ok: false, via: a.via, why: `the export dataset was not found in BigQuery (${msg.slice(0, 160)}) — the link exists but no table has been written yet, or the dataset was deleted` };
      else if (st === 403 && /insufficient.*scope|scope/i.test(msg)) last = { ok: false, via: a.via, why: `${who} was connected before BigQuery read access was asked for`, fix: "Sign in with Google again on the GA4 card — the consent screen now includes read-only BigQuery." };
      else last = { ok: false, via: a.via, why: msg };
    }
  }
  return last;
}
