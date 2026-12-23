// S3 live smoke — READ-ONLY calls to Windsor.ai with the configured key, tiny date ranges, nothing stored
// (no database is opened) and no account name or row content printed: only counts, timings and field coverage.
//   node --conditions=react-server --import tsx scripts/s3-live.mts            # first account of each connector
//   S3_LIVE_MATCH=komaki node … scripts/s3-live.mts                            # accounts whose name contains the text
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { windsorAccounts } from "@/server/connect/windsor";
import { rawGa4, rawGa4LeadEvents, rawGsc, rawMetaAds, rawMetaCreatives, rawSocial, rawWindsorAds, W_GADS_ADGROUP, W_GADS_CAMPAIGN, W_GADS_HEADLINES } from "@/server/connect/sources";
import { googleHeadlineLookup, metaCreativeLookup, normalizeGa4, normalizeGoogleAds, normalizeGsc, normalizeMetaAds, normalizeSocial, foldGa4, foldGsc } from "@/server/connect/normalize";
import type { Access } from "@/server/connect/creds";

let key = process.env.WINDSOR_API_KEY?.trim() ?? "";
try {
  key ||= String(JSON.parse(fs.readFileSync(path.join(os.homedir(), ".config/fourdm/connectors.json"), "utf8")).windsor_api_key ?? "").trim();
} catch {}
if (!key) {
  console.log("No Windsor key configured — nothing to do.");
  process.exit(0);
}
const access: Access = { route: "windsor", keys: [{ id: "main", label: "Main Windsor.ai account", key }] };
const match = (process.env.S3_LIVE_MATCH ?? "").toLowerCase();
const day = (n: number) => new Date(Date.now() - n * 864e5).toISOString().slice(0, 10);
const t0 = () => Date.now();
const secs = (t: number) => `${((Date.now() - t) / 1000).toFixed(1)}s`;
const share = (rows: Record<string, unknown>[], f: string) => (rows.length ? `${Math.round((100 * rows.filter((r) => r[f] !== "" && r[f] != null).length) / rows.length)}%` : "—");
const sum = (rows: Record<string, unknown>[], f: string) => Math.round(rows.reduce((t, r) => t + (Number(r[f]) || 0), 0));

async function pick(connector: string) {
  const l = await windsorAccounts(key, connector);
  if (!l.connected) {
    console.log(`${connector}: NOT CONNECTED (${l.code}) → ${l.connectUrl}`);
    return null;
  }
  const a = (match ? l.accounts.find((x) => x.name.toLowerCase().includes(match) || x.id.toLowerCase().includes(match)) : l.accounts[Number(process.env.S3_LIVE_INDEX ?? 0)]) ?? null;
  console.log(`${connector}: ${l.accounts.length} account(s) on the workspace; ${a ? "1 selected for this run" : "none matched"}`);
  return a;
}
async function step(name: string, fn: () => Promise<string>) {
  const t = t0();
  try {
    console.log(`  ✓ ${name}: ${await fn()} [${secs(t)}]`);
  } catch (e) {
    console.log(`  ✗ ${name}: ${(e as Error).message} [${secs(t)}]`);
  }
}

