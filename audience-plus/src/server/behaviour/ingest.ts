import "server-only";
import { z } from "zod";
import { tx } from "@/server/db";
import type { IngestConfig, IngestTenant } from "@/server/ingest/tenant";
import { hasExperienceConsent } from "@/server/ingest/collector";
import { isBot } from "@/server/ingest/ua";
import { scrubText } from "@/server/ingest/pii";
import { breakpointOf } from "@/lib/experience";
import { templatePath } from "./paths";

/**
 * Behaviour collector core (POST /c/[key]/b). Two tiers, decided per request:
 *
 *  consented — the visitor holds a live analytics grant AND a live experience grant (checked
 *              server-side against consent_records, never trusted from the browser). Rows are
 *              written per page view, keyed to the session and pseudonymous anon id.
 *  anon      — only when the brand switched the anonymous tier on (default off). Nothing is tied to
 *              a session or visitor: clicks and scroll depth become day-level counters and the
 *              request's cookies are ignored entirely.
 *
 * Anything else is dropped. Selectors, labels and paths are re-scrubbed here even though the SDK
 * already avoids personal data, so a broken or hostile client cannot write identifiers.
 */

export const BX_MAX_EVENTS = 200;
export const BX_MAX_SECTIONS = 60;
const PV = /^pv_[0-9a-f]{16}$/;
const SECTION = /^[a-z0-9][a-z0-9_-]{0,47}$/i;
const FIELD = /^[a-z0-9][a-z0-9_.-]{0,59}$/i;
// Selectors the SDK builds: tags, #id, .class, [data-ap-key="x"], :nth-of-type(n), descendant ">".
const SELECTOR = /^[a-zA-Z0-9_\-#.:>\[\]="() ]{1,300}$/;

const Ev = z.object({
  s: z.number().int().min(0).max(1_000_000),
  t: z.enum(["click", "rage", "dead", "error_click", "field"]),
  ts: z.number(),
  sel: z.string().max(300).optional(),
  ox: z.number().min(0).max(1).optional(),
  oy: z.number().min(0).max(1).optional(),
  lbl: z.string().max(200).optional(),
  f: z.string().max(60).optional(),
  ms: z.number().min(0).max(3_600_000).optional(),
  n: z.number().int().min(1).max(50).optional(),
});

export const BehaviourBody = z.object({
  v: z.number().optional(),
  sent_at: z.number().optional(),
  tier: z.enum(["consented", "anon"]),
  pv: z.object({
    id: z.string().regex(PV),
    path: z.string().max(2048),
    vw: z.number().int().min(1).max(20000),
    vh: z.number().int().min(1).max(20000),
    doc_h: z.number().int().min(0).max(1_000_000).optional(),
    ts_start: z.number(),
    dur_ms: z.number().min(0).max(86_400_000).optional(),
    max_scroll: z.number().min(0).max(100).optional(),
    lcp: z.number().min(0).max(120_000).optional(),
    inp: z.number().min(0).max(120_000).optional(),
    cls: z.number().min(0).max(100).optional(),
    final: z.boolean().optional(),
  }),
  ev: z.array(z.unknown()).max(BX_MAX_EVENTS).optional(),
  sec: z.array(z.object({ id: z.string().max(48), ms: z.number().min(0).max(86_400_000), w: z.number().int().min(0).max(100_000).optional() })).max(BX_MAX_SECTIONS).optional(),
  mv: z.record(z.string().regex(/^\d{1,2},\d{1,4}$/), z.number().int().min(1).max(100_000)).optional(),
});
export type BehaviourInput = z.infer<typeof BehaviourBody>;

export type BxDrop = "no_consent" | "no_session" | "bot" | "disabled" | "invalid" | "anon_off";
export type BxResult = { tier: "consented" | "anon" | "dropped"; accepted: number; dropped: number; reason?: BxDrop };

export function cleanSelector(sel: string | undefined): string | null {
  if (!sel || !SELECTOR.test(sel)) return null;
  const s = scrubText(sel, 300);
  return s.includes("[email]") || s.includes("[phone]") ? null : s;
}

const clampTs = (t: number, now: number) => Math.min(now + 5 * 60_000, Math.max(now - 24 * 3600_000, t));

export async function processBehaviour(
  ctx: { tenant: IngestTenant; cfg: IngestConfig; anonId: string | null; session: { id: string } | null; ua: string; now?: number },
  body: BehaviourInput,
): Promise<BxResult> {
  const { tenant, cfg } = ctx;
  const now = ctx.now ?? Date.now();
  const nIn = (body.ev?.length ?? 0) + (body.sec?.length ?? 0) + 1;
  const dropAll = (reason: BxDrop): BxResult => ({ tier: "dropped", accepted: 0, dropped: nIn, reason });
  if (!cfg.enabled.includes("experience")) return dropAll("disabled");
  if (isBot(ctx.ua)) return dropAll("bot");

  const skew = body.sent_at && Math.abs(now - body.sent_at) > 120_000 ? now - body.sent_at : 0;
  const rawPath = (() => {
    try {
      return new URL(body.pv.path, "https://x.invalid").pathname;
    } catch {
      return "/";
    }
  })();
  const pathT = scrubText(templatePath(rawPath, tenant.experience.pathRules), 200);
  const bp = breakpointOf(body.pv.vw);
  const events: z.infer<typeof Ev>[] = [];
  let invalid = 0;
  for (const raw of body.ev ?? []) {
    const p = Ev.safeParse(raw);
    if (p.success) events.push(p.data);
    else invalid++;
  }

  // ── anonymous tier: day-level counters only, no session, no visitor ──
  if (body.tier === "anon") {
    if (!tenant.experience.anonTier) return dropAll("anon_off");
    const day = new Date(clampTs(body.pv.ts_start + skew, now)).toISOString().slice(0, 10);
    const cells = new Map<string, { selector: string; kind: string; cx: number; cy: number; n: number }>();
    for (const e of events) {
      if (e.t !== "click" && e.t !== "rage" && e.t !== "dead") continue;
      const selector = cleanSelector(e.sel);
      if (!selector) continue;
      const cx = Math.min(9, Math.floor((e.ox ?? 0.5) * 10)), cy = Math.min(9, Math.floor((e.oy ?? 0.5) * 10));
      const k = `${selector}|${e.t}|${cx}|${cy}`;
      const c = cells.get(k) ?? { selector, kind: e.t, cx, cy, n: 0 };
      c.n += 1;
      cells.set(k, c);
    }
    await tx([tenant.id], async (q) => {
      if (cells.size)
        await q.q(
          `insert into bx_heat_anon (tenant_id, day, path_t, bp, selector, kind, cx, cy, n)
           select $1, $2::date, $3, $4, x.selector, x.kind, x.cx, x.cy, x.n from jsonb_to_recordset($5::jsonb) as x(selector text, kind text, cx int, cy int, n int)
           on conflict (tenant_id, day, path_t, bp, selector, kind, cx, cy) do update set n = bx_heat_anon.n + excluded.n`,
          [tenant.id, day, pathT, bp, JSON.stringify([...cells.values()])],
        );
      // Scroll depth is counted once, on the page view's final beacon.
      if (body.pv.final && typeof body.pv.max_scroll === "number")
        await q.q(
          `insert into bx_scroll_anon (tenant_id, day, path_t, bp, bucket, n) values ($1,$2::date,$3,$4,$5,1)
           on conflict (tenant_id, day, path_t, bp, bucket) do update set n = bx_scroll_anon.n + 1`,
          [tenant.id, day, pathT, bp, Math.min(20, Math.floor(body.pv.max_scroll / 5))],
        );
    });
    return { tier: "anon", accepted: cells.size ? events.length : 0, dropped: invalid };
  }

  // ── consented tier ──
  if (!ctx.anonId || !(await hasExperienceConsent(tenant.id, ctx.anonId))) return dropAll("no_consent");
  if (!ctx.session) return dropAll("no_session");
  const anonId = ctx.anonId, sid = ctx.session.id, pvId = body.pv.id;
  const keySet = new Set(tenant.experience.keySections);

  const rows = events.map((e) => ({
    seq: e.s,
    type: e.t,
    ts: new Date(clampTs(e.ts + skew, now)).toISOString(),
    selector: e.t === "field" ? null : cleanSelector(e.sel),
    ox: e.ox ?? null,
    oy: e.oy ?? null,
    label: e.lbl ? scrubText(e.lbl.replace(/\s+/g, " ").trim(), 60) || null : null,
    field: e.t === "field" && e.f && FIELD.test(e.f) ? e.f : null,
    ms: e.ms != null ? Math.round(e.ms) : null,
    n: e.n ?? 1,
  })).filter((r) => r.type === "field" ? !!r.field : !!r.selector);
  const secs = (body.sec ?? []).filter((s) => SECTION.test(s.id)).map((s) => ({ section: s.id, ms: Math.round(s.ms), words: s.w ?? 0, key: keySet.size ? keySet.has(s.id) : true }));

  await tx([tenant.id], async (q) => {
    await q.q(
      `insert into bx_pageviews (tenant_id, pageview_id, session_id, anon_id, path_t, ts_start, dur_ms, max_scroll, doc_h, vw, vh, bp, lcp_ms, inp_ms, cls)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15)
       on conflict (tenant_id, pageview_id) do update set
         dur_ms = greatest(bx_pageviews.dur_ms, excluded.dur_ms),
         max_scroll = greatest(bx_pageviews.max_scroll, excluded.max_scroll),
         doc_h = coalesce(excluded.doc_h, bx_pageviews.doc_h),
         lcp_ms = coalesce(excluded.lcp_ms, bx_pageviews.lcp_ms),
         inp_ms = greatest(coalesce(bx_pageviews.inp_ms, 0), coalesce(excluded.inp_ms, 0)),
         cls = greatest(coalesce(bx_pageviews.cls, 0), coalesce(excluded.cls, 0)),
         received_at = now()
       where bx_pageviews.session_id = excluded.session_id`,
      [
        tenant.id, pvId, sid, anonId, pathT, new Date(clampTs(body.pv.ts_start + skew, now)).toISOString(),
        Math.round(body.pv.dur_ms ?? 0), Math.round(body.pv.max_scroll ?? 0), body.pv.doc_h ?? null, body.pv.vw, body.pv.vh, bp,
        body.pv.lcp != null ? Math.round(body.pv.lcp) : null, body.pv.inp != null ? Math.round(body.pv.inp) : null, body.pv.cls ?? null,
      ],
    );
    if (rows.length)
      await q.q(
        `insert into bx_events (tenant_id, pageview_id, seq, session_id, anon_id, ts, type, path_t, bp, selector, ox, oy, label, field, ms, n)
         select $1, $2, x.seq, $3, $4, x.ts, x.type, $5, $6, x.selector, x.ox, x.oy, x.label, x.field, x.ms, x.n
           from jsonb_to_recordset($7::jsonb) as x(seq int, ts timestamptz, type text, selector text, ox real, oy real, label text, field text, ms int, n int)
         on conflict (tenant_id, pageview_id, seq) do nothing`,
        [tenant.id, pvId, sid, anonId, pathT, bp, JSON.stringify(rows)],
      );
    if (secs.length)
      await q.q(
        `insert into bx_sections (tenant_id, pageview_id, section, session_id, path_t, ts, visible_ms, words, is_key)
         select $1, $2, x.section, $3, $4, $5, x.ms, x.words, x.key from jsonb_to_recordset($6::jsonb) as x(section text, ms int, words int, key boolean)
         on conflict (tenant_id, pageview_id, section) do update set visible_ms = greatest(bx_sections.visible_ms, excluded.visible_ms), words = greatest(bx_sections.words, excluded.words)`,
        [tenant.id, pvId, sid, pathT, new Date(clampTs(body.pv.ts_start + skew, now)).toISOString(), JSON.stringify(secs)],
      );
    if (body.mv && Object.keys(body.mv).length && bp === "desktop")
      await q.q(
        `insert into bx_move (tenant_id, pageview_id, path_t, bp, ts, cells) values ($1,$2,$3,$4,$5,$6)
         on conflict (tenant_id, pageview_id) do update set cells = excluded.cells`,
        [tenant.id, pvId, pathT, bp, new Date(clampTs(body.pv.ts_start + skew, now)).toISOString(), JSON.stringify(Object.fromEntries(Object.entries(body.mv).slice(0, 4000)))],
      );
  });
  return { tier: "consented", accepted: rows.length + secs.length + 1, dropped: invalid + (events.length - rows.length) };
}
