import "server-only";
import { CATALOG, catalogItem, type CatalogItem } from "./catalog";
import { resolveAccess, type Access } from "./creds";
import { ConnectError } from "./google";
import {
  DEFAULT_LEAD_EVENTS, foldGa4, foldGsc, googleHeadlineLookup, metaCreativeLookup, normalizeGa4, normalizeGenericAds, normalizeGoogleAds, normalizeGsc, normalizeMetaAds, normalizeSocial,
  type CreativeLookup, type HeadlineLookup,
} from "./normalize";
import { rawGa4, rawGa4LeadEvents, rawGsc, rawMetaAds, rawMetaCreatives, rawSocial, rawWindsorAds, W_GADS_ADGROUP, W_GADS_CAMPAIGN, W_GADS_HEADLINES, W_GENERIC_ADS } from "./sources";
import { analyzeTables, isDemoTenant, listConnections, mergeConfig, replaceAds, replaceGa4, replaceGsc, replaceSocial, type Connection, type Gap, type LastPull } from "./store";

/**
 * The pullers: for each READY connection, fetch the brand's selected accounts over the route it
 * uses, normalise, and replace the pulled window in ad_rows / ga4_rows / gsc_rows (and social_rows).
 *
 * Rules that hold for every route:
 *  - only ready connections are pulled, only their selected accounts are requested, and rows for
 *    any other account are dropped again before storage;
 *  - a period is fetched in chunks, newest first; each chunk replaces exactly its own date window in
 *    one transaction, and a chunk that fails leaves the rows already stored for it untouched;
 *  - nothing is ever invented: a failed chunk is reported as failed, a folded long tail is reported
 *    as folded, an unavailable field is reported as missing;
 *  - a chunk that fails for a passing reason (the source was slow, busy or unreachable) is kept as OWED on its
 *    connection (`gaps`). Owed chunks ride along with every later pull, and the scheduler starts a small pull by
 *    itself (api.ts → retryOwed) until none are left — so a bad hour at the source never leaves a hole for good.
 *
 * GA4 grain: `pullAll` stores DAILY rows (hour = null); `pullFirstParty` replaces the last 3 days
 * with HOURLY rows. Any given date therefore has exactly one grain, so sum() over ga4_rows is always
 * right whichever grain a date currently holds.
 */

export type PullResult = { ok: boolean; rows: { ads: number; ga4: number; gsc: number }; messages: string[] };
export type PullLog = (line: string) => void;

const DAY = 864e5;
const iso = (t: number) => new Date(t).toISOString().slice(0, 10);
const today = () => Date.UTC(new Date().getUTCFullYear(), new Date().getUTCMonth(), new Date().getUTCDate());
/** [from, to] windows of at most `size` days covering the last `days` days up to yesterday, newest first. */
export function chunks(days: number, size: number, end = today() - DAY): { from: string; to: string }[] {
  const out: { from: string; to: string }[] = [];
  const start = end - (days - 1) * DAY;
  for (let hi = end; hi >= start; hi -= size * DAY) out.push({ from: iso(Math.max(start, hi - (size - 1) * DAY)), to: iso(hi) });
  return out;
}

const GA4_CHUNK_CAP = 40_000; // rows stored per GA4 chunk before the long tail is folded
const GSC_CHUNK_CAP = 25_000; // rows stored per Search Console chunk before the long tail is folded
const GA4_CITY_LIMIT = 6_000; // rows/day above which `city` is left out of the request

type Outcome = { ok: boolean; rows: number; from: string; to: string; notes: string[]; failures: string[] };
const fmt = (n: number) => n.toLocaleString("en-IN");
const why = (e: unknown) => (e instanceof ConnectError ? e.message : `unexpected error (${(e as Error).message?.slice(0, 120)})`);

type Span = { from: string; to: string };
const spanDays = (c: Span) => Math.round((Date.parse(c.to) - Date.parse(c.from)) / DAY) + 1;

