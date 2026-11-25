/**
 * Audience file export — end-to-end checks against a copy of the seeded template DB.
 *   AUDIENCE_DATA_DIR=<copy> node --conditions=react-server --import tsx scripts/export-test.mts
 */
import { sys, sysOne, tx } from "@/server/db";
import { buildAudience, hashIdentity, type HashedRow } from "@/server/adsync/identifiers";
import { createExport, downloadExport, listExports, previewExport, revokeExport, splitParts } from "@/server/exportaudience/service";
import { csvBytes, exportFilename, MAX_ROWS, META_MIN_ROWS, PART_ROWS, PLATFORM_META, sha256Hex, sortRows } from "@/server/exportaudience/format";

let pass = 0;
const fails: string[] = [];
function ok(name: string, cond: unknown, extra?: unknown) {
  if (cond) {
    pass++;
    console.log(`  ✓ ${name}`);
  } else {
    fails.push(name);
    console.log(`  ✗ ${name}${extra === undefined ? "" : ` — ${JSON.stringify(extra)}`}`);
  }
}
async function throws(name: string, code: string, fn: () => Promise<unknown>) {
  try {
    await fn();
    ok(name, false, "no error thrown");
  } catch (e) {
    const c = (e as { code?: string }).code ?? "";
    ok(`${name} (${c || (e as Error).message})`, c === code, { expected: code, got: c, msg: (e as Error).message });
  }
}

const HEX64 = /^[a-f0-9]{64}$/;
const tokenOf = (url: string) => new URL(url, "http://x").searchParams.get("t") ?? "";
const actor = { userId: null as string | null, email: "export-test@fourdm.com" };

const tenantId = (await sysOne<{ id: string }>(`select id from tenants order by created_at limit 1`))!.id;
const tname = (await sysOne<{ name: string }>(`select name from tenants where id = $1`, [tenantId]))!.name;
console.log(`tenant ${tname} ${tenantId}`);

// ── fixture: the template DB ships no saved segments, so build two (cleaned up at the end) ──
await sys(`delete from segments where tenant_id = $1 and name like 'Export test%'`, [tenantId]);
async function fixture(name: string, sql: string, params: unknown[] = []) {
  const s = (await sysOne<{ id: string }>(`insert into segments (tenant_id, name, kind, definition) values ($1, $2, 'rule', '{}') returning id`, [tenantId, name]))!;
  await sys(`insert into segment_members (tenant_id, segment_id, anon_id) ${sql} on conflict do nothing`, [tenantId, s.id, ...params]);
  const c = (await sysOne<{ n: number }>(`select count(*)::int n from segment_members where segment_id = $1`, [s.id]))!;
  await sys(
    `update segments set size = $2, consented_size = (select count(*)::int from segment_members m join visitor_features vf on vf.tenant_id = m.tenant_id and vf.anon_id = m.anon_id
       where m.segment_id = $1 and vf.has_marketing_consent), last_refreshed_at = now() where id = $1`,
    [s.id, c.n],
  );
  return { id: s.id, name, n: c.n };
}
// identified visitors (consented + not) plus 60 consented-but-unidentified ones → all three buckets
const seg = await fixture(
  "Export test · high intent",
  `select $1::uuid, $2::uuid, il.anon_id from identity_links il where il.tenant_id = $1
   union all
   select $1::uuid, $2::uuid, a.anon_id from (
     select vf.anon_id from visitor_features vf
      where vf.tenant_id = $1 and vf.has_marketing_consent
        and not exists (select 1 from identity_links il2 where il2.tenant_id = vf.tenant_id and il2.anon_id = vf.anon_id)
      limit 60) a`,
);
// a deliberately tiny one, to prove the Meta ≥100 warning fires
const tiny = await fixture(
  "Export test · tiny",
  `select $1::uuid, $2::uuid, il.anon_id from identity_links il
     join visitor_features vf on vf.tenant_id = il.tenant_id and vf.anon_id = il.anon_id
    where il.tenant_id = $1 and vf.has_marketing_consent limit 40`,
);
console.log(`segment "${seg.name}" · ${seg.n} members · tiny "${tiny.name}" · ${tiny.n}\n`);

