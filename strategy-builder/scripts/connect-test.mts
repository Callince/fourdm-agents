// First-party data (GA4, Search Console, ad accounts through Windsor.ai): field correction, the summary arithmetic, the
// stored pull, the switch-off, and what reaches the research dossier. fetch is stubbed — nothing leaves the machine.
//   bash scripts/fixer-test.sh scripts/connect-test.mts
import assert from "node:assert/strict";
import { fixture } from "./_fixture.mts";
import { tx } from "@/server/db";
import { putCredential } from "@/server/vault";
import { parseCorrections, scopeRows, windsorGet } from "@/server/connect/windsor";
import { isBrandQuery, summarise, summaryBlocks, windowsFor } from "@/server/connect/summary";
import { sourceOf } from "@/server/connect/catalog";
import { firstPartyData, isStale, listConnections, listSourceAccounts, overview, pullFirstParty, pullSources, saveConnection } from "@/server/connect";
import { MAIN, addWindsorAccount, removeWindsorAccount, windsorAccountList } from "@/server/connect/keys";
import { windsorOwned } from "@/server/gather/windsor";
import { buildDossier } from "@/server/agents/dossier";
import type { AgentCtx } from "@/server/agents/types";

let n = 0;
const ok = (name: string) => console.log(`ok ${++n} ${name}`);
const real = globalThis.fetch;
let calls = 0;
const noNetwork = (async () => { calls++; throw new Error("network must not be used here"); }) as typeof fetch;

// ── Windsor's unknown-field answers: one clear suggestion is applied, several are left out ──
{
  const c = parseCorrections("Unexpected field(s): {'conversions', 'landingpage'}. Did you mean: conversions -> actions_purchase, actions_lead; landingpage -> landing_page. Please check the docs.");
  assert.deepEqual(c.rename, { landingpage: "landing_page" });
  assert.deepEqual(c.ambiguous, ["conversions"]);
  assert.deepEqual(c.unknown.sort(), ["conversions", "landingpage"]);
  ok("parseCorrections: unambiguous renamed, ambiguous dropped");
}

// ── the client: retry with corrected fields, rows handed back under the asked-for name, key never echoed ──
{
  const KEY = "wkey_" + "z".repeat(30);
  const seen: string[] = [];
  globalThis.fetch = (async (u: string) => {
    const url = new URL(u);
    const fields = url.searchParams.get("fields")!;
    seen.push(fields);
    if (fields.includes("landingpage")) return new Response(JSON.stringify({ error: "Unexpected field(s): {'landingpage', 'conversions'}. Did you mean: landingpage -> landing_page; conversions -> a_x, a_y.", code: "unknown_field" }), { status: 400 });
    if (url.pathname.endsWith("/nothing")) return new Response(JSON.stringify({ error: `No accounts are configured for api key ${KEY}`, code: "no_accounts_configured", details: { connect_url: "https://onboard.windsor.ai/x" } }), { status: 400 });
    return new Response(JSON.stringify({ data: [{ account_id: "1", landing_page: "/a", sessions: 3 }] }));
  }) as typeof fetch;
  const r = await windsorGet(KEY, "googleanalytics4", ["account_id", "landingpage", "sessions", "conversions"], { from: "2026-01-01", to: "2026-01-31", accounts: ["1"] });
  assert.ok(r.ok);
  assert.equal(seen[1], "account_id,landing_page,sessions");
  assert.equal(r.rows[0].landingpage, "/a");
  assert.deepEqual(r.dropped, ["conversions"]);
  const none = await windsorGet(KEY, "nothing", ["account_id"], { accounts: ["1"] });
  assert.equal(none.code, "no_accounts_configured");
  assert.ok(!none.error!.includes(KEY) && none.error!.includes("•••"), "the key is never echoed in an error");
  assert.deepEqual(scopeRows([{ account_id: "sc-domain:acme.com" }, { account_id: "other.com" }], ["sc-domain:acme.com"]).dropped, 1);
  globalThis.fetch = real;
  ok("windsorGet: corrected retry, key masked, rows scoped to the selection");
}

