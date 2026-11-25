// Identity & Event layer tests — drives the real route handlers with NextRequest objects against a COPY of the
// template DB. Run:
//   cp -R $TEMPLATE $SCRATCH/ingest-db
//   AUDIENCE_DATA_DIR=$SCRATCH/ingest-db AUDIENCE_INGEST_ROLLUP=off node --conditions=react-server --import tsx scripts/ingest-test.mts
import crypto from "node:crypto";
import vm from "node:vm";
import { NextRequest } from "next/server";
import { sys, tx } from "../src/server/db";
import { invalidateIngestCache } from "../src/server/ingest/tenant";
import { resetRateLimits, originAllowed } from "../src/server/ingest/net";
import { normalizeEmail, normalizePhone, sha256 } from "../src/server/ingest/identity";
import { recentEvents } from "../src/server/ingest/collector";
import { liveStats } from "../src/server/ingest/live";
import { hmacHex } from "../src/server/ingest/webhooks";
import { runRollup } from "../src/server/rollup";
import { installSnippet } from "../src/sdk/snippet";
import * as CFG from "../src/app/c/[key]/config/route";
import * as EV from "../src/app/c/[key]/e/route";
import * as CONSENT from "../src/app/c/[key]/consent/route";
import * as SDK from "../src/app/s/[key]/sdk.js/route";
import * as WH from "../src/app/api/ingest/webhook/[source]/route";

if (!process.env.AUDIENCE_DATA_DIR || process.env.AUDIENCE_DATA_DIR.endsWith("apdata-template")) throw new Error("Point AUDIENCE_DATA_DIR at a COPY of the template DB");
process.env.AUDIENCE_INGEST_ROLLUP = "off";

let pass = 0, fail = 0;
const ok = (cond: unknown, name: string, extra?: unknown) => {
  if (cond) { pass++; console.log(`  ✓ ${name}`); }
  else { fail++; console.log(`  ✗ ${name}`, extra === undefined ? "" : JSON.stringify(extra)); }
};
const section = (s: string) => console.log(`\n${s}`);

const T = (await sys<{ id: string; public_key: string; webhook_secret: string }>(`select id, public_key, webhook_secret from tenants where is_demo order by created_at limit 1`))[0];
const KEY = T.public_key;
const APP = "http://localhost:4960";
const UA_MOBILE = "Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1";
const UA_DESKTOP = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0.0.0 Safari/537.36";

type Jar = Record<string, string>;
function req(method: string, path: string, o: { body?: unknown; raw?: string; origin?: string | null; cookies?: Jar; host?: string; headers?: Record<string, string>; ct?: string } = {}) {
  const host = o.host ?? "localhost:4960";
  const h: Record<string, string> = { host, "user-agent": UA_MOBILE, "x-forwarded-for": "203.0.113.7", ...(o.headers ?? {}) };
  if (o.origin !== null) h.origin = o.origin ?? APP;
  if (o.cookies && Object.keys(o.cookies).length) h.cookie = Object.entries(o.cookies).map(([k, v]) => `${k}=${v}`).join("; ");
  const body = o.raw ?? (o.body !== undefined ? JSON.stringify(o.body) : undefined);
  if (body !== undefined) h["content-type"] = o.ct ?? "text/plain;charset=UTF-8";
  const proto = h["x-forwarded-proto"] === "https" ? "https" : "http";
  return new NextRequest(`${proto}://${host}${path}`, { method, headers: h, body });
}
const P = <T extends Record<string, string>>(params: T) => ({ params: Promise.resolve(params) });
const cookiesOf = (res: Response) => res.headers.getSetCookie();
function absorb(jar: Jar, res: Response) {
  for (const c of cookiesOf(res)) {
    const [kv] = c.split(";");
    const i = kv.indexOf("=");
    const k = kv.slice(0, i), v = kv.slice(i + 1);
    if (/Max-Age=0\b/.test(c)) delete jar[k]; else jar[k] = v;
  }
  return jar;
}
const ev = (type: string, payload: Record<string, unknown> = {}, extra: Record<string, unknown> = {}) =>
  ({ event_id: crypto.randomUUID(), type, ts: Date.now(), url: `${APP}/demo/voltra${payload.path ?? "/"}`, payload, ...extra });
const envelope = (events: unknown[], extra: Record<string, unknown> = {}) => ({ v: 1, sent_at: Date.now(), ctx: { url: `${APP}/demo/voltra/`, ref: "https://www.google.com/", entry_url: `${APP}/demo/voltra/models/s1-pro?utm_source=meta&utm_medium=paid_social&utm_campaign=s1pro_launch&email=a@b.co`, entry_ref: "https://www.google.com/search?q=ev", lang: "en-IN", sw: 390 }, events, ...extra });
const post = (path: string, body: unknown, o: Parameters<typeof req>[2] = {}) => req("POST", path, { ...o, body });
const countRaw = async (sid: string) => (await tx([T.id], (q) => q.one<{ n: number }>(`select count(*)::int n from event_raw where tenant_id = $1 and session_id = $2`, [T.id, sid])))!.n;