// ───────────────────────── 1. counts match buildAudience ─────────────────────────
console.log("1 · counts + eligibility");
const direct = await tx([tenantId], async (q) => ({
  google: await buildAudience(q, tenantId, seg.id, "google_ads"),
  meta: await buildAudience(q, tenantId, seg.id, "meta"),
}));
console.log(`  google ${JSON.stringify(direct.google.counts)}\n  meta   ${JSON.stringify(direct.meta.counts)}`);
const pv = await previewExport(tenantId, seg.id, ["google_ads", "meta"]);
ok("preview google counts === buildAudience", JSON.stringify(pv.counts.google_ads) === JSON.stringify(direct.google.counts), { pv: pv.counts.google_ads, direct: direct.google.counts });
ok("preview meta counts === buildAudience", JSON.stringify(pv.counts.meta) === JSON.stringify(direct.meta.counts), { pv: pv.counts.meta, direct: direct.meta.counts });
ok("eligible > 0 in the seeded segment", direct.google.counts.eligible > 0, direct.google.counts);
ok(
  "meta minimum-size warning agrees with the count",
  (pv.meta_min_warning === null) === (direct.meta.counts.uploadable >= META_MIN_ROWS),
  { uploadable: direct.meta.counts.uploadable, warning: pv.meta_min_warning },
);
const tinyPv = await previewExport(tenantId, tiny.id, ["google_ads", "meta"]);
ok("a sub-100 segment warns about Meta's minimum BEFORE exporting", !!tinyPv.meta_min_warning && /at least 100/.test(tinyPv.meta_min_warning), { counts: tinyPv.counts.meta, warning: tinyPv.meta_min_warning });
ok("the same small segment carries no such warning for Google", tinyPv.counts.google_ads!.uploadable > 0 && !/Google/.test(tinyPv.meta_min_warning ?? ""));
ok("a sub-100 segment still exports (warn, don't block)", (await createExport(tenantId, actor, { segmentId: tiny.id, platform: "meta" })).files[0].rows > 0);

const both = await createExport(tenantId, actor, { segmentId: seg.id, platform: "both" });
ok("create(both) → one file per platform", both.files.length === 2 && new Set(both.files.map((f) => f.platform)).size === 2, both.files.map((f) => f.filename));
ok("create counts === buildAudience counts", JSON.stringify(both.counts.google_ads) === JSON.stringify(direct.google.counts) && JSON.stringify(both.counts.meta) === JSON.stringify(direct.meta.counts));
ok("recorded row count === uploadable", both.files.every((f) => f.rows === both.counts[f.platform]!.uploadable), both.files.map((f) => [f.platform, f.rows]));
ok("two-file phone-hash warning present", !!both.phone_hash_warning && /Google/.test(both.phone_hash_warning) && /Meta/.test(both.phone_hash_warning));
ok("next steps are numbered marketer instructions", both.next_steps.google_ads.length >= 8 && /Audience manager/.test(both.next_steps.google_ads.join(" ")) && /Ads Manager/.test(both.next_steps.meta.join(" ")));
ok("filename shape", /^voltra.*-google-customer-match-\d{4}-\d{2}-\d{2}\.csv$/.test(both.files.find((f) => f.platform === "google_ads")!.filename), both.files[0].filename);

// ───────────────────────── 2. file bytes ─────────────────────────
console.log("\n2 · file bytes: header + 64-char hex only");
const gFile = both.files.find((f) => f.platform === "google_ads")!;
const mFile = both.files.find((f) => f.platform === "meta")!;
const gDl = await downloadExport(tenantId, gFile.id, tokenOf(gFile.url), actor);
const mDl = await downloadExport(tenantId, mFile.id, tokenOf(mFile.url), actor);