// ── the summary arithmetic, from fixed rows ──
const days = (from: string, to: string) => { const out: string[] = []; for (let t = +new Date(from + "T00:00:00Z"); t <= +new Date(to + "T00:00:00Z"); t += 864e5) out.push(new Date(t).toISOString().slice(0, 10)); return out; };
{
  const w = windowsFor("2026-12-19");
  assert.deepEqual(w.trend, { from: "2025-12-01", to: "2026-12-19" });
  assert.deepEqual(w.recent, { from: "2026-09-21", to: "2026-12-19" });
  const ga4 = summarise({ source: sourceOf("ga4")!, accounts: [{ id: "123", name: "Acme Web" }], ...w, brandTerms: ["acme"], pulledAt: "2026-12-20T00:00:00Z", fetched: {
    months: { rows: days(w.trend.from, w.trend.to).map((d) => ({ account_id: "123", date: d, sessions: 100, totalusers: 80, engaged_sessions: 60, conversions: 2, purchase_revenue: 50 })), missing: [] },
    channels: { rows: [{ account_id: "123", session_default_channel_group: "Organic Search", sessions: 6000, engaged_sessions: 4000, conversions: 120, purchase_revenue: 100 }, { account_id: "123", session_default_channel_group: "Paid Social", sessions: 3000, engaged_sessions: 1400, conversions: 60, purchase_revenue: 0 }], missing: [] },
  } });
  assert.equal(ga4.recent.sessions, 9000);
  assert.equal(ga4.recent.engagement_rate, 0.6);
  assert.equal(ga4.recent.conversion_rate, 0.02);
  assert.equal(ga4.months.length, 13);
  assert.equal(ga4.months[0].sessions, 3100);
  assert.deepEqual(ga4.tables[0].rows[0].slice(0, 3), ["Organic Search", 6000, "66.7%"]);
  assert.ok(ga4.notes.some((x) => x.includes("2026-12") && x.includes("partial")));

  const gsc = summarise({ source: sourceOf("gsc")!, accounts: [{ id: "sc-domain:acme.com", name: "acme.com" }], ...w, brandTerms: ["acme"], pulledAt: "2026-12-20T00:00:00Z", fetched: {
    months: { rows: days(w.recent.from, w.recent.to).map((d) => ({ account_id: "acme.com", date: d, clicks: 10, impressions: 200, position: 8 })), missing: [] },
    queries: { rows: [{ query: "acme shoes", clicks: 50, impressions: 500, position: 2 }, { query: "running shoes", clicks: 30, impressions: 3000, position: 9 }, { query: "trail shoe", clicks: 0, impressions: 900, position: 25 }], missing: [] },
  } });
  assert.deepEqual([gsc.recent.clicks, gsc.recent.impressions, gsc.recent.ctr, gsc.recent.position], [900, 18000, 0.05, 8]);
  assert.equal(gsc.recent.brand_click_share, 0.625);
  assert.ok(isBrandQuery("Ac Me trainers".replace(" ", ""), ["acme"]) && !isBrandQuery("running shoes", ["acme"]));
  assert.deepEqual(gsc.tables[1].rows.map((r) => r[0]), ["running shoes"], "near wins: non-brand, position 4–20 only");

  const ads = summarise({ source: sourceOf("meta_ads")!, accounts: [{ id: "a1", name: "Acme IN" }, { id: "a2", name: "Acme UK" }], ...w, brandTerms: [], pulledAt: "2026-12-20T00:00:00Z", fetched: {
    months: { rows: [{ account_id: "a1", date: "2026-12-01", spend: 100, impressions: 10000, clicks: 200 }, { account_id: "a2", date: "2026-12-02", spend: 50, impressions: 5000, clicks: 50 }], missing: ["conversions"] },
    campaigns: { rows: [{ account_id: "a1", campaign: "Winter", spend: 150, impressions: 15000, clicks: 250 }], missing: ["conversions"] },
  } });
  assert.deepEqual([ads.recent.spend, ads.recent.ctr, ads.recent.cpc, ads.recent.cpm], [150, 0.0167, 0.6, 10]);
  assert.equal(ads.recent.conversions, null, "a metric Windsor did not supply is missing, not zero");
  assert.equal(ads.recent.cost_per_conversion, null);
  assert.ok(ads.tables.some((t) => t.title.startsWith("By account") && t.rows.length === 2), "two accounts → a by-account table");
  const blocks = summaryBlocks(ads);
  assert.equal(blocks[0].type, "kpis");
  assert.ok(blocks.some((b) => b.type === "note" && b.text.includes("not zero")));
  ok("summarise: totals, ratios, months, brand share, near wins, missing ≠ zero, per-account split");
}