// ───────────────────────────────────────────────────────────
section("CORS decisions");
{
  const t = { domain: "voltra.example", allowedOrigins: ["https://partner.example.org"] };
  ok(originAllowed("https://voltra.example", t, APP), "tenant apex allowed");
  ok(originAllowed("https://www.voltra.example", t, APP), "subdomain allowed");
  ok(originAllowed(APP, t, APP), "app's own origin allowed (demo site)");
  ok(originAllowed("https://partner.example.org", t, APP), "explicit allowed_origins entry allowed");
  ok(!originAllowed("https://voltra.example.evil.com", t, APP), "suffix trick refused");
  ok(!originAllowed("https://evilvoltra.example", t, APP), "look-alike apex refused");
  ok(!originAllowed("javascript:alert(1)", t, APP), "non-http origin refused");

  let r = await EV.OPTIONS(req("OPTIONS", `/c/${KEY}/e`, { origin: "https://www.voltra.example", headers: { "access-control-request-method": "POST", "access-control-request-headers": "content-type" } }), P({ key: KEY }));
  ok(r.status === 204, "preflight 204 for tenant subdomain", r.status);
  ok(r.headers.get("access-control-allow-origin") === "https://www.voltra.example", "preflight reflects the origin");
  ok(r.headers.get("access-control-allow-credentials") === "true", "preflight allows credentials");
  ok(/content-type/i.test(r.headers.get("access-control-allow-headers") ?? ""), "preflight allows content-type");
  ok(r.headers.get("vary") === "Origin", "Vary: Origin");
  r = await EV.OPTIONS(req("OPTIONS", `/c/${KEY}/e`, { origin: "https://evil.com" }), P({ key: KEY }));
  ok(r.status === 403 && !r.headers.get("access-control-allow-origin"), "preflight 403 without CORS headers for a foreign origin");
  const before = (await tx([T.id], (q) => q.one<{ n: number }>(`select count(*)::int n from event_raw where tenant_id = $1`, [T.id])))!.n;
  r = await EV.POST(post(`/c/${KEY}/e`, envelope([ev("page_view", { path: "/" })]), { origin: "https://evil.com" }), P({ key: KEY }));
  const after = (await tx([T.id], (q) => q.one<{ n: number }>(`select count(*)::int n from event_raw where tenant_id = $1`, [T.id])))!.n;
  ok(r.status === 403 && before === after, "simple (text/plain) POST from a foreign origin is refused before processing", r.status);
  r = await EV.POST(post(`/c/pk_doesnotexist1234/e`, envelope([])), P({ key: "pk_doesnotexist1234" }));
  ok(r.status === 404, "unknown key → 404");
}

section("Config endpoint");
{
  const r = await CFG.GET(req("GET", `/c/${KEY}/config`, { origin: "https://www.voltra.example" }), P({ key: KEY }));
  const j = await r.json();
  ok(r.status === 200, "200");
  ok(/public, max-age=60/.test(r.headers.get("cache-control") ?? ""), "short public cache", r.headers.get("cache-control"));
  ok(r.headers.get("access-control-allow-origin") === "https://www.voltra.example", "CORS on config");
  ok(j.notice_version === 1 && Array.isArray(j.notice.sections) && j.notice.sections.length > 5, "itemized notice + version");
  ok(j.events.page_view === "navigation" && !j.events.add_to_cart, "enabled event types only (commerce off)");
  ok(!JSON.stringify(j).includes(T.webhook_secret), "no secrets in public config");
  const etag = r.headers.get("etag")!;
  const r2 = await CFG.GET(req("GET", `/c/${KEY}/config`, { headers: { "if-none-match": etag } }), P({ key: KEY }));
  ok(r2.status === 304, "If-None-Match → 304");
}

section("Consent gating (no identity cookie)");
const anonJar: Jar = {};
{
  const r = await EV.POST(post(`/c/${KEY}/e`, envelope([ev("page_view", { path: "/" }), ev("scroll_depth", { path: "/", depth: 50 }), ev("button_click", { label: "Book" })])), P({ key: KEY }));
  const j = await r.json();
  ok(r.status === 202, "202");
  ok(j.accepted === 0 && j.dropped === 3 && j.reasons.no_consent === 3, "all dropped as no_consent", j);
  const set = cookiesOf(r);
  const s = set.find((c) => c.startsWith("_aud_s="));
  ok(!!s && /HttpOnly/.test(s) && /SameSite=Lax/.test(s) && /Max-Age=1800/.test(s) && !/Domain=/.test(s), "session cookie set server-side (HttpOnly, Lax, 30 min, host-only)", s);
  ok(!set.some((c) => c.startsWith("_aud_id=")), "no identity cookie before consent");
  absorb(anonJar, r);
  const r2 = await EV.POST(post(`/c/${KEY}/e`, envelope([ev("page_view", { path: "/" })], { consent: { analytics: true } }), { cookies: anonJar }), P({ key: KEY }));
  const j2 = await r2.json();
  ok(j2.reasons.cookie_blocked === 1, "page claims consent but no cookie arrived → cookie_blocked", j2);
}

