import "server-only";
import { tx } from "@/server/db";
import { conflict, notFound } from "@/server/http";
import { buildAudience, type Platform } from "./identifiers";
import { PLATFORMS } from "./run";
import { adsSettings } from "@/server/oauth";
import { windsorKey } from "@/server/windsor";
import { dmActive, loadDmSetup } from "./google-dm";

/** Sync destinations (segment → platform) and their run history. Counts only — never identifiers. */

export async function listDestinations(tenantId: string) {
  // The brand's active credential source per platform (Settings → Ad accounts), resolved outside the tx.
  const ads = await adsSettings(tenantId);
  const wKey = ads.google?.source === "windsor" ? !!(await windsorKey(tenantId)) : false;
  // Google's Data Manager API route (service account) wins when the brand has turned it on —
  // since 1 April 2026 it is the only route Google supports for a new Customer Match integration.
  // Null (and one tiny query) when it is off, so every existing branch below is unchanged.
  const dm = (await dmActive(tenantId)) ? await loadDmSetup(tenantId) : null;
  return tx([tenantId], async (q) => {
    const items = await q.q(
      `select d.id, d.segment_id, s.name segment_name, s.size segment_size, s.consented_size, d.platform, d.external_audience_id, d.status, d.schedule,
              d.last_sync_at, d.last_error, d.match_rate, d.uploaded, d.created_at,
              r.id last_run_id, r.started_at last_run_at, r.status last_run_status, r.eligible, r.excluded_no_consent, r.excluded_no_identifier,
              r.uploaded last_run_uploaded, r.invalid, r.error last_run_error
         from sync_destinations d
         join segments s on s.id = d.segment_id
         left join lateral (select * from sync_runs r where r.destination_id = d.id order by r.started_at desc limit 1) r on true
        where d.tenant_id = $1
        order by s.name, d.platform`,
      [tenantId],
    );
    const creds = await q.q<{ kind: string; status: string; last_tested_at: Date | null; last_test_message: string | null }>(
      `select kind, status, last_tested_at, last_test_message from credentials where tenant_id = $1 and kind in ('google_ads','meta_ads','linkedin_ads')`,
      [tenantId],
    );
    const segments = await q.q(
      `select id, name, kind, size, consented_size, status from segments where tenant_id = $1 order by created_at desc`,
      [tenantId],
    );
    const conns = await q.q<{ id: string; status: string; updated_at: Date; last_error: string | null }>(`select id, status, updated_at, last_error from oauth_connections where tenant_id = $1`, [tenantId]);
    const platforms = (Object.keys(PLATFORMS) as Platform[]).map((p) => {
      const c = creds.find((x) => x.kind === PLATFORMS[p].credKind);
      const manual = { platform: p, label: PLATFORMS[p].label, identifiers: PLATFORMS[p].ids, via: "manual" as string, connected: !!c, credential_status: c?.status ?? null, last_tested_at: c?.last_tested_at ?? null, last_test_message: c?.last_test_message ?? null };
      if (p === "linkedin") return manual;
      if (p === "google_ads" && dm) {
        return {
          ...manual,
          identifiers: "hashed email + phone (Data Manager API)",
          via: "google_data_manager",
          connected: !dm.error,
          credential_status: dm.error ? (dm.row.last_test_ok === false ? "failed" : null) : "ok",
          last_tested_at: dm.row.last_test_at ?? null,
          last_test_message: dm.row.last_test_message ?? (dm.error ? `${dm.error}${dm.hint ? ` — ${dm.hint}` : ""}` : `${dm.label} · audience ${dm.row.audience_id}`),
        };
      }
      const sel = p === "google_ads" ? ads.google : ads.meta;
      if (sel?.source === "oauth") {
        const conn = conns.find((x) => x.id === sel.connectionId);
        const account = p === "google_ads" ? ads.google?.customerId : ads.meta?.adAccountId;
        return { ...manual, via: "oauth", connected: !!(conn && account), credential_status: conn ? (conn.status === "ok" ? "ok" : "failed") : null, last_tested_at: conn?.updated_at ?? null, last_test_message: conn?.last_error ?? (conn && account ? `Signed-in account · ${sel.accountName ?? account}` : "Choose an ad account in Settings → Ad accounts") };
      }
      if (p === "google_ads" && sel?.source === "windsor") {
        const ready = !!(ads.google?.windsorAck && ads.google?.windsorAccount && wKey);
        return { ...manual, identifiers: "email + phone (hashed by Windsor.ai)", via: "windsor", connected: ready, credential_status: ready ? "ok" : null, last_tested_at: null, last_test_message: ready ? `Windsor.ai fallback · account ${ads.google?.windsorAccount}` : "Finish the Windsor.ai fallback in Settings → Ad accounts" };
      }
      return manual;
    });
    return { items, platforms, segments };
  });
}

