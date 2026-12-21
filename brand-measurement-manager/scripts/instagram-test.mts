// The direct Instagram API connection, end to end against a stand-in for Meta's two hosts (no real account is called).
//   BMM_DATA_DIR=$(mktemp -d) BMM_LLM=off BMM_PROVIDERS=off BMM_AUTO_PULL=off BMM_SCHEDULER=off node --conditions=react-server --import tsx scripts/instagram-test.mts
import assert from "node:assert/strict";
import http from "node:http";
import { fixture } from "./_fixture.mts";
import { sys, tx } from "@/server/db";
import { createTenant } from "@/server/tenants";

const IG = "IGAA" + "x".repeat(60), FB = "EAA" + "y".repeat(60), DEAD = "IGAA" + "d".repeat(60), NOPERM = "IGAA" + "p".repeat(60);
const seen: string[] = [];
const dayOf = (since: string) => new Date(Number(since) * 1000).toISOString().slice(0, 10);
const err = (code: number, message: string, type = "OAuthException") => ({ status: 400, body: { error: { message, type, code, fbtrace_id: "T" } } });
const media = (id: string, ts: string, kind = "IMAGE", product = "FEED") => ({ id, caption: `caption ${id}`, media_type: kind, media_product_type: product, permalink: `https://www.instagram.com/p/${id}/`, timestamp: ts, like_count: 11, comments_count: 2 });

function answer(url: URL, token: string): { status: number; body: unknown } {
  const [, host, version, ...rest] = url.pathname.split("/");
  const q = url.searchParams, path = rest.join("/");
  if (token === DEAD) return err(190, "Error validating access token: Session has expired");
  if (path === "refresh_access_token" || version === "refresh_access_token") return { status: 200, body: { access_token: IG, token_type: "bearer", expires_in: 5183944 } };
  assert.equal(version, "v27.0", `versioned path: ${url.pathname}`);
  if (host === "ig" && path === "me") return { status: 200, body: { user_id: "1789", username: "voltra.test", name: "Voltra", account_type: "Business", followers_count: 12345, media_count: 80 } };
  if (host === "fb" && path === "me/accounts")
    return { status: 200, body: { data: [{ name: "No IG page", id: "p0" }, { name: "Page A", id: "p1", instagram_business_account: { id: "1789", username: "voltra.test", followers_count: 12345, media_count: 80 } }, { name: "Page B", id: "p2", instagram_business_account: { id: "2000", username: "other.brand", followers_count: 9, media_count: 1 } }] } };
  if (path === "1789/insights" || path === "2000/insights") {
    if (token === NOPERM) return err(10, "(#10) Application does not have permission for this action");
    const day = dayOf(q.get("since")!), metrics = q.get("metric")!.split(",");
    assert.equal(Number(q.get("until")) - Number(q.get("since")), 86400, "one day per call");
    assert.equal(q.get("metric_type"), "total_value");
    assert.equal(q.get("period"), "day");
    if (day === "2026-10-03") return { status: 200, body: { data: [] } }; // Meta: an empty set, not 0
    // On the 4th the account "cannot have" accounts_engaged: the combined call fails the way Meta's does.
    if (day === "2026-10-04" && metrics.includes("accounts_engaged")) return err(1, "An unknown error has occurred.", "FacebookApiException");
    const d = Number(day.slice(-2));
    const val: Record<string, number> = { reach: 1000 + d, views: 3000 + d, total_interactions: 100 + d, accounts_engaged: 50 + d };
    return { status: 200, body: { data: metrics.map((m) => ({ name: m, period: "day", title: m, total_value: { value: val[m] }, id: `1789/insights/${m}/day` })) } };
  }
  if (path === "2000/media") return { status: 200, body: { data: [] } };
  if (path === "1789/media") {
    assert.ok(q.get("since") && q.get("until"), "media asked for the window");
    if (!q.get("after")) return { status: 200, body: { data: [media("m1", "2026-10-06T10:00:00+0000", "VIDEO", "REELS"), media("m2", "2026-10-05T10:00:00+0000", "CAROUSEL_ALBUM")], paging: { cursors: { before: "a", after: "c2" }, next: "https://graph.instagram.com/next" } } };
    return { status: 200, body: { data: [media("m3", "2026-10-02T23:30:00+0000"), media("old", "2026-09-20T10:00:00+0000")], paging: { cursors: { before: "c2", after: "c3" } } } };
  }
  const mi = path.match(/^(m\d)\/insights$/);
  if (mi) {
    if (mi[1] === "m3") return err(100, "(#100) The Media Insights API does not support media posted before the most recent time that the user's account was converted to a business account", "GraphMethodException");
    const metrics = q.get("metric")!.split(",");
    if (mi[1] === "m2" && metrics.includes("views")) return err(100, "(#100) metric[1] must be one of the following values…", "GraphMethodException");
    const val: Record<string, number> = { reach: 900, views: 2500, likes: 70, comments: 8, shares: 5, saved: 12 };
    return { status: 200, body: { data: metrics.map((m) => ({ name: m, period: "lifetime", values: [{ value: val[m] }], id: `${mi[1]}/insights/${m}/lifetime` })) } };
  }
  return { status: 404, body: { error: { message: `Unsupported get request: ${path}`, type: "GraphMethodException", code: 100 } } };
}

