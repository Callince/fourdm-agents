import "server-only";
import crypto from "node:crypto";
import { z } from "zod";
import { tx } from "@/server/db";
import { bad } from "@/server/http";
import { normalizeEmail, normalizePhone } from "@/server/ingest/identity";
import { createLeadSafe, type LeadOutcome } from "@/server/ingest/leads";
import { checkReceipt, ensureSubject, ensureVisitorFeatures, noticeVersion, recordImportedConsent, writeReceipt } from "./subjects";

/**
 * Leads CSV import. Rows go through the same `createLead` intake the web form and the WhatsApp/IVR
 * webhooks use, so they are scored, deduped and routed identically — this is not a second pipeline.
 *
 * Historical rows (a created_at older than two days) are backdated afterwards and have their SLA
 * clock cleared: a lead that was enquired about last March must not appear in today's SLA breach
 * count. They are still assigned to a dealer, because outcome matching and the dealer leaderboard
 * both key off the assignment — the import UI says so before you upload.
 */

export const MAX_ROWS = 5_000;
export const HISTORICAL_AFTER_MS = 2 * 864e5;

const str = (max: number) =>
  z.union([z.string(), z.number()]).transform((v) => String(v).trim().slice(0, max)).optional().nullable();

export const LeadRow = z
  .object({
    external_id: str(200),
    name: str(120),
    phone: str(40),
    email: str(254),
    model: str(120),
    city: str(80),
    region: str(80),
    pincode: str(12),
    source: str(40),
    message: str(2000),
    created_at: str(40),
    lead_followup_consent: str(40),
    marketing_consent: str(40),
    utm_source: str(80),
    utm_campaign: str(120),
  })
  .refine((r) => !!(r.phone || r.email), { message: "A lead needs a phone number or an email address", path: ["phone"] });
export type LeadRowIn = z.input<typeof LeadRow>;

const YES = /^(y|yes|true|t|1|granted|given|opt[\s_-]?in|opted[\s_-]?in|consented|allow(ed)?|agree(d)?)$/i;
const NO = /^(n|no|false|f|0|denied|refused|opt[\s_-]?out|opted[\s_-]?out|withdrawn|revoked|deny)$/i;
const cell = (v: string | null | undefined): boolean | undefined => {
  const s = (v ?? "").trim();
  return !s ? undefined : YES.test(s) ? true : NO.test(s) ? false : undefined;
};

const parseDate = (v: string | null | undefined): Date | null => {
  if (!v) return null;
  const t = Date.parse(v);
  if (!Number.isFinite(t) || t > Date.now() + 864e5 || t < Date.parse("2000-01-01")) return null;
  return new Date(t);
};

export function leadRowId(r: Record<string, unknown>) {
  const k = ["phone", "email", "model", "created_at", "message"].map((f) => String(r[f] ?? "").trim().toLowerCase()).join("|");
  return `lead_${crypto.createHash("sha1").update(k).digest("hex").slice(0, 20)}`;
}

export type LeadImportResult = {
  index: number;
  result: "created" | "repeat" | "duplicate" | "invalid" | "failed";
  leadId?: string | null;
  band?: string | null;
  dealer?: string | null;
  historical?: boolean;
  message?: string;
};

export type LeadImportSummary = {
  received: number; created: number; repeat: number; duplicate: number; invalid: number; failed: number;
  historical: number; withFollowupConsent: number; withoutFollowupConsent: number;
};

export type LeadImportMeta = { lawfulBasis: "consent" | "legitimate_use"; consentSource: string; mapped?: string[]; filename?: string; actor: string };

/** A dealer is going to phone these people; the import will not proceed without knowing whether they agreed. */
export function requireFollowupColumn(mapped: string[] | undefined) {
  if (!mapped || !mapped.includes("lead_followup_consent")) {
    throw bad(
      "Map a follow-up consent column before importing",
      "A dealer is going to phone these people. Pick the column that says whether they agreed to be contacted — rows that say no still import and still score, they are just recorded as not having agreed.",
    );
  }
}

type Clean = {
  externalId: string; name: string | null; phone: string | null; email: string | null; model: string | null;
  city: string | null; region: string | null; pincode: string | null; source: string; message: string | null;
  createdAt: Date | null; followup?: boolean; marketing?: boolean; utm: Record<string, string | null>;
};

