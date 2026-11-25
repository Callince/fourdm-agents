// Experience analytics (Audience+ v2 behaviour layer) — acceptance tests for the spec's non-negotiables plus
// unit tests for the science layer. Drives the real route handlers with NextRequest objects.
// Run against a COPY of a seeded database (never ./data):
//   AUDIENCE_DATA_DIR=<copy> AUDIENCE_SCHEDULER=off AUDIENCE_INGEST_ROLLUP=off node --conditions=react-server --import tsx scripts/experience-test.mts
// Exit code 1 on any failure — a failing test blocks the release (spec §9).
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { NextRequest } from "next/server";
import { DATA_DIR, sys, tx } from "../src/server/db";
import { invalidateIngestCache } from "../src/server/ingest/tenant";
import { resetRateLimits } from "../src/server/ingest/net";
import { eraseSubject } from "../src/server/compliance";
import { generateNotice } from "../src/lib/taxonomy";
import { benjaminiHochberg, mannWhitney, markovRemoval, minSample, twoPropZ } from "../src/server/behaviour/stats";
import { adjustedRandIndex, auc, brier, calibration, dbscan, epsFromKnee, gbdtFit, gbdtPredict, silhouette, standardise } from "../src/server/behaviour/models";
import { templatePath } from "../src/server/behaviour/paths";
import { collectorBase, normaliseSameOriginPath, sameOriginRewrite, sdkUrl } from "../src/sdk/snippet";
import { classifyChannel, eqi, uturnPages } from "../src/server/behaviour/derive";
import { checkTicket, issueTicket, readReplay, scrubReplay } from "../src/server/behaviour/replay";
import { cleanSelector } from "../src/server/behaviour/ingest";
import * as CONSENT from "../src/app/c/[key]/consent/route";
import * as BX from "../src/app/c/[key]/b/route";
import * as RP from "../src/app/c/[key]/r/route";

if (!process.env.AUDIENCE_DATA_DIR) throw new Error("Point AUDIENCE_DATA_DIR at a COPY of a seeded database");
let pass = 0, fail = 0;
const ok = (cond: unknown, name: string, extra?: unknown) => {
  if (cond) { pass++; console.log(`  ✓ ${name}`); }
  else { fail++; console.log(`  ✗ ${name}`, extra === undefined ? "" : JSON.stringify(extra).slice(0, 400)); }
};
const section = (s: string) => console.log(`\n${s}`);
const normaliseOrNull = (v: string) => normaliseSameOriginPath(v);
const near = (a: number, b: number, e = 1e-3) => Math.abs(a - b) <= e;