/**
 * Run `fn` over each period. A period that was too slow or too large to arrive (`shorter` on the error)
 * is read again as two halves, down to single days, so one heavy fortnight cannot lose the whole period.
 * If even single days fail, splitting stops for the rest of this source — the upstream is down, not slow.
 */
export type Ledger = { gaps: Map<string, Gap>; save: () => Promise<void> };
const gapKey = (kind: string, c: Span) => `${kind}|${c.from}|${c.to}`;
/** The periods owed on a connection (only as far back as the pull keeps data). */
export function openLedger(tenantId: string, conn: Connection, keepDays = 400): Ledger {
  const oldest = iso(today() - keepDays * DAY);
  const gaps = new Map<string, Gap>((conn.config?.gaps ?? []).filter((x) => x && x.to >= oldest).map((x) => [gapKey(x.kind, x), x]));
  return { gaps, save: () => mergeConfig(tenantId, conn.key, { gaps: [...gaps.values()].slice(0, 120) }).catch(() => {}) };
}
/** Owed periods of one kind, as extra windows for the list (those a window of `base` already covers are left out). */
const owedSpans = (base: Span[], led: Ledger | undefined, kind: string | undefined): Span[] =>
  !led || !kind ? [] : [...led.gaps.values()].filter((x) => x.kind === kind && !base.some((b) => b.from <= x.from && b.to >= x.to)).map((x) => ({ from: x.from, to: x.to }));