function auditBytes(label: string, buf: Buffer, header: string, rows: number) {
  const txt = buf.toString("utf8");
  ok(`${label}: no BOM`, buf[0] !== 0xef && !txt.startsWith("﻿"));
  ok(`${label}: CRLF line endings only`, txt.includes("\r\n") && !/(^|[^\r])\n/.test(txt));
  ok(`${label}: pure ASCII (UTF-8 safe, no UTF-16)`, buf.every((b) => b < 0x80));
  const lines = txt.split("\r\n");
  ok(`${label}: trailing CRLF then nothing`, lines[lines.length - 1] === "");
  const body = lines.slice(1, -1);
  ok(`${label}: header is exactly "${header}"`, lines[0] === header, lines[0]);
  ok(`${label}: line count === ${rows} data rows + header`, body.length === rows, { body: body.length, rows });
  let bad: string | null = null;
  let fields = 0;
  for (const l of body) {
    const cells = l.split(",");
    if (cells.length !== 2) {
      bad = `wrong column count: ${l.slice(0, 40)}`;
      break;
    }
    if (!cells.some((c) => c !== "")) {
      bad = "empty row";
      break;
    }
    for (const c of cells) {
      if (c === "") continue;
      fields++;
      if (!HEX64.test(c)) {
        bad = `not a lowercase 64-char hex digest: ${c.slice(0, 20)}`;
        break;
      }
    }
    if (bad) break;
  }
  ok(`${label}: every field is a 64-char lowercase hex digest (${fields} fields)`, bad === null, bad);
  return body;
}
const gBody = auditBytes("google", gDl.bytes, PLATFORM_META.google_ads.header, gFile.rows);
const mBody = auditBytes("meta", mDl.bytes, PLATFORM_META.meta.header, mFile.rows);
ok("download sha256 === sha256 recorded at create", gDl.sha256 === gFile.sha256 && mDl.sha256 === mFile.sha256);
ok("no content drift on an unchanged segment", !gDl.drift && !mDl.drift);
ok("content-disposition filename matches the record", gDl.filename === gFile.filename);

// ───────────────────────── 3. google vs meta phone hashes ─────────────────────────
console.log("\n3 · per-platform phone hashing");
const ids = await tx([tenantId], (q) =>
  q.q<{ anon_id: string; consent: boolean; e: string | null; p: string | null; eh: string | null; ph: string | null }>(
    `select sm.anon_id,
            (coalesce(vf.has_marketing_consent,false) and coalesce(mc.ok,false)) consent,
            i.email e, i.phone p, i.email_sha256 eh, i.phone_sha256 ph
       from segment_members sm
       left join visitor_features vf on vf.tenant_id = sm.tenant_id and vf.anon_id = sm.anon_id
       left join lateral (select c.granted and c.withdrawn_at is null ok from consent_records c
                           where c.tenant_id = sm.tenant_id and c.anon_id = sm.anon_id and c.category = 'marketing'
                           order by c.granted_at desc limit 1) mc on true
       join identity_links il on il.tenant_id = sm.tenant_id and il.anon_id = sm.anon_id
       join identities i on i.id = il.identity_id
      where sm.tenant_id = $1 and sm.segment_id = $2 and i.phone is not null`,
    [tenantId, seg.id],
  ),
);
const withPhone = ids.find((r) => r.consent && r.p);
ok("a consented member with a phone exists in the seed", !!withPhone, ids.length);
if (withPhone) {
  const g = hashIdentity(withPhone, "google_ads");
  const m = hashIdentity(withPhone, "meta");
  ok("google phone hash ≠ meta phone hash for the same number", !!g.phone && !!m.phone && g.phone !== m.phone, { g: g.phone?.slice(0, 12), m: m.phone?.slice(0, 12) });
  ok("google file contains hashIdentity(row,'google_ads').phone", gBody.some((l) => l.endsWith(`,${g.phone}`)));
  ok("meta file contains hashIdentity(row,'meta').phone", mBody.some((l) => l.endsWith(`,${m.phone}`)));
  ok("google's phone hash is NOT in the meta file", !mBody.some((l) => l.includes(g.phone!)));
  ok("meta's phone hash is NOT in the google file", !gBody.some((l) => l.includes(m.phone!)));
  ok("email hash is identical on both platforms", !g.email || g.email === m.email);
}

