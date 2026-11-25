import "server-only";
import crypto from "node:crypto";
import { z } from "zod";
import { tx } from "@/server/db";
import { bad } from "@/server/http";
import { normalizeEmail, normalizePhone } from "@/server/ingest/identity";
import { scheduleRollup } from "@/server/ingest/live";
import { checkReceipt, ensureSubject, ensureVisitorFeatures, noticeVersion, recordImportedConsent, writeReceipt } from "./subjects";

/**
 * Customer / contact CSV import — the "no tag ever" path into the audience layer.
 *
 * A row becomes: identity → visitor → identity_link → consent records → feature vector. That is
 * every table segmentation, activation, erasure and retention look at, so an imported customer is
 * segmentable and activatable on the day they are uploaded, with no tracking whatsoever.
 *
 * Consent is the whole point of the design here:
 *  - the mapping MUST include a marketing-consent column (the route refuses the import otherwise);
 *  - a row that does not grant it still imports, and is excluded from every ad upload by the same
 *    `has_marketing_consent` gate the sync path already applies — flagged, never silently included;
 *  - the batch declares a lawful basis and where the notice was given, and both are stored.
 */

export const MAX_ROWS = 10_000;
const CHUNK = 250;

const str = (max: number) =>
  z.union([z.string(), z.number()]).transform((v) => String(v).trim().slice(0, max)).optional().nullable();

export const CustomerRow = z
  .object({
    external_id: str(200),
    phone: str(40),
    email: str(254),
    name: str(120),
    city: str(80),
    region: str(80),
    pincode: str(12),
    product: str(120),
    source: str(60),
    marketing_consent: str(40),
    analytics_consent: str(40),
    lead_followup_consent: str(40),
    consent_at: str(40),
    first_seen: str(40),
  })
  .refine((r) => !!(r.phone || r.email), { message: "A contact needs a phone number or an email address", path: ["phone"] });
export type CustomerRowIn = z.input<typeof CustomerRow>;

export const YES = /^(y|yes|true|t|1|granted|given|opt[\s_-]?in|opted[\s_-]?in|subscribed|consented|allow(ed)?|agree(d)?)$/i;
export const NO = /^(n|no|false|f|0|denied|refused|opt[\s_-]?out|opted[\s_-]?out|unsubscribed|withdrawn|revoked|deny|disagree(d)?)$/i;

/** undefined means "the file did not say" — which is never read as a grant. */
export function parseConsentCell(v: string | null | undefined): boolean | undefined {
  const s = (v ?? "").trim();
  if (!s) return undefined;
  if (YES.test(s)) return true;
  if (NO.test(s)) return false;
  return undefined;
}

const parseDate = (v: string | null | undefined): Date | null => {
  if (!v) return null;
  const t = Date.parse(v);
  if (!Number.isFinite(t)) return null;
  // A consent date in the future, or from before the web existed, is a mapping mistake, not data.
  if (t > Date.now() + 864e5 || t < Date.parse("2000-01-01")) return null;
  return new Date(t);
};

export type CustomerResult = {
  index: number;
  result: "imported" | "merged" | "duplicate" | "invalid";
  /** the row grants marketing consent and can reach an ad platform */
  activatable?: boolean;
  /** the row said nothing about marketing consent (blank cell) rather than refusing */
  consentUnknown?: boolean;
  /** an existing live grant from the site's own banner was left alone */
  consentKept?: boolean;
  message?: string;
};

export type CustomerSummary = {
  received: number;
  imported: number;
  merged: number;
  duplicate: number;
  invalid: number;
  activatable: number;
  excludedNoConsent: number;
  consentUnknown: number;
  consentKeptExisting: number;
  /** distinct people — two rows with the same phone/email are one visitor */
  visitors: number;
};

export type ImportMeta = {
  lawfulBasis: "consent" | "legitimate_use";
  /** where the person was told what is collected; stored on the batch and on every consent record */
  consentSource: string;
  /** the field names the operator actually mapped — the consent column is checked against this */
  mapped?: string[];
  noticeVersion?: number;
  filename?: string;
  actor: string;
  dryRun?: boolean;
};

/**
 * Enforced here rather than only in the route, so no caller can import contacts whose consent state
 * would then have to be guessed at. Rows that say "no", and rows that say nothing, are both fine —
 * what is refused is not knowing which.
 */
