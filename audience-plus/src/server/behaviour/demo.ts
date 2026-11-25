import "server-only";
import crypto from "node:crypto";
import { tx } from "@/server/db";
import { rng } from "@/server/assessments/stats";
import { breakpointOf } from "@/lib/experience";
import { deriveSessions } from "./derive";

/**
 * SYNTHETIC Experience-analytics data for the demo brand only (tenants.is_demo). Built on top of the
 * demo's existing synthetic sessions so channels, devices and conversions line up. Every row is
 * flagged synthetic = true and every screen labels it. No recordings are fabricated.
 *
 * Planted effects (so the science layer has something real to find in the demo):
 *  1. Paid-social visitors reach the EMI calculator but read it for ~40% of the time SEO visitors do.
 *  2. On mobile, "Choose this dealer" is unresponsive for a share of visits → dead clicks + U-turns.
 *  3. Colour swatches draw rage clicks on mobile.
 *  4. The test-ride form loses people at the phone field (long dwell, then abandon).
 */

type Sec = { id: string; words: number; key?: boolean };
type Ctrl = { sel: string; label: string; weight: number };
const PAGES: Record<string, { sections: Sec[]; controls: Ctrl[] }> = {
  "/": {
    sections: [{ id: "hero", words: 60, key: true }, { id: "models", words: 80, key: true }, { id: "why-electric", words: 120 }, { id: "learn", words: 90 }],
    controls: [
      { sel: 'a[data-ap-key="book-test-ride"]', label: "Book a test ride (hero)", weight: 3 },
      { sel: 'a[data-ap-key="explore-model"]', label: "Explore S1 Pro (hero)", weight: 2 },
      { sel: 'a[data-ap-key="find-dealer"]', label: "Find a dealer (home)", weight: 2 },
      { sel: 'a[data-ap-key="calc-emi"]', label: "Calculate EMI (home)", weight: 1.5 },
    ],
  },
  model: {
    sections: [{ id: "model-hero", words: 50, key: true }, { id: "highlights", words: 90 }, { id: "specs-price", words: 220, key: true }],
    controls: [
      { sel: 'a[data-ap-key="book-test-ride"]', label: "Book a test ride", weight: 3 },
      { sel: 'button[data-ap-key="colour-swatch"]', label: "", weight: 2 },
    ],
  },
  "/emi": { sections: [{ id: "emi-calculator", words: 140, key: true }], controls: [{ sel: 'a[data-ap-key="book-test-ride"]', label: "Book a test ride (EMI)", weight: 2 }] },
  "/dealers": {
    sections: [{ id: "dealer-locator", words: 60, key: true }],
    controls: [
      { sel: 'button[data-ap-key="choose-dealer"]', label: "Choose this dealer", weight: 3 },
      { sel: 'button[data-ap-key="request-callback"]', label: "Request a callback", weight: 1 },
      { sel: 'a[data-ap-key="book-test-ride"]', label: "Book a test ride here", weight: 2 },
    ],
  },
  "/test-ride": { sections: [{ id: "test-ride-form", words: 80, key: true }], controls: [{ sel: 'button[data-ap-key="submit-test-ride"]', label: "Book a test ride (submit)", weight: 2 }] },
  other: { sections: [{ id: "content", words: 300 }], controls: [{ sel: "main > article > p", label: "", weight: 1 }] },
};
const pageDef = (p: string) => PAGES[p] ?? (p.startsWith("/models/") ? PAGES.model : PAGES.other);
const normPath = (p: string) => (p === "/emi-calculator" ? "/emi" : p === "/book-test-ride" ? "/test-ride" : p);

