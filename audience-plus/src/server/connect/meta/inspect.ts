import "server-only";
import { graph, isPermissionError, isTermsError, isTokenError, mask, scrubToken, type GraphError } from "./graph";
import { accountStatus, describeToken, META_ZERO_CAUSES, metaTosUrl } from "./steps";
import type { MetaAdAccount, MetaInspect, MetaTermsCheck, MetaTokenType, MetaZeroCause } from "./types";

/**
 * Everything the Meta setup needs to know about a pasted token, read from Meta rather than
 * guessed — so the whole connection is one paste and one tick.
 *
 * The calls, in order, and why each one is there:
 *   1. /debug_token       what kind of token this is, which app and business, its permissions and
 *                         its real expiry (so "this token doesn't expire" is only ever said when
 *                         Meta actually reported no expiry);
 *   2. /me                who Meta says it belongs to, in words a person recognises;
 *   3. /me/adaccounts     every ad account it can actually see, with name, id, currency, status
 *                         and whether the Custom Audience terms are accepted — the picker's list.
 *                         Retried with fewer fields if Meta refuses the rich ones, rather than
 *                         reporting "no accounts" for a field-level problem;
 *   4. /me/businesses     only when the list came back empty, to tell apart the three real causes.
 *
 * The token is used for those calls and dropped. It is never stored, never logged, never echoed:
 * only a last-4 mask leaves this module, and any Meta message we quote is scrubbed first.
 */

const SHAPE = /^EAA[A-Za-z0-9_-]{10,}$/;

type DebugData = {
  app_id?: string;
  type?: string;
  application?: string;
  expires_at?: number;
  data_access_expires_at?: number;
  is_valid?: boolean;
  scopes?: string[];
  granular_scopes?: { scope?: string }[];
  user_id?: string;
};

type RawAccount = {
  id?: string;
  account_id?: string;
  name?: string;
  account_status?: number;
  currency?: string;
  business?: { id?: string; name?: string };
  tos_accepted?: Record<string, number> | null;
};

const empty = (token: string): MetaInspect => ({
  ok: false,
  message: "",
  hint: null,
  tokenType: "unknown",
  neverExpires: false,
  expiresAt: null,
  expiresInDays: null,
  expiryWarning: null,
  dataAccessExpiresAt: null,
  scopes: [],
  hasAdsManagement: false,
  hasWhatsAppMessaging: false,
  identity: null,
  app: null,
  businesses: [],
  adAccounts: [],
  zeroCause: null,
  zeroSteps: [],
  summary: [],
  rightsProblem: null,
  masked: mask(token),
});

const quote = (e: GraphError | null, fallback: string) => scrubToken(e?.error_user_msg || e?.message || fallback);

function tokenTypeOf(raw: string | undefined): MetaTokenType {
  const t = (raw ?? "").toUpperCase();
  if (t.includes("SYSTEM")) return "system_user";
  if (t === "USER") return "user";
  if (t === "PAGE") return "page";
  if (t === "APP") return "app";
  return "unknown";
}

function scopesOf(d: DebugData | undefined): string[] {
  const flat = new Set<string>(d?.scopes ?? []);
  for (const g of d?.granular_scopes ?? []) if (g.scope) flat.add(g.scope);
  return [...flat];
}

