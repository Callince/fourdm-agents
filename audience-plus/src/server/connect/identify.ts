/**
 * Smart paste — "paste anything you were given".
 *
 * The user drops in a token, a key, an account id, a JSON blob or a whole email from their
 * ad-ops person; this recognises every value by shape, says where it belongs, what is still
 * missing for that connection to work, and hands the browser enough to offer "save this".
 *
 * Rules, enforced here and asserted by scripts/connect-test.mts:
 *  - a secret value is NEVER echoed back: every finding carries a mask (last 4) plus the
 *    [start, end) offsets in the text the browser already has, so the browser slices the value
 *    itself when the user confirms. The server neither returns nor logs the value.
 *  - nothing is stored. Saving is a second, explicit request to the existing credential API.
 *
 * Pure: no DB, no network.
 */

import { CRED_BY_KIND } from "@/lib/credentials";
import { CONNECTIONS, CONN_BY_KEY, connForKind, DATA_MANAGER_KINDS, type ConnKey } from "./catalog";

/** The credential kind the Data Manager panel saves under (defined by that panel, not here). */
const DM_KIND = DATA_MANAGER_KINDS[0];

export type Finding = {
  /** Stable within one response, so the browser can tick individual findings. */
  id: string;
  label: string;
  /** Masked to the last 4 characters. The only representation of the value we return. */
  masked: string;
  /** [start, end) in the pasted text. The browser slices the real value from its own copy. */
  span: [number, number];
  length: number;
  secret: boolean;
  conn: ConnKey | null;
  kind: string | null;
  field: string | null;
  fieldLabel: string | null;
  confidence: "certain" | "likely";
  /** Plain language: what this is and where it goes. */
  note: string;
  /** Something the user must know before saving it. */
  warning?: string;
  /** The browser must decode the value before saving (DataForSEO login:password blob). */
  decode?: "base64_pair";
  /** Recognised, but not something Audience+ uses. */
  foreign?: boolean;
  /** Recognised, but it belongs to a different connection than the one being set up. */
  elsewhere?: boolean;
};

export type IdentifyGroup = {
  conn: ConnKey | null;
  connTitle: string;
  kind: string;
  kindName: string;
  /** Fields this paste would fill. */
  fills: { field: string; label: string; masked: string; findingId: string }[];
  /** Required fields that would still be empty afterwards. */
  missing: { field: string; label: string }[];
  /** Required fields already in the vault (kept as they are). */
  alreadySaved: { field: string; label: string }[];
  ready: boolean;
  /** The existing API that saves it, or null when the connection's own panel owns the fields. */
  saveUrl: string | null;
  whatToDoNext: string;
};

export type IdentifyResult = {
  findings: Finding[];
  groups: IdentifyGroup[];
  /** Long token-looking strings we could not place. */
  unrecognised: number;
  notes: string[];
  summary: string;
};

export function mask(v: string) {
  const s = v.trim();
  if (s.length <= 4) return "••••";
  return `••••${s.slice(-4)}`;
}

/** Emails are masked in the local part only — the domain is what tells the user which one it is. */
export function maskEmail(v: string) {
  const at = v.indexOf("@");
  if (at < 1) return mask(v);
  const local = v.slice(0, at);
  return `${local.slice(0, 2)}${"•".repeat(Math.max(3, Math.min(8, local.length - 2)))}${v.slice(at)}`;
}

type Raw = Omit<Finding, "id" | "masked" | "length"> & { value: string; masked?: string };

type Det = {
  label: string;
  re: RegExp;
  group?: number;
  conn: ConnKey | null;
  kind: string | null;
  field: string | null;
  secret: boolean;
  confidence: "certain" | "likely";
  note: string;
  warning?: string;
  decode?: "base64_pair";
  foreign?: boolean;
  /** Only fires when the paste mentions the platform somewhere (label-shaped values). */
  needsMention?: RegExp;
};

