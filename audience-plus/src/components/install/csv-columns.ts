/**
 * Column specs for the two no-tag CSV imports. Pure — parsing happens in the browser (as it already
 * does for outcome imports), so a 10,000-row file never leaves the operator's machine unmapped and
 * the preview costs nothing.
 *
 * RFC 4180 parsing, delimiter sniffing and Indian date handling are reused from the outcome
 * importer rather than written twice.
 */
import { normDate } from "@/components/outcomes/csv";

export { parseCsv, normDate } from "@/components/outcomes/csv";

export type Spec = {
  key: string;
  label: string;
  hint?: string;
  /** one of the `oneOf` group must be mapped */
  oneOf?: string;
  /** the import is refused without it */
  required?: boolean;
  aliases: string[];
};

const CONSENT_YES = ["consent", "opt_in", "optin", "opted_in", "permission", "subscribed", "marketing_ok"];

export const CUSTOMER_FIELDS: Spec[] = [
  { key: "phone", label: "Phone", oneOf: "contact", hint: "10-digit Indian mobiles are read as +91", aliases: ["phone", "mobile", "mobile_no", "mobile_number", "phone_number", "contact", "contact_no", "customer_phone", "customer_mobile", "msisdn", "whatsapp"] },
  { key: "email", label: "Email", oneOf: "contact", aliases: ["email", "e_mail", "email_id", "customer_email", "mail", "email_address"] },
  { key: "marketing_consent", label: "Marketing consent", required: true, hint: "Yes / no / blank. Blank is never read as yes — those rows import but never reach an ad platform.", aliases: ["marketing_consent", "marketing", "consent_marketing", "email_consent", "sms_consent", "promotional_consent", ...CONSENT_YES] },
  { key: "name", label: "Name", aliases: ["name", "full_name", "fullname", "customer_name", "first_name"] },
  { key: "city", label: "City", aliases: ["city", "town", "location"] },
  { key: "region", label: "State / region", aliases: ["region", "state", "province"] },
  { key: "pincode", label: "PIN code", aliases: ["pincode", "pin", "pin_code", "zip", "postcode", "postal_code"] },
  { key: "product", label: "Product / model owned", hint: "Becomes an affinity you can segment on", aliases: ["product", "model", "vehicle", "variant", "product_interest"] },
  { key: "source", label: "Where they came from", aliases: ["source", "channel", "lead_source", "origin", "acquisition_source"] },
  { key: "analytics_consent", label: "Analytics consent", aliases: ["analytics_consent", "analytics", "consent_analytics", "tracking_consent"] },
  { key: "lead_followup_consent", label: "Dealer follow-up consent", aliases: ["lead_followup_consent", "followup_consent", "follow_up_consent", "contact_consent", "call_consent", "dealer_consent"] },
  { key: "consent_at", label: "Consent given on", hint: "The date they agreed — stamped on the consent record", aliases: ["consent_at", "consent_date", "consented_on", "opt_in_date", "optin_date", "permission_date"] },
  { key: "first_seen", label: "Customer since", aliases: ["first_seen", "customer_since", "created_at", "registered_on", "signup_date", "created"] },
  { key: "external_id", label: "Your own id", hint: "Makes re-importing the same file a no-op; derived from the row if absent", aliases: ["external_id", "customer_id", "crm_id", "id", "record_id"] },
];