section("Consent grant → durable first-party id");
const jar: Jar = {};
let anon = "";
{
  const r = await CONSENT.POST(post(`/c/${KEY}/consent`, { notice_version: 1, choices: { analytics: true, marketing: false, lead_followup: true }, source: "banner" }), P({ key: KEY }));
  const j = await r.json();
  ok(r.status === 200 && j.identified === true, "200 identified", j);
  const idc = cookiesOf(r).find((c) => c.startsWith("_aud_id="))!;
  ok(!!idc && /HttpOnly/.test(idc) && /SameSite=Lax/.test(idc) && /Max-Age=34560000/.test(idc), "_aud_id: HttpOnly, Lax, 400 days", idc);
  ok(!/Secure/.test(idc), "not Secure on plain http");
  absorb(jar, r);
  anon = jar._aud_id;
  ok(/^a_[0-9a-f]{20}$/.test(anon), "anon id format");
  const rows = await tx([T.id], (q) => q.q<{ category: string; granted: boolean; notice_version: number }>(`select category, granted, notice_version from consent_records where tenant_id = $1 and anon_id = $2 order by category`, [T.id, anon]));
  ok(rows.length === 3 && rows.find((x) => x.category === "marketing")?.granted === false && rows.every((x) => x.notice_version === 1), "one record per purpose with notice version", rows);
  const bad = await CONSENT.POST(post(`/c/${KEY}/consent`, { notice_version: 9, choices: { analytics: true, marketing: true, lead_followup: true } }), P({ key: KEY }));
  ok(bad.status === 409, "unknown notice version → 409");
  const bad2 = await CONSENT.POST(post(`/c/${KEY}/consent`, { notice_version: 1, choices: { analytics: "yes" } }), P({ key: KEY }));
  ok(bad2.status === 422, "malformed consent → 422");
}

section("Accepted events, server-side session_start enrichment");
let sid = "";
{
  const batch = [
    ev("page_view", { path: "/models/s1-pro", product: "Voltra S1 Pro", topic: "range", title: "S1 Pro" }),
    ev("product_view", { path: "/models/s1-pro", product: "Voltra S1 Pro" }),
    ev("scroll_depth", { path: "/models/s1-pro", depth: 75 }),
    ev("brochure_download", { path: "/downloads", download_type: "spec-sheet", product: "Voltra S1 Pro" }),
    ev("session_start", { device: "spoofed" }),
    ev("totally_custom_thing", {}),
    { event_id: "not-a-uuid", type: "page_view", ts: Date.now() },
  ];
  const r = await EV.POST(post(`/c/${KEY}/e`, envelope(batch), { cookies: jar, headers: { "cf-ipcity": "Bengaluru", "cf-region": "KA", "cf-ipcountry": "IN" } }), P({ key: KEY }));
  const j = await r.json();
  ok(r.status === 202 && j.accepted === 4, "4 accepted", j);
  ok(j.reasons.reserved === 1 && j.reasons.invalid === 1 && j.reasons.category_disabled === 1, "reserved/invalid/custom-without-rules dropped", j.reasons);
  absorb(jar, r);
  sid = jar._aud_s.split(".")[0];
  ok(jar._aud_s.endsWith(".1"), "session cookie marks the session started");
  ok(cookiesOf(r).some((c) => c.startsWith("_aud_id=") && /Max-Age=34560000/.test(c)), "identity cookie window rolled forward");
  const ss = await tx([T.id], (q) => q.one<{ payload: Record<string, unknown>; anon_id: string }>(`select payload, anon_id from event_raw where tenant_id = $1 and session_id = $2 and event_type = 'session_start'`, [T.id, sid]));
  const p = ss?.payload ?? {};
  ok(ss?.anon_id === anon, "session_start on the consented anon id");
  ok(p.device === "mobile" && p.browser === "Safari" && p.os === "iOS", "device/browser/os from UA", p);
  ok(p.geo_city === "Bengaluru" && p.geo_region === "Karnataka" && p.geo_country === "IN", "coarse geo from CDN headers (region code mapped)", p);
  ok(p.utm_source === "meta" && p.utm_medium === "paid_social" && p.utm_campaign === "s1pro_launch", "utm_* from entry url", p);
  ok(p.landing_page === "/demo/voltra/models/s1-pro" && p.is_new === true, "landing_page + is_new", p);
  ok(p.referrer === "https://www.google.com/search?q=ev", "external referrer kept", p.referrer);
  ok(!JSON.stringify(p).includes("203.0.113.7"), "IP never stored");
  const pv = await tx([T.id], (q) => q.one<{ payload: Record<string, unknown>; url: string }>(`select payload, url from event_raw where tenant_id = $1 and session_id = $2 and event_type = 'page_view'`, [T.id, sid]));
  ok(pv?.payload.path === "/models/s1-pro" && pv?.payload.product === "Voltra S1 Pro" && pv?.payload.topic === "range", "payload conventions preserved (path/product/topic)", pv?.payload);
  const r2 = await EV.POST(post(`/c/${KEY}/e`, envelope([ev("page_view", { path: "/compare" })]), { cookies: jar }), P({ key: KEY }));
  absorb(jar, r2);
  const starts = await tx([T.id], (q) => q.one<{ n: number }>(`select count(*)::int n from event_raw where tenant_id = $1 and session_id = $2 and event_type = 'session_start'`, [T.id, sid]));
  ok(starts!.n === 1, "only one session_start per session");
}

