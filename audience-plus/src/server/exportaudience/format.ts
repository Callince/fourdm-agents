import "server-only";
import crypto from "node:crypto";
import { assertHashedOnly, type HashedRow } from "@/server/adsync/identifiers";

/**
 * Exact file shapes for the two manual-upload routes.
 *
 * Google Ads — Customer Match data file (support.google.com/google-ads/answer/7659867):
 *   column headers must use the exact English names "Email" and "Phone"; pre-hashed values are
 *   accepted as hex SHA-256; the hashed phone must be the E.164 form *including* the plus sign;
 *   the file must be ASCII/UTF-8 (UTF-16 is rejected).  → header "Email,Phone".
 *
 * Meta — customer list for a Custom Audience (developers.facebook.com customer-file audiences):
 *   pre-hashed SHA-256 is accepted as lowercase hex; the phone is normalised to digits with the
 *   country code and NO plus sign. Ads Manager asks you to map each column to an identifier, so the
 *   header only has to be recognisable — we emit Meta's own lowercase identifier keys "email","phone".
 *
 * The phone hash therefore DIFFERS between the two platforms for the same person
 * (Google hashes "+919876543210", Meta hashes "919876543210") — the files are not interchangeable.
 * Both hashes come from `hashIdentity(row, platform)` in adsync/identifiers.ts; nothing is re-implemented here.
 */

export type ExportPlatform = "google_ads" | "meta";

export const PLATFORM_META: Record<ExportPlatform, { label: string; short: string; header: string; fileSlug: string; phoneForm: string; verified: string; check: string | null }> = {
  google_ads: {
    label: "Google Ads Customer Match",
    short: "Google Ads",
    header: "Email,Phone",
    fileSlug: "google-customer-match",
    phoneForm: 'E.164 with the plus sign — SHA-256 of "+919876543210"',
    verified:
      'Verified against Google’s "Format your customer data file": the header names must be the exact English words Email and Phone, self-hashing with lowercase hex SHA-256 is explicitly supported, and the file must be ASCII or UTF-8 (never UTF-16, never a BOM).',
    check: null,
  },
  meta: {
    label: "Meta Custom Audience",
    short: "Meta",
    header: "email,phone",
    fileSlug: "meta-custom-audience",
    phoneForm: 'digits with the country code, no plus sign — SHA-256 of "919876543210"',
    verified:
      "Verified: Meta matches the SHA-256 of a trimmed, lowercase email and of phone digits with the country code and no plus sign, accepts a CSV with a header row in the first line, and needs email or phone as the main identifier.",
    check:
      "Meta’s uploader maps columns from your header row and then asks you to confirm each one, so treat the header text as a starting point — check the column names your own Ads Manager offers and map email → Email, phone → Phone.",
  },
};

export const MAX_ROWS = 10_000_000;
export const PART_ROWS = 1_000_000;
export const LINK_TTL_MS = 30 * 60_000;

/**
 * Bytes of one CSV part: a header row and nothing else, CRLF line endings, plain UTF-8, no BOM.
 * (Google accepts ASCII or UTF-8 but NOT UTF-16, and a BOM is what usually breaks an upload.)
 */
export function csvBytes(platform: ExportPlatform, rows: HashedRow[]): Buffer {
  assertHashedOnly(rows); // last line of defence, before a single byte is written
  const out: string[] = [PLATFORM_META[platform].header];
  for (const r of rows) out.push(`${r.email ?? ""},${r.phone ?? ""}`);
  return Buffer.from(out.join("\r\n") + "\r\n", "utf8");
}

/** Meta refuses to build a customer-list audience that matches fewer than ~100 unique people. */
export const META_MIN_ROWS = 100;
export const TWO_FILE_REASON =
  'The same phone number hashes differently for Google (+91…) and Meta (91…), so each platform gets its own file — don’t upload the Google file to Meta.';

export const sha256Hex = (b: Buffer | string) => crypto.createHash("sha256").update(b).digest("hex");

/**
 * Deterministic row order, so that regenerating the file at download time reproduces the
 * same bytes (and therefore the same sha256) unless the segment itself changed.
 */
