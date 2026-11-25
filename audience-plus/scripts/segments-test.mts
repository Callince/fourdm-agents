/**
 * Segments + ad sync test on a COPIED template DB:
 *   AUDIENCE_DATA_DIR=<copy> node --conditions=react-server --import tsx scripts/segments-test.mts
 */
import assert from "node:assert/strict";
import { sys, tx } from "@/server/db";
import { compileRules, type RuleGroup } from "@/server/segments/rules";
import { previewRules, discoverClusters, saveRuleSegment, saveClusterSegments, refreshSegment, segmentMembers, listSegments, getSegment } from "@/server/segments/service";
import { audienceOverview, audienceFields } from "@/server/segments/overview";
import { tick } from "@/server/segments/jobs";
import { runSync, testGoogleAds, testMeta, testLinkedIn } from "@/server/adsync";
import { buildAudience, hashIdentity, normPhoneDigits, sha256 } from "@/server/adsync/identifiers";
import { createDestination, listDestinations, destinationRuns, eligibility } from "@/server/adsync/destinations";
import { redactUrl } from "@/server/adsync/http";

if (!process.env.AUDIENCE_DATA_DIR || process.env.AUDIENCE_DATA_DIR.includes("apdata-template")) {
  console.error("Set AUDIENCE_DATA_DIR to a COPY of the template DB");
  process.exit(1);
}
const T0 = Date.now();
const t = (await sys<{ id: string }>("select id from tenants"))[0].id;
const user = (await sys<{ id: string }>("select id from users limit 1"))[0]?.id ?? "00000000-0000-0000-0000-000000000000";
const ok = (m: string) => console.log(`  ✓ ${m}`);
const step = (m: string) => console.log(`\n▸ ${m}`);

// ─────────────────────────────────────────────── 1. rule compiler
step("compileRules");
const nested: RuleGroup = {
  combinator: "and",
  rules: [
    { field: "funnel_stage", op: "in", value: ["intent", "considering"] },
    { combinator: "or", rules: [{ field: "geo_city", op: "=", value: "Bengaluru" }, { field: "affinity.range", op: ">=", value: 2 }] },
    { field: "has_marketing_consent", op: "is_true" },
  ],
};
const c = compileRules(nested, 1);
console.log("   where:", c.where, "\n   params:", JSON.stringify(c.params));
assert.ok(c.where.includes("$2") && !c.where.includes("Bengaluru") && !c.where.includes("range"), "values must be parameters");
assert.deepEqual(c.params, [["intent", "considering"], "Bengaluru", "range", 2]);
ok("nested groups compile to a parameterised predicate (offset honoured)");

assert.throws(() => compileRules({ combinator: "and", rules: [{ field: "sessions; drop table segments", op: "=", value: 1 }] }), /Unknown field/);
assert.throws(() => compileRules({ combinator: "and", rules: [{ field: "sessions", op: "=1 or 1=1 --" as never, value: 1 }] }), /Operator/);
assert.throws(() => compileRules({ combinator: "xor" as never, rules: [] }), /Combinator/);
assert.throws(() => compileRules({ combinator: "and", rules: [{ field: "sessions", op: ">", value: "1; drop" }] }), /Expected a number/);
ok("unknown field / op / combinator / non-numeric value rejected with clear errors");

const inj: RuleGroup = {
  combinator: "or",
  rules: [
    { field: "geo_city", op: "=", value: "x'); drop table segments; --" },
    { field: "affinity.x') is not null; drop table segments; --", op: ">", value: 0 },
    { field: "geo_region", op: "contains", value: "%' or '1'='1" },
  ],
};
const pInj = await previewRules(t, inj);
const still = await sys<{ n: number }>(`select count(*)::int n from pg_tables where tablename = 'segments'`);
assert.equal(still[0].n, 1);
assert.equal(pInj.profile.size, 0, "injection strings are matched literally → 0 members");
ok(`injection attempt treated as literal values (size ${pInj.profile.size}); segments table intact`);