section("Idempotency + timestamp clamping + PII stripping");
{
  const now = Date.now();
  const batch = [
    ev("page_view", { path: "/old" }, { ts: now - 3 * 864e5 }),
    ev("page_view", { path: "/future" }, { ts: now + 3600e3 }),
    ev("search_query", { path: "/search", term: "call me 98765 43210 or me@x.com", email: "leak@x.com", phone: "9876543210", fields: { a: 1 } }),
  ];
  const r1 = await EV.POST(post(`/c/${KEY}/e`, envelope(batch), { cookies: jar }), P({ key: KEY }));
  const j1 = await r1.json();
  const n1 = await countRaw(sid);
  const r2 = await EV.POST(post(`/c/${KEY}/e`, envelope(batch), { cookies: jar }), P({ key: KEY }));
  const j2 = await r2.json();
  const n2 = await countRaw(sid);
  ok(j1.accepted === 3 && j1.duplicates === 0, "first delivery stored", j1);
  ok(j2.accepted === 3 && j2.duplicates === 3 && n1 === n2, "re-delivery accepted but not stored again", { j2, n1, n2 });
  const dup = await EV.POST(post(`/c/${KEY}/e`, envelope([batch[0], batch[0]]), { cookies: jar }), P({ key: KEY }));
  ok((await dup.json()).reasons.duplicate_in_batch === 1, "same event twice in one batch → duplicate_in_batch");
  const rows = await tx([T.id], (q) => q.q<{ id: string; ts: Date; payload: Record<string, unknown> }>(`select event_id::text id, ts, payload from event_raw where tenant_id = $1 and event_id = any($2::uuid[])`, [T.id, batch.map((b) => b.event_id)]));
  const byId = Object.fromEntries(rows.map((r) => [r.id, r]));
  const old = new Date(byId[batch[0].event_id].ts).getTime(), fut = new Date(byId[batch[1].event_id].ts).getTime();
  ok(Math.abs(old - (now - 864e5)) < 60_000, "3-day-old ts clamped to now-24h");
  ok(Math.abs(fut - (now + 5 * 60e3)) < 60_000, "future ts clamped to now+5min");
  const sp = byId[batch[2].event_id].payload;
  ok(!("email" in sp) && !("phone" in sp) && !("fields" in sp), "PII keys stripped", sp);
  ok(sp.term === "call me [phone] or [email]", "identifiers redacted inside strings", sp.term);
}

section("Category gating");
{
  const cur = await tx([T.id], (q) => q.one<{ enabled_categories: string[] }>(`select enabled_categories from tenant_event_config where tenant_id = $1`, [T.id]));
  await tx([T.id], (q) => q.q(`update tenant_event_config set enabled_categories = array_remove(enabled_categories, 'media') where tenant_id = $1`, [T.id]));
  invalidateIngestCache(T.id);
  const r = await EV.POST(post(`/c/${KEY}/e`, envelope([ev("video_play", { video_id: "v1" }), ev("page_view", { path: "/stories/range" })]), { cookies: jar }), P({ key: KEY }));
  const j = await r.json();
  ok(j.accepted === 1 && j.reasons.category_disabled === 1, "disabled category dropped, enabled one kept", j);
  const cfg = await (await CFG.GET(req("GET", `/c/${KEY}/config`), P({ key: KEY }))).json();
  ok(!cfg.events.video_play && !cfg.notice.sections.some((s: { key: string }) => s.key === "media"), "config + notice follow the change");
  await tx([T.id], (q) => q.q(`update tenant_event_config set enabled_categories = $2, custom_rules = $3 where tenant_id = $1`, [T.id, cur!.enabled_categories, JSON.stringify([{ id: "r1", name: "Offer banner", selector: ".offer", trigger: "click" }])]));
  invalidateIngestCache(T.id);
  const r2 = await EV.POST(post(`/c/${KEY}/e`, envelope([ev("custom", { name: "Offer banner", rule_id: "r1" }), ev("video_play", { video_id: "v1" })]), { cookies: jar }), P({ key: KEY }));
  ok((await r2.json()).accepted === 2, "custom events accepted once a custom rule exists; media back on");
  await tx([T.id], (q) => q.q(`update tenant_event_config set custom_rules = '[]' where tenant_id = $1`, [T.id]));
  invalidateIngestCache(T.id);
}

