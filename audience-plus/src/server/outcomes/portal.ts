import "server-only";
import crypto from "node:crypto";
import { sys, tx, type Q } from "@/server/db";
import { openForTenant, sealForTenant } from "@/server/vault";
import { recordOutcome } from "@/server/leads/outcomes";
import { LeadOpError, updateLead } from "@/server/leads/ops";
import { tenantTz } from "@/server/leads/routing";
import { getOutcomeSettings, type OutcomeSettings } from "./settings";

/**
 * Dealer close-out link — /d/<token>. No login: possession of the link is the credential, so
 *  - the token is 24 random bytes (192 bits); only its SHA-256 is used for lookup,
 *  - it is bound to exactly one dealer of one tenant, expires, and can be revoked or rotated,
 *  - the page shows only that dealer's open leads, names masked to "First L.", no phone/email,
 *  - every write needs a short-lived, single-use nonce (HMAC over the token id, keyed with the
 *    tenant's server-side secret) sent in a custom header — a cross-site form can't forge it,
 *    and a CORS preflight for the header is never answered,
 *  - writes go through recordOutcome / updateLead with actor "dealer:<name>" and a lead_event.
 */

export const TOKEN_RE = /^dp_[A-Za-z0-9_-]{32}$/;
const NONCE_TTL_MS = 2 * 3600_000;
const OPEN = ["assigned", "contacted", "visit_scheduled", "negotiation"] as const;
const RANK: Record<string, number> = { new: 0, assigned: 1, contacted: 2, visit_scheduled: 3, negotiation: 4 };
const UNDO_WINDOW_MIN = 15;

export const tokenHash = (t: string) => crypto.createHash("sha256").update(t).digest("hex");
export const newToken = () => `dp_${crypto.randomBytes(24).toString("base64url")}`;

export function portalUrl(origin: string, token: string) {
  return `${origin.replace(/\/$/, "")}/d/${token}`;
}

export function shareText(brand: string, dealer: string, link: string, overdue?: number) {
  const ask = overdue && overdue > 0 ? `${overdue} lead${overdue > 1 ? "s" : ""} still need${overdue > 1 ? "" : "s"} an update.` : "Please keep your leads updated.";
  return `Hi ${dealer}, ${ask} Mark each one Won / Lost / Contacted in 2 taps — no login needed:\n${link}\n\n(${brand} lead updates · कृपया अपडेट करें)`;
}
export const waUrl = (text: string, phone?: string | null) => {
  const p = (phone ?? "").replace(/\D/g, "");
  return `https://wa.me/${p.length >= 10 ? p : ""}?text=${encodeURIComponent(text)}`;
};

// ───────────── token admin (inside the caller's tx) ─────────────

export type TokenInfo = { id: string; createdAt: Date; expiresAt: Date; lastUsedAt: Date | null; useCount: number; updateCount: number; createdBy: string | null; link: string | null };

async function unseal(q: Q, tenantId: string, sealed: string, v: number): Promise<string | null> {
  try {
    return (await openForTenant<{ t: string }>(q, tenantId, sealed, v)).t;
  } catch {
    return null;
  }
}

/** Every dealer with its current (unrevoked, unexpired) link, if any. */
export async function listPortalTokens(q: Q, tenantId: string, origin: string) {
  const rows = await q.q<{
    dealer_id: string; name: string; city: string; region: string | null; phone: string | null; active: boolean;
    id: string | null; created_at: Date | null; expires_at: Date | null; last_used_at: Date | null; use_count: number | null; update_count: number | null;
    created_by: string | null; token_sealed: string | null; key_version: number | null;
  }>(
    `select d.id dealer_id, d.name, d.city, d.region, d.phone, d.active, t.id, t.created_at, t.expires_at, t.last_used_at, t.use_count, t.update_count, t.created_by, t.token_sealed, t.key_version
       from dealers d
       left join lateral (
         select * from dealer_portal_tokens t where t.tenant_id = d.tenant_id and t.dealer_id = d.id and t.revoked_at is null and t.expires_at > now()
          order by t.created_at desc limit 1
       ) t on true
      where d.tenant_id = $1 order by d.active desc, d.city, d.name`,
    [tenantId],
  );
  const out = [];
  for (const r of rows) {
    const tok = r.id && r.token_sealed ? await unseal(q, tenantId, r.token_sealed, r.key_version!) : null;
    out.push({
      dealerId: r.dealer_id, name: r.name, city: r.city, region: r.region, phone: r.phone, active: r.active,
      token: r.id
        ? { id: r.id, createdAt: r.created_at!, expiresAt: r.expires_at!, lastUsedAt: r.last_used_at, useCount: r.use_count ?? 0, updateCount: r.update_count ?? 0, createdBy: r.created_by, link: tok ? portalUrl(origin, tok) : null } satisfies TokenInfo
        : null,
    });
  }
  return out;
}