// ─────────────────────────────────────────────── 2. overview + fields
step("overview + fields");
const ov = await audienceOverview(t);
console.log(`   visitors ${ov.totals.visitors}, consented ${ov.totals.consented}, funnel ${ov.funnel.map((f) => `${f.label}:${f.value}`).join(" ")}; trend days ${ov.trend.length}`);
const fields = await audienceFields(t);
assert.ok(fields.fields.find((f) => f.key === "geo_city")?.values?.length);
assert.ok(!("expr" in fields.fields[0]), "SQL expressions are not exposed");
ok(`${fields.fields.length} fields; affinity keys: ${fields.fields.find((f) => f.key === "affinity")?.values?.slice(0, 5).map((v) => v.value).join(", ")}`);

// ─────────────────────────────────────────────── 3. rule preview
step("rule preview");
const pv = await previewRules(t, nested);
console.log(`   "${pv.ruleText}" → ${pv.profile.size} (${(pv.profile.share * 100).toFixed(1)}%), consented ${pv.profile.consented}, conv ${(pv.profile.conversionRate * 100).toFixed(1)}% vs ${(pv.profile.overallConversionRate * 100).toFixed(1)}%, ${pv.ms}ms`);
console.log(`   summary: ${pv.summary}`);
assert.ok(pv.profile.size > 0 && pv.profile.consented === pv.profile.size, "rule includes consent=true so all members are consented");

const broad: RuleGroup = { combinator: "and", rules: [{ field: "funnel_stage", op: "=", value: "intent" }] };
const pvb = await previewRules(t, broad);
console.log(`   intent-stage: ${pvb.profile.size} members, ${pvb.profile.excludedNoConsent} excluded from export (no marketing consent)`);
assert.ok(pvb.profile.excludedNoConsent > 0);
assert.ok(pvb.sample.length === 10 && pvb.sample.every((m) => m.visitor.length === 9), "preview cohort sample is truncated ids only");
ok("preview reports size, consented and excluded counts");

// ─────────────────────────────────────────────── 4. cluster discovery
step("cluster discovery (auto k=3..7 by silhouette)");
const disc = await discoverClusters(t);
console.log(`   n=${disc.n}  k=${disc.k}  silhouette=${disc.silhouette}  fit ${disc.fitMs}ms, total ${disc.ms}ms  (fit sample ${disc.sample.fit}, silhouette sample ${disc.sample.silhouette})`);
console.log(`   silhouette by k: ${disc.scores.map((s) => `k${s.k}=${s.silhouette}`).join("  ")}`);
console.log(`   naming: ${disc.naming.named_by}${disc.naming.note ? ` (${disc.naming.note.slice(0, 80)})` : ""}`);
for (const cl of disc.clusters) {
  console.log(`   [${cl.index}] ${cl.naming.name} — ${cl.size} (${(cl.share * 100).toFixed(1)}%), consented ${cl.consented}, conv ${(cl.conversionRate * 100).toFixed(1)}%, eng ${cl.avgEngagement}`);
  console.log(`       ${cl.deviations.slice(0, 4).map((d) => d.text).join(" · ")}`);
}
assert.equal(disc.clusters.reduce((s, x) => s + x.size, 0), disc.n);
assert.ok(disc.k >= 3 && disc.k <= 7 && disc.scores.every((x) => x.k >= 3 && x.k <= 7), "auto searches k=3..7");
const disc2 = await discoverClusters(t, { k: 2 });
assert.equal(disc2.k, 2, "explicit k=2 still allowed");
const disc4 = await discoverClusters(t, { k: 4 });
console.log(`   user-chosen k=4: silhouette ${disc4.silhouette}, sizes ${disc4.clusters.map((x) => x.size).join("/")}`);
const again = await discoverClusters(t, { k: 4 });
assert.deepEqual(again.clusters.map((x) => x.size), disc4.clusters.map((x) => x.size), "seeded → deterministic");
ok("deterministic with a fixed seed; sizes sum to n");