section("Identity resolution + lead intake (form_submit)");
{
  ok(normalizePhone("98765 43210") === "+919876543210", "10-digit Indian mobile → +91");
  ok(normalizePhone("098765-43210") === "+919876543210" && normalizePhone("+1 (415) 555-0100") === "+14155550100", "0-prefixed and international");
  ok(normalizePhone("12345") === null && normalizePhone("5876543210") === null, "junk rejected");
  ok(normalizeEmail("  Priya.N@Example.COM ") === "priya.n@example.com", "email lowercased/trimmed");
  const phoneRaw = `9${String(Math.floor(Math.random() * 1e9)).padStart(9, "0")}`;
  const e164 = `+91${phoneRaw}`;
  const email = `ingest.test.${Date.now()}@example.com`;
  const submit = ev("form_submit", { path: "/test-ride", form_id: "test_ride" }, {
    lead: { name: "Ingest Test", phone: phoneRaw.replace(/(\d{5})(\d{5})/, "$1 $2"), email: `  ${email.toUpperCase()} `, city: "Bengaluru", model: "Voltra S1 Pro", preferred_date: "2026-09-27", message: "Weekend test ride please", consent_lead_followup: true },
  });
  const r = await EV.POST(post(`/c/${KEY}/e`, envelope([ev("form_view", { form_id: "test_ride" }), submit], { consent: { analytics: true, marketing: false, lead_followup: true } }), { cookies: jar }), P({ key: KEY }));
  const j = await r.json();
  ok(r.status === 202 && j.accepted === 2, "form events accepted", j);
  ok(j.lead?.status === "created" && typeof j.lead.lead.id === "string", "lead created via createLead()", j.lead);
  const idn = await tx([T.id], (q) => q.one<{ id: string; phone: string; email: string; phone_sha256: string; email_sha256: string }>(`select * from identities where tenant_id = $1 and phone = $2`, [T.id, e164]));
  ok(idn?.email === email && idn?.phone_sha256 === sha256(e164) && idn?.email_sha256 === sha256(email), "identity: E.164 + lowercased email + sha256", idn);
  const link = await tx([T.id], (q) => q.one(`select 1 from identity_links where tenant_id = $1 and identity_id = $2 and anon_id = $3`, [T.id, idn?.id, anon]));
  ok(!!link, "identity_links row for this browser");
  const vis = await tx([T.id], (q) => q.one<{ identity_id: string }>(`select identity_id from visitors where tenant_id = $1 and anon_id = $2`, [T.id, anon]));
  ok(vis?.identity_id === idn?.id, "visitors.identity_id set");
  const stored = await tx([T.id], (q) => q.one<{ payload: Record<string, unknown> }>(`select payload from event_raw where tenant_id = $1 and event_id = $2`, [T.id, submit.event_id]));
  const s = JSON.stringify(stored?.payload);
  ok(!s.includes(phoneRaw.slice(-5)) && !s.toLowerCase().includes("example.com") && !s.includes("Ingest Test"), "no PII in the stored form_submit payload", stored?.payload);
  ok(stored?.payload.lead_form === true && Array.isArray(stored?.payload.fields), "payload keeps field names only");
  const lead = await tx([T.id], (q) => q.one<{ anon_id: string; phone: string; product_interest: string; source: string; utm: Record<string, string> }>(`select anon_id, phone, product_interest, source, utm from leads where tenant_id = $1 and id = $2`, [T.id, j.lead.lead.id]));
  ok(lead?.anon_id === anon && lead?.phone === e164 && lead?.product_interest === "Voltra S1 Pro" && lead?.source === "web_form", "lead row linked to the visitor", lead);
  ok(lead?.utm?.utm_campaign === "s1pro_launch", "lead carries the session's UTM", lead?.utm);

  const r2 = await EV.POST(post(`/c/${KEY}/e`, envelope([ev("identify", {}, { traits: { email: `second.${email}` } })]), { cookies: jar }), P({ key: KEY }));
  ok((await r2.json()).accepted === 1, "identify accepted");
  const id2 = await tx([T.id], (q) => q.one(`select 1 from identities i join identity_links l on l.identity_id = i.id where i.tenant_id = $1 and i.email = $2 and l.anon_id = $3`, [T.id, `second.${email}`, anon]));
  ok(!!id2, "identify() links an email identity");
  const traitRow = await tx([T.id], (q) => q.one<{ payload: Record<string, unknown> }>(`select payload from event_raw where tenant_id = $1 and anon_id = $2 and event_type = 'identify'`, [T.id, anon]));
  ok(!JSON.stringify(traitRow?.payload).includes("@"), "identify payload holds no email");

  // Lead without any analytics consent: the enquiry still becomes a lead, nothing is tracked.
  const r3 = await EV.POST(post(`/c/${KEY}/e`, envelope([ev("form_submit", { form_id: "test_ride" }, { lead: { name: "No Consent", phone: `+9197${String(Date.now()).slice(-8)}`, city: "Pune", model: "Voltra X3" } })])), P({ key: KEY }));
  const j3 = await r3.json();
  ok(j3.reasons.no_consent === 1 && j3.lead?.status === "created", "no consent: event dropped, lead still created", j3);
  const l3 = await tx([T.id], (q) => q.one<{ anon_id: string | null }>(`select anon_id from leads where tenant_id = $1 and id = $2`, [T.id, j3.lead?.lead?.id]));
  ok(l3 && l3.anon_id === null, "…and the lead is not linked to any browser");
  const r4 = await EV.POST(post(`/c/${KEY}/e`, envelope([ev("form_submit", { form_id: "x" }, { lead: { name: "Bad", phone: "123" } })]), { cookies: jar }), P({ key: KEY }));
  ok((await r4.json()).lead?.status === "invalid", "lead without a valid phone/email → invalid, no intake call");
}

