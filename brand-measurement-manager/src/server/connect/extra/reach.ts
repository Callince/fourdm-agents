import "server-only";
import { tx } from "../../db";
import { isBadField, W_META_REACH, wAds } from "../ads";
import { normalizeReach } from "../adnorm";
import { replaceReach } from "../adstore";
import { CATALOG, type CatalogItem } from "../catalog";
import { resolveAccess } from "../creds";
import { isDemoTenant, listConnections } from "../store";
import { fmt, isDate, list, refusal, why, type Raw } from "./common";

/**
 * Exact-period reach, on demand. Reach is not additive, so a custom period cannot be built from the weekly rows: the
 * platform is asked for its own de-duplicated reach, frequency, impressions and spend over exactly `from → to`, with
 * no date dimension, for the account, each campaign and each ad set. The answer is stored in ad_reach with
 * period_start = from and period_end = to, replacing any earlier answer for the same platform, level and period.
 *
 * FIELD NAMES. Meta: ads.W_META_REACH (measured live by the sibling Campaign Manager). LinkedIn: BEST-EFFORT —
 * `approximate_unique_impressions` is LinkedIn's member reach; the call is allowed to fail and then says so.
 * Google Ads reports no reach through this connector and is not asked.
 */

export type ReachLevel = "account" | "campaign" | "adset";
export type ExactReach = { rows: number; platforms: string[]; messages: string[] };
const LEVELS: ReachLevel[] = ["account", "campaign", "adset"];
const LINKEDIN_REACH = "approximate_unique_impressions";
type ReachSpec = { fields: Record<ReachLevel, string[]>; reach: string; bestEffort: boolean };
/** Read at call time, not at import: this file and ads.ts import each other. */
const reachSpec = (platform: string): ReachSpec | null =>
  platform === "meta" ? { fields: W_META_REACH, reach: "reach", bestEffort: false }
  : platform === "linkedin" ? { fields: { account: ["account_id", LINKEDIN_REACH, "impressions", "spend"], campaign: ["account_id", "campaign", LINKEDIN_REACH, "impressions", "spend"], adset: [] }, reach: LINKEDIN_REACH, bestEffort: true }
  : null;
export const REACH_PLATFORMS = ["meta", "linkedin"];

const QUIET = process.env.BMM_PROVIDERS === "off";
const WAITS = QUIET ? [0, 0] : [3, 12];
const sleep = (s: number) => new Promise<void>((r) => setTimeout(r, s * 1000));

/** Is the platform's own reach for exactly this period stored at this level (whatever stored it: a pull, this call, or the demo world)? */
export async function hasExactReach(tenantId: string, period: { from: string; to: string }, level: ReachLevel = "account"): Promise<boolean> {
  if (!isDate(period?.from) || !isDate(period?.to)) return false;
  const r = await tx([tenantId], (q) => q.one<{ n: number }>(
    `select count(*)::int n from ad_reach where tenant_id = $1 and level = $2 and period_start = $3::date and period_end = $4::date and reach is not null`, [tenantId, level, period.from, period.to])).catch(() => null);
  return (r?.n ?? 0) > 0;
}

const g = globalThis as unknown as { __bmmExactReach?: Map<string, Promise<ExactReach>> };
const inflight = (g.__bmmExactReach ??= new Map<string, Promise<ExactReach>>());

/**
 * Ask every reach-capable ad platform the brand has connected for its reach over exactly `period`, and store it.
 * Safe to call twice (the rows of the period are replaced; two calls at once share one run). Never throws: when
 * nothing can be asked, or a platform refuses, the reason is in `messages` and `rows` is what was stored.
 */
export function pullExactReach(tenantId: string, period: { from: string; to: string }, opts?: { levels?: ReachLevel[] }): Promise<ExactReach> {
  const levels = LEVELS.filter((l) => !opts?.levels || opts.levels.includes(l));
  const key = `${tenantId}|${period?.from}|${period?.to}|${levels.join()}`;
  const cur = inflight.get(key);
  if (cur) return cur;
  const p = run(tenantId, period, levels)
    .catch((e): ExactReach => ({ rows: 0, platforms: [], messages: [`Reach for ${period?.from} → ${period?.to} could not be read: ${why(e)}`] }))
    .finally(() => inflight.delete(key));
  inflight.set(key, p);
  return p;
}