const server = http.createServer((req, res) => {
  const url = new URL(req.url!, "http://x");
  const token = (req.headers.authorization ?? "").replace(/^Bearer /, "") || url.searchParams.get("access_token") || "";
  seen.push(url.pathname + url.search);
  let a: { status: number; body: unknown };
  try { a = answer(url, token); } catch (e) { a = { status: 500, body: { error: { message: `stand-in assertion: ${(e as Error).message}`, code: 2 } } }; }
  res.writeHead(a.status, { "content-type": "application/json" }).end(JSON.stringify(a.body));
});
await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
process.env.BMM_IG_API_BASE = `http://127.0.0.1:${(server.address() as { port: number }).port}`;

const I = await import("@/server/connect/instagram");
const { saveProviderKey } = await import("@/server/connect/creds");
let n = 0;
const ok = (c: unknown, what: string) => { assert.ok(c, what); n++; console.log(`  ✓ ${what}`); };

// pure pieces
ok(I.igReason(200, undefined) === null, "a clean answer is no error");
ok(I.igReason(400, { code: 190, type: "OAuthException", message: "expired" }) === "rejected", "code 190 → token rejected");
ok(I.igReason(400, { code: 10, type: "OAuthException", message: "(#10) permission" }) === "permission", "code 10 → permission missing");
ok(I.igReason(400, { code: 80002, message: "rate" }) === "rate" && I.igReason(429, {}) === "rate", "80002 and HTTP 429 → rate limit");
ok(I.loginOf(IG) === "instagram" && I.loginOf(FB) === "facebook" && I.loginOf("zzz") === null, "token kind is read from its prefix");
ok(JSON.stringify(I.parseTotals({ data: [] })) === "{}", "an empty insights set yields no values (not zeros)");
ok(I.parseMedia({ id: "x", timestamp: "2026-10-02T23:30:00+0000", media_type: "VIDEO", media_product_type: "REELS" })?.type === "reel", "a reel is recognised");

// accounts
const a1 = await I.igAccount(IG);
ok(a1.login === "instagram" && a1.id === "1789" && a1.username === "voltra.test" && a1.followers === 12345, "Instagram Login token → its own account from /me");
const a2 = await I.igAccount(FB);
ok(a2.login === "facebook" && a2.id === "1789" && a2.others.join() === "other.brand", "Facebook Login token → the Page-linked account, others listed");
ok((await I.igAccount(FB, "@Other.Brand")).id === "2000", "a preferred username picks among several accounts");
const list = await I.igAccounts(FB);
ok(list.length === 2 && list[1].page === "Page B" && list[1].followers === 9, "the picker lists every Page-linked account with its Page");
ok((await I.igAccount(FB, "2000")).username === "other.brand", "an account id picks among several accounts");
ok((await I.igAccounts(IG)).length === 1, "an Instagram Login token lists its one account");
await assert.rejects(() => I.igAccount(DEAD), (e: unknown) => e instanceof I.IgError && e.reason === "rejected"); n++; console.log("  ✓ an expired token is reported as rejected");
ok(!seen.some((u) => u.includes(IG) || u.includes(FB) || u.includes(DEAD)), "the token is never put in a URL");

// the pull, into a scratch brand
const { agencyId } = await fixture();
const t = await createTenant(agencyId, { name: "IG Test Brand", domain: "ig-test.example", industry: "Test", isDemo: false });
const id = t.id;
const rows = <T,>(sql: string) => tx([id], (q) => q.q<T>(sql, [id])).then((r) => (r as unknown as { rows?: T[] }).rows ?? (r as unknown as T[]));

const none = await I.pullInstagram(id, "2026-10-01", "2026-10-07");
ok(none.skipped && none.message === "", "no token saved → nothing happens and nothing is said");