const DETECTORS: Det[] = [
  // ── unmistakable prefixes ───────────────────────────────────────────────
  {
    label: "Meta access token",
    re: /\bEAA[A-Za-z0-9_-]{25,}/g,
    conn: "meta_audiences", kind: "meta_ads", field: "access_token", secret: true, confidence: "certain",
    note: "A Meta token. Made under Business settings → System users it never expires; one from a Facebook login or the Graph API Explorer does. We'll ask Meta which kind this is before saving.",
  },
  {
    label: "Google refresh token",
    re: /\b1\/\/[A-Za-z0-9_-]{25,}/g,
    conn: "google_audiences", kind: "google_ads", field: "refresh_token", secret: true, confidence: "certain",
    note: "A long-lived Google token. On its own it isn't enough: this older Google Ads route also wants an OAuth client ID and secret, and the customer ID.",
  },
  {
    label: "Google short-lived access token",
    re: /\bya29\.[A-Za-z0-9._-]{20,}/g,
    conn: "google_audiences", kind: null, field: null, secret: true, confidence: "certain",
    note: "This is the one-hour kind of Google token, so it can't be saved.",
    warning: "Ask for the refresh token instead — it starts with 1// and keeps working. This one stops in about an hour.",
  },
  {
    label: "OpenRouter API key",
    re: /\bsk-or-v1-[A-Za-z0-9]{20,}/g,
    conn: "ai_models", kind: "openrouter", field: "api_key", secret: true, confidence: "certain",
    note: "Powers segment names and stat narration.",
  },
  {
    label: "Anthropic API key",
    re: /\bsk-ant-[A-Za-z0-9_-]{20,}/g,
    conn: "ai_models", kind: "anthropic", field: "api_key", secret: true, confidence: "certain",
    note: "Powers lead-intent reasoning, Brand Uplift and Deep Research.",
  },
  {
    label: "Apify API token",
    re: /\bapify_api_[A-Za-z0-9]{20,}/g,
    conn: "apify", kind: "apify", field: "api_token", secret: true, confidence: "certain",
    note: "Used to collect brand mentions for Sentiment → Demand.",
  },
  {
    label: "Google OAuth client ID",
    re: /\b\d{6,}-[a-z0-9]{8,}\.apps\.googleusercontent\.com\b/g,
    conn: "google_audiences", kind: "google_ads", field: "client_id", secret: false, confidence: "certain",
    note: "Identifies the Google Cloud project the sign-in belongs to. Not a secret.",
  },
  {
    label: "Google OAuth client secret",
    re: /\bGOCSPX-[A-Za-z0-9_-]{10,}/g,
    conn: "google_audiences", kind: "google_ads", field: "client_secret", secret: true, confidence: "certain",
    note: "The secret half of the Google Cloud OAuth client.",
  },
  {
    label: "Meta ad account ID",
    re: /\bact_\d{6,}\b/g,
    conn: "meta_audiences", kind: "meta_ads", field: "ad_account_id", secret: false, confidence: "certain",
    note: "Which Meta ad account the audience is created in. Not a secret.",
  },
  {
    label: "Google Ads customer ID",
    re: /\b\d{3}-\d{3}-\d{4}\b/g,
    conn: "google_audiences", kind: "google_ads", field: "customer_id", secret: false, confidence: "certain",
    note: "The Google Ads account number, shown top-right in Google Ads. Not a secret.",
  },
  {
    label: "GA4 property",
    re: /\bproperties\/\d{6,}\b/g,
    conn: "ga4_gsc", kind: "google_oauth", field: "ga4_property_id", secret: false, confidence: "certain",
    note: "Which GA4 property to read for the cross-check.",
  },
  {
    label: "Search Console site",
    re: /\bsc-domain:[a-z0-9][a-z0-9.-]*\.[a-z]{2,}\b/gi,
    conn: "ga4_gsc", kind: "google_oauth", field: "gsc_site", secret: false, confidence: "certain",
    note: "Which Search Console property to read.",
  },

  // ── label-shaped values (only when the paste names the platform) ────────
  {
    label: "Google Ads developer token",
    re: /\bdevelo\w*\s*token\b\s*(?:[:=]|is)?\s*["']?([A-Za-z0-9_-]{15,40})["']?/gi,
    group: 1,
    conn: "google_audiences", kind: "google_ads", field: "developer_token", secret: true, confidence: "certain",
    note: "An old-style Google Ads API developer token. It still saves, for an integration that was already uploading before April 2026.",
    warning:
      "Google retired developer tokens on 9 September 2026 and closed Ads-API Customer Match to new integrations on 1 April 2026 — for a new setup this unlocks nothing. Use the Data Manager route instead: a service-account key, no token.",
  },
  {
    label: "Customer Match audience ID",
    re: /\b(?:userLists?\/|audience(?:\s*list)?\s*(?:id)?\s*[:=]?\s*)(\d{6,14})\b/gi,
    group: 1,
    conn: "google_datamanager", kind: DM_KIND, field: "audience_id", secret: false, confidence: "likely",
    note: "The Google Ads Customer Match audience the Data Manager route uploads into.",
  },
  {
    label: "Windsor.ai API key",
    re: /\bapi[_ -]?key\b\s*(?:[:=]|is)?\s*["']?([A-Za-z0-9_-]{16,80})["']?/gi,
    group: 1,
    conn: "windsor", kind: "windsor", field: "api_key", secret: true, confidence: "likely",
    note: "Read as the Windsor.ai key because this paste mentions Windsor.",
    needsMention: /windsor/i,
  },
  {
    label: "Calendarific API key",
    re: /\b(?:api[_ -]?key|key)\b\s*(?:[:=]|is)?\s*["']?([A-Za-z0-9]{30,80})["']?/gi,
    group: 1,
    conn: "calendarific", kind: "calendarific", field: "api_key", secret: true, confidence: "likely",
    note: "Read as the Calendarific key because this paste mentions Calendarific.",
    needsMention: /calendarific/i,
  },
  {
    label: "Ahrefs API key",
    re: /\b(?:api[_ -]?key|token)\b\s*(?:[:=]|is)?\s*["']?([A-Za-z0-9_-]{20,90})["']?/gi,
    group: 1,
    conn: "market_data", kind: "ahrefs", field: "api_key", secret: true, confidence: "likely",
    note: "Read as the Ahrefs key because this paste mentions Ahrefs.",
    needsMention: /ahrefs/i,
  },
  {
    label: "WhatsApp phone number ID",
    re: /\bphone[_ -]?number[_ -]?id\b\s*(?:[:=]|is)?\s*["']?(\d{10,20})["']?/gi,
    group: 1,
    conn: "whatsapp", kind: "whatsapp_bsp", field: "phone_number_id", secret: false, confidence: "certain",
    note: "The WhatsApp number's internal ID — not the phone number itself.",
  },
  {
    label: "DataForSEO API login",
    re: /\blogin\b\s*(?:[:=]|is)?\s*["']?([^\s"',;]+@[^\s"',;]+)["']?/gi,
    group: 1,
    conn: "market_data", kind: "dataforseo", field: "login", secret: false, confidence: "likely",
    note: "The DataForSEO API login (an email address).",
  },
  {
    label: "DataForSEO API key",
    re: /\b(?:api[_ -]?)?password\b\s*(?:[:=]|is)?\s*["']?([A-Za-z0-9_@#%^&*!.-]{8,60})["']?/gi,
    group: 1,
    conn: "market_data", kind: "dataforseo", field: "password", secret: true, confidence: "likely",
    note: "Read as the DataForSEO API key — the one from their API access page (labelled \"API password\" there), not an account password.",
    needsMention: /dataforseo|data for seo/i,
  },

  // ── recognised, but not ours ────────────────────────────────────────────
  {
    label: "OpenAI API key",
    re: /\bsk-(?:proj-)?[A-Za-z0-9_-]{24,}/g,
    conn: null, kind: null, field: null, secret: true, confidence: "certain", foreign: true,
    note: "Audience+ doesn't call OpenAI. For AI narration use an OpenRouter key (sk-or-v1…) or an Anthropic key (sk-ant-…).",
  },
  {
    label: "Slack bot token",
    re: /\bxox[baprs]-[A-Za-z0-9-]{10,}/g,
    conn: null, kind: null, field: null, secret: true, confidence: "certain", foreign: true,
    note: "Nothing in Audience+ uses Slack.",
    warning: "Whoever sent this pasted the wrong thing — have it revoked in Slack.",
  },
  {
    label: "GitHub token",
    re: /\bgh[pousr]_[A-Za-z0-9]{20,}/g,
    conn: null, kind: null, field: null, secret: true, confidence: "certain", foreign: true,
    note: "Nothing in Audience+ uses GitHub.",
    warning: "Have it revoked on GitHub — it was sent by mistake.",
  },
  {
    label: "AWS access key ID",
    re: /\b(?:AKIA|ASIA)[A-Z0-9]{12,}\b/g,
    conn: null, kind: null, field: null, secret: true, confidence: "certain", foreign: true,
    note: "Nothing in Audience+ uses AWS.",
    warning: "Have it deactivated in AWS — it was sent by mistake.",
  },
  {
    label: "Private key file",
    re: /-----BEGIN [A-Z ]*PRIVATE KEY-----/g,
    conn: null, kind: null, field: null, secret: true, confidence: "certain", foreign: true,
    note: "Audience+ never needs a private key file.",
    warning: "Delete the message it came in and ask for the right value instead.",
  },
];

const B64 = /\b[A-Za-z0-9+/]{16,}={0,2}\b/g;
const LONG = /\b[A-Za-z0-9_.+/-]{20,}\b/g;
const BARE_CUSTOMER = /(?<![\d.\-+])\d{10}(?![\d.\-])/g;

function decodePair(b64: string): { login: string; password: string } | null {
  try {
    const s = Buffer.from(b64, "base64").toString("utf8");
    if (!/^[\x20-\x7e]+$/.test(s)) return null;
    const i = s.indexOf(":");
    if (i < 1 || i === s.length - 1) return null;
    const login = s.slice(0, i);
    const password = s.slice(i + 1);
    if (!/^[^\s:]+$/.test(login) || !/^[^\s]+$/.test(password)) return null;
    if (!login.includes("@") && login.length < 6) return null;
    return { login, password };
  } catch {
    return null;
  }
}

function overlaps(a: [number, number], taken: [number, number][]) {
  return taken.some(([s, e]) => a[0] < e && s < a[1]);
}

/** The JSON object around `at`, by brace counting (string-aware). */
function jsonSpan(src: string, at: number): [number, number] {
  const start = src.lastIndexOf("{", at);
  if (start < 0) return [at, at];
  let depth = 0, inStr = false, esc = false;
  for (let i = start; i < src.length; i++) {
    const ch = src[i];
    if (esc) { esc = false; continue; }
    if (ch === "\\") { esc = true; continue; }
    if (ch === '"') { inStr = !inStr; continue; }
    if (inStr) continue;
    if (ch === "{") depth++;
    else if (ch === "}" && --depth === 0) return [start, i + 1];
  }
  return [start, src.length];
}

/**
 * A pasted Google service-account key file (the Data Manager route). Claims the whole JSON
 * object so nothing inside it — above all `private_key` — is ever reported separately, and
 * reports only "a key file was detected" plus the masked service-account email.
 */
function serviceAccounts(src: string, raws: Raw[], taken: [number, number][]) {
  const re = /"type"\s*:\s*"service_account"/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(src))) {
    const span = jsonSpan(src, m.index);
    if (overlaps(span, taken)) continue;
    taken.push(span);
    const blob = src.slice(span[0], span[1]);
    const project = /"project_id"\s*:\s*"([^"]{1,120})"/.exec(blob)?.[1] ?? null;
    raws.push({
      label: "Google service-account key file",
      value: blob,
      masked: "service-account key detected",
      span,
      secret: true,
      conn: "google_datamanager",
      kind: DM_KIND,
      field: "service_account_json",
      fieldLabel: "Service-account key (JSON)",
      confidence: "certain",
      note: `This is the key file for Google's Data Manager route${project ? ` in Cloud project ${project}` : ""}. The private key inside it is never shown, echoed or logged.`,
      warning:
        "Anyone holding this file can act as that service account. Delete the email or chat it arrived in once it's saved, and have the key rotated in Google Cloud if it was sent over anything public.",
    });
    const em = /"client_email"\s*:\s*"([^"]{3,200})"/.exec(blob);
    if (em) {
      const off = span[0] + blob.indexOf(em[1]);
      raws.push({
        label: "Service-account email",
        value: em[1],
        masked: maskEmail(em[1]),
        span: [off, off + em[1].length],
        secret: false,
        conn: "google_datamanager",
        kind: DM_KIND,
        field: "client_email",
        fieldLabel: "Service-account email",
        confidence: "certain",
        note: "Somebody with edit access has to add this email to the brand's Google Ads account once, under Admin → Access and security.",
      });
    }
  }
}