const fb = await pick("facebook");
if (fb) {
  let lookup = new Map();
  await step("Meta creatives (2 days, no date)", async () => {
    const c = await rawMetaCreatives(access, [fb], day(2), day(1));
    lookup = metaCreativeLookup(c.rows, [fb.id]);
    return `${c.rows.length} raw → ${lookup.size} ads with copy/targeting`;
  });
  await step("Meta ads ad × placement × day (2 days)", async () => {
    const r = await rawMetaAds(access, [fb], day(2), day(1));
    const n = normalizeMetaAds(r.rows, [fb.id], lookup);
    return `${r.rows.length} raw → ${n.rows.length} rows, dropped ${n.dropped}; mediums ${new Set(n.rows.map((x) => x.medium)).size}; objective ${share(n.rows, "campaign_objective")}, adset ${share(n.rows, "adset")}, ad ${share(n.rows, "ad")}, narrative ${share(n.rows, "narrative")}, audience ${share(n.rows, "audience")}; spend ${sum(n.rows, "spend")}, link clicks ${sum(n.rows, "clicks")}, leads ${sum(n.rows, "leads")}; custom-lead campaigns ${n.customLeadCampaigns}${r.notes.length ? `; notes: ${r.notes.join(" | ")}` : ""}`;
  });
  await step("Meta light check (7 days)", async () => `${(await rawMetaAds(access, [fb], day(7), day(1), true)).rows.length} rows`);
}
const ga = await pick("google_ads");
if (ga) {
  await step("Google Ads ad group + campaign (3 days) + headlines", async () => {
    const [a, c, h] = await Promise.all([W_GADS_ADGROUP, W_GADS_CAMPAIGN, W_GADS_HEADLINES].map((f) => rawWindsorAds(access, "google_ads", "Google Ads", f, [ga], day(3), day(1))));
    const n = normalizeGoogleAds(a.rows, c.rows, [ga.id], googleHeadlineLookup(h.rows, [ga.id]));
    return `${a.rows.length}+${c.rows.length} raw → ${n.rows.length} rows; mediums ${[...new Set(n.rows.map((x) => x.medium))].join("/")}; adset ${share(n.rows, "adset")}, narrative ${share(n.rows, "narrative")}; spend ${sum(n.rows, "spend")}, conversions ${sum(n.rows, "conversions")}`;
  });
}
const g4 = await pick("googleanalytics4");
if (g4) {
  await step("GA4 daily with city (1 day)", async () => {
    const r = await rawGa4(access, [g4], day(1), day(1), { city: true });
    const n = normalizeGa4(r.rows, [g4.id]);
    const f = foldGa4(n.rows, 40000);
    return `${r.rows.length} raw → ${n.rows.length} rows (${f.rows.length} after fold); devices ${[...new Set(n.rows.map((x) => x.device))].join("/")}; sessions ${sum(n.rows, "sessions")}, key events ${sum(n.rows, "key_events")}${r.notes.length ? `; notes: ${r.notes.join(" | ")}` : ""}`;
  });
  await step("GA4 hourly (today so far + yesterday)", async () => {
    const r = await rawGa4(access, [g4], day(1), day(0), { hourly: true });
    const n = normalizeGa4(r.rows, [g4.id], { hourly: true });
    return `${r.rows.length} raw → ${n.rows.length} rows, skipped ${n.skipped}; hours ${new Set(n.rows.map((x) => x.hour)).size}; dates ${new Set(n.rows.map((x) => x.date)).size}; sessions ${sum(n.rows, "sessions")}${r.notes.length ? `; notes: ${r.notes.join(" | ")}` : ""}`;
  });
  await step("GA4 lead events generate_lead + form_submit (1 day)", async () => {
    const l = await rawGa4LeadEvents(access, [g4], day(1), day(1), ["generate_lead", "form_submit"]);
    const n = normalizeGa4([], [g4.id], { leadRows: l.rows, leadEvents: ["generate_lead", "form_submit"] });
    return `${l.rows.length} event rows → leads ${sum(n.rows, "leads")}`;
  });
}
const sc = await pick("searchconsole");
if (sc) {
  await step("Search Console date × query × page (2 days, behind the lag)", async () => {
    const r = await rawGsc(access, [sc], day(5), day(4));
    const n = normalizeGsc(r.rows, [sc.id]);
    return `${r.rows.length} raw → ${n.rows.length} rows, dropped ${n.dropped} (${foldGsc(n.rows, 25000).rows.length} after fold); clicks ${sum(n.rows, "clicks")}, impressions ${sum(n.rows, "impressions")}`;
  });
}
for (const [connector, platform] of [["facebook_organic", "facebook"], ["instagram", "instagram"]] as const) {
  const a = await pick(connector);
  if (a) await step(`${connector} daily (5 days)`, async () => {
    const r = await rawSocial(access, connector, [{ ...a, connector }], day(5), day(1));
    const n = normalizeSocial(platform, r.rows, [a.id]);
    return `${r.rows.length} raw → ${n.rows.length} rows; reach ${share(n.rows, "reach")}, engagements ${share(n.rows, "engagements")}, followers ${share(n.rows, "followers")}, new followers ${share(n.rows, "new_followers")}`;
  });
}
process.exit(0);