// ── stored pull, freshness, and what the agents read ──
const { tenantId, campaign } = await fixture({ brands: [{ name: "Acme" }] });
{
  globalThis.fetch = noNetwork;
  // switched off (SB_PROVIDERS=off): saving works, the check says why it did not run, and no call is made
  const c = await saveConnection(tenantId, "ga4", [{ id: "123", name: "Acme Web" }, { id: "123", name: "dup" }]);
  assert.equal(c?.status, "error");
  assert.match(c!.check_result!.message, /switched off/);
  assert.equal(c!.accounts.length, 1, "duplicates removed");
  const r = await pullFirstParty(tenantId);
  assert.match(r.skipped ?? "", /switched off/);
  assert.equal(calls, 0, "nothing went over the network");
  const fp = await firstPartyData(tenantId);
  assert.equal(fp.summaries.length, 0);
  assert.match(fp.gaps[0], /check failed/);
  ok("switched off: saved, not checked, not pulled, stated as a gap — no network call");
}
{
  await tx([tenantId], (q) => putCredential(q, tenantId, "windsor", { api_key: "wk" + "q".repeat(30) }));
  await saveConnection(tenantId, "gsc", [{ id: "sc-domain:acme.com", name: "acme.com" }]);
  await saveConnection(tenantId, "meta_ads", [{ id: "act_1", name: "Acme Ads" }]);
  await tx([tenantId], (q) => q.q(`update connections set status = 'ready' where tenant_id = $1`, [tenantId]));
  const asked: string[] = [];
  let failMeta = false;
  globalThis.fetch = (async (u: string) => {
    const url = new URL(u);
    const connector = url.pathname.slice(1), fields = url.searchParams.get("fields")!.split(","), acct = url.searchParams.get("select_accounts")!;
    asked.push(`${connector}:${acct}`);
    const from = url.searchParams.get("date_from")!, to = url.searchParams.get("date_to")!;
    if (connector === "facebook" && failMeta) return new Response(JSON.stringify({ error: "Account act_1 is not available", code: "account_not_available" }), { status: 400 });
    if (connector === "facebook" && fields.includes("conversions")) return new Response(JSON.stringify({ error: "Unexpected field(s): {'conversions'}. Did you mean: conversions -> actions_lead, actions_purchase.", code: "unknown_field" }), { status: 400 });
    const id = connector === "searchconsole" ? "acme.com" : acct;
    const rows = fields.includes("date")
      ? days(from, to).flatMap((d) => [{ account_id: id, date: d, sessions: 100, totalusers: 80, engaged_sessions: 60, conversions: 2, purchase_revenue: 5, clicks: 10, impressions: 200, position: 8, spend: 3 }, { account_id: "someone-else", date: d, sessions: 999, clicks: 999, impressions: 1, spend: 999 }])
      : [{ account_id: id, session_default_channel_group: "Organic Search", landing_page: "/", devicecategory: "mobile", query: "acme shoes", page: "https://acme.com/", campaign: "Always on", sessions: 9000, clicks: 50, impressions: 500, position: 2, spend: 270 }];
    return new Response(JSON.stringify({ data: rows.map((r) => Object.fromEntries(fields.map((f) => [f, (r as Record<string, unknown>)[f]]))) }));
  }) as typeof fetch;
  const log: string[] = [];
  const r = await pullSources(tenantId, (m) => log.push(m));
  assert.ok(r.ok, JSON.stringify(r));
  assert.deepEqual(r.pulled.map((p) => p.key).sort(), ["ga4", "gsc", "meta_ads"]);
  assert.ok(asked.every((a) => !a.endsWith(":") && !a.endsWith(":null")), "every call names the selected account");
  const fp = await firstPartyData(tenantId);
  assert.deepEqual(fp.summaries.map((s) => s.key), ["ga4", "gsc", "meta_ads"], "catalogue order");
  const ga4 = fp.summaries[0], gsc = fp.summaries[1], meta = fp.summaries[2];
  assert.equal(ga4.recent.sessions, 9000, "other accounts' rows were discarded");
  assert.equal(gsc.recent.brand_click_share, 1);
  assert.equal(meta.recent.spend, 270);
  assert.equal(meta.recent.conversions, null);
  assert.ok(meta.notes.some((x) => x.includes("conversions")));
  const conns = await listConnections(tenantId);
  assert.ok(conns.every((c) => !isStale(c)), "just pulled → not due");
  const changed = conns.find((c) => c.key === "gsc")!;
  assert.ok(isStale({ ...changed, accounts: [{ id: "sc-domain:other.com", name: "other" }] }), "a changed selection is due at once");
  assert.ok(isStale(changed, Date.now() + 13 * 3600e3), "older than 12 hours → due");
  const again = await pullSources(tenantId, () => {}, true);
  assert.match(again.skipped ?? "", /pulled recently/);

  // a failed pull keeps the previous figures for the same selection, and says so
  failMeta = true;
  const f = await pullSources(tenantId, () => {});
  assert.equal(f.ok, false);
  const fp2 = await firstPartyData(tenantId);
  assert.equal(fp2.summaries.find((s) => s.key === "meta_ads")?.recent.spend, 270);
  assert.ok(fp2.gaps.some((g) => g.startsWith("Meta Ads") && /latest pull failed/.test(g)));
  const ov = await overview(tenantId);
  assert.equal(ov.sources.find((s) => s.key === "meta_ads")?.connection?.pull?.ok, false);
  assert.ok((ov.sources.find((s) => s.key === "ga4")?.blocks.length ?? 0) > 2);
  assert.ok(!JSON.stringify(ov).includes("wkqqqq"), "the overview never carries the key");
  globalThis.fetch = real;
  ok("pull: scoped, stored, fresh for 12 hours, a failure keeps the last good figures and is stated");

  // the research dossier every strategy builder reads
  const ctx = { tenantId, campaign, prior: {}, documents: [], geo: {} as AgentCtx["geo"], log: () => {}, py: (async () => null) as AgentCtx["py"], llm: async () => null, firstParty: fp2 } as unknown as AgentCtx;
  const ds = buildDossier(ctx);
  assert.ok(ds.has.firstParty && ds.firstParty.length === 3);
  assert.ok(ds.text.includes("first_party_data") && ds.text.includes("Google Analytics 4") && ds.text.includes("latest pull failed"));
  const without = buildDossier({ ...ctx, firstParty: undefined } as AgentCtx);
  assert.ok(!without.has.firstParty && without.text.includes("no first-party account"));
  assert.equal(buildDossier(ctx).text, ds.text, "the dossier is byte-identical for every builder of a run (prompt caching)");
  ok("dossier: first-party figures and their gaps reach every strategy builder");

  // through the real pipeline: the SEO strategy agent loads the stored pull itself, logs it and shows it (no model: SB_LLM=off)
  const brandPack = { name: "Acme", category: "Shoes", understanding: "x", scan: { url: "https://acme.example", pages_crawled: 0 }, pagespeed: null, social: { accounts: [] }, market: null, gaps: [] };
  await tx([tenantId], (q) => q.q(`insert into agent_runs (tenant_id, campaign_id, agent, status, output, markdown, mode) values ($1,$2,'brand','done',$3::jsonb,'','rules')`, [tenantId, campaign.id, JSON.stringify({ brands: [brandPack] })]));
  globalThis.fetch = noNetwork;
  const { runAgent } = await import("@/server/agents/pipeline");
  assert.ok(await runAgent(tenantId, campaign.id, "s_seo"));
  const run = await tx([tenantId], (q) => q.one<{ status: string; output: { display: { type: string; text?: string; title?: string }[] }; log: { msg: string }[] }>(`select status, output, log from agent_runs where campaign_id = $1 and agent = 's_seo'`, [campaign.id]));
  assert.equal(run?.status, "done");
  assert.ok(run!.log.some((l) => l.msg.startsWith("First-party data in the dossier: Google Analytics 4") && l.msg.includes("Google Search Console")), "work log names the first-party sources");
  assert.ok(run!.output.display.some((b) => b.type === "note" && b.text?.startsWith("Google Search Console — the brand's own data")));
  assert.ok(run!.output.display.some((b) => b.type === "table" && b.title?.startsWith("Top search queries")));
  globalThis.fetch = real;
  ok("pipeline: the SEO strategy agent reads, logs and shows the pulled first-party data");
}