section("Withdrawal");
{
  const r = await CONSENT.POST(post(`/c/${KEY}/consent`, { notice_version: 1, choices: { analytics: false, marketing: false, lead_followup: false }, source: "preferences" }, { cookies: jar }), P({ key: KEY }));
  const idc = cookiesOf(r).find((c) => c.startsWith("_aud_id="));
  ok(r.status === 200 && !!idc && /Max-Age=0/.test(idc), "withdrawal deletes the identity cookie", idc);
  const rows = await tx([T.id], (q) => q.q<{ granted: boolean; withdrawn_at: Date | null }>(`select granted, withdrawn_at from consent_records where tenant_id = $1 and anon_id = $2 and category = 'analytics' order by granted_at`, [T.id, anon]));
  ok(rows.at(-1)?.granted === false && rows.filter((x) => x.granted).every((x) => x.withdrawn_at), "granted=false row appended, earlier grant stamped withdrawn", rows);
  const r2 = await EV.POST(post(`/c/${KEY}/e`, envelope([ev("page_view", { path: "/" })]), { cookies: jar }), P({ key: KEY }));
  const j2 = await r2.json();
  ok(j2.reasons.no_consent === 1, "an old cookie replayed after withdrawal is refused", j2);
  ok(cookiesOf(r2).some((c) => c.startsWith("_aud_id=") && /Max-Age=0/.test(c)), "…and cleared again");
}

section("CNAME host: first-party Domain cookie, host resolution, mismatch");
{
  const h = { host: "id.voltra.example", headers: { "x-forwarded-proto": "https" }, origin: "https://www.voltra.example" };
  const r = await CONSENT.POST(post(`/c/-/consent`, { notice_version: 1, choices: { analytics: true, marketing: true, lead_followup: true } }, h), P({ key: "-" }));
  const idc = cookiesOf(r).find((c) => c.startsWith("_aud_id="));
  ok(r.status === 200, "key '-' resolves the tenant from the CNAME Host", r.status);
  ok(!!idc && /Domain=\.voltra\.example/.test(idc) && /Secure/.test(idc) && /HttpOnly/.test(idc), "Domain=.voltra.example; Secure; HttpOnly on the CNAME", idc);
  const other = crypto.randomUUID();
  const ag = (await sys<{ agency_id: string }>(`select agency_id from tenants where id = $1`, [T.id]))[0].agency_id;
  await sys(`insert into tenants (id, agency_id, name, slug, domain, cname_host, public_key, webhook_secret) values ($1,$2,'Other','other-${other.slice(0, 6)}','other.example','id.other.example','pk_${other.replace(/-/g, "").slice(0, 20)}','x')`, [other, ag]);
  const r2 = await EV.POST(post(`/c/${KEY}/e`, envelope([]), { host: "id.other.example", origin: "https://www.other.example" }), P({ key: KEY }));
  ok(r2.status === 403, "a key used on another brand's CNAME is refused (host_mismatch)", r2.status);
  await sys(`delete from tenants where id = $1`, [other]);
}