async function run(tenantId: string, period: { from: string; to: string }, levels: ReachLevel[]): Promise<ExactReach> {
  const out: ExactReach = { rows: 0, platforms: [], messages: [] };
  if (await isDemoTenant(tenantId)) return { ...out, messages: ["Demo brand: reach comes from the demo world"] };
  if (!isDate(period?.from) || !isDate(period?.to) || period.from > period.to) return { ...out, messages: ["Reach was not read: the period needs a start and an end date (YYYY-MM-DD), start first"] };
  if (!levels.length) return { ...out, messages: ["Reach was not read: no level was asked for"] };
  const { from, to } = period;
  const startedAt = new Date().toISOString();

  const conns = (await listConnections(tenantId)).filter((c) => c.status === "ready");
  const able = conns.map((conn) => ({ conn, item: CATALOG.find((c) => c.key === conn.key) })).filter((x): x is { conn: (typeof conns)[number]; item: CatalogItem } => !!x.item && x.item.feeds === "ads" && !!reachSpec(x.item.platform ?? ""));
  if (!able.length) {
    const others = conns.map((c) => CATALOG.find((x) => x.key === c.key)).filter((x) => x?.feeds === "ads").map((x) => x!.label);
    return { ...out, messages: [`No ad account that reports reach is connected and ready${others.length ? ` (${list(others)} ${others.length > 1 ? "do" : "does"} not report de-duplicated reach)` : ""} — connect Meta Ads to measure reach for ${from} → ${to}`] };
  }

  for (const { conn, item } of able) {
    const platform = item.platform!;
    const spec = reachSpec(platform)!;
    const connector = item.windsor[0];
    const sel = conn.accounts.map((a) => a.id);
    let stored = 0;
    const got: string[] = [];
    try {
      const access = await resolveAccess(tenantId, item, conn.route);
      for (const level of levels) {
        const fields = spec.fields[level];
        if (!fields.length) continue;
        let raw: Raw[] | null = null;
        for (let i = 0; raw === null; i++) {
          try {
            raw = (await wAds(access, item, connector, fields, conn.accounts, { from, to, timeoutMs: 300_000 })).rows;
          } catch (e) {
            // A refusal, a credential problem, or the last try: give up on this level and say why.
            if (refusal(e) || /rejected|isn't attached|no longer has|is selected|API key/i.test(why(e)) || i >= WAITS.length) throw e;
            await sleep(WAITS[i]);
          }
        }
        if (spec.reach !== "reach") {
          if (isBadField(connector, spec.reach)) throw new Error(`the connector does not recognise ${spec.reach}`);
          raw = raw.map((r) => ({ ...r, reach: r[spec.reach] }));
        }
        // Only what the platform reported as reach is exact reach: a row without it is not stored.
        const rows = normalizeReach(platform, raw, sel, { from, to }, level).rows.filter((r) => r.reach != null);
        await replaceReach(tenantId, conn.route, platform, level, from, to, rows);
        stored += rows.length;
        if (rows.length) got.push(`${fmt(rows.length)} ${level === "adset" ? "ad set" : level}${rows.length > 1 ? "s" : ""}`);
      }
      out.rows += stored;
      if (stored) {
        out.platforms.push(platform);
        out.messages.push(`${item.label}: reach, frequency, impressions and spend for exactly ${from} → ${to} — ${list(got)}`);
      } else out.messages.push(`${item.label}: the platform reported no reach for ${from} → ${to} (no delivery in the period, or outside what it keeps)`);
    } catch (e) {
      out.rows += stored;
      if (stored) out.platforms.push(platform);
      const reason = (e instanceof Error ? why(e) : String(e)).replace(/^unexpected error \((.*)\)$/, "$1");
      out.messages.push(spec.bestEffort
        ? `${item.label} reach not available from this connector: ${reason.slice(0, 220)}`
        : `${item.label}: reach for ${from} → ${to} could not be read (${reason.slice(0, 220)})${stored ? ` — ${list(got)} were stored before it failed` : " — nothing was stored for it"}`);
    }
  }
  // Written to the pull log, so the page can show it and every cached result of the brand is recomputed with the new rows.
  // Nothing stored → nothing recorded: a call that changed no data must not make the cached results stale.
  if (out.rows > 0) await tx([tenantId], (q) => q.q(
    `insert into pull_runs (tenant_id, trigger, days, started_at, finished_at, ok, rows, messages) values ($1, 'reach', null, $2, now(), $3, $4::jsonb, $5::jsonb)`,
    [tenantId, startedAt, true, JSON.stringify({ reach: out.rows }), JSON.stringify(out.messages)])).catch(() => {});
  return out;
}
