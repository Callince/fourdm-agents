import "server-only";
import crypto from "node:crypto";
import { sys, sysOne } from "../db";
import { runPy } from "../py";
import { learn, lesson, num } from "../lessons";

/**
 * The platform-algorithm knowledge base. Global reference data (the same for every client), kept in three tables:
 *   algo_platforms — every sub-platform of every digital asset, with its official change feeds
 *   algo_pointers  — what is known about how each platform ranks / distributes / delivers
 *   algo_updates   — dated changes read from the official feeds
 * A builder run READS the pointers from here (no model, no cost). Only two things ever cost anything: the first
 * load of the seed (free, bundled) and turning newly published changes into pointers (a small model call, made by
 * the algorithms agent only when there are undigested changes).
 */
export type Pointer = { id: string; platform: string; pointer: string; detail: string; status: string; source: string; applies_to: string[]; origin: string; updated_at: string };
export type Platform = { key: string; asset: string; asset_label: string; label: string; surfaces: string[]; feeds: { url: string; kind: string; official: boolean; match?: string }[]; sort: number; last_checked: string | null; pointers: number };
type Seed = { as_of: string; note: string; assets: { asset: string; label: string; platforms: { key: string; label: string; surfaces?: string[]; feeds?: { url: string; kind: string; official: boolean; match?: string }[]; pointers: { id: string; pointer: string; detail: string; status: string; source: string; applies_to: string[] }[] }[] }[] };

const g = globalThis as unknown as { __sbAlgoSeed?: Promise<{ platforms: number; pointers: number; as_of: string }> | null; __sbAlgoSeeded?: boolean };

/** Load the bundled seed into the database the first time (and add platforms / pointers a newer seed brings). */
export async function ensureSeed(onLog?: (m: string) => void): Promise<{ seeded: boolean; platforms: number; pointers: number }> {
  const have = await sysOne<{ p: number; n: number }>(`select (select count(*)::int from algo_platforms) p, (select count(*)::int from algo_pointers where origin = 'seed') n`);
  // Once per server start the bundled seed is compared with the database, so platforms a newer seed brings are added.
  if (g.__sbAlgoSeeded && (have?.p ?? 0) > 0 && (have?.n ?? 0) > 0) return { seeded: false, platforms: have!.p, pointers: have!.n };
  g.__sbAlgoSeed ??= (async () => {
    const seed = await runPy<Seed>("sb_algo_seed", {}, { timeoutMs: 60_000 });
    let sort = 0, n = 0, p = 0;
    for (const a of seed.assets ?? []) {
      for (const pl of a.platforms ?? []) {
        if (!pl?.key || !pl.label) continue;
        await sys(`insert into algo_platforms (key, asset, asset_label, label, surfaces, feeds, sort) values ($1,$2,$3,$4,$5::jsonb,$6::jsonb,$7)
                   on conflict (key) do update set asset = excluded.asset, asset_label = excluded.asset_label, label = excluded.label, surfaces = excluded.surfaces, feeds = excluded.feeds, sort = excluded.sort`,
          [pl.key, a.asset, a.label, pl.label, JSON.stringify(pl.surfaces ?? []), JSON.stringify((pl.feeds ?? []).filter((f) => f?.url)), sort++]);
        p++;
        const rows = (pl.pointers ?? []).filter((x) => x?.id && x.pointer).map((x) => ({ id: String(x.id), platform: pl.key, pointer: String(x.pointer), detail: String(x.detail ?? ""), status: x.status === "confirmed" ? "confirmed" : "inferred", source: String(x.source ?? ""), applies_to: Array.isArray(x.applies_to) ? x.applies_to : [] }));
        if (!rows.length) continue;
        const ins = await sys<{ id: string }>(
          `insert into algo_pointers (id, platform, pointer, detail, status, source, applies_to, origin)
           select x.id, x.platform, x.pointer, x.detail, x.status, x.source, x.applies_to, 'seed' from jsonb_to_recordset($1::jsonb) as x(id text, platform text, pointer text, detail text, status text, source text, applies_to jsonb)
           on conflict (id) do nothing returning id`, [JSON.stringify(rows)]);
        n += ins.length;
      }
    }
    return { platforms: p, pointers: n, as_of: seed.as_of };
  })();
  try {
    const r = await g.__sbAlgoSeed;
    g.__sbAlgoSeeded = true;
    if (r.pointers) onLog?.(`Algorithm knowledge base: ${r.pointers} pointer(s) loaded into the database from the bundled seed (${r.platforms} platforms, seed as of ${r.as_of}).`);
    const now = await sysOne<{ p: number; n: number }>(`select (select count(*)::int from algo_platforms) p, (select count(*)::int from algo_pointers where origin = 'seed') n`);
    return { seeded: r.pointers > 0, platforms: now?.p ?? r.platforms, pointers: now?.n ?? r.pointers };
  } finally {
    g.__sbAlgoSeed = null;
  }
}