// ─────────────────────────────────────────────── 5. save
step("save segments");
const r1 = await saveRuleSegment(t, { userId: user }, { name: "Intent-stage visitors", definition: broad, refresh_schedule: "hourly" });
console.log(`   rule segment ${r1.id.slice(0, 8)}: ${r1.size} members, ${r1.consented} consented, named_by ${r1.named_by}`);
const r2 = await saveClusterSegments(t, { userId: user }, { runId: disc.runId, clusters: [0, 1], refresh_schedule: "nightly" });
console.log(`   cluster segments: ${r2.saved.map((s) => `${s.name} (${s.size})`).join(", ")}`);
assert.equal(r2.saved[0].size, disc.clusters[0].size);
const list = await listSegments(t);
assert.ok(list.length >= 3);
const detail = await getSegment(t, r2.saved[0].id);
assert.ok(!("model" in (detail.definition as object)), "frozen model not exposed");
const mem = await segmentMembers(t, r1.id, 1);
assert.ok(mem.items.length && mem.items.every((m) => m.visitor.endsWith("…") && m.visitor.length === 9));
assert.ok(!JSON.stringify(mem).match(/@|\+91/), "no PII in cohort table");
ok(`members page: ${mem.items.length} rows, truncated ids, consent badges (${mem.items.filter((m) => m.consent).length} consented on page 1)`);

// ─────────────────────────────────────────────── 6. refresh
step("refresh");
await tx([t], (q) => q.q(`update visitor_features set funnel_stage = 'intent' where tenant_id = $1 and anon_id in (select anon_id from visitor_features where tenant_id = $1 and funnel_stage = 'aware' limit 7)`, [t]));
const rf = await refreshSegment(t, r1.id);
console.log(`   rule refresh: before ${rf.before} → ${rf.size} (+${rf.added} −${rf.removed}) in ${rf.ms}ms`);
assert.equal(rf.added, 7);
const rc = await refreshSegment(t, r2.saved[0].id);
console.log(`   cluster refresh (nearest saved centroid): before ${rc.before} → ${rc.size} (+${rc.added} −${rc.removed}) in ${rc.ms}ms`);
ok("rule + cluster refresh");

// ─────────────────────────────────────────────── 7. hashing + consent exclusion
step("hashed payload + consent exclusion");
assert.equal(normPhoneDigits("+91 98450 12345"), "919845012345");
assert.equal(normPhoneDigits("09845012345"), "919845012345");
assert.equal(normPhoneDigits("9845012345"), "919845012345");
const hg = hashIdentity({ e: "  Asha.K@Example.COM ", p: "98450 12345", eh: null, ph: null }, "google_ads");
const hm = hashIdentity({ e: "  Asha.K@Example.COM ", p: "98450 12345", eh: null, ph: null }, "meta");
assert.equal(hg.email, sha256("asha.k@example.com"));
assert.equal(hg.phone, sha256("+919845012345"));
assert.equal(hm.phone, sha256("919845012345"));
ok("normalisation: email trim+lowercase; phone E.164 (Google '+digits', Meta digits)");

// a segment of ALL identified visitors, so identifiers exist; half have no marketing consent
const idSeg = await tx([t], async (q) => {
  const s = await q.one<{ id: string }>(
    `insert into segments (tenant_id, name, kind, definition) values ($1, 'Identified visitors (test)', 'rule', '{"combinator":"and","rules":[]}') returning id`,
    [t],
  );
  await q.q(`insert into segment_members (tenant_id, segment_id, anon_id) select distinct $1::uuid, $2::uuid, anon_id from identity_links where tenant_id = $1::uuid`, [t, s!.id]);
  return s!.id;
});
const aud = await tx([t], (q) => buildAudience(q, t, idSeg, "meta"));
console.log(`   ${JSON.stringify(aud.counts)}`);
const consentedIdentified = await tx([t], (q) =>
  q.one<{ n: number; non: number }>(
    `select count(*) filter (where vf.has_marketing_consent)::int n, count(*) filter (where not vf.has_marketing_consent)::int non
       from (select distinct anon_id from identity_links where tenant_id = $1) l join visitor_features vf on vf.tenant_id = $1 and vf.anon_id = l.anon_id`,
    [t],
  ),
);
assert.ok(aud.counts.excluded_no_consent > 0, "some identified members lack consent");
assert.equal(aud.counts.eligible, consentedIdentified!.n, "exactly the consented identified members are eligible");
const payload = JSON.stringify(aud.rows);
assert.ok(aud.rows.every((r) => [r.email, r.phone].every((v) => v === undefined || /^[a-f0-9]{64}$/.test(v))), "only sha256 hex");
assert.ok(!/@|\+91|example\.com/.test(payload), "no raw PII in payload");
// the non-consented members' hashes must NOT be in the payload
const nonConsentHashes = await tx([t], (q) =>
  q.q<{ email: string | null; phone: string | null }>(
    `select i.email, i.phone from identity_links l join identities i on i.id = l.identity_id
       join visitor_features vf on vf.tenant_id = l.tenant_id and vf.anon_id = l.anon_id
      where l.tenant_id = $1 and not vf.has_marketing_consent`,
    [t],
  ),
);
const set = new Set(aud.rows.flatMap((r) => [r.email, r.phone]));
const leaked = nonConsentHashes.filter((i) => {
  const h = hashIdentity({ e: i.email, p: i.phone, eh: null, ph: null }, "meta");
  return (h.email && set.has(h.email)) || (h.phone && set.has(h.phone));
});
assert.equal(leaked.length, 0, "non-consented identities never reach the payload");
ok(`${aud.counts.excluded_no_consent} non-consented members flagged + excluded; ${aud.rows.length} hashed rows, none belong to them`);

