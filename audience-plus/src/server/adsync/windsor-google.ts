import "server-only";
import { tx, type Q } from "@/server/db";
import { call, PlatformError, RequestLog } from "./http";
import { chunk, normEmail, normPhoneDigits, type AudienceCounts } from "./identifiers";
import type { UploadResult } from "./google";

/**
 * OPT-IN fallback: Google Ads Customer Match through Windsor.ai's actions API, for brands that
 * cannot use "Sign in with Google".
 *
 * The one difference from the direct path, disclosed and acknowledged in Settings: Windsor's
 * upload_customer_match_list takes RAW contact values and hashes them itself, so normalised
 * emails/phones leave Audience+ to Windsor over TLS. Everything else is identical: the same
 * segment, the same marketing-consent filter (flag AND latest consent record), the same counts,
 * run log, alerts and status. Values are never logged.
 *
 * Replace semantics: Windsor exposes add/remove but not "remove all", so Audience+ remembers
 * which identities it sent per destination (sync_members) and removes the ones that are no
 * longer eligible on each re-sync.
 */

const BASE = "https://connectors.windsor.ai/google_ads/actions";
type RawMember = { identity_id: string; email?: string; phone_number?: string };

export async function buildRawAudience(q: Q, tenantId: string, segmentId: string, defaultCc = "91"): Promise<{ members: RawMember[]; counts: AudienceCounts }> {
  const rows = await q.q<{ anon_id: string; consent: boolean; ids: { id: string | null; e: string | null; p: string | null }[] }>(
    `select sm.anon_id,
            (coalesce(vf.has_marketing_consent, false) and coalesce(mc.ok, false)) as consent,
            coalesce(json_agg(json_build_object('id', i.id, 'e', i.email, 'p', i.phone)) filter (where i.id is not null), '[]'::json) as ids
       from segment_members sm
       left join visitor_features vf on vf.tenant_id = sm.tenant_id and vf.anon_id = sm.anon_id
       left join lateral (
         select c.granted and c.withdrawn_at is null as ok from consent_records c
          where c.tenant_id = sm.tenant_id and c.anon_id = sm.anon_id and c.category = 'marketing'
          order by c.granted_at desc limit 1) mc on true
       left join identity_links il on il.tenant_id = sm.tenant_id and il.anon_id = sm.anon_id
       left join identities i on i.id = il.identity_id
      where sm.tenant_id = $1 and sm.segment_id = $2
      group by sm.anon_id, vf.has_marketing_consent, mc.ok`,
    [tenantId, segmentId],
  );
  const counts: AudienceCounts = { members: rows.length, eligible: 0, excluded_no_consent: 0, excluded_no_identifier: 0, uploadable: 0 };
  const byId = new Map<string, RawMember>();
  for (const r of rows) {
    if (!r.consent) {
      counts.excluded_no_consent++;
      continue;
    }
    const usable = (r.ids ?? []).map((i) => {
      const email = normEmail(i.e) ?? undefined;
      const d = normPhoneDigits(i.p, defaultCc);
      return { identity_id: i.id!, email, phone_number: d ? `+${d}` : undefined };
    }).filter((m) => m.identity_id && (m.email || m.phone_number));
    if (!usable.length) {
      counts.excluded_no_identifier++;
      continue;
    }
    counts.eligible++;
    for (const m of usable) byId.set(m.identity_id, m);
  }
  counts.uploadable = byId.size;
  return { members: [...byId.values()], counts };
}

function pickId(result: unknown, key: string): string | null {
  if (result && typeof result === "object") {
    const v = (result as Record<string, unknown>)[key];
    if (v != null) return String(v);
  }
  const s = typeof result === "string" ? result : JSON.stringify(result ?? "");
  const m = s.match(new RegExp(`${key}"?\\s*[:=]\\s*"?([A-Za-z0-9_\\-/]+)`)) ?? (key === "user_list_id" ? s.match(/\b(\d{6,})\b/) : null);
  return m ? m[1] : null;
}