section("HTTP limits");
{
  resetRateLimits();
  let r = await EV.POST(req("POST", `/c/${KEY}/e`, { raw: JSON.stringify(envelope([ev("page_view", { path: "/", pad: "x".repeat(70_000) })])) }), P({ key: KEY }));
  ok(r.status === 413, "body > 64KB → 413", r.status);
  r = await EV.POST(post(`/c/${KEY}/e`, envelope(Array.from({ length: 101 }, () => ev("page_view", { path: "/" })))), P({ key: KEY }));
  ok(r.status === 413, "> 100 events → 413", r.status);
  r = await EV.POST(req("POST", `/c/${KEY}/e`, { raw: "{nope" }), P({ key: KEY }));
  ok(r.status === 400, "bad JSON → 400");
  r = await EV.POST(req("POST", `/c/${KEY}/e`, { raw: "<x/>", ct: "application/xml" }), P({ key: KEY }));
  ok(r.status === 415, "wrong content type → 415");
  r = await EV.POST(req("POST", `/c/${KEY}/e`, { raw: JSON.stringify(envelope([])), ct: "application/json" }), P({ key: KEY }));
  ok(r.status === 202 && r.headers.get("access-control-allow-origin") === APP, "application/json accepted, CORS headers on success");
  const bot = await EV.POST(post(`/c/${KEY}/e`, envelope([ev("page_view", { path: "/" })]), { headers: { "user-agent": "Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)" } }), P({ key: KEY }));
  ok((await bot.json()).reasons.bot === 1, "crawler traffic dropped as bot");
  resetRateLimits();
  let last: Response | null = null;
  for (let i = 0; i < 70; i++) {
    last = await EV.POST(post(`/c/${KEY}/e`, envelope([]), { headers: { "x-forwarded-for": "198.51.100.9" } }), P({ key: KEY }));
    if (last.status === 429) break;
  }
  ok(last?.status === 429 && Number(last.headers.get("retry-after")) >= 1, "rate limit → 429 with Retry-After", last?.status);
  ok(last?.headers.get("access-control-allow-origin") === APP, "429 still carries CORS so the SDK can read Retry-After");
  const other = await EV.POST(post(`/c/${KEY}/e`, envelope([]), { headers: { "x-forwarded-for": "198.51.100.10" } }), P({ key: KEY }));
  ok(other.status === 202, "other IPs unaffected");
  resetRateLimits();
}

section("SDK delivery");
{
  const r = await SDK.GET(req("GET", `/s/${KEY}/sdk.js`, { origin: null }), P({ key: KEY }));
  const body = await r.text();
  ok(r.status === 200 && /application\/javascript/.test(r.headers.get("content-type") ?? ""), "200 application/javascript");
  ok(r.headers.get("cache-control") === "public, max-age=300" && !!r.headers.get("etag"), "ETag + max-age=300");
  ok(body.includes(KEY) && body.includes(`"base":"${APP}"`), "tenant key + base injected");
  let compiles = true;
  try { new vm.Script(body); } catch (e) { compiles = false; console.log(e); }
  ok(compiles, "bundle parses as a script");
  ok(Buffer.byteLength(body) < 26_000, `size ${Buffer.byteLength(body)} B (gzip ${(await import("node:zlib")).gzipSync(body).length} B)`);
  ok(!/document\.cookie/.test(body), "SDK never touches document.cookie");
  const r2 = await SDK.GET(req("GET", `/s/${KEY}/sdk.js`, { origin: null, headers: { "if-none-match": r.headers.get("etag")! } }), P({ key: KEY }));
  ok(r2.status === 304, "304 on matching ETag");
  const r3 = await SDK.GET(req("GET", `/s/pk_nope12345678/sdk.js`, { origin: null }), P({ key: "pk_nope12345678" }));
  ok(r3.status === 404 && /javascript/.test(r3.headers.get("content-type") ?? ""), "unknown key → 404 JS comment");
  const snip = installSnippet({ publicKey: KEY, cnameHost: "id.voltra.example", cnameStatus: "verified", appOrigin: APP });
  ok(snip.includes(`https://id.voltra.example/s/${KEY}/sdk.js`) && snip.includes("<script>"), "install snippet uses the verified CNAME");
}