/** The picker's rows. Retries with a smaller field set rather than reporting a false "none". */
async function listAdAccounts(token: string): Promise<{ accounts: MetaAdAccount[]; error: GraphError | null; transport: string | null; termsKnown: boolean }> {
  const RICH = "id,account_id,name,account_status,currency,business,tos_accepted";
  const PLAIN = "id,account_id,name,account_status,currency";
  let termsKnown = true;
  let r = await graph<{ data?: RawAccount[] }>(`me/adaccounts?fields=${RICH}&limit=200`, token);
  if (!r.ok && !r.transport) {
    termsKnown = false;
    r = await graph<{ data?: RawAccount[] }>(`me/adaccounts?fields=${PLAIN}&limit=200`, token);
  }
  const rows = r.json?.data ?? [];
  const accounts = rows.map((a): MetaAdAccount => {
    const id = a.id ?? (a.account_id ? `act_${a.account_id}` : "");
    const digits = id.replace(/^act_/, "").replace(/\D/g, "");
    const st = accountStatus(a.account_status);
    const tos = a.tos_accepted;
    const termsAccepted = !termsKnown || tos == null || typeof tos !== "object" ? null : Object.entries(tos).some(([k, v]) => /custom_audience/i.test(k) && !!v);
    return {
      id,
      accountId: digits,
      name: a.name?.trim() || id || "Unnamed ad account",
      status: st.label,
      statusOk: st.ok,
      statusNote: st.note,
      currency: a.currency ?? null,
      business: a.business?.id ? { id: a.business.id, name: a.business.name ?? a.business.id } : null,
      termsAccepted,
      tosUrl: metaTosUrl(digits),
    };
  });
  return { accounts: accounts.filter((a) => a.id), error: r.error, transport: r.transport, termsKnown };
}

async function listBusinesses(token: string): Promise<{ id: string; name: string }[]> {
  const r = await graph<{ data?: { id?: string; name?: string }[] }>(`me/businesses?fields=id,name&limit=50`, token);
  return (r.json?.data ?? []).filter((b) => b.id).map((b) => ({ id: b.id!, name: b.name ?? b.id! }));
}