export const LEAD_FIELDS: Spec[] = [
  { key: "phone", label: "Phone", oneOf: "contact", aliases: ["phone", "mobile", "mobile_no", "mobile_number", "phone_number", "contact", "contact_no", "customer_phone", "msisdn", "whatsapp"] },
  { key: "email", label: "Email", oneOf: "contact", aliases: ["email", "e_mail", "email_id", "customer_email", "mail", "email_address"] },
  { key: "lead_followup_consent", label: "Follow-up consent", required: true, hint: "A dealer will phone these people — record whether they agreed.", aliases: ["lead_followup_consent", "followup_consent", "follow_up_consent", "contact_consent", "call_consent", "dealer_consent", "consent", "opt_in", "permission"] },
  { key: "name", label: "Name", aliases: ["name", "full_name", "fullname", "customer_name", "first_name"] },
  { key: "model", label: "Model / product", aliases: ["model", "product", "vehicle", "variant", "interested_in", "product_interest", "enquiry_for"] },
  { key: "city", label: "City", aliases: ["city", "town", "location"] },
  { key: "region", label: "State / region", aliases: ["region", "state", "province"] },
  { key: "pincode", label: "PIN code", aliases: ["pincode", "pin", "pin_code", "zip", "postcode", "postal_code"] },
  { key: "source", label: "Source", hint: "Where the enquiry came from — shows up in Leads", aliases: ["source", "channel", "lead_source", "origin", "campaign_source"] },
  { key: "created_at", label: "Enquiry date", hint: "Rows older than two days are treated as history: backdated, and kept out of today's SLA figures.", aliases: ["created_at", "enquiry_date", "date", "lead_date", "created", "received_on", "enquired_on"] },
  { key: "message", label: "Message / notes", aliases: ["message", "comments", "comment", "notes", "remarks", "query", "requirement"] },
  { key: "marketing_consent", label: "Marketing consent", aliases: ["marketing_consent", "marketing", "consent_marketing", "promotional_consent"] },
  { key: "utm_source", label: "UTM source", aliases: ["utm_source", "utm", "medium"] },
  { key: "utm_campaign", label: "UTM campaign", aliases: ["utm_campaign", "campaign", "campaign_name"] },
  { key: "external_id", label: "Your own id", hint: "Makes re-importing the same file a no-op", aliases: ["external_id", "lead_id", "enquiry_no", "enquiry_id", "crm_id", "id"] },
];

export type Mapping = Record<string, number | undefined>;

const key = (h: string) => h.trim().toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_|_$/g, "");

/** Exact alias match first, then "header contains alias" — each source column used at most once. */
export function autoMap(headers: string[], spec: Spec[]): Mapping {
  const m: Mapping = {};
  const used = new Set<number>();
  const hk = headers.map(key);
  for (const f of spec) {
    for (const a of f.aliases) {
      const i = hk.findIndex((h, j) => !used.has(j) && h === a);
      if (i >= 0) {
        m[f.key] = i;
        used.add(i);
        break;
      }
    }
  }
  for (const f of spec) {
    if (m[f.key] != null) continue;
    for (const a of f.aliases.filter((x) => x.length > 4)) {
      const i = hk.findIndex((h, j) => !used.has(j) && h.includes(a));
      if (i >= 0) {
        m[f.key] = i;
        used.add(i);
        break;
      }
    }
  }
  return m;
}

const DATE_FIELDS = new Set(["consent_at", "first_seen", "created_at"]);

export function toRow(cells: string[], m: Mapping, spec: Spec[]): Record<string, string> {
  const r: Record<string, string> = {};
  for (const f of spec) {
    const i = m[f.key];
    if (i == null) continue;
    const v = (cells[i] ?? "").trim();
    if (!v) continue;
    // dd/mm/yyyy → yyyy-mm-dd, which is how Indian exports almost always write dates.
    r[f.key] = DATE_FIELDS.has(f.key) ? normDate(v) : v;
  }
  return r;
}

/** Which required / one-of groups are still unmapped — the import button stays disabled until empty. */
export function missingRequired(m: Mapping, spec: Spec[]): string[] {
  const out: string[] = [];
  for (const f of spec) if (f.required && m[f.key] == null) out.push(f.label);
  const groups = new Map<string, Spec[]>();
  for (const f of spec) if (f.oneOf) groups.set(f.oneOf, [...(groups.get(f.oneOf) ?? []), f]);
  for (const [, fields] of groups) {
    if (!fields.some((f) => m[f.key] != null)) out.push(fields.map((f) => f.label).join(" or "));
  }
  return out;
}

export const mappedKeys = (m: Mapping) => Object.keys(m).filter((k) => m[k] != null);

export const SAMPLE_CUSTOMERS = "phone,email,name,city,region,product,marketing_consent,consent_at\n+919876543210,asha@example.com,Asha Rao,Pune,Maharashtra,Volt X,yes,2025-03-14\n9812345678,,Ravi Menon,Kochi,Kerala,Volt S,no,2025-04-02\n";
export const SAMPLE_LEADS = "name,phone,email,model,city,region,source,created_at,lead_followup_consent,message\nAsha Rao,+919876543210,asha@example.com,Volt X,Pune,Maharashtra,showroom_walkin,2025-03-14,yes,Wants a test ride this weekend\n";