async function action(log: RequestLog, key: string, account: string, act: string, params: Record<string, unknown>) {
  const r = await call<{ result?: unknown; error?: string; detail?: unknown }>(log, "POST", `${BASE}?api_key=${encodeURIComponent(key)}`, {
    json: { account, action: act, params },
    timeoutMs: 180_000,
  });
  if (!r.ok || r.json?.error) {
    const msg = r.json?.error ?? (typeof r.json?.detail === "string" ? r.json.detail : null) ?? `HTTP ${r.status}`;
    let hint = "Check the Windsor.ai connection in Settings → Ad accounts.";
    if (r.status === 403) hint = "Write actions aren't enabled for your Windsor.ai team — enable them in Windsor, then run again.";
    else if (/customer match|policy|not eligible/i.test(String(msg))) hint = "This Google Ads account isn't eligible for Customer Match yet — check Audience manager in Google Ads.";
    else if (/datamanager|scope/i.test(String(msg))) hint = "Reconnect Google Ads inside Windsor.ai so it has the Data Manager permission Customer Match uploads need.";
    throw new PlatformError(`Windsor.ai ${act} failed: ${String(msg).slice(0, 300)}`, r.status, hint);
  }
  return r.json?.result;
}

export async function uploadGoogleViaWindsor(ctx: {
  log: RequestLog;
  key: string;
  account: string;
  tenantId: string;
  destinationId: string;
  audienceName: string;
  description: string;
  externalId: string | null;
  members: RawMember[];
}): Promise<UploadResult & { requests: string[] }> {
  const { log, key, account } = ctx;
  const notes: string[] = [];
  const requests: string[] = [];

  let listId = ctx.externalId && /^\d+$/.test(ctx.externalId) ? ctx.externalId : null;
  if (!listId) {
    const res = await action(log, key, account, "create_customer_match_list", { name: ctx.audienceName.slice(0, 255), description: ctx.description.slice(0, 1024), membership_life_span_days: 540 });
    listId = pickId(res, "user_list_id");
    if (!listId) throw new PlatformError("Windsor.ai created the list but didn't return its id", null, "Open Google Ads → Audience manager, find the list and try the sync again.");
    notes.push(`Created Customer Match list ${listId} via Windsor.ai`);
  }

  // Which identities were sent before and are no longer eligible → remove them.
  const prev = await tx([ctx.tenantId], (q) => q.q<{ identity_id: string }>(`select identity_id from sync_members where tenant_id = $1 and destination_id = $2`, [ctx.tenantId, ctx.destinationId]));
  const now = new Set(ctx.members.map((m) => m.identity_id));
  const goneIds = prev.map((p) => p.identity_id).filter((id) => !now.has(id));
  if (goneIds.length) {
    const raw = await tx([ctx.tenantId], (q) => q.q<{ id: string; email: string | null; phone: string | null }>(`select id, email, phone from identities where tenant_id = $1 and id = any($2::uuid[])`, [ctx.tenantId, goneIds]));
    const removable = raw.map((i) => ({ email: normEmail(i.email) ?? undefined, phone_number: normPhoneDigits(i.phone) ? `+${normPhoneDigits(i.phone)}` : undefined })).filter((m) => m.email || m.phone_number);
    for (const part of chunk(removable, 10_000)) {
      const r = await action(log, key, account, "upload_customer_match_list", { user_list_id: listId, members: part, operation_type: "remove" });
      const rid = pickId(r, "request_id");
      if (rid) requests.push(rid);
    }
    const unreachable = goneIds.length - raw.length;
    notes.push(`Removed ${removable.length} member(s) no longer eligible${unreachable ? `; ${unreachable} erased identit${unreachable === 1 ? "y" : "ies"} can't be looked up — they expire from the list after 540 days, or recreate the list` : ""}`);
  }

  let uploaded = 0;
  for (const part of chunk(ctx.members, 10_000)) {
    const r = await action(log, key, account, "upload_customer_match_list", {
      user_list_id: listId,
      members: part.map(({ email, phone_number }) => ({ ...(email ? { email } : {}), ...(phone_number ? { phone_number } : {}) })),
      operation_type: "add",
      // Every member passed the marketing-consent filter above.
      consent_ad_user_data: "GRANTED",
      consent_ad_personalization: "GRANTED",
    });
    const rid = pickId(r, "request_id");
    if (rid) requests.push(rid);
    uploaded += part.length;
  }
  notes.push(`Sent ${uploaded} consented member(s) to Windsor.ai for hashing and upload; Google matches asynchronously (minutes to 24h).`);

  await tx([ctx.tenantId], async (q) => {
    await q.q(`delete from sync_members where tenant_id = $1 and destination_id = $2`, [ctx.tenantId, ctx.destinationId]);
    for (const part of chunk(ctx.members.map((m) => m.identity_id), 5000))
      await q.q(`insert into sync_members (tenant_id, destination_id, identity_id) select $1, $2, unnest($3::uuid[]) on conflict do nothing`, [ctx.tenantId, ctx.destinationId, part]);
    await q.q(`update sync_destinations set via = 'windsor', pending_requests = $2 where id = $1`, [ctx.destinationId, JSON.stringify(requests.map((id) => ({ id, at: new Date().toISOString() })))]);
  });

  return { externalId: listId, uploaded, received: null, invalid: null, matchRate: null, notes, requests };
}

/** Poll pending Windsor upload requests (at most hourly) and record Google's match-rate range. */
export async function checkPendingWindsorUploads(tenantId: string, key: string, account: string) {
  const dests = await tx([tenantId], (q) =>
    q.q<{ id: string; pending_requests: { id: string; at: string }[] }>(`select id, pending_requests from sync_destinations where tenant_id = $1 and via = 'windsor' and jsonb_array_length(pending_requests) > 0`, [tenantId]),
  );
  for (const d of dests) {
    const log = new RequestLog();
    const still: { id: string; at: string }[] = [];
    let range: string | null = null;
    let failed: string | null = null;
    for (const req of d.pending_requests) {
      try {
        const r = (await action(log, key, account, "get_customer_match_upload_status", { request_id: req.id })) as Record<string, unknown> | string;
        const s = typeof r === "string" ? r : JSON.stringify(r);
        const status = (typeof r === "object" && r ? String(r.status ?? "") : "") || (s.match(/PROCESSING|PARTIAL_SUCCESS|SUCCESS|FAILED/)?.[0] ?? "");
        if (status === "PROCESSING" && Date.now() - new Date(req.at).getTime() < 26 * 3600e3) still.push(req);
        else if (status === "FAILED") failed = s.slice(0, 300);
        const mr = (typeof r === "object" && r ? (r.match_rate_range as string | undefined) : undefined) ?? s.match(/match_rate_range"?\s*[:=]\s*"?([A-Z_0-9-]+)/)?.[1];
        if (mr) range = mr;
      } catch {
        still.push(req);
      }
    }
    const mid = range ? rangeMidpoint(range) : null;
    await tx([tenantId], (q) =>
      q.q(
        `update sync_destinations set pending_requests = $2, match_rate_range = coalesce($3, match_rate_range), match_rate = coalesce($4, match_rate),
           status = case when $5::text is not null then 'error' else status end, last_error = coalesce($5, last_error) where id = $1`,
        [d.id, JSON.stringify(still), range, mid, failed ? `Google rejected the Windsor upload: ${failed}` : null],
      ),
    );
  }
}

/** "MATCH_RANGE_20_30" / "20-30%" → 0.25. Stored alongside the raw range label. */
export function rangeMidpoint(range: string): number | null {
  const nums = range.match(/\d+/g)?.map(Number) ?? [];
  if (!nums.length) return null;
  const lo = nums[0], hi = nums[1] ?? nums[0];
  return (lo + hi) / 200;
}