export const listPlatforms = () =>
  sys<Platform>(`select p.key, p.asset, p.asset_label, p.label, p.surfaces, p.feeds, p.sort, to_char(p.last_checked at time zone 'utc', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') last_checked,
                        (select count(*)::int from algo_pointers a where a.platform = p.key and a.active) pointers from algo_platforms p order by p.sort`);

export const listPointers = (platform?: string) =>
  sys<Pointer>(`select id, platform, pointer, detail, status, source, applies_to, origin, to_char(updated_at at time zone 'utc', 'YYYY-MM-DD') updated_at from algo_pointers
                where active and ($1::text is null or platform = $1) order by platform, (origin = 'update') desc, id`, [platform ?? null]);

export type Update = { id: number; platform: string; date: string | null; title: string; url: string; official: boolean; summary: string | null; digested: boolean };
export const listUpdates = (limit = 80, onlyUndigested = false) =>
  sys<Update>(`select id, platform, to_char(date, 'YYYY-MM-DD') date, title, url, official, summary, digested from algo_updates where (not $2 or not digested)
               order by date desc nulls last, id desc limit $1`, [limit, onlyUndigested]);

export type Refresh = { added: number; sources: number; sources_ok: number; skipped: boolean; /** did not answer this time — tried again next time */ failed: string[]; /** closed to automated reading — rested for two weeks */ closed: string[]; error?: string };

/**
 * Read the platforms' change feeds and store what is new. Free (public pages), safe to call daily; a platform read in
 * the last `maxAgeHours` is skipped, so a second run on the same day does nothing. NEVER throws: whatever goes wrong
 * (no network, a feed that changed shape, a source that now refuses automated reading) comes back as a note and the
 * stored pointers are used as they are. A source that refuses automated reading is remembered and left alone for two
 * weeks, so it is not asked again on every run.
 */