export function requireConsentColumn(mapped: string[] | undefined) {
  if (!mapped || !mapped.includes("marketing_consent")) {
    throw bad(
      "Map a marketing-consent column before importing",
      "Every imported contact needs a recorded consent state. Pick the column that says whether they agreed to marketing — rows that say no, or say nothing, still import, they are just excluded from every ad upload.",
    );
  }
}

type Clean = {
  externalId: string;
  phone: string | null;
  email: string | null;
  name: string | null;
  city: string | null;
  region: string | null;
  pincode: string | null;
  product: string | null;
  source: string | null;
  marketing?: boolean;
  analytics?: boolean;
  leadFollowup?: boolean;
  consentAt: Date | null;
  firstSeen: Date | null;
};

/** Stable id from the row's own content, so re-uploading the same file is a no-op. */
export function customerRowId(r: Record<string, unknown>) {
  const k = ["phone", "email", "marketing_consent", "consent_at"].map((f) => String(r[f] ?? "").trim().toLowerCase()).join("|");
  return `cust_${crypto.createHash("sha1").update(k).digest("hex").slice(0, 20)}`;
}

function clean(r: z.output<typeof CustomerRow>): Clean | string {
  const phone = normalizePhone(r.phone ?? "");
  const email = normalizeEmail(r.email ?? "");
  if (r.phone && !phone && !email) return "That phone number isn't a valid mobile number";
  if (r.email && !email && !phone) return "That email address isn't valid";
  if (!phone && !email) return "A contact needs a valid phone number or email address";
  return {
    externalId: r.external_id || "",
    phone,
    email,
    name: r.name || null,
    city: r.city || null,
    region: r.region || null,
    pincode: (r.pincode ?? "").replace(/\D/g, "").slice(0, 10) || null,
    product: r.product || null,
    source: r.source || null,
    marketing: parseConsentCell(r.marketing_consent),
    analytics: parseConsentCell(r.analytics_consent),
    leadFollowup: parseConsentCell(r.lead_followup_consent),
    consentAt: parseDate(r.consent_at),
    firstSeen: parseDate(r.first_seen),
  };
}

