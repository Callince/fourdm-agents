import "server-only";
import crypto from "node:crypto";
import { tx } from "./db";
import { deleteReplayFiles } from "./behaviour/replay";

/**
 * DPDP mechanics (§11): cascading erasure, purpose-based retention purge, 72-hour breach workflow.
 */

export function normalizePhone(raw: string) {
  const d = raw.replace(/[^\d+]/g, "");
  if (d.startsWith("+")) return "+" + d.slice(1).replace(/\D/g, "");
  const digits = d.replace(/\D/g, "");
  if (digits.length === 10) return "+91" + digits;
  if (digits.length === 12 && digits.startsWith("91")) return "+" + digits;
  return "+" + digits;
}
export const normalizeEmail = (e: string) => e.trim().toLowerCase();
const sha = (s: string) => crypto.createHash("sha256").update(s).digest("hex");

export type ErasureCounts = Record<string, number>;

/** Erase one data principal everywhere: events, rollups, segment membership, leads, identity. */
export async function eraseSubject(tenantId: string, subject: { type: "phone" | "email" | "anon_id"; value: string }, requestedBy: string | null) {
  const value = subject.type === "phone" ? normalizePhone(subject.value) : subject.type === "email" ? normalizeEmail(subject.value) : subject.value.trim();
  const replayFiles: string[] = [];
  const result = await tx([tenantId], async (q) => {
    const anon = new Set<string>();
    const identityIds: string[] = [];
    if (subject.type === "anon_id") {
      anon.add(value);
      const links = await q.q<{ identity_id: string }>(`select distinct identity_id from identity_links where tenant_id = $1 and anon_id = $2`, [tenantId, value]);
      identityIds.push(...links.map((l) => l.identity_id));
    } else {
      const col = subject.type === "phone" ? "phone" : "email";
      const ids = await q.q<{ id: string }>(`select id from identities where tenant_id = $1 and ${col} = $2`, [tenantId, value]);
      identityIds.push(...ids.map((i) => i.id));
    }
    if (identityIds.length) {
      const links = await q.q<{ anon_id: string }>(`select anon_id from identity_links where tenant_id = $1 and identity_id = any($2::uuid[])`, [tenantId, identityIds]);
      links.forEach((l) => anon.add(l.anon_id));
    }
    const leadIds = (
      await q.q<{ id: string }>(
        `select id from leads where tenant_id = $1 and (identity_id = any($2::uuid[]) or anon_id = any($3::text[])
           or ($4 = 'phone' and phone = $5) or ($4 = 'email' and email = $5))`,
        [tenantId, identityIds, [...anon], subject.type, value],
      )
    ).map((r) => r.id);
    const anonArr = [...anon];
    const del = async (sql: string, params: unknown[]) => (await q.q<{ n: number }>(`with d as (${sql} returning 1) select count(*)::int n from d`, params))[0].n;
    // Experience analytics (behaviour layer): every row keyed to the subject's sessions, and the recording files.
    const bxSessions = (await q.q<{ session_id: string }>(`select distinct session_id from bx_pageviews where tenant_id = $1 and anon_id = any($2::text[])`, [tenantId, anonArr])).map((r) => r.session_id);
    replayFiles.push(...(await q.q<{ file: string }>(`select file from bx_replay_chunks where tenant_id = $1 and anon_id = any($2::text[])`, [tenantId, anonArr])).map((r) => r.file));
    const bx: ErasureCounts = {
      bx_events: await del(`delete from bx_events where tenant_id = $1 and anon_id = any($2::text[])`, [tenantId, anonArr]),
      bx_sections: await del(`delete from bx_sections where tenant_id = $1 and session_id = any($2::text[])`, [tenantId, bxSessions]),
      bx_move: await del(`delete from bx_move m where m.tenant_id = $1 and m.pageview_id in (select pageview_id from bx_pageviews p where p.tenant_id = $1 and p.anon_id = any($2::text[]))`, [tenantId, anonArr]),
      bx_pageviews: await del(`delete from bx_pageviews where tenant_id = $1 and anon_id = any($2::text[])`, [tenantId, anonArr]),
      bx_session_pages: await del(`delete from bx_session_pages where tenant_id = $1 and session_id = any($2::text[])`, [tenantId, bxSessions]),
      bx_propensity: await del(`delete from bx_propensity where tenant_id = $1 and session_id = any($2::text[])`, [tenantId, bxSessions]),
      bx_session_archetype: await del(`delete from bx_session_archetype where tenant_id = $1 and session_id = any($2::text[])`, [tenantId, bxSessions]),
      bx_sessions: await del(`delete from bx_sessions where tenant_id = $1 and anon_id = any($2::text[])`, [tenantId, anonArr]),
      bx_replay_chunks: await del(`delete from bx_replay_chunks where tenant_id = $1 and anon_id = any($2::text[])`, [tenantId, anonArr]),
    };
    const counts: ErasureCounts = {
      ...bx,
      event_raw: await del(`delete from event_raw where tenant_id = $1 and anon_id = any($2::text[])`, [tenantId, anonArr]),
      session_rollup: await del(`delete from session_rollup where tenant_id = $1 and anon_id = any($2::text[])`, [tenantId, anonArr]),
      visitor_features: await del(`delete from visitor_features where tenant_id = $1 and anon_id = any($2::text[])`, [tenantId, anonArr]),
      segment_members: await del(`delete from segment_members where tenant_id = $1 and anon_id = any($2::text[])`, [tenantId, anonArr]),
      leads: await del(`delete from leads where tenant_id = $1 and id = any($2::uuid[])`, [tenantId, leadIds]),
      identity_links: await del(`delete from identity_links where tenant_id = $1 and (identity_id = any($2::uuid[]) or anon_id = any($3::text[]))`, [tenantId, identityIds, anonArr]),
      identities: await del(`delete from identities where tenant_id = $1 and id = any($2::uuid[])`, [tenantId, identityIds]),
      consent_records: await del(`delete from consent_records where tenant_id = $1 and anon_id = any($2::text[])`, [tenantId, anonArr]),
      visitors: await del(`delete from visitors where tenant_id = $1 and anon_id = any($2::text[])`, [tenantId, anonArr]),
    };
    // Keep segment sizes honest after membership removal.
    await q.q(`update segments s set size = (select count(*) from segment_members m where m.segment_id = s.id) where tenant_id = $1`, [tenantId]);
    const row = await q.one<{ id: string }>(
      `insert into erasure_requests (tenant_id, subject_type, subject_hash, status, counts, requested_by, completed_at)
       values ($1,$2,$3,'completed',$4,$5,now()) returning id`,
      [tenantId, subject.type, sha(value), JSON.stringify(counts), requestedBy],
    );
    return { id: row!.id, counts, matched: anonArr.length + identityIds.length + leadIds.length > 0 };
  });
  // Files go after the rows are gone (a rolled-back erasure must not lose recordings it didn't remove).
  if (replayFiles.length) result.counts.bx_replay_files = deleteReplayFiles(replayFiles);
  return result;
}