section("Webhooks");
{
  const sign = (raw: string) => `sha256=${hmacHex(T.webhook_secret, raw)}`;
  const callId = `call-${Date.now()}`;
  const ivrPhone = `+9188${String(Date.now()).slice(-8)}`;
  const raw = JSON.stringify({ call_id: callId, caller: ivrPhone, status: "missed", city: "Chennai", product: "Voltra X3" });
  let r = await WH.POST(req("POST", `/api/ingest/webhook/ivr?key=${KEY}`, { raw, origin: null, ct: "application/json", headers: { "x-audience-signature": sign(raw) } }), P({ source: "ivr" }));
  let j = await r.json();
  ok(r.status === 200 && j.stored === 1 && j.leads[0]?.status === "created", "IVR: signed delivery → event + lead", j);
  const cr = await tx([T.id], (q) => q.one<{ category: string; event_type: string; payload: Record<string, unknown> }>(`select category, event_type, payload from event_raw where tenant_id = $1 and payload->>'channel' = 'ivr' order by received_at desc limit 1`, [T.id]));
  ok(cr?.category === "communication" && cr?.event_type === "callback_request" && !JSON.stringify(cr.payload).includes(ivrPhone), "normalized to a communication event without the number", cr);
  r = await WH.POST(req("POST", `/api/ingest/webhook/ivr?key=${KEY}`, { raw, origin: null, ct: "application/json", headers: { "x-audience-signature": sign(raw) } }), P({ source: "ivr" }));
  j = await r.json();
  ok(j.stored === 0 && j.duplicates === 1 && j.leads.length === 0, "IVR retry is idempotent (no second event or lead)", j);
  r = await WH.POST(req("POST", `/api/ingest/webhook/ivr?key=${KEY}`, { raw, origin: null, ct: "application/json", headers: { "x-audience-signature": "sha256=" + "0".repeat(64) } }), P({ source: "ivr" }));
  ok(r.status === 401, "bad signature → 401");

  r = await WH.GET(req("GET", `/api/ingest/webhook/whatsapp?key=${KEY}&hub.mode=subscribe&hub.verify_token=${T.webhook_secret}&hub.challenge=12345`, { origin: null }), P({ source: "whatsapp" }));
  ok(r.status === 200 && (await r.text()) === "12345", "WhatsApp hub.challenge verification");
  r = await WH.GET(req("GET", `/api/ingest/webhook/whatsapp?key=${KEY}&hub.mode=subscribe&hub.verify_token=wrong&hub.challenge=1`, { origin: null }), P({ source: "whatsapp" }));
  ok(r.status === 403, "wrong verify token → 403");
  const waFrom = `9197${String(Date.now()).slice(-8)}`;
  const wa = JSON.stringify({ object: "whatsapp_business_account", entry: [{ id: "1", changes: [{ field: "messages", value: { messaging_product: "whatsapp", contacts: [{ wa_id: waFrom, profile: { name: "Kavya" } }], messages: [{ from: waFrom, id: `wamid.${Date.now()}`, timestamp: String(Math.floor(Date.now() / 1000)), type: "text", text: { body: "Price of S1 Pro in Pune?" } }] } }] }] });
  r = await WH.POST(req("POST", `/api/ingest/webhook/whatsapp?key=${KEY}`, { raw: wa, origin: null, ct: "application/json", headers: { "x-audience-signature": sign(wa) } }), P({ source: "whatsapp" }));
  j = await r.json();
  ok(r.status === 200 && j.stored === 1 && j.leads[0]?.status === "created", "WhatsApp Cloud API message → event + lead", j);
  const gl = JSON.stringify({ lead_id: `gl-${Date.now()}`, form_id: 42, campaign_id: 777, google_key: T.webhook_secret, user_column_data: [
    { column_id: "FULL_NAME", string_value: "Rohan Iyer" }, { column_id: "PHONE_NUMBER", string_value: `+9196${String(Date.now()).slice(-8)}` }, { column_id: "CITY", string_value: "Hyderabad" }] });
  r = await WH.POST(req("POST", `/api/ingest/webhook/ads?key=${KEY}`, { raw: gl, origin: null, ct: "application/json" }), P({ source: "ads" }));
  j = await r.json();
  ok(r.status === 200 && j.stored === 1 && j.leads[0]?.status === "created", "Google lead form (google_key auth) → event + lead", j);
  const ml = JSON.stringify({ leads: [{ leadgen_id: `ml-${Date.now()}`, form_id: "f1", campaign_name: "s1pro_launch", created_time: new Date().toISOString(), field_data: [{ name: "full_name", values: ["Meera Nair"] }, { name: "email", values: [`meera.${Date.now()}@example.com`] }, { name: "city", values: ["Kochi"] }] }] });
  r = await WH.POST(req("POST", `/api/ingest/webhook/ads?key=${KEY}`, { raw: ml, origin: null, ct: "application/json", headers: { "x-audience-signature": sign(ml) } }), P({ source: "ads" }));
  j = await r.json();
  ok(r.status === 200 && j.stored === 1 && j.leads[0]?.status === "created", "Meta lead ads (field_data) → event + lead", j);
}

section("Live feed + rollup");
{
  const live = await recentEvents(T.id);
  // The feed is the last 50 events *received in the past 2 days*, so how many come back depends on
  // how recently the template DB was seeded — not on the code. Assert the cap and the shape.
  const expected = Math.min(50, live.counts.last24h);
  ok(live.events.length === expected && expected > 0 && live.counts.last5m > 0 && live.events[0].anonId.endsWith("…"),
    "live feed returns up to 50 recent events with truncated anon ids + 5-minute count", { ...live.counts, returned: live.events.length, expected });
  const st = liveStats(T.id);
  ok((st.dropped.no_consent ?? 0) > 0 && (st.dropped.category_disabled ?? 0) > 0 && st.acceptedSinceBoot > 0, "in-memory drop counters by reason", st.dropped);
  const t0 = Date.now();
  const rr = await runRollup(T.id, "ingest");
  const sr = await tx([T.id], (q) => q.one<{ device: string; landing_page: string; utm_campaign: string; geo_region: string; form_submits: number; products: string[] }>(`select device, landing_page, utm_campaign, geo_region, form_submits, products from session_rollup where tenant_id = $1 and session_id = $2`, [T.id, sid]));
  ok(rr.sessions > 0 && sr?.device === "mobile" && sr?.utm_campaign === "s1pro_launch" && sr?.geo_region === "Karnataka" && sr?.form_submits === 2 && sr?.products.includes("Voltra S1 Pro"), `rollup reads ingested sessions (${Date.now() - t0} ms)`, sr);
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