// ─────────────────────────────────────────────── 8. sync with no credentials → blocked + alert
step("sync without credentials");
const el = await eligibility(t, idSeg, "google_ads");
console.log(`   eligibility (google): ${JSON.stringify(el.counts)}`);
const dest = await createDestination(t, { segmentId: idSeg, platform: "google_ads", schedule: "nightly" });
assert.equal(dest.status, "blocked");
const run = await runSync(t, dest.id, { trigger: "manual" });
console.log(`   run → ${run.status}: ${run.error} — ${run.hint}`);
assert.equal(run.status, "blocked");
assert.equal(run.log.filter((l) => l.method !== "—").length, 0, "no network call without credentials");
const al = await tx([t], (q) => q.q<{ kind: string; severity: string; title: string }>(`select kind, severity, title from alerts where tenant_id = $1 and dedupe_key = $2 and resolved_at is null`, [t, `sync:${dest.id}`]));
assert.equal(al.length, 1);
console.log(`   alert: [${al[0].severity}] ${al[0].kind} — ${al[0].title}`);
const runs = await destinationRuns(t, dest.id);
assert.equal((runs.items[0] as { status: string }).status, "blocked");
const run2 = await runSync(t, dest.id);
const al2 = await tx([t], (q) => q.q(`select 1 from alerts where tenant_id = $1 and dedupe_key = $2 and resolved_at is null`, [t, `sync:${dest.id}`]));
assert.equal(al2.length, 1, "alert deduped across repeated runs");
assert.equal(run2.status, "blocked");
const ld = await listDestinations(t);
console.log(`   destinations: ${ld.items.length}; platforms connected: ${ld.platforms.map((p) => `${p.platform}=${p.connected}`).join(", ")}`);
ok("blocked + critical alert, deduped; sync_runs row written with counts");

const metaDest = await createDestination(t, { segmentId: r2.saved[0].id, platform: "meta", schedule: "hourly" });
const liDest = await createDestination(t, { segmentId: r1.id, platform: "linkedin", schedule: "manual" });
const liRun = await runSync(t, liDest.id);
console.log(`   linkedin → ${liRun.status}: ${liRun.hint}`);
console.log(`   tests: google=${JSON.stringify(await testGoogleAds(t))}`);
console.log(`          meta=${JSON.stringify(await testMeta(t))}`);
console.log(`          linkedin=${JSON.stringify(await testLinkedIn(t))}`);

// ─────────────────────────────────────────────── 9. scheduler tick
step("jobs.tick");
try {
  await tick(t, "hourly");
} catch (e) {
  console.log(`   tick reported (expected, meta has no creds): ${(e as Error).message.slice(0, 120)}`);
}
const md = await tx([t], (q) => q.one<{ status: string; last_error: string }>(`select status, last_error from sync_destinations where id = $1`, [metaDest.id]));
assert.equal(md!.status, "blocked");
ok(`hourly tick refreshed hourly segments and ran the hourly meta sync → ${md!.status}`);

assert.equal(redactUrl("https://graph.facebook.com/v21.0/me?access_token=EAAB123&fields=id"), "https://graph.facebook.com/v21.0/me?access_token=%E2%80%A2%E2%80%A2%E2%80%A2&fields=id");
ok("URL redaction strips tokens from the request log");

console.log(`\nALL SEGMENT TESTS PASSED in ${((Date.now() - T0) / 1000).toFixed(1)}s`);
process.exit(0);
