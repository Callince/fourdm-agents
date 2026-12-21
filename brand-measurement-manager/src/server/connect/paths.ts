/**
 * Audience flow WITHOUT the BigQuery export: page-to-page movement of organic sessions rebuilt from
 * GA4 aggregates. Pure functions (no I/O) — unit-tested in scripts/s1-test.mts.
 *
 * What goes in (all for the same period, organic sessions only):
 *   landings     sessions that started on each page                (ga4 landing_page × sessions)
 *   transitions  page views of `to` whose previous page was `from` (ga4 pagePath × pageReferrer)
 *   keyEvents    key events fired on each page                      (ga4 eventName × pagePath, key events)
 *
 * What comes out is an APPROXIMATION and is always stored with source = 'reconstructed':
 *   step 1  landing → second page: the landing page's outgoing views, scaled down when they exceed the
 *           sessions that landed there; what is left of those sessions is the exit.
 *   step 2  second → third page: the second page's outgoing views shared out in proportion to how much
 *           of that page's traffic arrived over this path (first-order: where a visitor goes next is
 *           assumed not to depend on where they came from — the aggregates cannot say otherwise).
 *   conversions on an edge: the key events fired on the page the edge arrives at (for an exit, the page
 *           it leaves from), shared out by the same proportion and never more than the edge's sessions.
 */

import type { Ga4PathRow } from "./normalize";

export type Landing = { page: string; sessions: number };
export type Transition = { from: string; to: string; views: number };

/** A referrer URL → its path, when it is a page of the brand's own site; otherwise null (an external referrer). */
export function internalPath(referrer: unknown, hosts: string[]): string | null {
  const t = String(referrer ?? "").trim();
  if (!t || !/^https?:\/\//i.test(t)) return null;
  try {
    const u = new URL(t);
    const h = u.hostname.replace(/^www\./, "").toLowerCase();
    if (!hosts.some((x) => h === x || h.endsWith(`.${x}`))) return null;
    return u.pathname || "/";
  } catch {
    return null;
  }
}

const round = (x: number) => Math.round(x * 100) / 100;

export function reconstructPaths(input: {
  from: string; to: string; landings: Landing[]; transitions: Transition[]; keyEvents?: Record<string, number>;
  maxLandings?: number; maxNext?: number; channel?: string;
}): Ga4PathRow[] {
  const { from, to } = input;
  const channel = input.channel ?? "Organic Search";
  const key = input.keyEvents ?? {};
  const landed = new Map<string, number>();
  for (const l of input.landings) if (l.page && l.sessions > 0) landed.set(l.page, (landed.get(l.page) ?? 0) + l.sessions);
  const out = new Map<string, Map<string, number>>(); // from → to → views
  const inflow = new Map<string, number>(landed); // sessions that reached the page: landed there + arrived from another page
  for (const t of input.transitions) {
    if (!t.from || !t.to || t.from === t.to || !(t.views > 0)) continue;
    const m = out.get(t.from) ?? new Map<string, number>();
    m.set(t.to, (m.get(t.to) ?? 0) + t.views);
    out.set(t.from, m);
    inflow.set(t.to, (inflow.get(t.to) ?? 0) + t.views);
  }
  const top = (page: string, k: number) => [...(out.get(page) ?? new Map<string, number>())].sort((a, b) => b[1] - a[1]).slice(0, k);
  const conv = (page: string, sessions: number) => {
    const inn = inflow.get(page) ?? 0;
    const k = key[page] ?? 0;
    return inn > 0 && k > 0 ? round(Math.min(sessions, (k * sessions) / inn)) : 0;
  };

  const rows: Ga4PathRow[] = [];
  const push = (landing: string, step: number, a: string, b: string, sessions: number, conversions: number) => {
    if (sessions >= 0.5) rows.push({ from_date: from, to_date: to, channel, landing_page: landing, step, from_page: a, to_page: b, sessions: round(sessions), conversions });
  };
  const landings = [...landed].sort((a, b) => b[1] - a[1]).slice(0, input.maxLandings ?? 200);
  for (const [L, S] of landings) {
    const all = [...(out.get(L) ?? new Map<string, number>()).values()].reduce((t, v) => t + v, 0);
    // The landing page's outgoing views include visitors who arrived there mid-session; only the share that landed there counts.
    const share = (inflow.get(L) ?? S) > 0 ? S / (inflow.get(L) ?? S) : 1;
    const scale = all * share > S ? S / (all * share) : 1;
    let moved = 0;
    for (const [P, v] of top(L, input.maxNext ?? 8)) {
      const s1 = v * share * scale;
      moved += s1;
      push(L, 1, L, P, s1, conv(P, s1));
      // step 2
      const reach = inflow.get(P) ?? 0;
      if (reach <= 0) continue;
      const allP = [...(out.get(P) ?? new Map<string, number>()).values()].reduce((t, x) => t + x, 0);
      const scaleP = allP > reach ? reach / allP : 1;
      let moved2 = 0;
      for (const [Q, v2] of top(P, input.maxNext ?? 8)) {
        if (Q === L) continue; // a bounce back to the landing page is not a new step worth a row
        const s2 = (s1 * v2 * scaleP) / reach;
        moved2 += s2;
        push(L, 2, P, Q, s2, conv(Q, s2));
      }
      push(L, 2, P, "(exit)", Math.max(0, s1 - moved2), conv(P, Math.max(0, s1 - moved2)));
    }
    // Views to pages beyond the top N still left the landing page: they are not an exit.
    const beyond = Math.max(0, all * share * scale - moved);
    push(L, 1, L, "(other pages)", beyond, 0);
    push(L, 1, L, "(exit)", Math.max(0, S - moved - beyond), conv(L, Math.max(0, S - moved - beyond)));
  }
  return rows;
}
