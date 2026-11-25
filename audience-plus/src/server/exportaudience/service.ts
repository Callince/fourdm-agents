import "server-only";
import crypto from "node:crypto";
import { tx, type Q } from "@/server/db";
import { ApiError, bad, forbidden, notFound } from "@/server/http";
import { audit } from "@/server/audit";
import { assertHashedOnly, buildAudience, type AudienceCounts, type HashedRow } from "@/server/adsync/identifiers";
import {
  CONSENT_NOTE,
  csvBytes,
  exportFilename,
  isoDate,
  LINK_TTL_MS,
  listName,
  MAX_ROWS,
  META_MIN_ROWS,
  PART_ROWS,
  PLATFORM_META,
  sha256Hex,
  sortRows,
  TWO_FILE_REASON,
  uploadSteps,
  type ExportPlatform,
} from "./format";

/**
 * The no-API activation route: segment → ready-to-upload hashed audience file.
 *
 * Every guarantee of an API sync holds here, because the same code produces the rows:
 * `buildAudience` does the consent filtering (marketing consent, re-checked against the latest
 * consent record) and the hashing, and `assertHashedOnly` runs again in `csvBytes` before a byte
 * is written. Raw email/phone never reach a file.
 *
 * The file is never written to disk: it is generated in memory on demand. What we keep is the
 * export record — counts, filename, the sha256 of the bytes generated at create time, and the
 * SHA-256 *hash* of a download token that is valid for 30 minutes and effectively single-use, so a
 * link pasted into a chat message cannot be replayed later.
 */

export type Actor = { userId?: string | null; email?: string | null };
export type ExportFileOut = {
  id: string;
  platform: ExportPlatform;
  filename: string;
  rows: number;
  part_no: number;
  part_count: number;
  sha256: string;
  url: string;
  expires_at: string;
};
export type ExportRow = {
  id: string;
  batch_id: string;
  segment_id: string;
  segment_name: string | null;
  platform: ExportPlatform;
  part_no: number;
  part_count: number;
  rows: number;
  members: number;
  eligible: number;
  excluded_no_consent: number;
  excluded_no_identifier: number;
  filename: string;
  sha256: string;
  created_by_email: string | null;
  created_at: Date;
  expires_at: Date;
  downloaded_at: Date | null;
  download_count: number;
  revoked_at: Date | null;
  note: string | null;
  expired: boolean;
  link_live: boolean;
};

/** A used link stays valid for a short grace window, so a browser retry or double-click still works. */
const REUSE_GRACE_MS = 60_000;

const SELECT_COLS = `e.id, e.batch_id, e.segment_id, s.name as segment_name, e.platform, e.part_no, e.part_count, e."rows", e.members,
        e.eligible, e.excluded_no_consent, e.excluded_no_identifier, e.filename, e.sha256, e.created_by_email, e.created_at,
        e.expires_at, e.downloaded_at, e.download_count, e.revoked_at, e.note,
        (e.expires_at < now()) as expired,
        (e.revoked_at is null and e.downloaded_at is null and e.expires_at > now()) as link_live`;

async function brandAndSegment(q: Q, tenantId: string, segmentId: string) {
  const t = await q.one<{ name: string; settings: { default_country_code?: string } }>(`select name, settings from tenants where id = $1`, [tenantId]);
  const s = await q.one<{ id: string; name: string; size: number; consented_size: number; last_refreshed_at: Date | null }>(
    `select id, name, size, consented_size, last_refreshed_at from segments where tenant_id = $1 and id = $2`,
    [tenantId, segmentId],
  );
  if (!s) throw notFound("Segment");
  return { brand: t?.name ?? "Audience", cc: String(t?.settings?.default_country_code ?? "91").replace(/\D/g, "") || "91", segment: s };
}