const RETENTION_TARGETS: Record<string, { sql: string; label: string }> = {
  event_raw: { label: "Raw events", sql: `delete from event_raw where tenant_id = $1 and ts < now() - ($2 || ' days')::interval` },
  session_rollup: { label: "Session rollups", sql: `delete from session_rollup where tenant_id = $1 and started_at < now() - ($2 || ' days')::interval` },
  leads: { label: "Leads & outcomes", sql: `delete from leads where tenant_id = $1 and created_at < now() - ($2 || ' days')::interval` },
  // Import bookkeeping: batch counts and sha256'd idempotency keys, no personal data — purged on
  // the same clock so the tables don't grow forever.
  import_batches: { label: "Import history", sql: `delete from import_batches where tenant_id = $1 and created_at < now() - ($2 || ' days')::interval` },
  import_receipts: { label: "Import receipts", sql: `delete from import_receipts where tenant_id = $1 and created_at < now() - ($2 || ' days')::interval` },
  identity: {
    label: "Identity links",
    sql: `delete from identities i where i.tenant_id = $1 and i.created_at < now() - ($2 || ' days')::interval
            and not exists (select 1 from identity_links l where l.identity_id = i.id and l.linked_at >= now() - ($2 || ' days')::interval)`,
  },
  consent_records: { label: "Consent records", sql: `delete from consent_records where tenant_id = $1 and granted_at < now() - ($2 || ' days')::interval` },
  research_jobs: { label: "Research reports", sql: `delete from research_jobs where tenant_id = $1 and created_at < now() - ($2 || ' days')::interval` },
  // Experience analytics. Recordings are purged by the behaviour job on their own expiry (files + rows).
  // Experience analytics: the main table of each group here; the behaviour job (src/server/behaviour/jobs.ts)
  // applies the same day count to the group's other tables, and purges recordings on their own expiry.
  behaviour_raw: { label: "Behaviour detail (page views, clicks, sections)", sql: `delete from bx_pageviews where tenant_id = $1 and ts_start < now() - ($2 || ' days')::interval` },
  behaviour_derived: { label: "Behaviour scores (sessions, page facts)", sql: `delete from bx_sessions where tenant_id = $1 and started_at < now() - ($2 || ' days')::interval` },
};
export const RETENTION_CATEGORIES = Object.entries(RETENTION_TARGETS).map(([k, v]) => ({ key: k, label: v.label }));

/** Scheduled purge per data category (DPDP Rule 8). */
export async function runRetention(tenantId: string) {
  return tx([tenantId], async (q) => {
    const policies = await q.q<{ data_category: string; days: number }>(`select data_category, days from retention_policies where tenant_id = $1`, [tenantId]);
    const out: Record<string, number> = {};
    for (const p of policies) {
      const t = RETENTION_TARGETS[p.data_category];
      if (!t) continue;
      const r = await q.q<{ n: number }>(`with d as (${t.sql} returning 1) select count(*)::int n from d`, [tenantId, String(p.days)]);
      out[p.data_category] = r[0].n;
      await q.q(`update retention_policies set last_purged_at = now(), last_purged_rows = $3 where tenant_id = $1 and data_category = $2`, [tenantId, p.data_category, r[0].n]);
    }
    return out;
  });
}

export const BREACH_STEPS = [
  { key: "contain", label: "Contain the breach and preserve evidence" },
  { key: "assess", label: "Assess affected data principals and categories" },
  { key: "board", label: "Intimate the Data Protection Board (within 72 hours)" },
  { key: "principals", label: "Notify affected data principals" },
  { key: "report", label: "File the detailed report with remediation" },
  { key: "review", label: "Post-incident review and control changes" },
] as const;
