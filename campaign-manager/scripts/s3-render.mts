// S3 render smoke — server-renders the Connect components in every state (no network, no database, no dev server).
//   node --import tsx scripts/s3-render.mts
import * as React from "react";
import { renderToString } from "react-dom/server";
import { CATALOG } from "@/server/connect/catalog";
import { ConnectionCard } from "@/components/connect/connection-card";
import { WindsorKey } from "@/components/connect/credentials";
import { PullPanel } from "@/components/connect/pull-panel";
import { Ring } from "@/components/connect/bits";
import type { Overview } from "@/server/connect";

const creds = (windsor: boolean): Overview["credentials"] => ({
  windsor: { configured: windsor, source: windsor ? "shared" : null, accounts: windsor ? 1 : 0 },
  direct: { meta: { saved: false, label: null }, google: { saved: true, email: "reader@p.iam.gserviceaccount.com", project: "p" } },
  oauth: { google: { app: true, connected: false, account: null, scopes: "", expiresAt: null }, meta: { app: false, connected: false, account: null, scopes: "", expiresAt: null } },
});
const at = new Date().toISOString();
const conns: Record<string, Overview["items"][number]["connection"]> = {
  meta_ads: { key: "meta_ads", route: "windsor", accounts: [{ id: "1", name: "Voltra Ads" }], status: "ready", updated_at: at, config: { last_pull: { at, ok: true, rows: 1200, from: "2026-05-18", to: "2026-11-13", message: "ok" } }, check_result: { at, ok: true, access: true, rows: 42, from: "2026-11-07", to: "2026-11-13", message: "Voltra Ads: 42 rows retrieved — 3 campaigns.", sample: { totals: { spend: 16100 }, campaigns: [{ campaign: "VM-Leads", spend: 9000, impressions: 1, clicks: 300 }] } } },
  ga4: { key: "ga4", route: "direct", accounts: [{ id: "2", name: "Voltra web" }], status: "ready", updated_at: at, config: { lead_events: ["generate_lead"] }, check_result: { at, ok: true, access: true, rows: 3, from: "2026-11-11", to: "2026-11-13", message: "ok", sample: { daily: [{ date: "2026-11-11", sessions: 5 }, { date: "2026-11-12", sessions: 9 }], events: [{ name: "page_view", count: 900, key_events: 0 }, { name: "form_submit", count: 12, key_events: 12 }] } } },
  gsc: { key: "gsc", route: "windsor", accounts: [{ id: "sc-domain:v.example", name: "v.example" }], status: "error", updated_at: at, config: {}, check_result: { at, ok: false, access: false, rows: 0, from: "2026-11-05", to: "2026-11-11", message: "Search Console isn't attached to Windsor.ai yet", next: "Open the link…", connectUrl: "https://onboard.windsor.ai?datasource=searchconsole" } },
  meta_pages: { key: "meta_pages", route: "windsor", accounts: [{ id: "9", name: "Page", connector: "facebook_organic" }], status: "checking", updated_at: at, config: {}, check_result: null },
  google_ads: { key: "google_ads", route: "windsor", accounts: [{ id: "123-456-7890", name: "G" }], status: "pending", updated_at: at, config: {}, check_result: null },
};
function overview(demo: boolean, windsor: boolean, withConns: boolean): Overview {
  const items = CATALOG.map((c) => ({ ...c, connection: withConns ? (conns[c.key] ?? null) : null }));
  return {
    demo, credentials: creds(windsor), redirect: { google: "http://localhost:5050/api/oauth/google/callback", meta: "http://localhost:5050/api/oauth/meta/callback" }, items,
    readiness: { required: 4, requiredReady: withConns ? 2 : 0, optionalReady: 0, anyReady: withConns, missing: [{ key: "gsc", label: "Google Search Console", impact: "No search demand data." }] },
    stored: { ads: { rows: 1200, from: "2026-05-18", to: "2026-11-13" }, ga4: { rows: 0, from: null, to: null }, gsc: { rows: 0, from: null, to: null }, social: { rows: 0, from: null, to: null } },
  };
}
let n = 0;
const render = (name: string, el: React.ReactElement) => {
  const html = renderToString(el);
  if (!html || html.length < 50) throw new Error(`${name}: empty render`);
  n++;
  return html;
};
for (const [demo, windsor, withConns] of [[false, true, true], [false, false, false], [true, false, false], [true, true, true]] as const) {
  const o = overview(demo, windsor, withConns);
  for (const item of o.items) {
    render(`card ${item.key}`, React.createElement(ConnectionCard, { item, overview: o, brand: "Voltra Motors", onChange: () => {}, compact: item.group === "optional" }));
    if (item.group === "optional") render(`card ${item.key} full`, React.createElement(ConnectionCard, { item, overview: o, brand: "Voltra Motors", onChange: () => {} }));
  }
  render("windsor key", React.createElement(WindsorKey, { creds: o.credentials, onChange: () => {}, disabled: demo }));
  render("pull panel", React.createElement(PullPanel, { overview: o, onChange: () => {} }));
}
const ready = render("ready card", React.createElement(ConnectionCard, { item: { ...CATALOG[0], connection: conns.meta_ads }, overview: overview(false, true, true), brand: "Voltra", onChange: () => {} }));
const err = render("error card", React.createElement(ConnectionCard, { item: { ...CATALOG.find((c) => c.key === "gsc")!, connection: conns.gsc }, overview: overview(false, true, true), brand: "Voltra", onChange: () => {} }));
const ga = render("ga4 card", React.createElement(ConnectionCard, { item: { ...CATALOG.find((c) => c.key === "ga4")!, connection: conns.ga4 }, overview: overview(false, true, true), brand: "Voltra", onChange: () => {} }));
const fresh = render("fresh card", React.createElement(ConnectionCard, { item: { ...CATALOG[0], connection: null }, overview: overview(false, false, false), brand: "Voltra", onChange: () => {} }));
render("ring", React.createElement(Ring, { value: 2, total: 4 }));
const must = (cond: boolean, what: string) => { if (!cond) throw new Error(`missing in render: ${what}`); n++; };
must(ready.includes("Added and ready for analysis") && ready.includes("Rows retrieved") && ready.includes("Window checked") && ready.includes("Top campaigns"), "ready state shows rows + window + sample");
must(err.includes("Needs attention") && err.includes("Next step") && err.includes("https://onboard.windsor.ai?datasource=searchconsole") && err.includes("Check again"), "error state shows message, next step, Windsor link");
must(ga.includes("Which GA4 events are leads?") && ga.includes("form_submit") && ga.includes("no <code") , "GA4 lead-event picker + missing generate_lead note");
must(fresh.includes("Recommended") && fresh.indexOf("Windsor.ai") < fresh.indexOf("Direct") && fresh.indexOf("Direct") < fresh.indexOf("OAuth sign-in") && fresh.includes("last resort") && fresh.includes("Add the Windsor.ai key first"), "route tabs in order Windsor → Direct → OAuth, Windsor recommended");
console.log(`RENDER OK — ${n} renders/assertions`);