// ───────────────────────── 4. non-consented members are absent ─────────────────────────
console.log("\n4 · consent filtering");
const refused = ids.filter((r) => !r.consent);
ok("the seeded segment contains non-consented members to exclude", refused.length > 0, refused.length);
let leaked = 0;
for (const r of refused) {
  const h = hashIdentity(r, "google_ads");
  const joined = gDl.bytes.toString("utf8");
  if ((h.email && joined.includes(h.email)) || (h.phone && joined.includes(h.phone))) leaked++;
}
ok("no non-consented identity appears in the file", leaked === 0, { leaked, checked: refused.length });
ok("excluded_no_consent is reported, not hidden", gFile.rows < direct.google.counts.members && both.counts.google_ads!.excluded_no_consent > 0, both.counts.google_ads);
ok("consent-snapshot honesty note is returned", /withdraws consent|erasure/i.test(both.consent_note) && /Replace/i.test(both.consent_note));

// ───────────────────────── 5. token single-use, grace, expiry, revoke ─────────────────────────
console.log("\n5 · download links");
const one = await createExport(tenantId, actor, { segmentId: seg.id, platform: "google_ads" });
const f1 = one.files[0];
await downloadExport(tenantId, f1.id, tokenOf(f1.url), actor);
ok("a second download inside the grace window still works", !!(await downloadExport(tenantId, f1.id, tokenOf(f1.url), actor)).bytes.length);
await sys(`update audience_exports set downloaded_at = now() - interval '5 minutes' where id = $1`, [f1.id]);
await throws("re-download after the grace window is refused", "link_used", () => downloadExport(tenantId, f1.id, tokenOf(f1.url), actor));

const two = await createExport(tenantId, actor, { segmentId: seg.id, platform: "google_ads" });
await throws("a wrong token is refused", "forbidden", () => downloadExport(tenantId, two.files[0].id, "not-the-token", actor));
await throws("a missing token is refused", "forbidden", () => downloadExport(tenantId, two.files[0].id, undefined, actor));
await sys(`update audience_exports set expires_at = now() - interval '1 minute' where id = $1`, [two.files[0].id]);
await throws("an expired link is refused", "link_expired", () => downloadExport(tenantId, two.files[0].id, tokenOf(two.files[0].url), actor));
const ttl = await sysOne<{ mins: number }>(`select round(extract(epoch from (expires_at - created_at)) / 60)::int mins from audience_exports where id = $1`, [f1.id]);
ok("link TTL is 30 minutes", ttl?.mins === 30, ttl);

const three = await createExport(tenantId, actor, { segmentId: seg.id, platform: "meta" });
const rv = await revokeExport(tenantId, three.files[0].id, actor);
ok("revoke reports it was never downloaded", /never downloaded/.test(rv.note));
await throws("a revoked link is refused", "link_revoked", () => downloadExport(tenantId, three.files[0].id, tokenOf(three.files[0].url), actor));
const stored = await sysOne<{ token_hash: string | null; revoked_at: Date | null }>(`select token_hash, revoked_at from audience_exports where id = $1`, [three.files[0].id]);
ok("revoke clears the stored token hash", stored?.token_hash === null && !!stored?.revoked_at);
const raw = await sysOne<{ n: number }>(`select count(*)::int n from audience_exports where token_hash = $1`, [tokenOf(f1.url)]);
ok("the raw token is never stored (only its sha256)", raw?.n === 0);
const hashRow = await sysOne<{ n: number }>(`select count(*)::int n from audience_exports where id = $1 and token_hash = $2`, [f1.id, sha256Hex(tokenOf(f1.url))]);
ok("token_hash === sha256(token)", hashRow?.n === 1);
await throws("an unknown export id is a 404", "not_found", () => downloadExport(tenantId, crypto.randomUUID(), "x", actor));