/** Eligible / excluded counts per platform BEFORE anything is exported (same numbers a sync would use). */
export async function previewExport(tenantId: string, segmentId: string, platforms: ExportPlatform[]) {
  return tx([tenantId], async (q) => {
    const { brand, cc, segment } = await brandAndSegment(q, tenantId, segmentId);
    const counts: Partial<Record<ExportPlatform, AudienceCounts>> = {};
    for (const p of platforms) counts[p] = (await buildAudience(q, tenantId, segmentId, p, cc)).counts;
    return {
      brand,
      segment: { id: segment.id, name: segment.name, size: segment.size, consented_size: segment.consented_size, last_refreshed_at: segment.last_refreshed_at },
      list_name: listName(brand, segment.name),
      counts,
      meta_min_warning: metaMinWarning(counts.meta?.uploadable),
      filenames: Object.fromEntries(platforms.map((p) => [p, exportFilename({ brand, segment: segment.name, platform: p, partNo: 1, partCount: Math.max(1, Math.ceil((counts[p]?.uploadable ?? 0) / PART_ROWS)) })])),
    };
  });
}

/** Split into part files of at most `size` rows. An exact multiple must NOT produce a trailing empty part. */
export function splitParts<T>(rows: T[], size = PART_ROWS): T[][] {
  if (!rows.length) return [[]];
  const parts: T[][] = [];
  for (let i = 0; i < rows.length; i += size) parts.push(rows.slice(i, i + size));
  return parts;
}

/**
 * Build the export record(s) for one segment and one or both platforms.
 * Reads happen in one tx, the CSV bytes are built outside any tx (CPU only), records are written in another.
 */
export async function createExport(
  tenantId: string,
  actor: Actor,
  input: { segmentId: string; platform: "google_ads" | "meta" | "both"; note?: string },
) {
  const platforms: ExportPlatform[] = input.platform === "both" ? ["google_ads", "meta"] : [input.platform];

  // ── read phase (one tx) ──
  const read = await tx([tenantId], async (q) => {
    const { brand, cc, segment } = await brandAndSegment(q, tenantId, input.segmentId);
    const per: { platform: ExportPlatform; rows: HashedRow[]; counts: AudienceCounts }[] = [];
    for (const p of platforms) {
      const { rows, counts } = await buildAudience(q, tenantId, segment.id, p, cc);
      per.push({ platform: p, rows: sortRows(rows), counts });
    }
    return { brand, segment, per };
  });

  const tooBig = read.per.find((p) => p.rows.length > MAX_ROWS);
  if (tooBig)
    throw bad(
      `"${read.segment.name}" has ${tooBig.rows.length.toLocaleString("en-IN")} uploadable identities — more than the ${MAX_ROWS.toLocaleString("en-IN")} row limit for one export`,
      "Split the segment into smaller ones (for example by state or by recency) and export each.",
    );
  const empty = read.per.find((p) => !p.rows.length);
  if (empty)
    throw bad(
      `Nothing to export for ${PLATFORM_META[empty.platform].short}: 0 of ${empty.counts.members} members are both consented and identified`,
      `${empty.counts.excluded_no_consent} have no marketing consent and ${empty.counts.excluded_no_identifier} have no email or phone on file. Grow consented, identified visitors in this segment first.`,
    );

  // ── build the bytes (no tx held): header + hashed rows only ──
  const date = isoDate();
  const built = read.per.flatMap((p) => {
    const parts = splitParts(p.rows);
    return parts.map((rows, i) => ({
      platform: p.platform,
      counts: p.counts,
      part_no: i + 1,
      part_count: parts.length,
      rows: rows.length,
      sha256: sha256Hex(csvBytes(p.platform, rows)),
      filename: exportFilename({ brand: read.brand, segment: read.segment.name, platform: p.platform, date, partNo: i + 1, partCount: parts.length }),
      token: crypto.randomBytes(32).toString("base64url"),
    }));
  });

  // ── write phase ──
  const batchId = crypto.randomUUID();
  const expiresAt = new Date(Date.now() + LINK_TTL_MS);
  const files = await tx([tenantId], async (q) => {
    const out: ExportFileOut[] = [];
    for (const b of built) {
      const r = await q.one<{ id: string }>(
        `insert into audience_exports
           (tenant_id, batch_id, segment_id, platform, part_no, part_count, "rows", members, eligible,
            excluded_no_consent, excluded_no_identifier, filename, sha256, token_hash, created_by, created_by_email, expires_at, note)
         values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18) returning id`,
        [
          tenantId, batchId, read.segment.id, b.platform, b.part_no, b.part_count, b.rows, b.counts.members, b.counts.eligible,
          b.counts.excluded_no_consent, b.counts.excluded_no_identifier, b.filename, b.sha256, sha256Hex(b.token),
          actor.userId ?? null, actor.email ?? null, expiresAt.toISOString(), input.note ?? null,
        ],
      );
      out.push({
        id: r!.id,
        platform: b.platform,
        filename: b.filename,
        rows: b.rows,
        part_no: b.part_no,
        part_count: b.part_count,
        sha256: b.sha256,
        url: `/api/exports/${r!.id}/download?t=${b.token}`,
        expires_at: expiresAt.toISOString(),
      });
    }
    await audit(q, actor as { userId: string; email: string }, tenantId, "exports.create", batchId, {
      segmentId: read.segment.id,
      segment: read.segment.name,
      platform: input.platform,
      files: out.map((f) => ({ id: f.id, filename: f.filename, rows: f.rows, sha256: f.sha256 })),
      counts: Object.fromEntries(read.per.map((p) => [p.platform, p.counts])),
    });
    return out;
  });

  const counts = Object.fromEntries(read.per.map((p) => [p.platform, p.counts])) as Partial<Record<ExportPlatform, AudienceCounts>>;
  return {
    batch_id: batchId,
    segment: { id: read.segment.id, name: read.segment.name },
    brand: read.brand,
    list_name: listName(read.brand, read.segment.name),
    expires_at: expiresAt.toISOString(),
    counts,
    files,
    next_steps: Object.fromEntries(
      platforms.map((p) => [p, uploadSteps(p, { brand: read.brand, segment: read.segment.name, rows: counts[p]?.uploadable ?? 0, files: files.filter((f) => f.platform === p).map((f) => f.filename) })]),
    ) as Record<ExportPlatform, string[]>,
    platform_notes: Object.fromEntries(platforms.map((p) => [p, { verified: PLATFORM_META[p].verified, check: PLATFORM_META[p].check, phone: PLATFORM_META[p].phoneForm, header: PLATFORM_META[p].header }])),
    consent_note: CONSENT_NOTE,
    phone_hash_warning: platforms.length > 1 ? TWO_FILE_REASON : null,
    meta_min_warning: metaMinWarning(counts.meta?.uploadable),
  };
}