// ── several Windsor.ai accounts: added, listed together, each account read through its own key only ──
{
  const { agencyId, tenantId: t2 } = await fixture({ brands: [{ name: "Zeta" }] });
  const K1 = "wk" + "q".repeat(30), K2 = "wk2" + "r".repeat(30);
  // switched off: the key is saved without a call, and said so
  const added = await addWindsorAccount(agencyId, t2, "Second login", ` Bearer ${K2} `);
  assert.match(added.test.message, /switched off/);
  const extra = added.account.id;
  await assert.rejects(addWindsorAccount(agencyId, t2, "Again", K2), /already added/);
  await assert.rejects(addWindsorAccount(agencyId, t2, "Main again", K1), /already added/, "the Settings key cannot be added twice");
  await assert.rejects(addWindsorAccount(agencyId, t2, "second LOGIN", "wk3" + "s".repeat(30)), /already named/);
  await assert.rejects(removeWindsorAccount(t2, MAIN), /Settings/);
  const list = await windsorAccountList(t2);
  assert.deepEqual(list.map((a) => [a.id, a.label, a.main]), [[MAIN, "Main account (the key in Settings)", true], [extra, "Second login", false]]);
  assert.equal(calls, 0);
  const ov0 = JSON.stringify(await overview(t2));
  assert.ok(!ov0.includes("qqqq") && !ov0.includes("rrrr"), "no key reaches the page");
  ok("Windsor.ai accounts: several added, duplicates refused, names only on the page — no network call");

  // Stubbed Windsor: K1 has one Instagram account and no GA4; K2 has another Instagram account and a GA4 property.
  const tag = (k: string | null) => (k === K1 ? "K1" : k === K2 ? "K2" : "??");
  const seen: string[] = [];
  const yday = Date.now() - 864e5, day = (n: number) => new Date(yday - n * 864e5).toISOString().slice(0, 10);
  globalThis.fetch = (async (u: string) => {
    const url = new URL(u);
    const connector = url.pathname.slice(1), key = url.searchParams.get("api_key"), acct = url.searchParams.get("select_accounts") ?? "", fields = url.searchParams.get("fields")!.split(",");
    seen.push(`${tag(key)}:${connector}:${acct}`);
    const configured: Record<string, Record<string, { id: string; name: string }[]>> = { K1: { instagram: [{ id: "ig1", name: "zeta.main" }] }, K2: { instagram: [{ id: "ig2", name: "zeta.second" }], googleanalytics4: [{ id: "p2", name: "Zeta Web" }] } };
    const mine = configured[tag(key)]?.[connector] ?? [];
    if (!mine.length) return new Response(JSON.stringify({ error: "No accounts are configured", code: "no_accounts_configured", details: { connect_url: "https://onboard.windsor.ai/x" } }), { status: 400 });
    if (acct === "__sb_account_probe__") return new Response(JSON.stringify({ error: "Account not available", code: "account_not_available", details: { configured: mine } }), { status: 400 });
    const ids = acct.split(",");
    if (ids.some((i) => !mine.some((m) => m.id === i))) return new Response(JSON.stringify({ error: "Account not available", code: "account_not_available", details: { configured: mine } }), { status: 400 });
    const rows: Record<string, unknown>[] = [];
    for (const id of [...ids, "someone-else"]) {
      if (fields.includes("media_id")) {
        rows.push({ account_id: id, media_id: `${id}-a`, timestamp: `${day(5)}T10:00:00+0000`, media_caption: "Winter drop", media_like_count: 100, media_comments_count: 10, media_type: "VIDEO", media_permalink: `https://instagram.com/p/${id}a` });
        rows.push({ account_id: id, media_id: `${id}-a`, timestamp: `${day(5)}T10:00:00+0000`, media_caption: "Winter drop", media_like_count: 60, media_comments_count: 4, media_type: "VIDEO" });
        rows.push({ account_id: id, media_id: `${id}-b`, timestamp: `${day(40)}T10:00:00+0000`, media_caption: "Behind the scenes", media_like_count: 20, media_comments_count: 2, media_type: "IMAGE" });
        rows.push({ account_id: id, media_id: `${id}-c`, timestamp: `${day(200)}T10:00:00+0000`, media_like_count: 5, media_comments_count: 0, media_type: "IMAGE" });
        rows.push({ account_id: id, media_id: `${id}-old`, timestamp: `${day(500)}T10:00:00+0000`, media_like_count: 999, media_comments_count: 0, media_type: "IMAGE" });
      } else rows.push({ account_id: id, date: day(3), followers_count: 900, username: id }, { account_id: id, date: day(1), followers_count: id === "ig1" ? 1000 : 1200, username: id });
    }
    return new Response(JSON.stringify({ data: rows.map((r) => Object.fromEntries(fields.map((f) => [f, r[f]]))) }));
  }) as typeof fetch;
  process.env.SB_PROVIDERS = "on"; // fetch is stubbed above: nothing leaves the machine
  try {
    const ig = await listSourceAccounts(t2, "instagram");
    assert.ok(ig.connected);
    assert.deepEqual(ig.accounts.map((a) => [a.id, a.via, a.via_label]), [["ig1", MAIN, "Main account (the key in Settings)"], ["ig2", extra, "Second login"]]);
    const ga = await listSourceAccounts(t2, "ga4");
    assert.ok(ga.connected && ga.accounts.length === 1 && ga.accounts[0].via === extra);
    assert.match(ga.groups.find((g) => g.via === MAIN)!.error ?? "", /Nothing is attached/);
    ok("picker: one list from every Windsor.ai account, each account tagged with the one it is on");

    seen.length = 0;
    const c = await saveConnection(t2, "instagram", [{ id: "ig1", name: "zeta.main", via: MAIN }, { id: "ig2", name: "zeta.second", via: extra }]);
    assert.equal(c?.status, "ready", c?.check_result?.message);
    assert.match(c!.check_result!.message, /2,200 followers/);
    assert.deepEqual(seen.sort(), ["K1:instagram:ig1", "K2:instagram:ig2"], "each account is read through its own key only");
    ok("check: a selection across two Windsor.ai accounts is proven through each key");

    seen.length = 0;
    const log: string[] = [];
    const r = await pullSources(t2, (m) => log.push(m));
    assert.ok(r.ok, JSON.stringify(r));
    assert.ok(seen.every((x) => x === "K1:instagram:ig1" || x === "K2:instagram:ig2"), seen.join(" "));
    const sm = (await firstPartyData(t2)).summaries.find((x) => x.key === "instagram")!;
    assert.equal(sm.kind, "social");
    assert.equal(sm.recent.followers, 2200, "the newest follower count of each account, added");
    assert.equal(sm.recent.posts, 4, "two posts per account in the last 90 days; the duplicate row is one post");
    assert.equal(sm.recent.likes, 240, "the highest reading of a post is kept; other accounts' rows are discarded");
    assert.equal(sm.recent.interactions_per_post, 66);
    assert.equal(sm.recent.shares, undefined, "a metric the connector does not offer is left out, not shown as missing");
    assert.equal(sm.months.length, 13);
    assert.equal(sm.months.reduce((t, m) => t + Number(m.posts), 0), 6, "the post older than the trend window is left out");
    assert.ok(sm.tables[0].title.startsWith("Best-performing posts") && sm.tables[0].rows[0][1] === "Winter drop");
    assert.ok(sm.tables.some((t) => t.title.startsWith("Posts by format")));
    assert.ok(sm.tables.some((t) => t.title.startsWith("By account") && t.rows.length === 2));
    assert.ok(log.some((m) => /Instagram: 2,200 followers, 4 posts/.test(m)), log.join("\n"));
    assert.equal(summaryBlocks(sm)[0].type, "kpis");
    ok("pull: a social page summarised — followers, posts, interactions, months, best posts, per account");

    const only = await pullSources(t2, () => {}, false, ["ga4"]);
    assert.match(only.skipped ?? "", /Google Analytics 4: no account is chosen/);
    seen.length = 0;
    const one = await pullSources(t2, () => {}, false, ["instagram"]);
    assert.deepEqual(one.pulled.map((p) => p.key), ["instagram"]);
    ok("refresh: one source can be pulled on its own");

    // The brand-social crawl uses the page chosen for this client, through the account it was chosen on.
    seen.length = 0;
    const own = await windsorOwned(t2, "instagram", "Zeta", "zeta.second", 12);
    assert.ok(own.ok, JSON.stringify(own));
    assert.ok(seen.length > 0 && seen.every((x) => x === "K2:instagram:ig2"), seen.join(" "));
    ok("brand understanding: the chosen Instagram account is read through its own Windsor.ai account");

    // A removed Windsor.ai account: its accounts fail with a plain reason; the last good figures stay, and say so.
    assert.equal(await removeWindsorAccount(t2, extra), "Second login");
    const after = await pullSources(t2, () => {});
    assert.equal(after.ok, false);
    assert.match(after.pulled[0].message, /zeta\.second was chosen through has been removed/);
    const fp = await firstPartyData(t2);
    assert.equal(fp.summaries.find((x) => x.key === "instagram")?.recent.followers, 2200);
    assert.ok(fp.gaps.some((g) => /latest pull failed/.test(g)));
    const ov = await overview(t2);
    assert.match(ov.sources.find((s) => s.key === "instagram")!.connection!.accounts.find((a) => a.id === "ig2")!.via_label, /removed/);
    assert.equal(ov.windsorAccounts.length, 1);
    ok("removed Windsor.ai account: stated plainly, the previous figures kept");

    // The social media strategy shows the client's own page data (no model: SB_LLM=off).
    const z = await fixture({ brands: [{ name: "Zeta" }] });
    assert.equal(z.tenantId, t2);
    const pack = { name: "Zeta", category: "Shoes", understanding: "x", scan: { url: "https://zeta.example", pages_crawled: 0 }, pagespeed: null, social: { accounts: [] }, market: null, gaps: [] };
    await tx([t2], (q) => q.q(`insert into agent_runs (tenant_id, campaign_id, agent, status, output, markdown, mode) values ($1,$2,'brand','done',$3::jsonb,'','rules')`, [t2, z.campaignId, JSON.stringify({ brands: [pack] })]));
    globalThis.fetch = noNetwork;
    const { runAgent } = await import("@/server/agents/pipeline");
    assert.ok(await runAgent(t2, z.campaignId, "s_social"));
    const run = await tx([t2], (q) => q.one<{ status: string; output: { display: { type: string; text?: string; title?: string }[] } }>(`select status, output from agent_runs where campaign_id = $1 and agent = 's_social'`, [z.campaignId]));
    assert.equal(run?.status, "done");
    assert.ok(run!.output.display.some((b) => b.type === "note" && b.text?.startsWith("Instagram — the brand's own data")));
    assert.ok(run!.output.display.some((b) => b.type === "table" && b.title?.startsWith("Best-performing posts")));
    ok("pipeline: the social media strategy agent shows the client's own pulled page data");
  } finally {
    process.env.SB_PROVIDERS = "off";
    globalThis.fetch = real;
  }
}
console.log(`\n${n} checks passed`);
process.exit(0);