export async function seedDemoBehaviour(tenantId: string, opts: { days?: number; max?: number } = {}) {
  const days = opts.days ?? 90, max = opts.max ?? 6000;
  const t = await tx([tenantId], (q) => q.one<{ is_demo: boolean }>(`select is_demo from tenants where id = $1`, [tenantId]));
  if (!t?.is_demo) throw new Error("Synthetic behaviour can only be loaded into the demo brand");
  const sessions = await tx([tenantId], (q) =>
    q.q<{ session_id: string; anon_id: string; started_at: Date; duration_s: number; path: string[]; device: string | null; utm_medium: string | null; referrer: string | null; converted: boolean; dealer_locator: number }>(
      `select session_id, anon_id, started_at, duration_s, path, device, utm_medium, referrer, converted, dealer_locator from session_rollup
        where tenant_id = $1 and started_at >= now() - ($2 || ' days')::interval and cardinality(path) > 0
        order by started_at desc limit $3`,
      [tenantId, String(days), max],
    ),
  );
  const r = rng(20261121);
  const chance = (p: number) => r() < p;
  const pick = <T,>(xs: T[], w: (x: T) => number) => {
    const tot = xs.reduce((s, x) => s + w(x), 0);
    let v = r() * tot;
    for (const x of xs) if ((v -= w(x)) <= 0) return x;
    return xs[xs.length - 1];
  };
  const pvs: Record<string, unknown>[] = [], evs: Record<string, unknown>[] = [], secs: Record<string, unknown>[] = [], moves: Record<string, unknown>[] = [];
  for (const s of sessions) {
    const device = s.device === "mobile" ? "mobile" : s.device === "tablet" ? "tablet" : "desktop";
    const vw = device === "mobile" ? 390 : device === "tablet" ? 820 : 1440;
    const bp = breakpointOf(vw);
    const paidSocial = /paid_social|paidsocial/i.test(s.utm_medium ?? "");
    const seo = !s.utm_medium && /google|bing/i.test(s.referrer ?? "");
    const paths = s.path.map(normPath).slice(0, 12);
    // The demo's dealer-locator use is an event, not always a page in the path: give it its page.
    if (s.dealer_locator > 0 && !paths.includes("/dealers")) paths.splice(Math.max(1, paths.length - 1), 0, "/dealers");
    const start = new Date(s.started_at).getTime();
    const span = Math.max(20, s.duration_s) * 1000;
    let tCur = start;
    for (let i = 0; i < paths.length; i++) {
      const p = paths[i];
      const pvId = `pv_${crypto.createHash("sha1").update(`${s.session_id}:${i}`).digest("hex").slice(0, 16)}`;
      const dwell = Math.max(3000, Math.round((span / paths.length) * (0.5 + r())));
      const def = pageDef(p);
      let seq = 0;
      const ev = (type: string, sel: string | null, label: string | null, extra: Record<string, unknown> = {}) =>
        evs.push({ pageview_id: pvId, seq: seq++, session_id: s.session_id, anon_id: s.anon_id, ts: new Date(tCur + Math.round(r() * dwell)).toISOString(), type, path_t: p, bp, selector: sel, ox: Math.round(r() * 1000) / 1000, oy: Math.round(r() * 1000) / 1000, label: label || null, field: null, ms: null, n: 1, ...extra });
      // clicks on the page's controls
      const nClicks = Math.round(r() * 4);
      for (let c = 0; c < nClicks; c++) {
        const ctl = pick(def.controls, (x) => x.weight);
        ev("click", ctl.sel, ctl.label);
      }
      // (2) unresponsive dealer button on mobile
      if (p === "/dealers" && device === "mobile" && chance(0.22)) {
        ev("click", 'button[data-ap-key="choose-dealer"]', "Choose this dealer");
        ev("dead", 'button[data-ap-key="choose-dealer"]', "Choose this dealer");
      }
      // (3) colour swatch rage on mobile
      if (p.startsWith("/models/") && device === "mobile" && chance(0.12)) ev("rage", 'button[data-ap-key="colour-swatch"]', null, { n: 3 });
      if (chance(0.02)) ev("error_click", def.controls[0].sel, def.controls[0].label || null);
      // (4) test-ride form dwell and abandon at phone
      if (p === "/test-ride") {
        for (const [f, ms] of [["name", 4000], ["phone", s.converted ? 6000 : 21000], ["city", 3000]] as [string, number][]) {
          if (f === "city" && !s.converted && chance(0.6)) break;
          evs.push({ pageview_id: pvId, seq: seq++, session_id: s.session_id, anon_id: s.anon_id, ts: new Date(tCur + 2000).toISOString(), type: "field", path_t: p, bp, selector: null, ox: null, oy: null, label: null, field: f, ms: Math.round(ms * (0.6 + r() * 0.8)), n: 1 });
        }
      }
      // sections: reach and visible time; (1) paid social skims the EMI calculator
      for (const sec of def.sections) {
        const reached = sec.id === def.sections[0].id || chance(device === "mobile" ? 0.55 : 0.7);
        let readFactor = 0.4 + r() * 0.9;
        if (sec.id === "emi-calculator") readFactor = paidSocial ? 0.25 + r() * 0.25 : seo ? 0.7 + r() * 0.6 : 0.5 + r() * 0.5;
        const ms = reached ? Math.round((sec.words / 200) * 60000 * readFactor) : 0;
        secs.push({ pageview_id: pvId, section: sec.id, session_id: s.session_id, path_t: p, ts: new Date(tCur).toISOString(), visible_ms: ms, words: sec.words, is_key: !!sec.key });
      }
      if (bp === "desktop") {
        const cells: Record<string, number> = {};
        for (let k = 0; k < 40; k++) {
          const c = Math.min(39, Math.max(0, Math.round(20 + (r() - 0.5) * 30))), row = Math.round(r() * 40);
          cells[`${c},${row}`] = (cells[`${c},${row}`] ?? 0) + 1;
        }
        moves.push({ pageview_id: pvId, path_t: p, bp, ts: new Date(tCur).toISOString(), cells });
      }
      const maxScroll = Math.min(100, Math.round(30 + r() * 70));
      pvs.push({ pageview_id: pvId, session_id: s.session_id, anon_id: s.anon_id, path_t: p, ts_start: new Date(tCur).toISOString(), dur_ms: dwell, max_scroll: maxScroll, doc_h: device === "mobile" ? 5200 : 3800, vw, vh: device === "mobile" ? 780 : 900, bp, lcp_ms: Math.round(1200 + r() * 2200), inp_ms: Math.round(60 + r() * 240), cls: Math.round(r() * 120) / 1000 });
      tCur += dwell;
      // U-turn: back from the dealer page within seconds (mobile, after a dead click)
      if (p === "/dealers" && device === "mobile" && i > 0 && chance(0.18)) {
        const back = paths[i - 1];
        pvs.push({ pageview_id: `pv_${crypto.createHash("sha1").update(`${s.session_id}:u${i}`).digest("hex").slice(0, 16)}`, session_id: s.session_id, anon_id: s.anon_id, path_t: back, ts_start: new Date(tCur + 4000).toISOString(), dur_ms: 8000, max_scroll: 40, doc_h: 5200, vw, vh: 780, bp, lcp_ms: 1500, inp_ms: 120, cls: 0.01 });
        tCur += 12000;
      }
    }
  }
  await tx([tenantId], async (q) => {
    await q.q(`delete from bx_events where tenant_id = $1 and pageview_id in (select pageview_id from bx_pageviews where tenant_id = $1 and synthetic)`, [tenantId]);
    await q.q(`delete from bx_sections where tenant_id = $1 and pageview_id in (select pageview_id from bx_pageviews where tenant_id = $1 and synthetic)`, [tenantId]);
    await q.q(`delete from bx_move where tenant_id = $1 and pageview_id in (select pageview_id from bx_pageviews where tenant_id = $1 and synthetic)`, [tenantId]);
    await q.q(`delete from bx_session_pages where tenant_id = $1 and synthetic`, [tenantId]);
    await q.q(`delete from bx_sessions where tenant_id = $1 and synthetic`, [tenantId]);
    await q.q(`delete from bx_pageviews where tenant_id = $1 and synthetic`, [tenantId]);
    for (let i = 0; i < pvs.length; i += 2000)
      await q.q(
        `insert into bx_pageviews (tenant_id, pageview_id, session_id, anon_id, path_t, ts_start, dur_ms, max_scroll, doc_h, vw, vh, bp, lcp_ms, inp_ms, cls, synthetic)
         select $1, x.*, true from jsonb_to_recordset($2::jsonb) as x(pageview_id text, session_id text, anon_id text, path_t text, ts_start timestamptz, dur_ms int, max_scroll int,
                doc_h int, vw int, vh int, bp text, lcp_ms int, inp_ms int, cls real) on conflict do nothing`,
        [tenantId, JSON.stringify(pvs.slice(i, i + 2000))],
      );
    for (let i = 0; i < evs.length; i += 3000)
      await q.q(
        `insert into bx_events (tenant_id, pageview_id, seq, session_id, anon_id, ts, type, path_t, bp, selector, ox, oy, label, field, ms, n)
         select $1, x.* from jsonb_to_recordset($2::jsonb) as x(pageview_id text, seq int, session_id text, anon_id text, ts timestamptz, type text, path_t text, bp text,
                selector text, ox real, oy real, label text, field text, ms int, n int) on conflict do nothing`,
        [tenantId, JSON.stringify(evs.slice(i, i + 3000))],
      );
    for (let i = 0; i < secs.length; i += 3000)
      await q.q(
        `insert into bx_sections (tenant_id, pageview_id, section, session_id, path_t, ts, visible_ms, words, is_key)
         select $1, x.* from jsonb_to_recordset($2::jsonb) as x(pageview_id text, section text, session_id text, path_t text, ts timestamptz, visible_ms int, words int, is_key boolean) on conflict do nothing`,
        [tenantId, JSON.stringify(secs.slice(i, i + 3000))],
      );
    for (let i = 0; i < moves.length; i += 2000)
      await q.q(
        `insert into bx_move (tenant_id, pageview_id, path_t, bp, ts, cells)
         select $1, x.* from jsonb_to_recordset($2::jsonb) as x(pageview_id text, path_t text, bp text, ts timestamptz, cells jsonb) on conflict do nothing`,
        [tenantId, JSON.stringify(moves.slice(i, i + 2000))],
      );
    await q.q(`update tenant_event_config set enabled_categories = array_append(array_remove(enabled_categories, 'experience'), 'experience') where tenant_id = $1`, [tenantId]);
  });
  const { republishNotice } = await import("@/server/settings");
  await tx([tenantId], (q) => republishNotice(q, tenantId));
  const { invalidateIngestCache } = await import("@/server/ingest/tenant");
  invalidateIngestCache(tenantId);
  const d = await deriveSessions(tenantId, { full: true });
  return { sessions: sessions.length, pageviews: pvs.length, events: evs.length, sections: secs.length, derived: d.sessions };
}

// ───────────── background run (PGlite takes a few minutes for ~100k rows; never block a request) ─────────────

type DemoJob = { state: "running" | "done" | "failed"; startedAt: string; finishedAt?: string; result?: Awaited<ReturnType<typeof seedDemoBehaviour>>; error?: string };
const gj = globalThis as unknown as { __apBxDemo?: Map<string, DemoJob> };
const jobs = (gj.__apBxDemo ??= new Map());

export function demoBehaviourStatus(tenantId: string): DemoJob | null {
  return jobs.get(tenantId) ?? null;
}

export function startDemoBehaviour(tenantId: string): DemoJob {
  const cur = jobs.get(tenantId);
  if (cur?.state === "running") return cur;
  const job: DemoJob = { state: "running", startedAt: new Date().toISOString() };
  jobs.set(tenantId, job);
  seedDemoBehaviour(tenantId, { max: 4000 })
    .then((r) => Object.assign(job, { state: "done", result: r, finishedAt: new Date().toISOString() }))
    .catch((e) => {
      console.error("[behaviour] demo seed failed:", e);
      Object.assign(job, { state: "failed", error: (e as Error).message, finishedAt: new Date().toISOString() });
    });
  return job;
}