// ───────────────────────── science (pure) ─────────────────────────
section("Statistics");
{
  const t = twoPropZ(50, 500, 30, 500);
  ok(near(t.z, 2.331, 0.01) && near(t.p, 0.0197, 0.001), "two-proportion z-test matches the textbook value", t);
  ok(minSample() === 385, "minimum cell = 385 sessions (95%, ±5 points)");
  const q = benjaminiHochberg([0.01, 0.04, 0.03, 0.005]);
  ok(q.every((v, i) => near(v, [0.02, 0.04, 0.04, 0.02][i])), "Benjamini–Hochberg q-values", q);
  const same = mannWhitney([1, 2, 3, 4, 5, 6, 7, 8, 9, 10], [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
  ok(same.p > 0.9, "Mann–Whitney: identical samples are not different", same);
  const shifted = mannWhitney(Array.from({ length: 60 }, (_, i) => i + 30), Array.from({ length: 60 }, (_, i) => i));
  ok(shifted.p < 0.001 && shifted.cles > 0.7, "Mann–Whitney: a shifted sample is different", shifted);
  const m = markovRemoval([...Array(40)].map(() => ({ pages: ["/a", "/b"], converted: true })).concat([...Array(40)].map(() => ({ pages: ["/c"], converted: false }))), 10);
  ok(near(m.baseConversion, 0.5) && near(m.pages.find((p) => p.page === "/b")!.removalEffect, 1), "Markov removal effect: the only path to conversion has effect 1", m);
}

section("Cohorts, templating, EQI");
{
  ok(classifyChannel({ utm_medium: "cpc", referrer: "https://www.google.com/" }) === "paid", "utm_medium cpc → paid (wins over a search referrer)");
  ok(classifyChannel({ utm_source: "meta", utm_medium: "paid_social" }) === "paid", "paid_social → paid");
  ok(classifyChannel({ referrer: "https://www.google.co.in/" }) === "seo", "search referrer, no UTM → SEO");
  ok(classifyChannel({ utm_medium: "organic", referrer: "https://www.bing.com/" }) === "seo", "organic medium + search referrer → SEO");
  ok(classifyChannel({}) === "direct", "no referrer, no UTM → direct");
  ok(classifyChannel({ utm_medium: "(none)", utm_source: "(direct)" }) === "direct", "GA-style (none) → direct");
  ok(classifyChannel({ referrer: "https://news.example.com/x" }) === "other", "other referrer → other");
  ok(templatePath("/orders/123456?email=a@b.co#x") === "/orders/:id", "numeric id templated, query + fragment never kept");
  ok(templatePath("/u/3f2a9c1e-5b7d-4e8a-9c21-7d4e5f6a8b90/settings") === "/u/:id/settings", "UUID templated");
  ok(templatePath("/blog/my-post", [{ pattern: "/blog/*", template: "/blog/[post]" }]) === "/blog/[post]", "tenant glob rule");
  ok(templatePath("/models/s1-pro") === "/models/s1-pro", "meaningful slugs kept");
  ok(uturnPages([{ path_t: "/a", ts: 0 }, { path_t: "/b", ts: 1000 }, { path_t: "/a", ts: 5000 }]).has("/b"), "U-turn detected (back within 10 s)");
  ok(!uturnPages([{ path_t: "/a", ts: 0 }, { path_t: "/b", ts: 1000 }, { path_t: "/a", ts: 20000 }]).has("/b"), "no U-turn after 10 s");
  const e1 = eqi({ pages: [{ path_t: "/", ts: 0 }], durMs: 1000, events: [], sections: [], roll: null }, 0);
  const e2 = eqi({ pages: Array.from({ length: 5 }, (_, i) => ({ path_t: `/${i}`, ts: i })), durMs: 1e5, events: [{ path_t: "/", type: "click", n: 3, key_clicks: 3 }], sections: [{ visible_ms: 60000, words: 200, is_key: true }], roll: null }, 0);
  ok(e1.eqi >= 0 && e2.eqi <= 100 && e2.eqi > e1.eqi, "EQI bounded 0–100 and rises with engagement", { e1, e2 });
  ok(eqi({ pages: Array.from({ length: 5 }, (_, i) => ({ path_t: `/${i}`, ts: i })), durMs: 1e5, events: [], sections: [], roll: null }, 3).eqi < e2.eqi, "friction lowers EQI");
}

section("Notice and consent purpose");
{
  const off = generateNotice("Voltra", ["navigation"], []);
  const on = generateNotice("Voltra", ["navigation", "experience"], []);
  ok(!off.purposes.some((p) => p.key === "experience") && !/Experience analytics/.test(off.text), "notice without the category has no experience purpose");
  ok(on.purposes.some((p) => p.key === "experience") && /never the values you enter/.test(on.text) && /typed text and personal details hidden/.test(on.text), "notice with the category itemises it and says typed text is hidden");
}

section("Server-side scrubbing");
{
  const s = scrubReplay({ type: 2, timestamp: 1795257980199, data: { node: { textContent: "Call 98765 43210 or mail a.user@example.com", n: 9876543210 } } }) as { timestamp: number; data: { node: { textContent: string; n: number } } };
  ok(s.data.node.textContent === "Call [phone] or mail [email]", "recording strings: phone and email redacted", s);
  ok(s.timestamp === 1795257980199, "numbers (timestamps) untouched");
  const svg = scrubReplay({ type: 2, tagName: "path", attributes: { d: "M21.79796 11 A 9876543210.57071 1.099 777", title: "Call 98765 43210" }, childNodes: [{ type: 3, textContent: "a.user@example.com" }] }) as { attributes: { d: string; title: string }; childNodes: { textContent: string }[] };
  ok(svg.attributes.d === "M21.79796 11 A 9876543210.57071 1.099 777", "SVG geometry is never altered", svg.attributes);
  ok(svg.attributes.title === "Call [phone]" && svg.childNodes[0].textContent === "[email]", "text attributes and text nodes are scrubbed", svg);
  const mut = scrubReplay({ type: 3, data: { source: 0, texts: [{ id: 4, value: "mail me: x.y@example.org" }], attributes: [{ id: 5, attributes: { style: "width: 9876543210px", href: "mailto:x.y@example.org" } }] } }) as { data: { texts: { value: string }[]; attributes: { attributes: { style: string; href: string } }[] } };
  ok(mut.data.texts[0].value === "mail me: [email]" && !mut.data.attributes[0].attributes.href.includes("x.y@") && mut.data.attributes[0].attributes.style === "width: 9876543210px", "mutation text and links scrubbed, styles untouched", mut.data);
  ok(cleanSelector('a[data-ap-key="book"]') === 'a[data-ap-key="book"]', "normal selector accepted");
  ok(cleanSelector("#a.user@example.com") === null, "selector with an email refused");
  ok(cleanSelector("div<script>") === null, "selector with markup refused");
}

section("Replay viewing tickets");
{
  const t = issueTicket("t1", "s_0123456789abcdef", "u1");
  ok(checkTicket(t.ticket, "t1", "s_0123456789abcdef", "u1"), "ticket valid for its user + session");
  ok(!checkTicket(t.ticket, "t1", "s_0123456789abcdef", "u2"), "ticket refused for another user");
  ok(!checkTicket(t.ticket, "t1", "s_fedcba9876543210", "u1"), "ticket refused for another session");
  ok(!checkTicket(t.ticket, "t1", "s_0123456789abcdef", "u1", Date.now() + 6 * 60_000), "ticket expires after 5 minutes");
}

// ───────────────────────── route handlers ─────────────────────────
const T = (await sys<{ id: string; public_key: string }>(`select id, public_key from tenants where is_demo order by created_at limit 1`))[0];
if (!T) throw new Error("No demo tenant in this database — seed one first (scripts/experience-seed-check.mts)");
const KEY = T.public_key;
const APP = "http://localhost:4960";
const UA = "Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1";
type Jar = Record<string, string>;
function req(method: string, p: string, o: { body?: unknown; raw?: string; origin?: string | null; cookies?: Jar; ua?: string } = {}) {
  const h: Record<string, string> = { host: "localhost:4960", "user-agent": o.ua ?? UA, "x-forwarded-for": "203.0.113.7" };
  if (o.origin !== null) h.origin = o.origin ?? APP;
  if (o.cookies && Object.keys(o.cookies).length) h.cookie = Object.entries(o.cookies).map(([k, v]) => `${k}=${v}`).join("; ");
  const body = o.raw ?? (o.body !== undefined ? JSON.stringify(o.body) : undefined);
  if (body !== undefined) h["content-type"] = "text/plain;charset=UTF-8";
  return new NextRequest(`http://localhost:4960${p}`, { method, headers: h, body });
}
const P = (key: string) => ({ params: Promise.resolve({ key }) });
const absorb = (jar: Jar, res: Response) => {
  for (const c of res.headers.getSetCookie()) {
    const [kv] = c.split(";");
    const i = kv.indexOf("=");
    if (/Max-Age=0\b/.test(c)) delete jar[kv.slice(0, i)]; else jar[kv.slice(0, i)] = kv.slice(i + 1);
  }
  return jar;
};
const hex = () => crypto.randomBytes(8).toString("hex");
const PII = { phone: "9812345678", email: "secret.person@example.com" };
const batch = (pvId: string, o: Partial<{ tier: "consented" | "anon"; path: string; label: string; final: boolean }> = {}) => ({
  v: 1, sent_at: Date.now(), tier: o.tier ?? "consented",
  pv: { id: pvId, path: o.path ?? "/models/s1-pro?email=secret.person@example.com&utm_source=x#frag", vw: 390, vh: 780, doc_h: 4200, ts_start: Date.now() - 5000, dur_ms: 5000, max_scroll: 62, lcp: 1800, inp: 120, cls: 0.03, final: o.final ?? true },
  ev: [
    { s: 0, t: "click", ts: Date.now(), sel: 'a[data-ap-key="book-test-ride"]', ox: 0.4, oy: 0.5, lbl: o.label ?? `Call ${PII.phone} or ${PII.email}` },
    { s: 1, t: "click", ts: Date.now(), sel: `#${PII.email}`, ox: 0.1, oy: 0.1 },
    { s: 2, t: "rage", ts: Date.now(), sel: 'button[data-ap-key="colour-swatch"]', ox: 0.5, oy: 0.5, n: 3 },
    { s: 3, t: "field", ts: Date.now(), f: "phone", ms: 9000, value: PII.phone },
  ],
  sec: [{ id: "model-hero", ms: 4000, w: 50 }, { id: "specs-price", ms: 0, w: 220 }],
});
const noticeVersion = (await tx([T.id], (q) => q.one<{ v: number }>(`select notice_version v from tenant_event_config where tenant_id = $1`, [T.id])))!.v;
const consent = async (jar: Jar, choices: Record<string, boolean>) => absorb(jar, await CONSENT.POST(req("POST", `/c/${KEY}/consent`, { body: { notice_version: noticeVersion, choices, source: "api" }, cookies: jar }), P(KEY)));
const bx = async (body: unknown, jar: Jar = {}, o: Parameters<typeof req>[2] = {}) => {
  const r = await BX.POST(req("POST", `/c/${KEY}/b`, { body, cookies: jar, ...o }), P(KEY));
  return { status: r.status, j: (await r.json().catch(() => ({}))) as Record<string, unknown> };
};
const countPv = async (pv: string) => (await tx([T.id], (q) => q.one<{ n: number }>(`select count(*)::int n from bx_pageviews where tenant_id = $1 and pageview_id = $2`, [T.id, pv])))!.n;
const dump = async () => JSON.stringify(await tx([T.id], async (q) => ({
  pv: await q.q(`select * from bx_pageviews where tenant_id = $1 and not synthetic`, [T.id]),
  ev: await q.q(`select * from bx_events e where tenant_id = $1 and exists (select 1 from bx_pageviews p where p.tenant_id = e.tenant_id and p.pageview_id = e.pageview_id and not p.synthetic)`, [T.id]),
  sec: await q.q(`select * from bx_sections s where tenant_id = $1 and exists (select 1 from bx_pageviews p where p.tenant_id = s.tenant_id and p.pageview_id = s.pageview_id and not p.synthetic)`, [T.id]),
  heat: await q.q(`select * from bx_heat_anon where tenant_id = $1`, [T.id]),
})));

// Experience on, recordings at 30%, anonymous tier off.
await sys(`update tenant_event_config set enabled_categories = array_append(array_remove(enabled_categories, 'experience'), 'experience') where tenant_id = $1`, [T.id]);
await sys(`update tenants set settings = jsonb_set(settings, '{experience}', '{"replaySample":0.3,"anonTier":false,"replayDays":30}'::jsonb, true) where id = $1`, [T.id]);
invalidateIngestCache(T.id);
resetRateLimits();

section("Privacy: nothing before consent");
{
  const pv = `pv_${hex()}`;
  const r = await bx(batch(pv), {});
  ok(r.status === 202 && r.j.tier === "dropped" && r.j.reason === "no_consent" && (await countPv(pv)) === 0, "no cookies → dropped, zero rows", r);
  const jar: Jar = {};
  await consent(jar, { analytics: true, marketing: false, lead_followup: false, experience: false });
  const r2 = await bx(batch(`pv_${hex()}`), jar);
  ok(r2.j.reason === "no_consent", "analytics granted but experience refused → dropped", r2);
  const r3 = await RP.POST(req("POST", `/c/${KEY}/r`, { body: { pv: `pv_${hex()}`, path: "/", seq: 0, events: [{ type: 4, data: {}, timestamp: Date.now() }] }, cookies: jar }), P(KEY));
  ok(((await r3.json()) as { reason?: string }).reason === "no_consent", "recording refused without experience consent");
  const jar2: Jar = {};
  await consent(jar2, { analytics: false, marketing: false, lead_followup: false, experience: true });
  ok(!jar2._aud_id, "experience without analytics mints no identity (recorded as refused)");
}

const jar: Jar = {};
await consent(jar, { analytics: true, marketing: false, lead_followup: false, experience: true });
const PV = `pv_${hex()}`;
section("Privacy: what is stored when consented");
{
  ok(!!jar._aud_id && !!jar._aud_s, "analytics + experience → identity and session cookies set");
  const r = await bx(batch(PV), jar);
  ok(r.status === 202 && r.j.tier === "consented" && (await countPv(PV)) === 1, "consented batch stored", r);
  const all = await dump();
  ok(!all.includes(PII.phone) && !all.includes(PII.email) && !all.includes("secret.person"), "no seeded phone/email anywhere in behaviour tables");
  ok(!all.includes("203.0.113.7"), "no IP address stored");
  ok(!all.includes("utm_source=x") && !all.includes("#frag") && all.includes('"path_t":"/models/s1-pro"'), "query string and fragment dropped; page stored as template");
  const row = await tx([T.id], (q) => q.one<{ label: string | null }>(`select label from bx_events where tenant_id = $1 and pageview_id = $2 and seq = 0`, [T.id, PV]));
  ok(row?.label === "Call [phone] or [email]", "button label scrubbed", row);
  const sel = await tx([T.id], (q) => q.one<{ n: number }>(`select count(*)::int n from bx_events where tenant_id = $1 and pageview_id = $2 and seq = 1`, [T.id, PV]));
  ok(sel?.n === 0, "event with an email in its selector dropped");
  const field = await tx([T.id], (q) => q.one<Record<string, unknown>>(`select * from bx_events where tenant_id = $1 and pageview_id = $2 and type = 'field'`, [T.id, PV]));
  ok(field?.field === "phone" && field?.ms === 9000 && !JSON.stringify(field).includes(PII.phone), "form field: name + time only, never the value", field);
  const again = await bx(batch(PV), jar);
  const n = await tx([T.id], (q) => q.one<{ n: number }>(`select count(*)::int n from bx_events where tenant_id = $1 and pageview_id = $2`, [T.id, PV]));
  ok(again.status === 202 && n?.n === 3, "re-sent batch is idempotent", n);
}

section("Recordings: encrypted at rest, scrubbed, erasable");
let replayFile = "";
{
  const events = [
    { type: 4, data: { href: "http://localhost:4960/demo/voltra/", width: 390, height: 780 }, timestamp: Date.now() },
    { type: 2, data: { node: { type: 0, childNodes: [{ type: 3, textContent: `Reach me at ${PII.email} / ${PII.phone}` }] }, initialOffset: { top: 0, left: 0 } }, timestamp: Date.now() },
  ];
  const r = await RP.POST(req("POST", `/c/${KEY}/r`, { body: { pv: PV, path: "/models/s1-pro?x=1", seq: 0, events }, cookies: jar }), P(KEY));
  const j = (await r.json()) as { ok: boolean; stored: boolean };
  ok(r.status === 202 && j.ok && j.stored, "consented, sampled recording chunk stored", j);
  const c = await tx([T.id], (q) => q.one<{ file: string; expires_at: Date; key_version: number }>(`select file, expires_at, key_version from bx_replay_chunks where tenant_id = $1 and session_id = $2`, [T.id, jar._aud_s.split(".")[0]]));
  replayFile = c ? path.join(DATA_DIR, "replay", c.file) : "";
  const bytes = replayFile && fs.existsSync(replayFile) ? fs.readFileSync(replayFile) : Buffer.alloc(0);
  let gunzipped = false;
  try { zlib.gunzipSync(bytes); gunzipped = true; } catch { gunzipped = false; }
  ok(bytes.length > 28 && !gunzipped && !bytes.toString("latin1").includes("Reach me"), "file on disk is ciphertext (not readable, not plain gzip)");
  const days = c ? (new Date(c.expires_at).getTime() - Date.now()) / 86400_000 : 0;
  ok(days > 29 && days <= 30.01, "expiry set from the brand's recording retention (30 days)", days);
  const back = JSON.stringify(await tx([T.id], (q) => readReplay(q, T.id, jar._aud_s.split(".")[0])));
  ok(back.includes("Reach me at") && !back.includes(PII.email) && !back.includes(PII.phone), "decrypts for the player; email and phone scrubbed on arrival");
  const big = await RP.POST(req("POST", `/c/${KEY}/r`, { raw: JSON.stringify({ pv: PV, path: "/", seq: 1, events: [{ type: 3, data: "x".repeat(300 * 1024) }] }), cookies: jar }), P(KEY));
  ok(big.status === 413, "recording chunk over 256KB → 413", big.status);
}

section("Security");
{
  const wrong = await BX.POST(req("POST", `/c/${KEY}/b`, { body: batch(`pv_${hex()}`), cookies: jar, origin: "https://evil.example" }), P(KEY));
  ok(wrong.status === 403, "foreign origin → 403", wrong.status);
  const huge = await BX.POST(req("POST", `/c/${KEY}/b`, { raw: "x".repeat(70 * 1024), cookies: jar }), P(KEY));
  ok(huge.status === 413, "batch over 64KB → 413", huge.status);
  const bot = await bx(batch(`pv_${hex()}`), jar, { ua: "Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)" });
  ok(bot.j.reason === "bot", "bot user agent dropped", bot);
  const bad = await bx({ ...batch(`pv_${hex()}`), pv: { id: "../../etc/passwd" } }, jar);
  ok(bad.status === 400, "malformed batch → 400", bad);
  // cross-tenant: a second brand's scope sees none of this brand's behaviour
  const [ag] = await sys<{ agency_id: string }>(`select agency_id from tenants where id = $1`, [T.id]);
  const other = (await sys<{ id: string }>(`insert into tenants (agency_id, name, slug, public_key, webhook_secret) values ($1,'Other','other-${hex()}','pk_${hex()}${hex()}','${hex()}') returning id`, [ag.agency_id]))[0].id;
  const leak = await tx([other], (q) => q.one<{ n: number }>(`select (select count(*) from bx_pageviews) + (select count(*) from bx_events) + (select count(*) from bx_replay_chunks) + (select count(*) from bx_sessions) n`));
  ok(Number(leak?.n) === 0, "row-level security: another brand sees zero behaviour rows", leak);
  await sys(`delete from tenants where id = $1`, [other]);
  resetRateLimits();
  let limited = false;
  for (let i = 0; i < 80 && !limited; i++) limited = (await BX.POST(req("POST", `/c/${KEY}/b`, { raw: "{}", cookies: jar }), P(KEY))).status === 429;
  ok(limited, "rate limit returns 429 under a flood");
  resetRateLimits();
}

section("Anonymous tier");
{
  const off = await bx(batch(`pv_${hex()}`, { tier: "anon" }), {});
  ok(off.j.reason === "anon_off", "off by default → dropped", off);
  await sys(`update tenants set settings = jsonb_set(settings, '{experience,anonTier}', 'true'::jsonb) where id = $1`, [T.id]);
  invalidateIngestCache(T.id);
  const pv = `pv_${hex()}`;
  const on = await bx(batch(pv, { tier: "anon" }), jar);
  const cells = await tx([T.id], (q) => q.one<{ n: number }>(`select coalesce(sum(n),0)::int n from bx_heat_anon where tenant_id = $1 and path_t = '/models/s1-pro'`, [T.id]));
  ok(on.j.tier === "anon" && (await countPv(pv)) === 0 && Number(cells?.n) >= 2, "on → day-level counters only, no page view, session or visitor row", { on, cells });
  const cols = (await sys<{ column_name: string }>(`select column_name from information_schema.columns where table_name in ('bx_heat_anon','bx_scroll_anon')`)).map((c) => c.column_name);
  ok(!cols.some((c) => /session|anon_id|ts$|ip|label/.test(c)), "anonymous tables have no session, visitor, timestamp or label column", cols);
  await sys(`update tenants set settings = jsonb_set(settings, '{experience,anonTier}', 'false'::jsonb) where id = $1`, [T.id]);
  invalidateIngestCache(T.id);
}

section("Withdrawal and erasure");
{
  const anon = jar._aud_id;
  await consent(jar, { analytics: true, marketing: false, lead_followup: false, experience: false });
  const r = await bx(batch(`pv_${hex()}`), jar);
  ok(r.j.reason === "no_consent", "experience withdrawn → next batch dropped", r);
  const er = await eraseSubject(T.id, { type: "anon_id", value: anon }, null);
  const left = await tx([T.id], (q) => q.one<{ n: number }>(`select (select count(*) from bx_pageviews where anon_id = $1) + (select count(*) from bx_events where anon_id = $1) + (select count(*) from bx_replay_chunks where anon_id = $1) n`, [anon]));
  ok(Number(left?.n) === 0 && (er.counts.bx_pageviews ?? 0) >= 1, "erasure removes every behaviour row for the subject", er.counts);
  ok(!!replayFile && !fs.existsSync(replayFile), "erasure deletes the recording file");
}

section("SDK (static): size, fingerprinting, typed values");
{
  const src = fs.readFileSync("src/sdk/audience-sdk.js", "utf8");
  const min = fs.readFileSync("src/sdk/audience-sdk.min.js", "utf8");
  const gz = zlib.gzipSync(min).length;
  ok(fs.statSync("src/sdk/audience-sdk.min.js").mtimeMs >= fs.statSync("src/sdk/audience-sdk.js").mtimeMs, "minified SDK is fresh (run scripts/ingest-build-sdk.mts)");
  ok(gz <= 45 * 1024, `SDK ≤ 45KB gzipped (${gz} B)`);
  ok(!/toDataURL|AudioContext|OfflineAudioContext|navigator\.plugins|deviceMemory|hardwareConcurrency|getChannelData|measureText/.test(src), "no fingerprinting APIs");
  const xp = src.slice(src.indexOf("// ───────────── experience analytics"), src.indexOf("// ───────────── consent UI"));
  const values = xp.split("\n").filter((l) => /\.value\b/.test(l));
  ok(values.length === 2 && values.every((l) => /c\.tagName === "INPUT" \? c\.value|en\.value/.test(l)), "behaviour module reads .value only for button-type inputs' own text and layout-shift entries", values);
  ok(/maskAllInputs: true/.test(xp) && /blockSelector:/.test(xp) && /recordCanvas: false/.test(xp), "recorder: all inputs masked, block list honoured, no canvas");
  ok(/consent\.analytics && consent\.experience/.test(xp) && /x\.anon && !consent/.test(xp), "capture gated on analytics + experience; anonymous tier only before any choice");
  ok(/requestIdleCallback/.test(xp) && /rec\.js/.test(xp) && !/rrwebRecord\s*=/.test(min), "recorder loaded lazily, never bundled into the SDK");
}

// ───────────────────────── phase 4: propensity + archetypes ─────────────────────────
section("Propensity (pure)");
{
  ok(near(auc([0.1, 0.4, 0.35, 0.8], [0, 0, 1, 1])!, 0.75), "AUC matches the hand-computed value");
  ok(auc([0.2, 0.9], [1, 1]) === null, "AUC is null when one class is absent (never silently 0.5)");
  ok(near(auc([1, 1], [0, 1])!, 0.5), "tied scores contribute exactly 0.5");
  ok(near(brier([1, 0], [1, 0]), 0), "Brier is 0 for a perfect, confident model");
  ok(near(brier([0.5, 0.5], [1, 0]), 0.25), "Brier of an indifferent model is 0.25");

  // Deterministic, separable signal. (i*37)%600 is a permutation, so both halves see every value.
  const N = 600, F = ["x1", "x2"];
  const X: number[][] = [], y: number[] = [];
  for (let i = 0; i < N; i++) {
    const x1 = ((i * 37) % N) / N, x2 = ((i * 11) % 17) / 17;
    X.push([x1, x2]);
    y.push((x1 > 0.6 ? 1 : 0) ^ (i % 19 === 0 ? 1 : 0));
  }
  const cut = 400;
  const m = gbdtFit(X.slice(0, cut), y.slice(0, cut), F);
  const p = X.slice(cut).map((r) => gbdtPredict(m, r));
  const a = auc(p, y.slice(cut))!;
  ok(a > 0.9, `boosted trees recover a separable signal (holdout AUC ${a.toFixed(3)})`);
  ok(m.importance[0]?.feature === "x1", "the informative feature carries the most gain", m.importance);
  ok(brier(p, y.slice(cut)) < brier(p.map(() => y.slice(0, cut).reduce((t, v) => t + v, 0) / cut), y.slice(cut)), "beats the base rate on Brier");

  // Pure noise must fail the ship gate rather than produce a plausible-looking score.
  const Xn: number[][] = [], yn: number[] = [];
  for (let i = 0; i < N; i++) { Xn.push([((i * 37) % N) / N, ((i * 11) % 17) / 17]); yn.push(i % 2); }
  const mn = gbdtFit(Xn.slice(0, cut), yn.slice(0, cut), F);
  const an = auc(Xn.slice(cut).map((r) => gbdtPredict(mn, r)), yn.slice(cut));
  ok(an !== null && an < 0.7, `a model on noise lands below the 0.70 gate (AUC ${an?.toFixed(3)})`, an);

  const cal = calibration(p, y.slice(cut));
  ok(cal.reduce((t, b) => t + b.n, 0) === p.length, "calibration bins account for every holdout session");
}

section("Propensity (structural: no label leakage)");
{
  const src = fs.readFileSync("src/server/behaviour/propensity.ts", "utf8");
  ok(/coalesce\(l\.created_at, now\(\)\)/.test(src), "feature window is cut at the lead's created_at");
  ok((src.match(/\$\{cutExpr\} cut_ts/g) ?? []).length >= 4, "every source CTE uses the one shared cut expression", (src.match(/\$\{cutExpr\}/g) ?? []).length);
  ok((src.match(/ts < s\.cut_ts|ts_start < s\.cut_ts/g) ?? []).length >= 3, "every raw source is filtered to before the conversion", (src.match(/cut_ts/g) ?? []).length);
  // The pre-form variant is the one we act on mid-session, so its cut must be the stricter of the two.
  ok(/least\(coalesce\(l\.created_at/.test(src) && /e2\.type = 'field'/.test(src), "pre-form variant cuts at the first form-field event");
  ok(/e\.type <> 'field'/.test(src), "pre-form features exclude field events outright");
  ok(/rn <= \$3/.test(src), "only the first k events enter the features");
  ok(/order by s\.started_at/.test(src) && /1 - PROPENSITY_HOLDOUT/.test(src), "holdout is the recent end of the window, not a random split");
}

section("Archetypes (pure)");
{
  ok(adjustedRandIndex([0, 0, 1, 1], [0, 0, 1, 1]) === 1, "ARI of an identical labelling is 1");
  ok(adjustedRandIndex([0, 0, 1, 1], [0, 1, 0, 1]) < 0.1, "ARI of an unrelated labelling is near zero or below");
  ok(adjustedRandIndex([0, 0, 1, 1], [0, 0, 1, -1]) < 1, "moving a session into noise lowers ARI");

  // Two tight, well-separated blobs plus one point in the middle that must stay noise.
  const pts: number[][] = [];
  for (let i = 0; i < 20; i++) pts.push([((i * 7) % 10) / 30, ((i * 3) % 10) / 30]);
  for (let i = 0; i < 20; i++) pts.push([10 + ((i * 7) % 10) / 30, 10 + ((i * 3) % 10) / 30]);
  pts.push([5, 5]);
  const labels = dbscan(pts, 1.5, 3);
  const clusters = new Set(labels.filter((l) => l >= 0));
  ok(clusters.size === 2, "DBSCAN finds two clusters", labels);
  ok(labels[labels.length - 1] === -1, "the isolated point is labelled noise, so it never gets a name");
  ok(epsFromKnee(pts, 3) > 0, "eps from the k-distance knee is positive");
  const sil = silhouette(pts, labels);
  ok(sil !== null && sil > 0.5, `silhouette is high for separated blobs (${sil?.toFixed(3)})`);
  const { Z, sd } = standardise([[1, 5], [3, 5], [5, 5]]);
  ok(near(Z[1][0], 0) && sd[1] === 1, "standardise centres each column and leaves a constant column inert");
}

section("Archetypes (structural: held back until stable and approved)");
{
  const src = fs.readFileSync("src/server/behaviour/archetypes.ts", "utf8");
  ok(/ari < ARCHETYPE_MIN_ARI/.test(src), "the ARI gate is applied");
  ok(/ari === null && nClusters/.test(src), "a first run is held back until a second confirms it");
  ok(/set name = \$3, approved_by = \$4/.test(src), "a name is written only by the approval path");
  ok(/if \(labels\[i\] < 0\) continue/.test(src), "noise sessions are not assigned to any archetype");
  const jobs = fs.readFileSync("src/server/behaviour/jobs.ts", "utf8");
  ok(/getDay\(\) === 1/.test(jobs), "archetypes refit weekly, so ARI compares week with week");
  ok(/run\.runId && run\.stable/.test(jobs), "names are drafted only for a run that passed its gate");
}

section("Same-origin collector path");
{
  ok(normaliseSameOriginPath("/ap") === "/ap", "a leading slash is kept");
  ok(normaliseSameOriginPath("ap/") === "/ap", "a missing slash is added and a trailing one removed");
  ok(normaliseSameOriginPath("") === null && normaliseOrNull("../etc") === null, "empty and traversal-like values are rejected");
  ok(normaliseSameOriginPath("/a b") === null, "a path with a space is rejected");

  const app = { publicKey: "pk_test", appOrigin: "https://audi.fourdm.services" };
  ok(collectorBase(app) === "https://audi.fourdm.services", "no CNAME, no same-origin → this app's origin");
  ok(collectorBase({ ...app, cnameHost: "id.brand.in", cnameStatus: "verified" }) === "https://id.brand.in", "a verified CNAME wins over the app origin");
  const same = { ...app, cnameHost: "id.brand.in", cnameStatus: "verified", sameOriginPath: "/ap", siteOrigin: "https://brand.in" };
  ok(collectorBase(same) === "https://brand.in/ap", "a same-origin path wins over a verified CNAME");
  ok(sdkUrl(same) === "https://brand.in/ap/s/pk_test/sdk.js", "the SDK is served through the same-origin path");
  const rw = sameOriginRewrite(same);
  ok(rw?.source === "/ap/:path*" && rw?.destination === "https://audi.fourdm.services/:path*", "the rewrite covers every collector path in one rule", rw);
  ok(sameOriginRewrite(app) === null, "no rewrite is offered when no same-origin path is set");

  // The SDK must keep the path prefix, not just the origin, or beacons would miss the rewrite.
  const src = fs.readFileSync("src/sdk/audience-sdk.js", "utf8");
  ok(/u0\.origin \+ \(i0 > 0 \? u0\.pathname\.slice\(0, i0\) : ""\)/.test(src), "the SDK derives its base from the script path, keeping any prefix");
  const min = fs.readFileSync("src/sdk/audience-sdk.min.js", "utf8");
  ok(fs.statSync("src/sdk/audience-sdk.min.js").mtimeMs >= fs.statSync("src/sdk/audience-sdk.js").mtimeMs, "minified SDK rebuilt after the change");
  ok(zlib.gzipSync(min).length <= 45 * 1024, "SDK still inside the 45KB gzipped budget");
}

section("Pattern summaries (structural: evidence or nothing)");
{
  const src = fs.readFileSync("src/server/behaviour/patterns.ts", "utf8");
  ok(/c\.keys\.every\(\(k\) => valid\.has\(k\)\)/.test(src), "a claim citing evidence we did not supply is dropped");
  ok(/MIN_PATTERN_SESSIONS/.test(src) && /enough\(/.test(src), "a pattern below the support threshold is never offered to the model");
  ok(/arch\?\.stable/.test(src), "archetypes reach a narrative only from a run that passed its stability gate");
  ok(!/session_id/.test(src), "no session id is ever placed in a prompt");
  const link = fs.readFileSync("src/server/behaviour/lead-link.ts", "utf8");
  ok(/propensity_preform/.test(link), "the lead join uses the pre-form variant, not the at-submit one");
  ok(/update leads set bx_/.test(link), "the lead join writes only bx_ columns");
  ok(!/\b(implicit_score|combined_score)\s*=/.test(link), "the lead join never assigns the fitted score columns");
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