await assert.rejects(() => saveProviderKey(id, "instagram", { value: "12345" })); n++; console.log("  ✓ a short paste is refused as not a token");
await saveProviderKey(id, "instagram", { value: `  "${IG}"\n` });
const logs: string[] = [];
const r = await I.pullInstagram(id, "2026-10-01", "2026-10-07", (l) => logs.push(l));
console.log("   ", r.message);
ok(r.ok && !r.skipped && r.account?.username === "voltra.test", "pull succeeded for @voltra.test");
ok(r.social === 6 && r.posts === 3, `6 days with figures and 3 posts stored (got ${r.social} / ${r.posts})`);
const days = await rows<{ date: string; reach: number | null; impressions: number | null; engagements: number | null; source: string; followers: number | null }>(`select date::text, reach, impressions, engagements, source, followers from social_rows where tenant_id = $1 and platform = 'instagram' order by date`);
ok(days.length === 6 && !days.some((d) => d.date === "2026-10-03"), "the day Meta returned nothing has no row (not a zero row)");
ok(days.every((d) => d.source === "direct"), "rows are marked as read directly");
const d5 = days.find((d) => d.date === "2026-10-05")!;
ok(d5.reach === 1005 && d5.impressions === 3005 && d5.engagements === 105, "reach, views and interactions land in the right columns");
const d4 = days.find((d) => d.date === "2026-10-04")!;
ok(d4.reach === 1004 && d4.impressions === 3004, "a metric the account lacks does not lose the day's other metrics");
ok(days.every((d) => d.followers === null), "past days carry no follower total (Meta only gives it as of now)");
const posts = await rows<{ post_id: string; date: string; post_type: string; reach: number | null; impressions: number | null; likes: number | null; comments: number | null; saves: number | null; shares: number | null; video_views: number | null; url: string }>(`select post_id, date::text, post_type, reach, impressions, likes, comments, saves, shares, video_views, url from social_posts where tenant_id = $1 order by post_id`);
ok(posts.map((p) => p.post_id).join() === "m1,m2,m3", "both pages of media were read and the post before the window was left out");
const [m1, m2, m3] = posts;
ok(m1.post_type === "reel" && m1.reach === 900 && m1.impressions === 2500 && m1.video_views === 2500 && m1.likes === 70 && m1.saves === 12 && m1.shares === 5, "a reel carries its insights");
ok(m2.post_type === "carousel" && m2.reach === 900 && m2.impressions === null && m2.likes === 70, "a post without the views metric keeps its other insights; views stay not available");
ok(m3.reach === null && m3.likes === 11 && m3.comments === 2 && m3.date === "2026-10-02", "a post Meta gives no insights for keeps likes and comments from the post itself");
ok(/1 of 3 posts returned no insights/.test(r.message) && /1 of 7 days returned no figures/.test(r.message), "the message states what Meta did not return");

// a second pull replaces, never appends
const again = await I.pullInstagram(id, "2026-10-01", "2026-10-07");
const c = await rows<{ a: number; b: number }>(`select (select count(*)::int from social_rows where tenant_id = $1) a, (select count(*)::int from social_posts where tenant_id = $1) b`);
ok(again.ok && c[0].a === 6 && c[0].b === 3, "pulling again replaces the same days");

// a failing token leaves what is stored alone
await saveProviderKey(id, "instagram", { value: DEAD });
const bad = await I.pullInstagram(id, "2026-10-01", "2026-10-07");
console.log("   ", bad.message);
ok(!bad.ok && /expired/i.test(bad.message) && !bad.message.includes(DEAD), "an expired token is reported in plain words, without the token");
await saveProviderKey(id, "instagram", { value: NOPERM });
const np = await I.pullInstagram(id, "2026-10-01", "2026-10-07");
ok(!np.ok && /instagram_business_manage_insights/.test(np.message), "a missing permission names the permission to grant");
const c2 = await rows<{ a: number }>(`select count(*)::int a from social_rows where tenant_id = $1`);
ok(c2[0].a === 6, "a failed pull leaves the stored rows untouched");

// Facebook Login token, and the whole data pull picks Instagram up
await saveProviderKey(id, "instagram", { value: FB });
const viaFb = await I.pullInstagram(id, "2026-10-01", "2026-10-07");
ok(viaFb.ok && viaFb.social === 6 && /also manages @other\.brand/.test(viaFb.message), "the same pull works with a Facebook Login token");

// the picker's choice is what the pull reads
await tx([id], (q) => q.q(`insert into connections (tenant_id, key, route, accounts, status) values ($1, 'instagram', 'direct', '[]'::jsonb, 'ready') on conflict (tenant_id, key) do nothing`, [id]));
await assert.rejects(() => I.chooseAccount(id, "9999"), (e: unknown) => e instanceof I.IgError && e.reason === "no_account"); n++; console.log("  ✓ an account the token cannot read is refused");
const ch = await I.chooseAccount(id, "2000");
ok(ch.selected === "2000" && (await I.chosenAccount(id)) === "2000", "the chosen account is stored for the brand");
const picked = await I.pullInstagram(id, "2026-10-01", "2026-10-07");
console.log("   ", picked.message);
ok(picked.account?.id === "2000" && /@other\.brand/.test(picked.message) && /also manages @voltra\.test/.test(picked.message), "the data pull reads the chosen account, not the first");

await sys(`delete from tenants where id = $1`, [id]);
server.close();
console.log(`\nINSTAGRAM API CONNECTION: ${n} checks passed`);
process.exit(0);