/** Revoke whatever link the dealer has and issue a fresh one. Returns the clear token once (also sealed for re-copy). */
export async function issuePortalToken(q: Q, tenantId: string, dealerId: string, opts: { ttlDays: number; actor: string }) {
  const d = await q.one<{ id: string; name: string; phone: string | null; active: boolean }>(`select id, name, phone, active from dealers where tenant_id = $1 and id = $2`, [tenantId, dealerId]);
  if (!d) return null;
  const revoked = await q.q(`update dealer_portal_tokens set revoked_at = now(), revoked_by = $3 where tenant_id = $1 and dealer_id = $2 and revoked_at is null returning id`, [tenantId, dealerId, `${opts.actor} (rotated)`]);
  const token = newToken();
  const sealed = await sealForTenant(q, tenantId, { t: token });
  const row = await q.one<{ id: string; expires_at: Date }>(
    `insert into dealer_portal_tokens (tenant_id, dealer_id, token_hash, token_sealed, key_version, created_by, expires_at)
     values ($1,$2,$3,$4,$5,$6, now() + make_interval(days => $7)) returning id, expires_at`,
    [tenantId, dealerId, tokenHash(token), sealed.ciphertext, sealed.keyVersion, opts.actor, opts.ttlDays],
  );
  return { dealer: d, token, tokenId: row!.id, expiresAt: row!.expires_at, rotated: revoked.length > 0 };
}

export async function revokePortalTokens(q: Q, tenantId: string, dealerId: string, actor: string) {
  const r = await q.q(`update dealer_portal_tokens set revoked_at = now(), revoked_by = $3 where tenant_id = $1 and dealer_id = $2 and revoked_at is null returning id`, [tenantId, dealerId, actor]);
  return r.length;
}

// ───────────── resolution (public path) ─────────────

export type PortalCtx = {
  tokenId: string; tenantId: string; dealerId: string; dealerName: string; brand: string; accent: string | null;
  nonceKey: string; settings: OutcomeSettings;
};

export class PortalError extends Error {
  constructor(public status: number, public code: "invalid" | "expired" | "revoked" | "inactive" | "stale_nonce" | "bad_request" | "not_found" | "conflict", message: string, public brand?: string) {
    super(message);
  }
}