export async function eachChunk(base: Span[], label: string, log: PullLog, fn: (c: Span) => Promise<number>, parallel = 1, led?: Ledger, kind?: string): Promise<{ rows: number; failures: string[] }> {
  let rows = 0, next = 0, done = 0, stop = false, split = true;
  const failures: string[] = [];
  const extra = owedSpans(base, led, kind);
  if (extra.length) log(`${label}: ${extra.length} period(s) that failed on an earlier pull are being fetched again`);
  const list = [...base, ...extra];
  // Stored: nothing inside this window is owed any more.
  const paid = (c: Span) => {
    if (!led || !kind) return false;
    let hit = false;
    for (const [k, x] of led.gaps) if (x.kind === kind && x.from >= c.from && x.to <= c.to) hit = led.gaps.delete(k) || hit;
    return hit;
  };
  const owe = (c: Span, e: unknown) => {
    if (!led || !kind) return;
    const k = gapKey(kind, c);
    led.gaps.set(k, { kind, from: c.from, to: c.to, why: why(e).slice(0, 200), tries: (led.gaps.get(k)?.tries ?? 0) + 1 });
  };
  const read = async (c: Span): Promise<{ n: number; clean: boolean }> => {
    try {
      const n = await fn(c);
      if (paid(c)) await led!.save();
      return { n, clean: true };
    } catch (e) {
      const days = spanDays(c);
      if ((e as { shorter?: boolean }).shorter && split && !stop && days > 1) {
        const mid = Date.parse(c.from) + (Math.ceil(days / 2) - 1) * DAY;
        log(`${label}: ${c.from} → ${c.to} did not arrive (${why(e)}) — reading it as two shorter periods`);
        const a = await read({ from: iso(mid + DAY), to: c.to });
        const b = await read({ from: c.from, to: iso(mid) });
        if (a.clean && b.clean && paid(c)) await led!.save();
        return { n: a.n + b.n, clean: a.clean && b.clean };
      }
      if ((e as { shorter?: boolean }).shorter && days <= 1) split = false;
      failures.push(`${c.from} → ${c.to}: ${why(e)}`);
      // A credential or permission failure will not fix itself on the next chunk — and is not owed: it needs a person.
      const auth = e instanceof ConnectError && (e.status === 401 || e.status === 403 || /rejected|isn't attached|no longer has/i.test(e.message));
      if (auth) stop = true;
      else if (led && kind) {
        // A wider owed period that has now been read in parts is replaced by exactly the parts that failed.
        for (const [k, x] of led.gaps) if (x.kind === kind && x.from <= c.from && x.to >= c.to && !(x.from === c.from && x.to === c.to)) led.gaps.delete(k);
        owe(c, e);
        await led.save();
      }
      log(`${label}: ${c.from} → ${c.to} FAILED — ${why(e)}${led && kind && !auth ? " (kept as owed: it is fetched again automatically)" : ""}`);
      return { n: 0, clean: false };
    }
  };
  // `parallel` periods are in flight at once; each still replaces only its own date window, in its own transaction.
  const worker = async () => {
    while (!stop && next < list.length) {
      const c = list[next++];
      const r = await read(c);
      rows += r.n;
      done++;
      if (r.clean) log(`${label}: ${c.from} → ${c.to} · ${fmt(r.n)} rows (${done}/${list.length})`);
      else if (r.n) log(`${label}: ${c.from} → ${c.to} · ${fmt(r.n)} rows stored, part of the period failed (${done}/${list.length})`);
    }
  };
  await Promise.all(Array.from({ length: Math.max(1, Math.min(parallel, list.length)) }, worker));
  failures.sort().reverse();
  return { rows, failures };
}

// ───────────── paid media ─────────────

async function pullAds(tenantId: string, conn: Connection, item: CatalogItem, access: Access, days: number, log: PullLog, led?: Ledger): Promise<Outcome> {
  const sel = conn.accounts.map((a) => a.id);
  const notes = new Set<string>();
  const all = chunks(days, 1e6)[0];
  const platform = item.platform!;

  if (item.key === "meta_ads") {
    let creatives: CreativeLookup = new Map();
    try {
      log(`${item.label}: reading creative copy and ad set targeting…`);
      // Owed periods reach further back than this pull: read the creative copy for them too.
      const back = [all.from, ...owedSpans([all], led, "ads:meta").map((x) => x.from)].sort()[0];
      const c = await rawMetaCreatives(access, conn.accounts, back, all.to);
      creatives = metaCreativeLookup(c.rows, sel);
      c.notes.forEach((x) => notes.add(x));
    } catch (e) {
      notes.add(`Creative copy and targeting could not be read (${why(e)}) — the narrative and audience columns are empty for this pull`);
    }
    const standard = new Set<string>();
    let custom = 0;
    // Meta through Windsor is slow at ad × placement grain (measured: ~70 s for 2 days of a large account), so short chunks.
    const r = await eachChunk(chunks(days, 14), item.label, log, async (c) => {
      const raw = await rawMetaAds(access, conn.accounts, c.from, c.to);
      raw.notes.forEach((x) => notes.add(x));
      const n = normalizeMetaAds(raw.rows, sel, creatives, standard);
      if (n.dropped) notes.add(`Rows for accounts this brand did not select were discarded`);
      custom = Math.max(custom, n.customLeadCampaigns);
      await replaceAds(tenantId, conn.route, platform, c.from, c.to, n.rows);
      return n.rows.length;
    }, 3, led, "ads:meta");
    if (custom) notes.add(`${custom} leads-objective campaign(s) report no standard lead action; their custom pixel conversions are counted as leads`);
    return { ok: !r.failures.length, rows: r.rows, ...all, notes: [...notes], failures: r.failures };
  }

  if (item.key === "google_ads") {
    let headlines: HeadlineLookup = new Map();
    try {
      const h = await rawWindsorAds(access, "google_ads", item.label, W_GADS_HEADLINES, conn.accounts, all.from, all.to);
      headlines = googleHeadlineLookup(h.rows, sel);
    } catch (e) {
      notes.add(`Ad headlines could not be read (${why(e)}) — the narrative column is empty for this pull`);
    }
    notes.add("Google Ads reports conversions, not leads: the leads column holds the account's conversions — check its conversion actions are lead actions");
    const r = await eachChunk(chunks(days, 31), item.label, log, async (c) => {
      const [a, b] = await Promise.all([
        rawWindsorAds(access, "google_ads", item.label, W_GADS_ADGROUP, conn.accounts, c.from, c.to),
        rawWindsorAds(access, "google_ads", item.label, W_GADS_CAMPAIGN, conn.accounts, c.from, c.to),
      ]);
      [...a.notes, ...b.notes].forEach((x) => notes.add(x));
      const n = normalizeGoogleAds(a.rows, b.rows, sel, headlines);
      await replaceAds(tenantId, conn.route, platform, c.from, c.to, n.rows);
      return n.rows.length;
    }, 1, led, "ads:google");
    return { ok: !r.failures.length, rows: r.rows, ...all, notes: [...notes], failures: r.failures };
  }

  notes.add(`${item.label} is pulled at campaign × day on Windsor's common fields; ad set, creative and placement are not read for this platform`);
  const r = await eachChunk(chunks(days, 31), item.label, log, async (c) => {
    const raw = await rawWindsorAds(access, item.windsor[0], item.label, W_GENERIC_ADS, conn.accounts, c.from, c.to);
    raw.notes.forEach((x) => notes.add(x));
    const n = normalizeGenericAds(platform, item.label, raw.rows, sel);
    await replaceAds(tenantId, conn.route, platform, c.from, c.to, n.rows);
    return n.rows.length;
  }, 1, led, `ads:${platform}`);
  return { ok: !r.failures.length, rows: r.rows, ...all, notes: [...notes], failures: r.failures };
}

// ───────────── GA4 ─────────────

async function pullGa4(tenantId: string, conn: Connection, item: CatalogItem, access: Access, days: number, hourly: boolean, log: PullLog, led?: Ledger): Promise<Outcome> {
  const sel = conn.accounts.map((a) => a.id);
  const notes = new Set<string>();
  const all = chunks(days, 1e6)[0];
  const leadEvents = (conn.config?.lead_events?.length ? conn.config.lead_events : DEFAULT_LEAD_EVENTS).map((e) => e.trim()).filter(Boolean).slice(0, 8);
  notes.add(`Leads = GA4 events named ${leadEvents.join(", ")}`);

  // City multiplies the row count several times over. Size one day first and leave it out on a busy property.
  let city = !hourly;
  let primed: { from: string; rows: Record<string, unknown>[] } | null = null;
  if (city) {
    const probeDay = all.to;
    const p = await rawGa4(access, conn.accounts, probeDay, probeDay, { city: true });
    if (p.rows.length > GA4_CITY_LIMIT) {
      city = false;
      notes.add(`City is left out: with it this property returns ${fmt(p.rows.length)} rows a day`);
    } else primed = { from: probeDay, rows: p.rows };
  }

  // Hourly is for the live funnel, so it runs up to and including today (a partial day); daily stops at yesterday.
  const list = hourly ? chunks(days, 1, today()) : chunks(days, 7);
  const r = await eachChunk(list, `${item.label}${hourly ? " (hourly)" : ""}`, log, async (c) => {
    const raw = primed && c.from === c.to && c.from === primed.from ? { rows: primed.rows, notes: [] as string[] } : await rawGa4(access, conn.accounts, c.from, c.to, { hourly, city });
    raw.notes.forEach((x) => notes.add(x));
    let leadRows: Record<string, unknown>[] = [];
    try {
      const l = await rawGa4LeadEvents(access, conn.accounts, c.from, c.to, leadEvents, { hourly });
      leadRows = l.rows;
    } catch (e) {
      notes.add(`Lead events could not be read for part of the period (${why(e)}) — leads are missing there, not zero`);
    }
    const n = normalizeGa4(raw.rows, sel, { hourly, leadRows, leadEvents });
    const f = foldGa4(n.rows, GA4_CHUNK_CAP);
    if (f.folded.length) notes.add(`To keep the table loadable, ${[...new Set(f.folded)].join(" and ")} are grouped as "(other)"; totals are unchanged`);
    await replaceGa4(tenantId, conn.route, c.from, c.to, f.rows);
    return f.rows.length;
  }, 1, hourly ? undefined : led, "ga4:daily");
  return { ok: !r.failures.length, rows: r.rows, from: list[list.length - 1].from, to: list[0].to, notes: [...notes], failures: r.failures };
}

// ───────────── Search Console ─────────────

async function pullGsc(tenantId: string, conn: Connection, item: CatalogItem, access: Access, days: number, log: PullLog, led?: Ledger): Promise<Outcome> {
  const sel = conn.accounts.map((a) => a.id);
  const notes = new Set<string>();
  const all = chunks(days, 1e6)[0];
  const r = await eachChunk(chunks(days, 7), item.label, log, async (c) => {
    const raw = await rawGsc(access, conn.accounts, c.from, c.to);
    raw.notes.forEach((x) => notes.add(x));
    const n = normalizeGsc(raw.rows, sel);
    const f = foldGsc(n.rows, GSC_CHUNK_CAP);
    if (f.folded) notes.add(`Low-volume query × page rows beyond the top ${fmt(GSC_CHUNK_CAP)} a week are grouped per day as "(long tail)"; daily totals are unchanged`);
    await replaceGsc(tenantId, conn.route, c.from, c.to, f.rows);
    return f.rows.length;
  }, 1, led, "gsc");
  notes.add("Search Console publishes with a lag of about 3 days, so the newest days are empty");
  return { ok: !r.failures.length, rows: r.rows, ...all, notes: [...notes], failures: r.failures };
}

// ───────────── organic social ─────────────

async function pullSocial(tenantId: string, conn: Connection, item: CatalogItem, access: Access, days: number, log: PullLog, led?: Ledger): Promise<Outcome> {
  const sel = conn.accounts.map((a) => a.id);
  const all = chunks(days, 1e6)[0];
  let rows = 0;
  const failures: string[] = [];
  for (const [connector, platform] of [["facebook_organic", "facebook"], ["instagram", "instagram"]] as const) {
    if (!conn.accounts.some((a) => (a.connector ?? "facebook_organic") === connector)) continue;
    const r = await eachChunk(chunks(days, 31), platform === "facebook" ? "Facebook Page" : "Instagram", log, async (c) => {
      const raw = await rawSocial(access, connector, conn.accounts, c.from, c.to);
      const n = normalizeSocial(platform, raw.rows, sel);
      await replaceSocial(tenantId, conn.route, platform, c.from, c.to, n.rows);
      return n.rows.length;
    }, 1, led, `social:${platform}`);
    rows += r.rows;
    failures.push(...r.failures);
  }
  return { ok: !failures.length, rows, ...all, notes: [], failures };
}

// ───────────── orchestration ─────────────

type Plan = { ads: number; ga4: number; gsc: number; social: number; hourly: boolean; only?: ("ads" | "ga4" | "gsc" | "social")[]; record: boolean };

async function run(tenantId: string, plan: Plan, log: PullLog): Promise<PullResult> {
  const out: PullResult = { ok: true, rows: { ads: 0, ga4: 0, gsc: 0 }, messages: [] };
  if (await isDemoTenant(tenantId)) return { ...out, messages: ["Demo brand — it runs on bundled demo data; nothing was pulled from real accounts."] };
  const conns = (await listConnections(tenantId)).filter((c) => c.status === "ready");
  const work = conns.map((c) => ({ conn: c, item: catalogItem(c.key) })).filter((x): x is { conn: Connection; item: CatalogItem } => !!x.item && x.item.feeds !== "none" && (!plan.only || plan.only.includes(x.item.feeds as "ads")));
  if (!work.length) return { ...out, messages: [conns.length ? "The connected sources are not ones the pull reads." : "No connection is ready yet — nothing was pulled."] };

  // Different sources in parallel (the wait is upstream); chunks within one source in sequence.
  await Promise.all(
    work.map(async ({ conn, item }) => {
      let o: Outcome;
      // Only a recorded pull keeps a ledger; the hourly refresh owes nothing.
      const led = plan.record ? openLedger(tenantId, conn) : undefined;
      try {
        const access = await resolveAccess(tenantId, item, conn.route);
        o =
          item.feeds === "ads" ? await pullAds(tenantId, conn, item, access, plan.ads, log, led)
          : item.feeds === "ga4" ? await pullGa4(tenantId, conn, item, access, plan.ga4, plan.hourly, log, led)
          : item.feeds === "gsc" ? await pullGsc(tenantId, conn, item, access, plan.gsc, log, led)
          : await pullSocial(tenantId, conn, item, access, plan.social, log, led);
      } catch (e) {
        const w = chunks(item.feeds === "ads" ? plan.ads : plan.ga4, 1e6)[0];
        o = { ok: false, rows: 0, ...w, notes: [], failures: [why(e)] };
        log(`${item.label}: FAILED — ${why(e)}`);
      }
      if (item.feeds === "ads") out.rows.ads += o.rows;
      else if (item.feeds === "ga4") out.rows.ga4 += o.rows;
      else if (item.feeds === "gsc") out.rows.gsc += o.rows;
      if (!o.ok) out.ok = false;
      const head = o.failures.length
        ? `${item.label}: ${fmt(o.rows)} rows stored, but ${o.failures.length} part(s) of ${o.from} → ${o.to} failed — ${o.failures.slice(0, 2).join("; ")}${o.failures.length > 2 ? "; …" : ""}`
        : `${item.label}: ${fmt(o.rows)} rows for ${o.from} → ${o.to} (${conn.accounts.map((a) => a.name).join(", ")})`;
      const owed = led?.gaps.size ?? 0;
      const message = [head, ...(owed ? [`${owed} period(s) are owed and are fetched again automatically until they arrive`] : []), ...o.notes].join(" · ");
      out.messages.push(message);
      const last: LastPull = { at: new Date().toISOString(), ok: o.ok, rows: o.rows, from: o.from, to: o.to, message };
      if (plan.record) await mergeConfig(tenantId, conn.key, { last_pull: last, gaps: led ? [...led.gaps.values()].slice(0, 120) : (conn.config?.gaps ?? null) }).catch(() => {});
    }),
  );
  const order = CATALOG.map((c) => c.label);
  out.messages.sort((a, b) => order.findIndex((l) => a.startsWith(l)) - order.findIndex((l) => b.startsWith(l)));
  await analyzeTables(["ad_rows", "ga4_rows", "gsc_rows", "social_rows"]);
  return out;
}

const g = globalThis as unknown as { __pcmPulls?: Map<string, Promise<PullResult>> };
const inflight = (g.__pcmPulls ??= new Map<string, Promise<PullResult>>());
function once(id: string, fn: () => Promise<PullResult>): Promise<PullResult> {
  const cur = inflight.get(id);
  if (cur) return cur;
  const p = fn().finally(() => inflight.delete(id));
  inflight.set(id, p);
  return p;
}

/**
 * Pull paid + GA4 + Search Console (+ organic social) for the brand's ready connections, replacing
 * the pulled window. Default 180 days of ads, 90 days of GA4 / Search Console; `days` overrides all.
 */
export function pullAll(tenantId: string, opts: { days?: number; onLog?: PullLog } = {}): Promise<PullResult> {
  const d = opts.days && opts.days > 0 ? Math.min(Math.round(opts.days), 730) : null;
  return once(`all:${tenantId}`, () => run(tenantId, { ads: d ?? 180, ga4: d ?? 90, gsc: d ?? 90, social: d ?? 90, hourly: false, record: true }, opts.onLog ?? (() => {})));
}

/**
 * The hourly refresh for the live funnel: GA4 for the last 3 days at hourly grain, and Search
 * Console for the last 6 days (its newest ~3 days are always empty, so 6 covers 3 days of data).
 */
export function pullFirstParty(tenantId: string, opts: { onLog?: PullLog } = {}): Promise<PullResult> {
  // If a full pull is running it is already rewriting these tables; wait for it instead of racing it.
  const full = inflight.get(`all:${tenantId}`);
  if (full) return full;
  return once(`fp:${tenantId}`, () => run(tenantId, { ads: 0, ga4: 3, gsc: 6, social: 0, hourly: true, only: ["ga4", "gsc"], record: false }, opts.onLog ?? (() => {})));
}