export async function refreshAlgoUpdates(opts: { onLog?: (l: string) => void; maxAgeHours?: number; signal?: AbortSignal } = {}): Promise<Refresh> {
  const none: Refresh = { added: 0, sources: 0, sources_ok: 0, skipped: true, failed: [], closed: [] };
  try {
    await ensureSeed(opts.onLog);
    // paused while the network is down; a run that is stopped during the pause simply leaves the feeds for next time
    if (!(await (await import("../awake")).whenOnline(opts.onLog, opts.signal))) return { ...none, skipped: false, error: "stopped while waiting for the network" };
    const due = await sys<{ key: string; feeds: { url: string; kind: string; official: boolean; match?: string }[] }>(
      `select key, feeds from algo_platforms where jsonb_array_length(feeds) > 0 and (last_checked is null or last_checked < now() - make_interval(hours => $1::int))`, [opts.maxAgeHours ?? 20]);
    if (!due.length) return none;
    const all = due.flatMap((p) => (Array.isArray(p.feeds) ? p.feeds : []).filter((f) => typeof f?.url === "string" && /^https?:\/\//.test(f.url)).map((f) => ({ platform: p.key, url: f.url, kind: f.kind, official: f.official !== false, match: f.match })));
    const rested = new Set<string>();
    for (const u of new Set(all.map((f) => f.url))) if (num((await lesson(`feed:${u}`)).closed_until) > Date.now()) rested.add(u);
    const feeds = all.filter((f) => !rested.has(f.url));
    if (!feeds.length) {
      await sys(`update algo_platforms set last_checked = now() where key = any($1::text[])`, [due.map((d) => d.key)]);
      return { ...none, skipped: false, closed: [...rested] };
    }
    const r = await runPy<{ items: { platform: string; date: string | null; title: string; url: string; kind: string; official: boolean; summary: string }[]; sources: { url: string; ok: boolean; state?: string; items: number; error: string | null }[] }>(
      "sb_algo_fetch", { feeds, days: 45 }, { timeoutMs: 180_000, onLog: opts.onLog, signal: opts.signal });
    let added = 0;
    for (let i = 0; i < r.items.length; i += 400) {
      const rows = await sys<{ id: number }>(
        `insert into algo_updates (platform, date, title, url, kind, official, summary)
         select x.platform, x.date, x.title, coalesce(x.url, ''), coalesce(x.kind, ''), coalesce(x.official, false), x.summary
         from jsonb_to_recordset($1::jsonb) as x(platform text, date date, title text, url text, kind text, official boolean, summary text)
         where x.title is not null and exists (select 1 from algo_platforms p where p.key = x.platform)
         on conflict (platform, title, url) do nothing returning id`, [JSON.stringify(r.items.slice(i, i + 400))]).catch(() => []);
      added += rows.length;
    }
    await sys(`update algo_platforms set last_checked = now() where key = any($1::text[])`, [due.map((d) => d.key)]);
    const closedNow = r.sources.filter((x) => !x.ok && x.state === "closed");
    for (const c of closedNow) await learn(`feed:${c.url}`, { closed_until: Date.now() + 14 * 86400_000, reason: c.error ?? "closed" }, "the source does not allow automated reading — left alone for two weeks");
    for (const o of r.sources.filter((x) => x.ok)) if (num((await lesson(`feed:${o.url}`)).closed_until)) await learn(`feed:${o.url}`, { closed_until: 0 }, "readable again");
    return { added, sources: r.sources.length, sources_ok: r.sources.filter((x) => x.ok).length, skipped: false,
      failed: r.sources.filter((x) => !x.ok && x.state !== "closed").map((x) => `${x.url} — ${x.error ?? "did not answer"}`), closed: [...rested, ...closedNow.map((x) => x.url)] };
  } catch (e) {
    console.error("[algo] change feeds:", (e as Error).message);
    return { ...none, skipped: false, error: (e as Error).message.slice(0, 240) };
  }
}

/** Add pointers learnt from published changes, and mark those changes as digested. */
export async function addLearntPointers(rows: { platform: string; pointer: string; detail: string; status: string; source: string; applies_to: string[]; supersedes?: string }[], updateIds: number[]) {
  let added = 0;
  for (const x of rows) {
    const id = `${x.platform}-u${crypto.createHash("sha1").update(x.pointer.toLowerCase()).digest("hex").slice(0, 8)}`;
    const ins = await sys<{ id: string }>(`insert into algo_pointers (id, platform, pointer, detail, status, source, applies_to, origin) select $1,$2,$3,$4,$5,$6,$7::jsonb,'update' where exists (select 1 from algo_platforms where key = $2)
                                           on conflict (id) do update set detail = excluded.detail, source = excluded.source, updated_at = now() returning id`,
      [id, x.platform, x.pointer.slice(0, 300), x.detail.slice(0, 1200), x.status === "confirmed" ? "confirmed" : "inferred", x.source.slice(0, 500), JSON.stringify(x.applies_to)]);
    added += ins.length;
    if (ins.length && x.supersedes) await sys(`update algo_pointers set active = false, superseded_by = $2 where id = $1 and origin = 'seed'`, [x.supersedes, id]);
  }
  if (updateIds.length) await sys(`update algo_updates set digested = true where id = any($1::bigint[])`, [updateIds]);
  return added;
}

/** Changes too old to matter are closed without a model call (the seed already reflects them). */
export const closeOldUpdates = (days = 60) => sys(`update algo_updates set digested = true where not digested and date is not null and date < current_date - $1::int`, [days]);

export async function algoState() {
  const r = await sysOne<{ platforms: number; pointers: number; confirmed: number; learnt: number; updates: number; undigested: number; last: string | null }>(
    `select (select count(*)::int from algo_platforms) platforms, (select count(*)::int from algo_pointers where active) pointers, (select count(*)::int from algo_pointers where active and status = 'confirmed') confirmed,
            (select count(*)::int from algo_pointers where active and origin = 'update') learnt, (select count(*)::int from algo_updates) updates, (select count(*)::int from algo_updates where not digested) undigested,
            (select to_char(max(last_checked) at time zone 'utc', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') from algo_platforms) "last"`);
  return r ?? { platforms: 0, pointers: 0, confirmed: 0, learnt: 0, updates: 0, undigested: 0, last: null };
}

/**
 * The pointers a strategy discipline must obey, as prompt text. `platforms` narrows to the platforms that matter for
 * this brief; platform-confirmed pointers and ones learnt from recent changes come first. Read from the database.
 */
export async function pointersFor(discipline: string, opts: { platforms?: string[]; assets?: string[]; max?: number } = {}): Promise<{ text: string; count: number; platforms: string[] }> {
  const rows = await sys<Pointer & { label: string; asset: string }>(
    `select a.id, a.platform, a.pointer, a.detail, a.status, a.source, a.applies_to, a.origin, p.label, p.asset from algo_pointers a join algo_platforms p on p.key = a.platform
      where a.active and (a.applies_to ? $1 or $1 = 'all') and ($2::text[] is null or a.platform = any($2::text[]) or p.asset = any($3::text[]))
      order by (a.origin = 'update') desc, (a.status = 'confirmed') desc, p.sort, a.id`, [discipline, opts.platforms?.length || opts.assets?.length ? opts.platforms ?? [] : null, opts.assets ?? []]);
  // spread the allowance across platforms so one platform cannot crowd the rest out
  const max = opts.max ?? 70, by = new Map<string, typeof rows>();
  for (const r of rows) by.set(r.platform, [...(by.get(r.platform) ?? []), r]);
  const per = Math.max(3, Math.ceil(max / Math.max(1, by.size)));
  const picked = [...by.values()].flatMap((l) => l.slice(0, per)).slice(0, max);
  const lines: string[] = [];
  let cur = "";
  for (const r of picked) {
    if (r.label !== cur) { cur = r.label; lines.push(`\n${r.label}:`); }
    lines.push(`- [${r.id}${r.status === "confirmed" ? "" : ", inferred"}${r.origin === "update" ? ", recent change" : ""}] ${r.pointer}. ${r.detail}`);
  }
  return { text: lines.join("\n").trim(), count: picked.length, platforms: [...new Set(picked.map((r) => r.label))] };
}