// ─────────── 5b. the file is a snapshot: a segment that changed after create is flagged ───────────
console.log("\n5b · snapshot honesty");
const drifty = await createExport(tenantId, actor, { segmentId: tiny.id, platform: "google_ads" });
const moved = (await sysOne<{ anon_id: string }>(
  `select il.anon_id from identity_links il join visitor_features vf on vf.tenant_id = il.tenant_id and vf.anon_id = il.anon_id
     where il.tenant_id = $1 and vf.has_marketing_consent
       and not exists (select 1 from segment_members m where m.segment_id = $2 and m.anon_id = il.anon_id) limit 1`,
  [tenantId, tiny.id],
))!;
await sys(`insert into segment_members (tenant_id, segment_id, anon_id) values ($1,$2,$3) on conflict do nothing`, [tenantId, tiny.id, moved.anon_id]);
const after = await downloadExport(tenantId, drifty.files[0].id, tokenOf(drifty.files[0].url), actor);
ok("a segment change between create and download is detected", after.drift && after.sha256 !== drifty.files[0].sha256);
ok("the fresh (not the stale) row set is served", after.rows === drifty.files[0].rows + 1, { before: drifty.files[0].rows, after: after.rows });
const driftNote = await sysOne<{ note: string | null }>(`select note from audience_exports where id = $1`, [drifty.files[0].id]);
ok("the drift is recorded on the export record", /Regenerated at download/.test(driftNote?.note ?? ""), driftNote);
const driftAudit = await sysOne<{ detail: { drift?: boolean } }>(`select detail from audit_log where tenant_id = $1 and action = 'exports.download' and target = $2`, [tenantId, drifty.files[0].id]);
ok("the drift is recorded in audit_log", driftAudit?.detail.drift === true);

// ───────────────────────── 6. chunking boundary ─────────────────────────
console.log("\n6 · chunking");
const fake = (n: number): HashedRow[] => Array.from({ length: n }, (_, i) => ({ email: sha256Hex(`e${i}`) }));
ok("0 rows → one (empty) part", splitParts(fake(0), 3).length === 1);
ok("size-1 boundary: 3 of 3 → 1 part", splitParts(fake(3), 3).length === 1);
ok("exact multiple does not add an empty trailing part", splitParts(fake(6), 3).length === 2 && splitParts(fake(6), 3).every((p) => p.length === 3));
ok("one over a multiple adds a part with the remainder", (() => { const p = splitParts(fake(7), 3); return p.length === 3 && p[2].length === 1; })());
ok("PART_ROWS = 1,000,000 and MAX_ROWS = 10,000,000", PART_ROWS === 1_000_000 && MAX_ROWS === 10_000_000);
ok(
  "part filenames read -part1of3 / -part3of3",
  exportFilename({ brand: "Voltra Motors", segment: "High intent", platform: "google_ads", date: "2026-09-20", partNo: 1, partCount: 3 }) === "voltra-motors-high-intent-google-customer-match-2026-09-20-part1of3.csv" &&
    exportFilename({ brand: "Voltra Motors", segment: "High intent", platform: "meta", date: "2026-09-20", partNo: 3, partCount: 3 }) === "voltra-motors-high-intent-meta-custom-audience-2026-09-20-part3of3.csv",
  exportFilename({ brand: "Voltra Motors", segment: "High intent", platform: "google_ads", date: "2026-09-20", partNo: 1, partCount: 3 }),
);
ok("a single part gets no -partNofM suffix", !exportFilename({ brand: "b", segment: "s", platform: "meta", date: "2026-09-20", partNo: 1, partCount: 1 }).includes("part"));
// every part of a multi-part split is itself a valid file, and the parts reassemble to the whole
const all = sortRows(direct.google.counts.uploadable ? (await tx([tenantId], (q) => buildAudience(q, tenantId, seg.id, "google_ads"))).rows : []);
const chunkSize = Math.max(1, Math.ceil(all.length / 3));
const parts = splitParts(all, chunkSize);
const rejoined = parts.flatMap((p) => csvBytes("google_ads", p).toString("utf8").split("\r\n").slice(1, -1));
ok("parts reassemble to exactly the single-file body", rejoined.join("|") === csvBytes("google_ads", all).toString("utf8").split("\r\n").slice(1, -1).join("|"), { parts: parts.map((p) => p.length) });
ok("every part carries its own header row", parts.every((p) => csvBytes("google_ads", p).toString("utf8").startsWith("Email,Phone\r\n")));