function clean(r: z.output<typeof LeadRow>): Clean | string {
  const phone = normalizePhone(r.phone ?? "");
  const email = normalizeEmail(r.email ?? "");
  if (r.phone && !phone && !email) return "That phone number isn't a valid mobile number";
  if (r.email && !email && !phone) return "That email address isn't valid";
  if (!phone && !email) return "A lead needs a valid phone number or email address";
  if (r.created_at && !parseDate(r.created_at)) return "created_at isn't a date we can read";
  return {
    externalId: r.external_id || "",
    name: r.name || null, phone, email, model: r.model || null, city: r.city || null, region: r.region || null,
    pincode: (r.pincode ?? "").replace(/\D/g, "").slice(0, 10) || null,
    source: (r.source || "csv_import").slice(0, 40), message: r.message || null,
    createdAt: parseDate(r.created_at),
    followup: cell(r.lead_followup_consent),
    marketing: cell(r.marketing_consent),
    utm: { utm_source: r.utm_source || "import", utm_campaign: r.utm_campaign || null },
  };
}

export function previewLeads(rows: unknown[]) {
  const results: LeadImportResult[] = [];
  const keys = new Set<string>();
  let historical = 0;
  let withConsent = 0;
  for (let i = 0; i < rows.length; i++) {
    const p = LeadRow.safeParse(rows[i]);
    if (!p.success) {
      const iss = p.error.issues[0];
      results.push({ index: i, result: "invalid", message: `${iss.path.join(".") || "row"}: ${iss.message}` });
      continue;
    }
    const c = clean(p.data);
    if (typeof c === "string") {
      results.push({ index: i, result: "invalid", message: c });
      continue;
    }
    const id = c.externalId || leadRowId(rows[i] as Record<string, unknown>);
    if (keys.has(id)) {
      results.push({ index: i, result: "duplicate", message: "An identical row appeared earlier in this file" });
      continue;
    }
    keys.add(id);
    const isHistorical = !!c.createdAt && Date.now() - c.createdAt.getTime() > HISTORICAL_AFTER_MS;
    if (isHistorical) historical++;
    if (c.followup === true) withConsent++;
    results.push({ index: i, result: "created", historical: isHistorical });
  }
  const count = (k: LeadImportResult["result"]) => results.filter((r) => r.result === k).length;
  const summary: LeadImportSummary = {
    received: rows.length, created: count("created"), repeat: 0, duplicate: count("duplicate"), invalid: count("invalid"),
    failed: 0, historical, withFollowupConsent: withConsent, withoutFollowupConsent: count("created") - withConsent,
  };
  return { summary, results };
}

