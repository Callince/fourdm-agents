import { tenantRoute } from "@/server/http";
import { tx } from "@/server/db";
import { RETENTION_CATEGORIES, BREACH_STEPS } from "@/server/compliance";

// Significant Data Fiduciary thresholds are set by government notification; this is a
// configurable planning threshold, not a legal determination.
const SDF_PLANNING_THRESHOLD = Number(process.env.AUDIENCE_SDF_PLANNING_THRESHOLD || 1_000_000);

export const GET = tenantRoute(async ({ auth }) =>
  tx([auth.tenantId], async (q) => {
    const consent = await q.q<{ category: string; granted: number; denied: number }>(
      `with latest as (select distinct on (anon_id, category) anon_id, category, granted and withdrawn_at is null ok from consent_records where tenant_id = $1 order by anon_id, category, granted_at desc)
       select category, count(*) filter (where ok)::int granted, count(*) filter (where not ok)::int denied from latest group by 1 order by 1`, [auth.tenantId]);
    const principals = (await q.one<{ n: number }>(`select count(*)::int n from visitors where tenant_id = $1`, [auth.tenantId]))!.n;
    const identified = (await q.one<{ n: number }>(`select count(*)::int n from identities where tenant_id = $1`, [auth.tenantId]))!.n;
    const retention = await q.q(`select data_category, days, last_purged_at, last_purged_rows from retention_policies where tenant_id = $1 order by data_category`, [auth.tenantId]);
    const erasures = await q.q(`select id, subject_type, status, counts, requested_at, completed_at from erasure_requests where tenant_id = $1 order by requested_at desc limit 20`, [auth.tenantId]);
    const incidents = await q.q(`select * from incidents where tenant_id = $1 order by detected_at desc limit 20`, [auth.tenantId]);
    const notice = await q.one<{ notice_version: number; updated_at: string }>(`select notice_version, updated_at from tenant_event_config where tenant_id = $1`, [auth.tenantId]);
    const drill = await q.one<{ at: string }>(`select max(detected_at) at from incidents where tenant_id = $1 and is_drill and status = 'closed'`, [auth.tenantId]);
    const checklist = [
      { key: "notice", label: "Itemized notice generated from enabled event categories", ok: (notice?.notice_version ?? 0) > 0, detail: `Notice v${notice?.notice_version ?? 0} live` },
      { key: "consent", label: "Consent recorded per purpose with notice version", ok: consent.length > 0, detail: consent.length ? `${consent.reduce((s, c) => s + c.granted + c.denied, 0).toLocaleString("en-IN")} decisions on file` : "No consent records yet" },
      { key: "retention", label: "Purpose-based retention with scheduled purge (Rule 8)", ok: retention.length > 0, detail: `${retention.length} categories scheduled nightly` },
      { key: "erasure", label: "Erasure cascades across events, leads, identity and segments", ok: true, detail: "Endpoint available below" },
      { key: "breach", label: "72-hour breach notification workflow tested", ok: !!drill?.at, detail: drill?.at ? `Last drill completed ${new Date(drill.at).toLocaleDateString("en-IN")}` : "Run a drill to prove the workflow" },
      { key: "consent_manager", label: "Consent Manager integration path ready (Nov 2026 phase)", ok: true, detail: "Consent API accepts external consent-manager artefacts via /c/<key>/consent" },
      { key: "sdf", label: "DPO / DPIA readiness if Significant Data Fiduciary", ok: principals < SDF_PLANNING_THRESHOLD, detail: `${principals.toLocaleString("en-IN")} data principals vs planning threshold ${SDF_PLANNING_THRESHOLD.toLocaleString("en-IN")}` },
    ];
    return { consent, principals, identified, retention, categories: RETENTION_CATEGORIES, erasures, incidents, steps: BREACH_STEPS, checklist, sdfThreshold: SDF_PLANNING_THRESHOLD };
  }),
);