export async function eligibility(tenantId: string, segmentId: string, platform: Platform) {
  return tx([tenantId], async (q) => {
    const s = await q.one<{ name: string }>(`select name from segments where tenant_id = $1 and id = $2`, [tenantId, segmentId]);
    if (!s) throw notFound("Segment");
    const { counts } = await buildAudience(q, tenantId, segmentId, platform);
    return { segment: s.name, platform, counts };
  });
}

export async function createDestination(tenantId: string, input: { segmentId: string; platform: Platform; schedule: "manual" | "hourly" | "nightly" }) {
  return tx([tenantId], async (q) => {
    const s = await q.one<{ name: string }>(`select name from segments where tenant_id = $1 and id = $2`, [tenantId, input.segmentId]);
    if (!s) throw notFound("Segment");
    const dup = await q.one(`select 1 from sync_destinations where tenant_id = $1 and segment_id = $2 and platform = $3`, [tenantId, input.segmentId, input.platform]);
    if (dup) throw conflict(`"${s.name}" is already connected to ${PLATFORMS[input.platform].label}`, "Use Run now on the existing destination instead.");
    const hasCred = await q.one(`select 1 from credentials where tenant_id = $1 and kind = $2`, [tenantId, PLATFORMS[input.platform].credKind]);
    const d = await q.one<{ id: string }>(
      `insert into sync_destinations (tenant_id, segment_id, platform, status, schedule, last_error) values ($1,$2,$3,$4,$5,$6) returning id`,
      [
        tenantId,
        input.segmentId,
        input.platform,
        hasCred ? "pending" : "blocked",
        input.schedule,
        hasCred ? null : `No ${PLATFORMS[input.platform].label} credential connected — add it in Settings → Credentials.`,
      ],
    );
    return { id: d!.id, segment: s.name, status: hasCred ? "pending" : "blocked" };
  });
}

export async function updateDestination(tenantId: string, id: string, patch: { schedule?: "manual" | "hourly" | "nightly"; paused?: boolean }) {
  return tx([tenantId], async (q) => {
    const d = await q.one<{ status: string }>(`select status from sync_destinations where tenant_id = $1 and id = $2`, [tenantId, id]);
    if (!d) throw notFound("Sync destination");
    const status = patch.paused === true ? "paused" : patch.paused === false && d.status === "paused" ? "pending" : null;
    await q.q(`update sync_destinations set schedule = coalesce($3, schedule), status = coalesce($4, status) where tenant_id = $1 and id = $2`, [tenantId, id, patch.schedule ?? null, status]);
    if (patch.paused) await q.q(`update alerts set resolved_at = now() where tenant_id = $1 and dedupe_key = $2 and resolved_at is null`, [tenantId, `sync:${id}`]);
    return q.one(`select id, platform, status, schedule from sync_destinations where id = $1`, [id]);
  });
}

export async function deleteDestination(tenantId: string, id: string) {
  return tx([tenantId], async (q) => {
    const r = await q.q<{ platform: string; external_audience_id: string | null }>(`delete from sync_destinations where tenant_id = $1 and id = $2 returning platform, external_audience_id`, [tenantId, id]);
    if (!r.length) throw notFound("Sync destination");
    await q.q(`update alerts set resolved_at = now() where tenant_id = $1 and dedupe_key = $2 and resolved_at is null`, [tenantId, `sync:${id}`]);
    return { ok: true, note: r[0].external_audience_id ? `The audience ${r[0].external_audience_id} still exists on the platform — delete it there if you no longer need it.` : undefined };
  });
}

export async function destinationRuns(tenantId: string, id: string, limit = 20) {
  return tx([tenantId], async (q) => {
    const d = await q.one(`select id from sync_destinations where tenant_id = $1 and id = $2`, [tenantId, id]);
    if (!d) throw notFound("Sync destination");
    const items = await q.q(
      `select id, started_at, finished_at, status, eligible, excluded_no_consent, excluded_no_identifier, uploaded, received, invalid, match_rate, error, log,
              (extract(epoch from (finished_at - started_at)) * 1000)::int as duration_ms
         from sync_runs where tenant_id = $1 and destination_id = $2 order by started_at desc limit $3`,
      [tenantId, id, limit],
    );
    return { items };
  });
}