// ───────────────────────── 7. history + audit ─────────────────────────
console.log("\n7 · history + audit trail");
const hist = await listExports(tenantId, seg.id);
ok("history lists every export for the segment", hist.items.length >= 5, hist.items.length);
ok("history says who exported it", hist.items.every((i) => i.created_by_email === actor.email));
ok("history says whether it was downloaded", hist.items.some((i) => i.downloaded_at) && hist.items.some((i) => !i.downloaded_at));
ok("history carries rows / eligible / excluded", hist.items.every((i) => typeof i.rows === "number" && typeof i.eligible === "number" && typeof i.excluded_no_consent === "number"));
ok("history surfaces the revoked link", hist.items.some((i) => !!i.revoked_at));
ok("link state is computed on the server, not from the browser clock", hist.items.every((i) => typeof i.expired === "boolean" && typeof i.link_live === "boolean"));
ok("a used link is not reported live", hist.items.filter((i) => i.downloaded_at).every((i) => !i.link_live));
ok("a revoked link is not reported live", hist.items.filter((i) => i.revoked_at).every((i) => !i.link_live));
ok("the link we back-dated past its expiry is reported expired", hist.items.some((i) => i.expired));
ok("history includes the segment name", hist.items.every((i) => i.segment_name === seg.name));
ok("segment list is returned for the picker", hist.segments.length > 0);

const aud = await sys<{ action: string; n: number }>(`select action, count(*)::int n from audit_log where tenant_id = $1 and action like 'exports.%' group by action order by action`, [tenantId]);
const byAction = Object.fromEntries(aud.map((a) => [a.action, a.n]));
ok("audit_log has exports.create rows", (byAction["exports.create"] ?? 0) >= 4, byAction);
ok("audit_log has exports.download rows", (byAction["exports.download"] ?? 0) >= 4, byAction);
ok("audit_log has an exports.revoke row", (byAction["exports.revoke"] ?? 0) >= 1, byAction);
const detail = await sysOne<{ detail: { sha256?: string; rows?: number; filename?: string; drift?: boolean } }>(
  `select detail from audit_log where tenant_id = $1 and action = 'exports.download' order by created_at desc limit 1`,
  [tenantId],
);
ok("download audit records filename + rows + sha256", !!detail?.detail.filename && typeof detail?.detail.rows === "number" && HEX64.test(detail?.detail.sha256 ?? ""), detail?.detail);
const noRaw = await sys<{ n: number }>(`select count(*)::int n from audit_log where tenant_id = $1 and action like 'exports.%' and detail::text ~ '@'`, [tenantId]);
ok("no raw email ever reaches the audit detail", noRaw[0].n === 0);

// ───────────────────────── 8. bad input ─────────────────────────
console.log("\n8 · refusals");
await throws("an unknown segment is a 404", "not_found", () => createExport(tenantId, actor, { segmentId: crypto.randomUUID(), platform: "both" }));
const emptySeg = await sysOne<{ id: string }>(
  `insert into segments (tenant_id, name, kind, definition) values ($1, 'Export test · empty', 'rule', '{}') returning id`,
  [tenantId],
);
await throws("a segment with nothing uploadable is refused with a reason", "bad_request", () => createExport(tenantId, actor, { segmentId: emptySeg!.id, platform: "google_ads" }));
await sys(`delete from segments where id = $1`, [emptySeg!.id]);

// ── tenant isolation: another brand cannot read or download this export ──
const other = await sysOne<{ id: string }>(`select id from tenants where id <> $1 limit 1`, [tenantId]);
if (other) {
  await throws("another tenant cannot download the link", "not_found", () => downloadExport(other.id, gFile.id, tokenOf(gFile.url), actor));
  ok("another tenant sees none of these exports", (await listExports(other.id, seg.id)).items.length === 0);
} else console.log("  – only one tenant in this DB, tenant-isolation check skipped");

await sys(`delete from segments where tenant_id = $1 and name like 'Export test%'`, [tenantId]);
ok("deleting the segment cascades its export records away", (await sysOne<{ n: number }>(`select count(*)::int n from audience_exports where segment_id = $1`, [seg.id]))!.n === 0);

console.log(`\n${pass} passed, ${fails.length} failed`);
if (fails.length) for (const f of fails) console.log(`  FAILED: ${f}`);
process.exit(0);