export async function importLeads(tenantId: string, rows: unknown[], meta: LeadImportMeta) {
  requireFollowupColumn(meta.mapped);
  if (rows.length > MAX_ROWS) throw new Error(`At most ${MAX_ROWS} rows per import`);
  const results: LeadImportResult[] = [];
  const nv = await tx([tenantId], (q) => noticeVersion(q, tenantId));
  const consentSource = `import:${meta.consentSource}`.slice(0, 60);
  const seen = new Set<string>();

  for (let i = 0; i < rows.length; i++) {
    const p = LeadRow.safeParse(rows[i]);
    if (!p.success) {
      const iss = p.error.issues[0];
      results.push({ index: i, result: "invalid", message: `${iss.path.join(".") || "row"}: ${iss.message}` });
      continue;
    }
    const c = clean(p.data);
    if (typeof c === "string") {
      results.push({ index: i, result: "invalid", message: c });
      continue;
    }
    if (!c.externalId) c.externalId = leadRowId(rows[i] as Record<string, unknown>);
    if (seen.has(c.externalId)) {
      results.push({ index: i, result: "duplicate", message: "An identical row appeared earlier in this file" });
      continue;
    }
    seen.add(c.externalId);

    // Claim the row and give the person a visitor + identity link before the intake runs, so the
    // lead lands on the same subject an earlier customer import may already have created.
    const claim = await tx([tenantId], async (q) => {
      const prior = await checkReceipt(q, tenantId, "leads", c.externalId);
      if (prior.seen) return { dup: prior.ref };
      const subject = await ensureSubject(q, tenantId, { phone: c.phone, email: c.email }, "csv_lead_import", c.createdAt);
      if (!subject) return { bad: "Could not resolve an identity for this row" };
      if (c.marketing !== undefined) {
        const r = await recordImportedConsent(q, tenantId, subject.anonId, { marketing: c.marketing }, { noticeVersion: nv, source: consentSource, at: c.createdAt });
        await ensureVisitorFeatures(q, tenantId, subject.anonId, { marketing: r.marketingGranted, analytics: false }, {
          firstSeen: c.createdAt, lastSeen: c.createdAt, geoRegion: c.region, geoCity: c.city, firstSource: "import",
        });
      }
      return { anonId: subject.anonId };
    });
    if ("dup" in claim) {
      results.push({ index: i, result: "duplicate", leadId: claim.dup, message: "Already imported — re-uploading the same file changes nothing" });
      continue;
    }
    if ("bad" in claim) {
      results.push({ index: i, result: "invalid", message: claim.bad });
      continue;
    }

    // Outside any transaction: the intake scores and routes, and schedules its own model re-score.
    const outcome: LeadOutcome = await createLeadSafe(
      tenantId,
      {
        anonId: claim.anonId, name: c.name ?? undefined, phone: c.phone ?? undefined, email: c.email ?? undefined,
        city: c.city ?? undefined, region: c.region ?? undefined, pincode: c.pincode ?? undefined,
        productInterest: c.model ?? undefined, message: c.message ?? undefined, source: c.source, utm: c.utm,
        consentLeadFollowup: c.followup,
      },
      20_000,
    );
    if (outcome.status !== "created") {
      results.push({ index: i, result: "failed", message: outcome.status === "processing" ? "Still being scored — it will appear in Leads shortly" : outcome.message });
      await tx([tenantId], (q) => writeReceipt(q, tenantId, "leads", c.externalId, outcome.status, null)).catch(() => {});
      continue;
    }

    const historical = !!c.createdAt && Date.now() - c.createdAt.getTime() > HISTORICAL_AFTER_MS;
    await tx([tenantId], async (q) => {
      if (c.createdAt) {
        await q.q(
          // Backdate so festival timing and time-to-close read the real enquiry date; clear the SLA
          // clock so a year-old import is not reported as a breach today.
          `update leads set created_at = least(created_at, $3::timestamptz), last_enquiry_at = least(coalesce(last_enquiry_at, created_at), $3::timestamptz),
                  sla_due_at = case when $4 then null else sla_due_at end
            where tenant_id = $1 and id = $2`,
          [tenantId, outcome.lead.id, c.createdAt.toISOString(), historical],
        );
      }
      await writeReceipt(q, tenantId, "leads", c.externalId, "created", outcome.lead.id);
    });
    results.push({ index: i, result: "created", leadId: outcome.lead.id, band: outcome.lead.band, dealer: outcome.lead.dealerName, historical });
  }

  const count = (k: LeadImportResult["result"]) => results.filter((r) => r.result === k).length;
  const created = count("created");
  const withConsent = results.filter((r, i) => r.result === "created" && cell((rows[i] as { lead_followup_consent?: string })?.lead_followup_consent) === true).length;
  const summary: LeadImportSummary = {
    received: rows.length, created, repeat: count("repeat"), duplicate: count("duplicate"), invalid: count("invalid"),
    failed: count("failed"), historical: results.filter((r) => r.historical).length,
    withFollowupConsent: withConsent, withoutFollowupConsent: created - withConsent,
  };
  if (created) {
    await tx([tenantId], (q) =>
      q.q(
        `insert into import_batches (tenant_id, kind, source, filename, actor, lawful_basis, consent_source, notice_version, counts)
         values ($1,'leads','csv',$2,$3,$4,$5,$6,$7::jsonb)`,
        [tenantId, meta.filename ?? null, meta.actor, meta.lawfulBasis, meta.consentSource.slice(0, 200), nv, JSON.stringify({ ...summary, imported: created })],
      ),
    );
  }
  return { summary, results };
}