/** Meta refuses a customer list that matches fewer than ~100 unique people — say so before the download. */
export function metaMinWarning(uploadable: number | undefined): string | null {
  if (uploadable == null || uploadable >= META_MIN_ROWS) return null;
  return `Only ${uploadable.toLocaleString("en-IN")} unique identities are eligible for Meta. Meta needs at least ${META_MIN_ROWS} unique people after de-duplication, so it will most likely refuse to build this audience or under-deliver on it — widen the segment first.`;
}

/** Verify the token, regenerate the bytes, mark the link used. Returns the file to stream. */
export async function downloadExport(tenantId: string, id: string, token: string | undefined, actor: Actor, ip?: string) {
  if (!token) throw forbidden("This download link is missing its token — open the export from the Audience+ panel.");

  // ── validate + regenerate (reads only) ──
  const prep = await tx([tenantId], async (q) => {
    const e = await q.one<ExportRow>(`select ${SELECT_COLS} from audience_exports e left join segments s on s.id = e.segment_id where e.tenant_id = $1 and e.id = $2`, [tenantId, id]);
    if (!e) throw notFound("Export");
    if (e.revoked_at || !(await tokenMatches(q, tenantId, id, token))) {
      if (e.revoked_at) throw new ApiError(410, "link_revoked", "This download link was revoked", "Create a fresh export from the Export panel.");
      throw forbidden("That download link isn't valid any more");
    }
    if (new Date(e.expires_at).getTime() < Date.now())
      throw new ApiError(410, "link_expired", "This download link has expired", "Links last 30 minutes. Create a fresh export — it takes a second.");
    if (e.downloaded_at && Date.now() - new Date(e.downloaded_at).getTime() > REUSE_GRACE_MS)
      throw new ApiError(410, "link_used", "This download link has already been used", "Download links are single-use. Create a fresh export from the Export panel.");

    const { cc, segment } = await brandAndSegment(q, tenantId, e.segment_id);
    const { rows } = await buildAudience(q, tenantId, e.segment_id, e.platform, cc);
    return { e, rows: sortRows(rows), segmentName: segment.name };
  });

  const parts = splitParts(prep.rows);
  if (prep.e.part_no > parts.length)
    throw new ApiError(
      409,
      "export_stale",
      `Part ${prep.e.part_no} no longer exists — "${prep.segmentName}" has shrunk to ${prep.rows.length.toLocaleString("en-IN")} uploadable identities since this export was created`,
      "Create a fresh export so the parts line up.",
    );
  const rows = parts[prep.e.part_no - 1];
  assertHashedOnly(rows);
  const bytes = csvBytes(prep.e.platform, rows);
  const sha = sha256Hex(bytes);
  const drift = sha !== prep.e.sha256;

  // ── mark used + audit ──
  await tx([tenantId], async (q) => {
    await q.q(
      `update audience_exports set downloaded_at = coalesce(downloaded_at, now()), download_count = download_count + 1,
              note = case when $3 then coalesce(note || ' | ', '') || 'Regenerated at download: the segment changed since this export was created, so the file differs from the original snapshot.' else note end
        where tenant_id = $1 and id = $2`,
      [tenantId, id, drift],
    );
    await audit(q, actor as { userId: string; email: string }, tenantId, "exports.download", id, {
      filename: prep.e.filename,
      platform: prep.e.platform,
      segmentId: prep.e.segment_id,
      rows: rows.length,
      sha256: sha,
      sha256_at_create: prep.e.sha256,
      drift,
      bytes: bytes.length,
    }, ip);
  });

  return { filename: prep.e.filename, bytes, sha256: sha, drift, rows: rows.length, platform: prep.e.platform };
}