export function sortRows(rows: HashedRow[]): HashedRow[] {
  return [...rows].sort((a, b) => (a.email ?? "").localeCompare(b.email ?? "") || (a.phone ?? "").localeCompare(b.phone ?? ""));
}

export const slug = (s: string) =>
  (s || "")
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[^\da-z]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48) || "audience";

export const isoDate = (d = new Date()) => d.toISOString().slice(0, 10);

/** e.g. voltra-high-intent-google-customer-match-2026-09-20-part1of3.csv */
export function exportFilename(a: { brand: string; segment: string; platform: ExportPlatform; date?: string; partNo: number; partCount: number }) {
  const part = a.partCount > 1 ? `-part${a.partNo}of${a.partCount}` : "";
  return `${slug(a.brand)}-${slug(a.segment)}-${PLATFORM_META[a.platform].fileSlug}-${a.date ?? isoDate()}${part}.csv`;
}

/** The name to give the list inside the ad platform, so it matches the segment it came from. */
export const listName = (brand: string, segment: string) => `${brand} · ${segment} (Audience+)`.slice(0, 120);

/**
 * "What to do next", for a marketer with no API knowledge. Kept on the server so the API
 * response, the UI panel and the copy-to-clipboard text can never drift apart.
 */
export function uploadSteps(platform: ExportPlatform, a: { brand: string; segment: string; rows: number; files: string[] }): string[] {
  const name = listName(a.brand, a.segment);
  const many = a.files.length > 1;
  const partNote = many ? ` Repeat steps for each of the ${a.files.length} part files — add them to the SAME list (Google) / audience (Meta).` : "";
  if (platform === "google_ads")
    return [
      `Download the file${many ? "s" : ""}: ${a.files.join(", ")}.`,
      "In Google Ads, open Tools (the spanner) → Shared library → Audience manager.",
      "Choose Segments in the left menu, then click the blue + button.",
      'Pick "Customer list".',
      `Name the list exactly "${name}" so it matches the segment in Audience+.`,
      'Choose "Upload emails, phones and/or mailing addresses", then tick the box that says the data is hashed ("Upload a file with hashed data" / "This data is hashed using SHA256").',
      "Upload the CSV. The columns are Email and Phone — both already SHA-256 hashed.",
      'Tick the box confirming you have the right to use this data (the Customer Match policy), then click Upload and apply.',
      "Google takes 6–48 hours to match. Expect roughly 30–60% of rows to match — Google only reports a match rate once the list is ready, and the list has to be big enough to serve before it can be targeted.",
      `Re-export and re-upload after each segment refresh. On a re-upload choose "Remove all customers" first, then add the new file, or the old members stay in the list.${partNote}`,
      "If you ever add First Name, Last Name, Country or Zip columns to lift the match rate: hash the names, but leave Country and Zip in plain text — Google rejects hashed Country/Zip.",
    ];
  return [
    `Download the file${many ? "s" : ""}: ${a.files.join(", ")}.`,
    "In Meta Ads Manager, open the menu → Audiences.",
    'Click "Create audience" → "Custom audience" → "Customer list".',
    "Upload the CSV when it asks for your customer list file.",
    'Map the columns: "email" → Email, "phone" → Phone. Leave every other identifier unmapped.',
    'Confirm that the data is already hashed when Meta asks (the values are SHA-256, so do not let it treat them as plain text).',
    `Name the audience exactly "${name}" so it matches the segment in Audience+.`,
    "Accept Meta's Custom Audience terms if you have not already, then click Upload and create.",
    `Matching takes up to a few hours. Expect roughly 40–70% of rows to match; Meta needs at least ${META_MIN_ROWS} unique people after de-duplication before it will build the audience.`,
    `Re-export and re-upload after each segment refresh, and choose "Replace" so withdrawn people drop out.${partNote}`,
  ];
}

export const CONSENT_NOTE =
  "An exported file is a snapshot. Anyone who withdraws consent or asks for erasure after the upload is NOT removed from a list you uploaded by hand — Audience+ cannot reach inside your ad account. Re-export and re-upload after every segment refresh: choose Replace on Meta, and Remove all customers then add on Google Ads. Automatic sync (the other tab) does this for you on a schedule.";