/** Token → tenant + dealer. The token row and tenant are bootstrap data (read like a session); the rest under RLS. */
export async function resolvePortal(token: string): Promise<PortalCtx> {
  if (!TOKEN_RE.test(token)) throw new PortalError(404, "invalid", "This link isn't valid.");
  const t = await sys<{ id: string; tenant_id: string; dealer_id: string; expires_at: Date; revoked_at: Date | null; brand: string; settings: Record<string, unknown> | null; webhook_secret: string }>(
    `select t.id, t.tenant_id, t.dealer_id, t.expires_at, t.revoked_at, tn.name brand, tn.settings, tn.webhook_secret
       from dealer_portal_tokens t join tenants tn on tn.id = t.tenant_id where t.token_hash = $1`,
    [tokenHash(token)],
  );
  const r = t[0];
  if (!r) throw new PortalError(404, "invalid", "This link isn't valid.");
  if (r.revoked_at) throw new PortalError(410, "revoked", "This link was replaced or switched off.", r.brand);
  if (new Date(r.expires_at).getTime() <= Date.now()) throw new PortalError(410, "expired", "This link has expired.", r.brand);
  return tx([r.tenant_id], async (q) => {
    const d = await q.one<{ name: string; active: boolean }>(`select name, active from dealers where tenant_id = $1 and id = $2`, [r.tenant_id, r.dealer_id]);
    if (!d || !d.active) throw new PortalError(403, "inactive", "This dealer account is inactive.", r.brand);
    const settings = await getOutcomeSettings(q, r.tenant_id);
    const s = (r.settings ?? {}) as { brandColor?: unknown; brand_color?: unknown };
    const accent = [s.brandColor, s.brand_color].find((c): c is string => typeof c === "string" && /^#[0-9a-f]{6}$/i.test(c)) ?? null;
    return { tokenId: r.id, tenantId: r.tenant_id, dealerId: r.dealer_id, dealerName: d.name, brand: r.brand, accent, nonceKey: r.webhook_secret, settings };
  });
}

// ───────────── nonces ─────────────

const g = globalThis as unknown as { __apPortalNonces?: Map<string, number> };
const used = (g.__apPortalNonces ??= new Map());

export function issueNonce(ctx: Pick<PortalCtx, "tokenId" | "nonceKey">, now = Date.now()) {
  const payload = `${ctx.tokenId}.${now + NONCE_TTL_MS}.${crypto.randomBytes(9).toString("base64url")}`;
  const sig = crypto.createHmac("sha256", ctx.nonceKey).update(`portal-nonce|${payload}`).digest("base64url");
  return `${Buffer.from(payload).toString("base64url")}.${sig}`;
}

/** Valid = signed for this token, unexpired, never used before. Consumes it. */
export function consumeNonce(ctx: Pick<PortalCtx, "tokenId" | "nonceKey">, nonce: string | null | undefined, now = Date.now()): boolean {
  if (!nonce || nonce.length > 300) return false;
  const [p64, sig] = nonce.split(".");
  if (!p64 || !sig) return false;
  const payload = Buffer.from(p64, "base64url").toString("utf8");
  const want = crypto.createHmac("sha256", ctx.nonceKey).update(`portal-nonce|${payload}`).digest();
  const got = Buffer.from(sig, "base64url");
  if (want.length !== got.length || !crypto.timingSafeEqual(want, got)) return false;
  const [tid, exp] = payload.split(".");
  if (tid !== ctx.tokenId || !(Number(exp) > now)) return false;
  if (used.has(sig)) return false;
  if (used.size > 20_000) for (const [k, e] of used) if (e < now) used.delete(k);
  used.set(sig, Number(exp));
  return true;
}

// ───────────── view ─────────────

export const maskName = (n: string | null) => {
  const parts = (n ?? "").trim().split(/\s+/).filter(Boolean);
  if (!parts.length) return "Customer";
  const first = parts[0].slice(0, 20);
  return parts.length > 1 ? `${first} ${parts[parts.length - 1][0].toUpperCase()}.` : first;
};

export type PortalLead = {
  id: string; name: string; product: string | null; city: string | null; status: string; createdAt: string; ageDays: number;
  sla: "overdue" | "due" | "met" | "none"; slaDueAt: string | null; needsCloseOut: boolean;
};

export async function portalView(ctx: PortalCtx) {
  const now = Date.now();
  const data = await tx([ctx.tenantId], async (q) => {
    await q.q(`update dealer_portal_tokens set last_used_at = now(), use_count = use_count + 1 where tenant_id = $1 and id = $2`, [ctx.tenantId, ctx.tokenId]);
    const leads = await q.q<{ id: string; name: string | null; product_interest: string | null; city: string | null; status: string; created_at: Date; sla_due_at: Date | null; first_contact_at: Date | null }>(
      `select id, name, product_interest, city, status, created_at, sla_due_at, first_contact_at from leads
        where tenant_id = $1 and dealer_id = $2 and status = any($3::text[])
        order by (status = 'assigned' and first_contact_at is null and sla_due_at < now()) desc, created_at asc limit 300`,
      [ctx.tenantId, ctx.dealerId, OPEN],
    );
    const recent = await q.q<{ id: string; name: string | null; product_interest: string | null; converted: boolean; price_band: string | null; lost_reason: string | null; delivered_on: string | null; recorded_at: Date; recorded_by: string | null }>(
      `select l.id, l.name, l.product_interest, o.converted, o.price_band, o.lost_reason, o.delivered_on::text, o.recorded_at, o.recorded_by
         from deal_outcomes o join leads l on l.id = o.lead_id
        where o.tenant_id = $1 and l.dealer_id = $2 and o.recorded_at > now() - interval '14 days'
        order by o.recorded_at desc limit 30`,
      [ctx.tenantId, ctx.dealerId],
    );
    const tz = await tenantTz(q, ctx.tenantId);
    const month = await q.one<{ n: number }>(
      `select count(*)::int n from deal_outcomes o join leads l on l.id = o.lead_id
        where o.tenant_id = $1 and l.dealer_id = $2 and o.recorded_at >= date_trunc('month', now() at time zone $3) at time zone $3`,
      [ctx.tenantId, ctx.dealerId, tz],
    );
    return { leads, recent, month: month?.n ?? 0 };
  });
  const closeAfter = ctx.settings.coverageDays;
  const leads: PortalLead[] = data.leads.map((l) => {
    const age = (now - new Date(l.created_at).getTime()) / 864e5;
    const sla: PortalLead["sla"] = l.first_contact_at
      ? "met"
      : l.sla_due_at ? (new Date(l.sla_due_at).getTime() < now ? "overdue" : "due") : "none";
    return {
      id: l.id, name: maskName(l.name), product: l.product_interest, city: l.city, status: l.status,
      createdAt: new Date(l.created_at).toISOString(), ageDays: Math.floor(age), sla, slaDueAt: l.sla_due_at ? new Date(l.sla_due_at).toISOString() : null,
      needsCloseOut: age >= closeAfter,
    };
  });
  const mine = `dealer:${ctx.dealerName}`;
  return {
    brand: ctx.brand,
    accent: ctx.accent,
    dealer: ctx.dealerName,
    closeOutDays: closeAfter,
    priceBands: ctx.settings.priceBands.map((b) => b.label),
    lostReasons: ctx.settings.lostReasons,
    leads,
    recent: data.recent.map((r) => ({
      id: r.id, name: maskName(r.name), product: r.product_interest, converted: r.converted, priceBand: r.price_band, lostReason: r.lost_reason,
      deliveredOn: r.delivered_on, recordedAt: new Date(r.recorded_at).toISOString(),
      canUndo: r.recorded_by === mine && now - new Date(r.recorded_at).getTime() < UNDO_WINDOW_MIN * 60_000,
    })),
    counts: { open: leads.length, needsCloseOut: leads.filter((l) => l.needsCloseOut).length, slaOverdue: leads.filter((l) => l.sla === "overdue").length, closedThisMonth: data.month },
    nonce: issueNonce(ctx),
    serverTime: new Date(now).toISOString(),
  };
}

// ───────────── updates ─────────────

export type PortalAction =
  | { action: "contacted" | "visit_scheduled"; leadId: string }
  | { action: "won"; leadId: string; priceBand: string; deliveredOn?: string | null }
  | { action: "lost"; leadId: string; lostReason: string }
  | { action: "delivered"; leadId: string; deliveredOn: string }
  | { action: "undo"; leadId: string };

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
function checkDate(d: string | null | undefined) {
  if (!d) return null;
  if (!DATE_RE.test(d) || Number.isNaN(Date.parse(d))) throw new PortalError(400, "bad_request", "Delivery date isn't a valid date.");
  const t = Date.parse(d);
  if (t > Date.now() + 864e5 || t < Date.now() - 400 * 864e5) throw new PortalError(400, "bad_request", "Delivery date must be within the last year and not in the future.");
  return d;
}

export async function portalUpdate(ctx: PortalCtx, a: PortalAction) {
  const actor = `dealer:${ctx.dealerName}`;
  const lead = await tx([ctx.tenantId], (q) =>
    q.one<{ id: string; status: string; dealer_id: string | null }>(`select id, status, dealer_id from leads where tenant_id = $1 and id = $2`, [ctx.tenantId, a.leadId]),
  );
  // A lead that isn't (or no longer is) this dealer's looks exactly like one that doesn't exist.
  if (!lead || lead.dealer_id !== ctx.dealerId) throw new PortalError(404, "not_found", "This lead isn't assigned to you any more.");
  const event = (detail: Record<string, unknown>) =>
    tx([ctx.tenantId], async (q) => {
      await q.q(`insert into lead_events (tenant_id, lead_id, kind, detail, actor) values ($1,$2,'dealer_portal',$3,$4)`, [ctx.tenantId, a.leadId, JSON.stringify({ channel: "dealer_link", tokenId: ctx.tokenId, ...detail }), actor]);
      await q.q(`update dealer_portal_tokens set update_count = update_count + 1, last_used_at = now() where tenant_id = $1 and id = $2`, [ctx.tenantId, ctx.tokenId]);
    });

  if (a.action === "contacted" || a.action === "visit_scheduled") {
    if (!(OPEN as readonly string[]).includes(lead.status)) throw new PortalError(409, "conflict", "This lead is already closed.");
    if ((RANK[lead.status] ?? 0) >= RANK[a.action]) {
      await event({ action: a.action, noop: true, status: lead.status });
      return { ok: true, status: lead.status, changed: false };
    }
    try {
      await tx([ctx.tenantId], (q) => updateLead(q, ctx.tenantId, a.leadId, { status: a.action as "contacted" | "visit_scheduled" }, actor));
    } catch (e) {
      if (e instanceof LeadOpError) throw new PortalError(409, "conflict", e.message);
      throw e;
    }
    await event({ action: a.action, from: lead.status });
    return { ok: true, status: a.action, changed: true };
  }

  if (a.action === "won" || a.action === "lost") {
    if (!(OPEN as readonly string[]).includes(lead.status)) throw new PortalError(409, "conflict", "This lead is already closed.");
    let deliveredOn: string | null = null;
    if (a.action === "won") {
      if (!ctx.settings.priceBands.some((b) => b.label === a.priceBand)) throw new PortalError(400, "bad_request", "Pick one of the price bands.");
      deliveredOn = checkDate(a.deliveredOn);
    } else if (!ctx.settings.lostReasons.includes(a.lostReason)) throw new PortalError(400, "bad_request", "Pick one of the reasons.");
    const r = await recordOutcome(
      ctx.tenantId, a.leadId,
      a.action === "won" ? { converted: true, priceBand: a.priceBand, note: deliveredOn ? `Delivered on ${deliveredOn}` : null } : { converted: false, lostReason: a.lostReason },
      actor,
    );
    if (!r) throw new PortalError(404, "not_found", "This lead isn't assigned to you any more.");
    if (deliveredOn) await tx([ctx.tenantId], (q) => q.q(`update deal_outcomes set delivered_on = $3 where tenant_id = $1 and lead_id = $2`, [ctx.tenantId, a.leadId, deliveredOn]));
    await event({ action: a.action, from: lead.status, priceBand: a.action === "won" ? a.priceBand : null, lostReason: a.action === "lost" ? a.lostReason : null, deliveredOn });
    return { ok: true, status: a.action, changed: true, retrain: r.retrain, outcomes: r.outcomes };
  }

  if (a.action === "delivered") {
    const d = checkDate(a.deliveredOn);
    const r = await tx([ctx.tenantId], (q) =>
      q.q(`update deal_outcomes set delivered_on = $3 where tenant_id = $1 and lead_id = $2 and converted returning lead_id`, [ctx.tenantId, a.leadId, d]),
    );
    if (!r.length) throw new PortalError(409, "conflict", "Only a won lead can have a delivery date.");
    await event({ action: "delivered", deliveredOn: d });
    return { ok: true, status: lead.status, changed: true };
  }

  // undo — only the dealer's own outcome, within a short window (fat-finger protection for 2-tap close-outs).
  const o = await tx([ctx.tenantId], (q) =>
    q.one<{ recorded_by: string | null; recorded_at: Date }>(`select recorded_by, recorded_at from deal_outcomes where tenant_id = $1 and lead_id = $2`, [ctx.tenantId, a.leadId]),
  );
  if (!o || o.recorded_by !== actor || Date.now() - new Date(o.recorded_at).getTime() > UNDO_WINDOW_MIN * 60_000)
    throw new PortalError(409, "conflict", `Only your own update from the last ${UNDO_WINDOW_MIN} minutes can be undone.`);
  const prev = await tx([ctx.tenantId], (q) =>
    q.one<{ from: string | null }>(`select detail->>'from' "from" from lead_events where tenant_id = $1 and lead_id = $2 and kind = 'outcome' order by created_at desc, id desc limit 1`, [ctx.tenantId, a.leadId]),
  );
  const back = prev?.from && (OPEN as readonly string[]).includes(prev.from) ? prev.from : "contacted";
  await tx([ctx.tenantId], (q) => updateLead(q, ctx.tenantId, a.leadId, { status: back as "contacted" }, actor));
  await event({ action: "undo", to: back });
  return { ok: true, status: back, changed: true };
}