async function tokenMatches(q: Q, tenantId: string, id: string, token: string) {
  const r = await q.one<{ token_hash: string | null }>(`select token_hash from audience_exports where tenant_id = $1 and id = $2`, [tenantId, id]);
  if (!r?.token_hash) return false;
  const a = Buffer.from(sha256Hex(token), "utf8");
  const b = Buffer.from(r.token_hash, "utf8");
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

/** Who exported what, when, how many rows, and whether it was downloaded. */
export async function listExports(tenantId: string, segmentId?: string, limit = 50) {
  return tx([tenantId], async (q) => {
    const items = await q.q<ExportRow>(
      `select ${SELECT_COLS} from audience_exports e left join segments s on s.id = e.segment_id
        where e.tenant_id = $1 ${segmentId ? "and e.segment_id = $3" : ""}
        order by e.created_at desc, e.platform, e.part_no limit $2`,
      segmentId ? [tenantId, limit, segmentId] : [tenantId, limit],
    );
    const segments = await q.q<{ id: string; name: string; kind: string; size: number; consented_size: number; status: string }>(
      `select id, name, kind, size, consented_size, status from segments where tenant_id = $1 order by created_at desc`,
      [tenantId],
    );
    return { items, segments };
  });
}

/** Revoke a link (the file was never stored, so this is the only thing that can leak). */
export async function revokeExport(tenantId: string, id: string, actor: Actor) {
  return tx([tenantId], async (q) => {
    const r = await q.q<{ filename: string; downloaded_at: Date | null }>(
      `update audience_exports set revoked_at = coalesce(revoked_at, now()), token_hash = null
        where tenant_id = $1 and id = $2 returning filename, downloaded_at`,
      [tenantId, id],
    );
    if (!r.length) throw notFound("Export");
    await audit(q, actor as { userId: string; email: string }, tenantId, "exports.revoke", id, { filename: r[0].filename, was_downloaded: !!r[0].downloaded_at });
    return {
      ok: true,
      note: r[0].downloaded_at
        ? "Link revoked. The file was already downloaded once — if it was uploaded to an ad platform, the audience there is unaffected."
        : "Link revoked. It was never downloaded.",
    };
  });
}