/**
 * @param text  what the user pasted (never persisted, never logged)
 * @param ctx.savedFields  kind → field keys already in the vault, so "what's missing" is honest
 * @param ctx.focus  the connection the user is setting up right now; anything else is flagged
 */
export function identify(text: string, ctx: { savedFields?: Record<string, string[]>; focus?: ConnKey | null } = {}): IdentifyResult {
  const raws: Raw[] = [];
  const taken: [number, number][] = [];
  const notes: string[] = [];
  const src = text ?? "";

  const push = (r: Raw) => {
    if (overlaps(r.span, taken)) return;
    taken.push(r.span);
    raws.push(r);
  };

  // First, so that nothing inside a key file can be reported on its own.
  serviceAccounts(src, raws, taken);

  for (const d of DETECTORS) {
    if (d.needsMention && !d.needsMention.test(src)) continue;
    const re = new RegExp(d.re.source, d.re.flags.includes("g") ? d.re.flags : `${d.re.flags}g`);
    let m: RegExpExecArray | null;
    while ((m = re.exec(src))) {
      const whole = m[0];
      const value = d.group ? m[d.group] : whole;
      if (!value) continue;
      const off = d.group ? whole.lastIndexOf(value) : 0;
      const start = m.index + (off < 0 ? 0 : off);
      push({
        label: d.label, value, span: [start, start + value.length],
        secret: d.secret, conn: d.conn, kind: d.kind, field: d.field,
        fieldLabel: d.kind && d.field ? (CRED_BY_KIND[d.kind]?.fields.find((f) => f.key === d.field)?.label ?? null) : null,
        confidence: d.confidence, note: d.note, warning: d.warning, decode: d.decode, foreign: d.foreign,
      });
      if (m.index === re.lastIndex) re.lastIndex++;
    }
  }

  // DataForSEO base64 login:password blob (their docs hand it over pre-encoded).
  {
    const re = new RegExp(B64.source, "g");
    let m: RegExpExecArray | null;
    while ((m = re.exec(src))) {
      const pair = decodePair(m[0]);
      if (!pair) continue;
      push({
        label: "DataForSEO login and password (base64)", value: m[0], span: [m.index, m.index + m[0].length],
        secret: true, conn: "market_data", kind: "dataforseo", field: "password", fieldLabel: "API login + API key",
        confidence: "certain", decode: "base64_pair",
        note: `Decodes to the login ${pair.login} and its API key. Saving this fills both fields.`,
      });
    }
  }

  // A bare 10-digit number is a Google Ads customer id — or an Indian phone number.
  {
    const re = new RegExp(BARE_CUSTOMER.source, "g");
    let m: RegExpExecArray | null;
    while ((m = re.exec(src))) {
      const looksPhone = /(?:phone|mobile|whatsapp|call|\+91)/i.test(src.slice(Math.max(0, m.index - 40), m.index));
      if (looksPhone) continue;
      push({
        label: "Google Ads customer ID", value: m[0], span: [m.index, m.index + m[0].length],
        secret: false, conn: "google_audiences", kind: "google_ads", field: "customer_id", fieldLabel: "Customer ID",
        confidence: "likely",
        note: "Ten digits, so probably the Google Ads account number — but check it isn't a phone number before saving.",
      });
    }
  }

  // Anything long and token-shaped that we still couldn't place.
  let unrecognised = 0;
  {
    const re = new RegExp(LONG.source, "g");
    let m: RegExpExecArray | null;
    while ((m = re.exec(src))) {
      const v = m[0];
      if (overlaps([m.index, m.index + v.length], taken)) continue;
      if (!/\d/.test(v) || !/[A-Za-z]/.test(v)) continue; // words and plain numbers aren't secrets
      if (/^[\w.+-]+@[\w.-]+$/.test(v)) continue; // an email address
      if (v.includes("/") || /[a-z]\.[a-z]{2,}/i.test(v)) continue; // a URL or a hostname
      unrecognised++;
    }
  }

  if (/\b(?:my|our|account|login|facebook|google|gmail|meta)\s+(?:\w+\s+){0,2}password\s*(?:[:=]|is)\s*\S/i.test(src))
    notes.push("Something in there looks like an account password. Audience+ never needs one — don't paste it, and change it if it was emailed to you.");

  const findings: Finding[] = raws
    .sort((a, b) => a.span[0] - b.span[0])
    .map((r, i) => {
      const { value, masked: override, ...rest } = r;
      return {
        ...rest,
        id: `f${i + 1}`,
        masked: override ?? (r.secret || value.length > 64 ? mask(value) : value),
        length: value.length,
        elsewhere: !!(ctx.focus && r.conn && r.conn !== ctx.focus),
      };
    });

  // ── group by credential kind, and say what is still missing ──
  const saved = ctx.savedFields ?? {};
  const groups: IdentifyGroup[] = [];
  for (const kind of [...new Set(findings.map((f) => f.kind).filter(Boolean) as string[])]) {
    const def = CRED_BY_KIND[kind];
    const mine = findings.filter((f) => f.kind === kind && f.field);
    if (!def) {
      // A connection whose own panel owns the fields and validates them (Data Manager).
      const conn = connForKind(kind);
      groups.push({
        conn: conn?.key ?? null,
        connTitle: conn?.title ?? kind,
        kind,
        kindName: conn?.kindNames?.[kind] ?? conn?.title ?? kind,
        fills: mine.map((f) => ({ field: f.field!, label: f.fieldLabel ?? f.field!, masked: f.masked, findingId: f.id })),
        missing: [],
        alreadySaved: [],
        ready: false,
        saveUrl: null,
        whatToDoNext:
          conn?.key === "google_datamanager"
            ? `Open ${CONN_BY_KEY.google_datamanager.title} below and drop these in — that panel checks the key against Google for free before anything is saved.`
            : `Open that connection below to finish it.`,
      });
      continue;
    }
    const pairIds = new Set(mine.filter((f) => f.decode === "base64_pair").map((f) => f.field!));
    const filled = new Set<string>([...mine.map((f) => f.field!), ...(pairIds.size ? ["login", "password"] : [])]);
    const already = new Set(saved[kind] ?? []);
    const required = def.fields.filter((f) => !f.optional);
    const conn = connForKind(kind);
    const missing = required.filter((f) => !filled.has(f.key) && !already.has(f.key)).map((f) => ({ field: f.key, label: f.label }));
    const ready = missing.length === 0;
    groups.push({
      conn: conn?.key ?? null,
      connTitle: conn?.title ?? def.name,
      kind,
      kindName: def.name,
      fills: mine.map((f) => ({ field: f.field!, label: f.fieldLabel ?? f.field!, masked: f.masked, findingId: f.id })),
      missing,
      alreadySaved: required.filter((f) => !filled.has(f.key) && already.has(f.key)).map((f) => ({ field: f.key, label: f.label })),
      ready,
      saveUrl: `/api/credentials/${kind}`,
      whatToDoNext: ready
        ? `Save this and Audience+ will test it straight away.`
        : `Still needs ${missing.map((x) => x.label.toLowerCase()).join(", ")}. ${
            kind === "google_ads"
              ? "That's the old Google route, and since 1 April 2026 it can't sync a new integration anyway — the Data Manager route, Windsor.ai and the file download need none of it."
              : "Ask for the missing piece, or use “Ask someone else to do this”."
          }`,
    });
  }
  groups.sort((a, b) => Number(b.ready) - Number(a.ready) || a.connTitle.localeCompare(b.connTitle));

  const usable = findings.filter((f) => f.kind && f.field).length;
  const summary = !findings.length
    ? unrecognised
      ? `Nothing in there matched a connection Audience+ knows. ${unrecognised} value${unrecognised === 1 ? "" : "s"} looked like a key but didn't match any platform — paste the surrounding email too, the wording helps.`
      : "Nothing recognisable in there yet. Paste the whole message you were sent — extra words are fine."
    : `Found ${findings.length} value${findings.length === 1 ? "" : "s"}${usable < findings.length ? `, ${usable} of them usable` : ""}${
        groups.filter((g) => g.ready).length ? ` · ${groups.filter((g) => g.ready).length} connection${groups.filter((g) => g.ready).length === 1 ? "" : "s"} can be saved now` : ""
      }.`;

  if (findings.some((f) => f.foreign)) notes.push("One or more values belong to a different product. Nothing was stored, but treat them as leaked and have them revoked.");
  if (findings.some((f) => f.elsewhere)) {
    const others = [...new Set(findings.filter((f) => f.elsewhere).map((f) => CONNECTIONS.find((c) => c.key === f.conn)?.title))].filter(Boolean);
    notes.push(`Some of it belongs to ${others.join(" and ")} rather than what you're setting up. It's filed under the right connection below.`);
  }
  if (unrecognised && findings.length) notes.push(`${unrecognised} other value${unrecognised === 1 ? "" : "s"} looked like a key but matched no platform — left alone.`);
  notes.push("Nothing is saved until you press Save on a connection below.");

  return { findings, groups, unrecognised, notes, summary };
}