export async function importCustomers(tenantId: string, rows: unknown[], meta: ImportMeta) {
  requireConsentColumn(meta.mapped);
  if (rows.length > MAX_ROWS) throw new Error(`At most ${MAX_ROWS} rows per import`);
  const results: CustomerResult[] = [];
  const people = new Set<string>();
  const seenIds = new Set<string>();

  const nv = meta.noticeVersion ?? (await tx([tenantId], (q) => noticeVersion(q, tenantId)));
  const consentSource = `import:${meta.consentSource}`.slice(0, 60);

  // Parse everything first (cheap, no DB), then write in bounded chunks so a 10k file is a few dozen
  // short transactions rather than one long one — PGlite serializes transactions.
  type Pending = { index: number; c: Clean };
  const pending: Pending[] = [];
  for (let i = 0; i < rows.length; i++) {
    const p = CustomerRow.safeParse(rows[i]);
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
    if (!c.externalId) c.externalId = customerRowId(rows[i] as Record<string, unknown>);
    if (seenIds.has(c.externalId)) {
      results.push({ index: i, result: "duplicate", message: "An identical row appeared earlier in this file" });
      continue;
    }
    seenIds.add(c.externalId);
    pending.push({ index: i, c });
  }

  for (let start = 0; start < pending.length; start += CHUNK) {
    const chunk = pending.slice(start, start + CHUNK);
    const out = await tx([tenantId], async (q) => {
      const rs: CustomerResult[] = [];
      for (const { index, c } of chunk) {
        const prior = await checkReceipt(q, tenantId, "customers", c.externalId);
        if (prior.seen) {
          rs.push({ index, result: "duplicate", message: "Already imported — re-uploading the same file changes nothing" });
          if (prior.ref) people.add(prior.ref);
          continue;
        }
        const subject = await ensureSubject(q, tenantId, { phone: c.phone, email: c.email }, "csv_import", c.firstSeen);
        if (!subject) {
          rs.push({ index, result: "invalid", message: "Could not resolve an identity for this row" });
          continue;
        }
        const merged = people.has(subject.anonId);
        people.add(subject.anonId);
        const consent = await recordImportedConsent(
          q, tenantId, subject.anonId,
          { marketing: c.marketing, analytics: c.analytics, lead_followup: c.leadFollowup },
          { noticeVersion: nv, source: consentSource, at: c.consentAt },
        );
        await ensureVisitorFeatures(q, tenantId, subject.anonId, { marketing: consent.marketingGranted, analytics: c.analytics === true }, {
          firstSeen: c.firstSeen, lastSeen: c.firstSeen, geoRegion: c.region, geoCity: c.city, firstSource: c.source ?? "import",
        });
        if (c.product) {
          await q.q(
            `update visitor_features set affinity = affinity || jsonb_build_object($3::text, 1),
                    top_affinity = coalesce(top_affinity, $3::text) where tenant_id = $1 and anon_id = $2`,
            [tenantId, subject.anonId, c.product],
          );
        }
        if (c.name || c.city || c.region || c.pincode) {
          // Attributes a CRM knows and the site never would; kept on the lead when one exists.
          await q.q(
            `update leads set name = coalesce(name, $3), city = coalesce(city, $4), region = coalesce(region, $5), pincode = coalesce(pincode, $6)
              where tenant_id = $1 and identity_id = $2`,
            [tenantId, subject.identityId, c.name, c.city, c.region, c.pincode],
          );
        }
        await writeReceipt(q, tenantId, "customers", c.externalId, "imported", subject.anonId);
        rs.push({
          index,
          result: merged || subject.linked ? "merged" : "imported",
          activatable: consent.marketingGranted,
          consentUnknown: c.marketing === undefined,
          consentKept: consent.keptExisting.includes("marketing"),
        });
      }
      return rs;
    });
    results.push(...out);
  }

  const count = (k: CustomerResult["result"]) => results.filter((r) => r.result === k).length;
  const summary: CustomerSummary = {
    received: rows.length,
    imported: count("imported"),
    merged: count("merged"),
    duplicate: count("duplicate"),
    invalid: count("invalid"),
    activatable: results.filter((r) => r.activatable).length,
    excludedNoConsent: results.filter((r) => (r.result === "imported" || r.result === "merged") && !r.activatable).length,
    consentUnknown: results.filter((r) => r.consentUnknown).length,
    consentKeptExisting: results.filter((r) => r.consentKept).length,
    visitors: people.size,
  };
  if (summary.imported || summary.merged) {
    await tx([tenantId], (q) =>
      q.q(
        `insert into import_batches (tenant_id, kind, source, filename, actor, lawful_basis, consent_source, notice_version, counts)
         values ($1,'customers','csv',$2,$3,$4,$5,$6,$7::jsonb)`,
        [tenantId, meta.filename ?? null, meta.actor, meta.lawfulBasis, meta.consentSource.slice(0, 200), nv,
          JSON.stringify({ ...summary, imported: summary.imported + summary.merged })],
      ),
    );
    scheduleRollup(tenantId);
  }
  return { summary, results: results.sort((a, b) => a.index - b.index) };
}

/**
 * Dry run: parse and normalise only, so the mapping UI can show what would happen before anything
 * is written. It deliberately does not touch the database, which also means it cannot tell an
 * already-imported row from a new one — the preview says "new or already imported".
 */
export function previewCustomers(rows: unknown[]) {
  const results: CustomerResult[] = [];
  const keys = new Set<string>();
  const people = new Set<string>();
  let activatable = 0;
  let unknown = 0;
  for (let i = 0; i < rows.length; i++) {
    const p = CustomerRow.safeParse(rows[i]);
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
    const id = c.externalId || customerRowId(rows[i] as Record<string, unknown>);
    if (keys.has(id)) {
      results.push({ index: i, result: "duplicate", message: "An identical row appeared earlier in this file" });
      continue;
    }
    keys.add(id);
    const person = c.phone ?? c.email!;
    const merged = people.has(person);
    people.add(person);
    if (c.marketing === true) activatable++;
    if (c.marketing === undefined) unknown++;
    results.push({ index: i, result: merged ? "merged" : "imported", activatable: c.marketing === true, consentUnknown: c.marketing === undefined });
  }
  const count = (k: CustomerResult["result"]) => results.filter((r) => r.result === k).length;
  const summary: CustomerSummary = {
    received: rows.length,
    imported: count("imported"),
    merged: count("merged"),
    duplicate: count("duplicate"),
    invalid: count("invalid"),
    activatable,
    excludedNoConsent: count("imported") + count("merged") - activatable,
    consentUnknown: unknown,
    consentKeptExisting: 0,
    visitors: people.size,
  };
  return { summary, results };
}