export async function inspectMetaToken(rawToken: string): Promise<MetaInspect> {
  const token = (rawToken ?? "").trim();
  const base = empty(token);

  if (!token) return { ...base, message: "Nothing pasted yet.", hint: "Paste the token from Business settings → Users → System users → Generate new token. It starts with EAA." };
  if (!SHAPE.test(token))
    return {
      ...base,
      message: "That doesn't look like a Meta access token.",
      hint: "A Meta token starts with EAA and is a few hundred characters long. Copy it again from Business settings → Users → System users → Generate new token — Meta shows it only once, so a token copied after the dialog closed is usually truncated.",
    };

  // ── 1. what is this token? ──
  const dbg = await graph<{ data?: DebugData }>(`debug_token?input_token=${encodeURIComponent(token)}`, token);
  const d = dbg.json?.data;
  if (!d) {
    if (dbg.transport)
      return { ...base, message: `We couldn't reach Meta to check this token (${dbg.transport}).`, hint: "Check this server can reach graph.facebook.com — a proxy or firewall is the usual cause — then check the token again. Nothing has been saved." };
    if (isTokenError(dbg.error))
      return {
        ...base,
        message: "Meta says this token is no longer valid.",
        hint: "Generate a new one: Business settings → Users → System users → your system user → Generate new token, with ads_management ticked and expiry Never. Meta shows a token only once, so a re-copied one is often truncated.",
      };
    return {
      ...base,
      message: `Meta wouldn't describe this token: ${quote(dbg.error, `HTTP ${dbg.status}`)}`,
      hint: "Check the token was copied whole — no line breaks, nothing trimmed off the end — then check it again.",
    };
  }

  const tokenType = tokenTypeOf(d.type);
  const expires = d.expires_at ?? 0;
  const dataAccess = d.data_access_expires_at ?? 0;
  const now = Math.floor(Date.now() / 1000);
  const scopes = scopesOf(d);
  const hasAds = scopes.includes("ads_management");
  const out: MetaInspect = {
    ...base,
    tokenType,
    neverExpires: !expires,
    expiresAt: expires ? new Date(expires * 1000).toISOString() : null,
    expiresInDays: expires ? Math.round((expires - now) / 86400) : null,
    dataAccessExpiresAt: dataAccess ? new Date(dataAccess * 1000).toISOString() : null,
    scopes,
    hasAdsManagement: hasAds,
    hasWhatsAppMessaging: scopes.includes("whatsapp_business_messaging"),
    app: d.app_id || d.application ? { id: d.app_id ?? null, name: d.application ?? null } : null,
  };
  if (out.expiresInDays != null && out.expiresInDays <= 14)
    out.expiryWarning =
      out.expiresInDays <= 0
        ? "This token has already expired — Meta will refuse every upload until it's replaced."
        : `This token expires in ${out.expiresInDays} day${out.expiresInDays === 1 ? "" : "s"}. Replace it with a system-user token (expiry Never) before it does, or syncs stop that day.`;

  if (d.is_valid === false)
    return {
      ...out,
      summary: describeToken(out),
      message: "Meta says this token has been revoked or has expired.",
      hint: "Generate a new one under Business settings → Users → System users, with ads_management ticked and expiry set to Never.",
    };

  if (tokenType === "page" || tokenType === "app")
    return {
      ...out,
      summary: describeToken(out),
      message: tokenType === "page" ? "This is a Page token, not an ads token." : "This is an app token, not a user or system-user token.",
      hint: "Go to Business settings → Users → System users instead, add the ad account with Manage campaigns, and generate a token there with ads_management ticked.",
    };

  // ── 2 & 3. who it is, and what it can see ──
  const me = await graph<{ id?: string; name?: string }>(`me?fields=id,name`, token);
  if (me.json?.id) out.identity = { id: me.json.id, name: me.json.name?.trim() || me.json.id };
  const list = await listAdAccounts(token);
  out.adAccounts = list.accounts;
  out.businesses = [...new Map(list.accounts.filter((a) => a.business).map((a) => [a.business!.id, a.business!])).values()];

  if (list.transport && !out.adAccounts.length)
    return { ...out, summary: describeToken(out), message: `The token looks fine, but we couldn't reach Meta to list its ad accounts (${list.transport}).`, hint: "Check this server can reach graph.facebook.com, then check the token again. Nothing has been saved." };

  // ── 4. nothing visible: say which of the three causes it is ──
  if (!out.adAccounts.length) {
    const permissionRefusal = isPermissionError(list.error);
    let cause: MetaZeroCause;
    if (!hasAds && (scopes.length > 0 || permissionRefusal)) cause = "missing_ads_management";
    else {
      out.businesses = await listBusinesses(token);
      cause = out.businesses.length ? "not_assigned" : "wrong_business";
    }
    const c = META_ZERO_CAUSES[cause];
    out.zeroCause = cause;
    out.zeroSteps = c.steps;
    out.rightsProblem =
      cause === "wrong_business"
        ? {
            what: "This token was made inside a different Meta Business than the one that owns this brand's ad account, and only an admin of that other business can make the right one.",
            roleNeeded: "Admin of the Meta Business Manager that owns the brand's ad account",
            handoff: true,
          }
        : cause === "not_assigned" && permissionRefusal
          ? {
              what: "Meta refused to list ad accounts for this token, which means its system user has no role on them yet.",
              roleNeeded: "Admin of that Meta Business (to assign the ad account with Manage campaigns)",
              handoff: true,
            }
          : null;
    return {
      ...out,
      summary: describeToken(out),
      message: `The token works${out.identity?.name ? ` and belongs to ${out.identity.name}` : ""}, but it can't see any ad account. ${c.title}.`,
      hint: `${c.why} ${c.steps[0]}${list.error && !permissionRefusal ? ` (Meta's own words: ${quote(list.error, "no detail")}.)` : ""}`,
    };
  }

  // ── it works: the picker takes it from here ──
  const noTerms = out.adAccounts.filter((a) => a.termsAccepted === false);
  out.summary = describeToken(out);
  const lifeHint =
    tokenType === "system_user"
      ? out.neverExpires
        ? "Tick the ad account below and save — that's the last step."
        : `Tick the ad account below and save. One thing to diarise: this system-user token has an expiry set, so regenerate it with expiry Never when you get the chance.`
      : "Tick the ad account below and save — it will work today. Worth knowing: this is a personal login token, so it stops working when it expires or when that person's password changes, and uploads fail until someone signs in again. A system-user token from Business settings does the same job and doesn't expire.";
  return {
    ...out,
    ok: true,
    message: `Works. ${tokenType === "system_user" ? "A system-user token" : tokenType === "user" ? "A personal login token" : "A token"}${hasAds ? " with ads_management" : ""}, and it can see ${out.adAccounts.length} ad account${out.adAccounts.length === 1 ? "" : "s"}.`,
    hint: noTerms.length
      ? `${lifeHint} ${noTerms.length === out.adAccounts.length ? "None of these accounts" : `${noTerms.length} of these accounts`} has the Custom Audience terms accepted yet — pick one and we'll show you its terms page before anything is uploaded.`
      : lifeHint,
  };
}

/**
 * The terms-of-service trap, detected rather than guessed: Meta refuses Custom Audience calls with
 * subcode 1870034 / 1870090 until someone accepts the terms once per ad account. Run before the
 * first sync, and again behind the "Check again" button. Audience+ never accepts them for anyone —
 * it is a legal agreement.
 */
export async function checkMetaCustomAudienceTerms(token: string, adAccountId: string): Promise<MetaTermsCheck> {
  const digits = String(adAccountId ?? "").replace(/^act_/, "").replace(/\D/g, "");
  const tosUrl = metaTosUrl(digits);
  if (!digits)
    return { adAccountId: "", accepted: false, reason: "unknown", message: "No ad account was chosen.", hint: "Pick the brand's ad account from the list above, then check again.", tosUrl, subcode: null };

  const r = await graph<{ data?: unknown[] }>(`act_${digits}/customaudiences?fields=id&limit=1`, token);
  if (r.ok)
    return {
      adAccountId: `act_${digits}`,
      accepted: true,
      reason: "ok",
      message: "Meta accepted a Custom Audience call on this ad account, so the terms are accepted and this token may write to it.",
      hint: "Nothing left to do here — save the connection.",
      tosUrl,
      subcode: null,
    };
  if (r.transport)
    return {
      adAccountId: `act_${digits}`,
      accepted: false,
      reason: "unknown",
      message: `We couldn't reach Meta to check (${r.transport}).`,
      hint: "Check this server can reach graph.facebook.com, then press Check again.",
      tosUrl,
      subcode: null,
    };
  const subcode = r.error?.error_subcode ?? null;
  if (isTermsError(r.error))
    return {
      adAccountId: `act_${digits}`,
      accepted: false,
      reason: "terms",
      message: "Nobody has accepted the Custom Audience terms for this ad account yet, so Meta refuses every upload to it.",
      hint: "Open this account's terms page, read and accept them, then press Check again. It is one click, once per ad account, and it has to be a person — we will never accept a legal agreement on your behalf.",
      tosUrl,
      subcode,
    };
  if (isTokenError(r.error))
    return {
      adAccountId: `act_${digits}`,
      accepted: false,
      reason: "invalid_token",
      message: "Meta says the token is no longer valid.",
      hint: "Generate a new system-user token with ads_management (expiry Never) and paste it again.",
      tosUrl,
      subcode,
    };
  if (isPermissionError(r.error))
    return {
      adAccountId: `act_${digits}`,
      accepted: false,
      reason: "permission",
      message: "The token can see this ad account but isn't allowed to read its Custom Audiences.",
      hint: "In Business settings → Users → System users → Add assets → Ad accounts, switch on Manage campaigns for this account, then press Check again. No new token is needed.",
      tosUrl,
      subcode,
    };
  return {
    adAccountId: `act_${digits}`,
    accepted: false,
    reason: "unknown",
    message: `Meta refused the check: ${quote(r.error, `HTTP ${r.status}`)}`,
    hint: "Try Check again in a moment. If it keeps happening, open the account's terms page — an un-accepted Custom Audience agreement is by far the commonest cause.",
    tosUrl,
    subcode,
  };
}
