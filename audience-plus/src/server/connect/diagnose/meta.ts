import "server-only";
import { check, ordered, type Step } from "./kit";
import { evidenceOf, probe, scrub } from "./probe";
import { lookup, metaError } from "./dictionary";
import type { Check } from "./types";
import type { MetaLoad } from "./load";

/**
 * Meta (Facebook/Instagram) Custom Audience checks, in dependency order.
 *
 * Calibration that matters: a new Meta app already has **Standard Access** to Ads Management,
 * and Standard is enough to create and update Custom Audiences on ad accounts the app's own
 * business owns. App Review / Advanced Access only raises rate limits (~5k vs ~190k audience
 * calls an hour) which Audience+ volumes never approach — so a granted ads_management is a
 * plain pass with no App Review talk. The things that really block real setups are a missing
 * role on the ad account's business and the un-accepted Custom Audience terms.
 */

export const META_STEPS: Step[] = [
  { id: "meta.app", title: "Agency Meta app saved" },
  { id: "meta.app_id", title: "App ID looks like a Meta one" },
  { id: "meta.app_secret", title: "App secret saved" },
  { id: "meta.redirect_uri", title: "Redirect URI registered in Facebook Login" },
  { id: "meta.token", title: "An access token is available" },
  { id: "meta.permissions", title: "Permission to manage ads" },
  { id: "meta.token_expiry", title: "Token type and expiry" },
  { id: "meta.ad_account", title: "Ad account reachable and active" },
  { id: "meta.custom_audience_tos", title: "Custom Audience terms accepted" },
  { id: "meta.graph_version", title: "Graph API version still answering" },
];

const ACCOUNT_STATUS: Record<number, { label: string; ok: boolean; what: string }> = {
  1: { label: "active", ok: true, what: "" },
  2: { label: "disabled", ok: false, what: "Meta has disabled this ad account — usually a policy or payment problem that has to be resolved in Ads Manager." },
  3: { label: "unsettled", ok: false, what: "There's an unpaid balance on the ad account; audiences stay unusable until billing is settled." },
  7: { label: "pending risk review", ok: false, what: "Meta is reviewing the account; nothing can be uploaded until the review clears." },
  8: { label: "pending settlement", ok: false, what: "A payment is pending settlement on the account." },
  9: { label: "in grace period", ok: true, what: "The account is in a grace period — audiences still work, but fix billing before it lapses." },
  100: { label: "pending closure", ok: false, what: "The account is being closed." },
  101: { label: "closed", ok: false, what: "This ad account is closed — pick another one." },
  201: { label: "any active", ok: true, what: "" },
  202: { label: "any closed", ok: false, what: "This ad account is closed — pick another one." },
};

const CREATE_APP_STEPS = [
  "Open developers.facebook.com/apps and click Create app.",
  "Choose the \"Other\" app type and then Business, and connect it to the agency's Business Manager.",
  "Add the Facebook Login product (Use cases → Authentication and account creation → Customise).",
  "Under Facebook Login → Settings, paste the Audience+ redirect URI shown below into Valid OAuth Redirect URIs and save.",
  "Open App settings → Basic, copy the App ID and App secret, and paste both into Audience+ → Settings → Ad accounts → Meta.",
];

type Ctx = { got: Map<string, Check>; secrets: (string | null | undefined)[] };
const put = (ctx: Ctx, c: Check) => void ctx.got.set(c.id, c);

const dateWords = (unix: number) =>
  new Date(unix * 1000).toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric" });

/** Find a Graph version that answers. Cheap: /me with the token we already have. */
async function resolveVersion(preferred: string | undefined | null, token: string) {
  const cands = [preferred?.trim().replace(/^(\d)/, "v$1"), ...Array.from({ length: 10 }, (_, i) => `v${28 - i}.0`)].filter(Boolean) as string[];
  const tried: string[] = [];
  for (const v of [...new Set(cands)]) {
    const r = await probe<{ id?: string; error?: { message?: string; code?: number; error_subcode?: number } }>(`https://graph.facebook.com/${v}/me?fields=id&access_token=${encodeURIComponent(token)}`);
    tried.push(v);
    const msg = r.json?.error?.message ?? "";
    const versionGone = /unknown path|unsupported.*version|does not exist/i.test(msg) && r.json?.error?.code !== 190;
    if (versionGone) continue;
    return { version: v, response: r, tried, transport: r.status === 0 ? r.failure : null };
  }
  return { version: null, response: null, tried, transport: null as string | null };
}

export async function metaChecks(load: MetaLoad): Promise<Check[]> {
  const ctx: Ctx = { got: new Map(), secrets: [load.app?.app_secret, load.connection?.token, load.manual?.accessToken] };
  const S = (s: string) => scrub(s, ctx.secrets);
  const app = load.app;

  // 1 ── the agency's Meta app
  if (!app) {
    put(
      ctx,
      check("meta.app", "Agency Meta app saved", "fail", load.agencyReadError ?? "Audience+ has no Meta app for this agency yet, so \"Continue with Facebook\" has nothing to open. This is step one and it's done once for the whole agency.", {
        fix: CREATE_APP_STEPS,
        docsUrl: "https://developers.facebook.com/docs/development/create-an-app",
        copy: { label: "Redirect URI to register", value: load.redirect },
      }),
    );
    return ordered(META_STEPS, ctx.got, {
      detail: "Not set up yet — this can only be checked once the agency's Meta app is saved.",
      fix: ["Create the Meta app and save its App ID and App secret (see the first item above), then re-run these checks."],
    });
  }
  put(ctx, check("meta.app", "Agency Meta app saved", "pass", "The agency's Meta app is saved and encrypted. Every brand signs in through this one app."));

  // 2 ── app id shape
  const appId = (app.app_id ?? "").trim();
  put(
    ctx,
    /^\d{10,20}$/.test(appId)
      ? check("meta.app_id", "App ID looks like a Meta one", "pass", "The saved App ID is all digits, which is what Meta issues.")
      : check("meta.app_id", "App ID looks like a Meta one", "fail", "The saved App ID isn't the shape Meta issues — it should be 15 or 16 digits with nothing else. The App secret or a Business ID is easy to paste here by mistake.", {
          fix: [
            "Open developers.facebook.com/apps and select the app.",
            "Go to App settings → Basic.",
            "Copy the App ID (digits only) with the copy icon.",
            "Paste it into Audience+ → Settings → Ad accounts → Meta and save.",
          ],
          docsUrl: "https://developers.facebook.com/apps",
        }),
  );

  // 3 ── app secret present
  put(
    ctx,
    app.app_secret?.trim()
      ? check("meta.app_secret", "App secret saved", "pass", "An app secret is saved. Audience+ needs it to exchange a login for a long-lived token and to read token details.")
      : check("meta.app_secret", "App secret saved", "fail", "No app secret is saved, so Facebook logins can't be completed and token details can't be read.", {
          fix: [
            "Open developers.facebook.com/apps → your app → App settings → Basic.",
            "Next to App secret, click Show and copy the value.",
            "Paste it into Audience+ → Settings → Ad accounts → Meta and save.",
          ],
          docsUrl: "https://developers.facebook.com/apps",
        }),
  );

  // 4 ── redirect URI
  put(
    ctx,
    load.connectionCount > 0
      ? check("meta.redirect_uri", "Redirect URI registered in Facebook Login", "pass", "A Facebook login has completed on this install, which only happens when the redirect URI is registered — so this is correct. Register the new one if the app's address changes.", {
          copy: { label: "Redirect URI", value: load.redirect },
        })
      : check("meta.redirect_uri", "Redirect URI registered in Facebook Login", "warn", "Can't be confirmed until one login succeeds. If Facebook shows \"URL blocked: This redirect failed…\", this is the cause — Meta matches the value exactly, so a trailing slash or http instead of https breaks it.", {
          fix: [
            "Copy the redirect URI below with the copy button.",
            "Open developers.facebook.com → your app → Facebook Login → Settings.",
            "Paste it into Valid OAuth Redirect URIs and click Save changes.",
            "Check Client OAuth login and Web OAuth login are both switched on.",
            "Use the comparison tool below to confirm the two strings match, then try the login again.",
          ],
          docsUrl: "https://developers.facebook.com/docs/facebook-login/security#surfacearea",
          copy: { label: "Redirect URI", value: load.redirect },
        }),
  );

  // 5 ── a token, and which kind
  const conn = load.connection;
  const oauthToken = conn?.token ?? null;
  const manualToken = load.manual?.accessToken ?? null;
  const usingOauth = load.settings.meta?.source === "oauth" ? !!oauthToken : !!oauthToken;
  const token = usingOauth ? oauthToken : manualToken;
  const tokenFrom = usingOauth ? `the Facebook login by ${conn?.label ?? "a Facebook user"}` : "the system-user token in Settings → Credentials → Meta Marketing API";

  if (!token) {
    put(
      ctx,
      check("meta.token", "An access token is available", "fail", conn?.tokenError ?? "There's no Meta access token for this brand — neither a Facebook login nor a system-user token in Settings → Credentials.", {
        fix: [
          "Easiest: open Audience+ → Settings → Ad accounts and click Continue with Facebook, then allow the ads permissions.",
          "Or, for a token that never expires: business.facebook.com → Business settings → Users → System users → Add.",
          "Give that system user the ad account with Manage campaigns, then Generate new token with ads_management (no expiry).",
          "Paste it into Settings → Credentials → Meta Marketing API together with the ad account ID (act_…).",
          "Re-run these checks.",
        ],
        docsUrl: "https://developers.facebook.com/docs/marketing-api/system-users",
      }),
    );
    return ordered(META_STEPS, ctx.got, {
      detail: "Not checked yet — this one needs a Meta access token first. Nothing is wrong; the setup just hasn't got this far.",
      fix: ["Continue with Facebook in Settings → Ad accounts (or save a system-user token), then re-run these checks."],
    });
  }
  put(
    ctx,
    check("meta.token", "An access token is available", "pass", `Using ${tokenFrom}.${!usingOauth && oauthToken ? " A Facebook login also exists for this brand." : ""}${usingOauth && manualToken ? " A system-user token is also saved as a fallback." : ""}`),
  );

  // 6 ── version (needed by every call below)
  const rv = await resolveVersion(app.graph_version ?? load.manual?.apiVersion, token);
  if (!rv.version) {
    put(
      ctx,
      check("meta.graph_version", "Graph API version still answering", "warn", rv.transport ? "graph.facebook.com couldn't be reached from this server, so nothing at Meta could be checked." : "No Graph API version answered, which is unusual — the token may be malformed.", {
        fix: rv.transport
          ? ["Check this server can reach graph.facebook.com (proxy, firewall or DNS).", "Re-run these checks."]
          : ["Open Settings → Ad accounts and sign in with Facebook again to replace the token.", "Re-run these checks."],
        evidence: `tried ${rv.tried.slice(0, 3).join(", ")}`,
      }),
    );
    return ordered(META_STEPS, ctx.got, {
      detail: "Not checked — Meta didn't answer, so nothing further could be tested.",
      fix: ["Fix the connectivity or the token above, then re-run these checks."],
    });
  }
  const base = `https://graph.facebook.com/${rv.version}`;
  const me = rv.response as { ok: boolean; status: number; json: { id?: string; error?: { message?: string; code?: number; error_subcode?: number } } | null; text: string; failure: string | null };

  if (!me.ok) {
    const entry = metaError(me.json?.error);
    put(
      ctx,
      check("meta.permissions", "Permission to manage ads", "fail", entry ? `${entry.title}. ${entry.means}` : `Meta rejected the token (${S(me.json?.error?.message ?? `HTTP ${me.status}`)}).`, {
        fix: entry?.fix ?? ["Open Settings → Ad accounts and click Continue with Facebook to get a fresh token.", "Allow the ads permissions.", "Re-run these checks."],
        docsUrl: entry?.docsUrl,
        evidence: evidenceOf(me, entry?.id ?? me.json?.error?.code ?? null),
      }),
    );
    put(ctx, check("meta.graph_version", "Graph API version still answering", "pass", `Meta answered on ${rv.version}, so the API version isn't the problem.`, { evidence: rv.version }));
    return ordered(META_STEPS, ctx.got, {
      detail: "Not checked — Meta rejected the token, so the ad account couldn't be inspected.",
      fix: ["Replace the token as described above, then re-run these checks."],
    });
  }

  // 7 ── /debug_token: type, expiry, scopes (needs the app access token)
  const appAccess = `${appId}|${app.app_secret ?? ""}`;
  const dbg = await probe<{
    data?: { app_id?: string; type?: string; application?: string; expires_at?: number; data_access_expires_at?: number; is_valid?: boolean; scopes?: string[]; error?: { message?: string; code?: number } };
    error?: { message?: string; code?: number; error_subcode?: number };
  }>(`${base}/debug_token?input_token=${encodeURIComponent(token)}&access_token=${encodeURIComponent(appAccess)}`);
  const d = dbg.json?.data;
  const debugScopes = d?.scopes ?? [];

  // 6b ── ads_management permission
  const perms = await probe<{ data?: { permission: string; status: string }[]; error?: { message?: string; code?: number; error_subcode?: number } }>(
    `${base}/me/permissions?access_token=${encodeURIComponent(token)}`,
  );
  const rows = perms.json?.data ?? [];
  const granted = rows.filter((r) => r.status === "granted").map((r) => r.permission);
  const declined = rows.filter((r) => r.status === "declined").map((r) => r.permission);
  const hasAds = granted.includes("ads_management") || debugScopes.includes("ads_management");
  const systemUser = (d?.type ?? "").toUpperCase().includes("SYSTEM");

  if (hasAds) {
    put(
      ctx,
      check("meta.permissions", "Permission to manage ads", "pass", `ads_management is granted${rows.length ? "" : systemUser ? " (read from the token itself — Meta doesn't list permissions for system-user tokens)" : ""}, which is all a Custom Audience upload needs.`, {
        evidence: "ads_management granted",
      }),
    );
  } else if (!rows.length && !debugScopes.length) {
    put(
      ctx,
      check("meta.permissions", "Permission to manage ads", "warn", "Meta didn't list any permissions for this token, so this couldn't be confirmed. That's normal for some system-user tokens; the ad account check below is the real test.", {
        fix: [
          "If this is a system-user token, check business.facebook.com → Business settings → Users → System users → your user → the token's permissions include ads_management.",
          "Otherwise sign in again with Continue with Facebook and allow the ads permissions.",
          "Re-run these checks.",
        ],
        docsUrl: "https://developers.facebook.com/docs/marketing-api/system-users",
        evidence: evidenceOf(perms, perms.json?.error?.code ?? null),
      }),
    );
  } else {
    const entry = lookup("10")!;
    put(
      ctx,
      check(
        "meta.permissions",
        "Permission to manage ads",
        "fail",
        `ads_management isn't granted on this token${declined.includes("ads_management") ? " (it was declined on the Facebook consent screen)" : ""}. The likeliest cause is that this token's user has no role on the ad account's business — Standard Access, which every Meta app has by default, covers Custom Audiences but only for people with a role there.`,
        {
          fix: [
            "Open business.facebook.com → Business settings → Users and check the signed-in person (or system user) is listed.",
            "Under Accounts → Ad accounts, select the ad account and add that person with Manage campaigns.",
            "In Audience+, Settings → Ad accounts → Continue with Facebook again, and leave the ads permission ticked.",
            "Only if the ad account belongs to someone else's business does the app need Advanced Access via App Review (developers.facebook.com → App Review → Permissions and features → ads_management); Advanced Access otherwise just raises rate limits, which Audience+ never reaches.",
            "Re-run these checks.",
          ],
          docsUrl: entry.docsUrl,
          evidence: rows.length ? `granted: ${granted.slice(0, 4).join(", ") || "none"}` : "no permissions listed",
        },
      ),
    );
  }

  // 7b ── token type + expiry, in plain dates
  if (!d) {
    const entry = metaError(dbg.json?.error);
    put(
      ctx,
      check("meta.token_expiry", "Token type and expiry", "warn", entry ? `${entry.title}. ${entry.means}` : "Meta wouldn't describe this token, so its expiry date is unknown. This is usually the app secret not matching the app the token came from.", {
        fix: entry?.fix ?? ["Check the App ID and App secret in Settings → Ad accounts → Meta belong to the same app the token was issued for.", "Re-run these checks."],
        docsUrl: "https://developers.facebook.com/tools/debug/accesstoken",
        evidence: evidenceOf(dbg, dbg.json?.error?.code ?? null),
      }),
    );
  } else {
    const kind = systemUser ? "system-user token" : (d.type ?? "USER").toUpperCase() === "PAGE" ? "Page token" : "user token";
    const expires = d.expires_at ?? 0;
    const dataAccess = d.data_access_expires_at ?? 0;
    const now = Math.floor(Date.now() / 1000);
    const days = expires ? Math.round((expires - now) / 86400) : null;
    const dataDays = dataAccess ? Math.round((dataAccess - now) / 86400) : null;
    if (d.is_valid === false) {
      const entry = metaError(d.error ?? { code: 190 });
      put(
        ctx,
        check("meta.token_expiry", "Token type and expiry", "fail", `Meta reports this ${kind} as no longer valid. ${entry?.means ?? ""}`.trim(), {
          fix: entry?.fix ?? ["Open Settings → Ad accounts and click Continue with Facebook.", "Allow the ads permissions.", "Re-run these checks."],
          docsUrl: "https://developers.facebook.com/tools/debug/accesstoken",
          evidence: "debug_token: is_valid false",
        }),
      );
    } else if (!expires) {
      put(
        ctx,
        check("meta.token_expiry", "Token type and expiry", "pass", `This is a ${kind} and it doesn't expire${dataDays !== null ? `, though Meta's data access for it lapses on ${dateWords(dataAccess)} (${dataDays} days) unless the app stays in use` : ""}. Nothing to diarise.`, {
          evidence: `${kind} · no expiry`,
        }),
      );
    } else if (days !== null && days <= 14) {
      put(
        ctx,
        check("meta.token_expiry", "Token type and expiry", "warn", `This ${kind} expires on ${dateWords(expires)} — ${days <= 0 ? "that's today or past" : `${days} day${days === 1 ? "" : "s"} away`}. Syncs will start failing then unless it's replaced.`, {
          fix: [
            "Replace it with a system-user token, which doesn't expire: business.facebook.com → Business settings → Users → System users → Add.",
            "Give the system user the ad account with Manage campaigns, then Generate new token with ads_management and no expiry.",
            "Paste it into Settings → Credentials → Meta Marketing API.",
            "Or simply click Continue with Facebook again for another ~60 days.",
          ],
          docsUrl: "https://developers.facebook.com/docs/marketing-api/system-users",
          evidence: `${kind} · expires ${new Date(expires * 1000).toISOString().slice(0, 10)}`,
        }),
      );
    } else {
      put(
        ctx,
        check("meta.token_expiry", "Token type and expiry", "pass", `This is a ${kind} and it expires on ${dateWords(expires)} (${days} days away)${dataDays !== null && dataDays < (days ?? 0) ? `; Meta's data access for it lapses earlier, on ${dateWords(dataAccess)}` : ""}. A system-user token would never expire, if you'd rather not diarise it.`, {
          evidence: `${kind} · expires ${new Date(expires * 1000).toISOString().slice(0, 10)}`,
        }),
      );
    }
  }

  // 8 ── ad account
  const rawAcct = load.settings.meta?.adAccountId ?? load.manual?.adAccountId ?? "";
  const acctDigits = rawAcct.replace(/^act_/, "").replace(/\D/g, "");
  if (!acctDigits) {
    put(
      ctx,
      check("meta.ad_account", "Ad account reachable and active", "fail", "No Meta ad account is chosen for this brand yet, so there's nowhere to put the audience.", {
        fix: [
          "Open Audience+ → Settings → Ad accounts.",
          "Under Meta, open the account picker next to the signed-in login and choose the client's ad account.",
          "If you're using a system-user token instead, put the ad account ID (act_1234567890) in Settings → Credentials → Meta Marketing API.",
          "Save, then re-run these checks.",
        ],
      }),
    );
    return ordered(META_STEPS, ctx.got, {
      detail: "Not checked — choose the brand's Meta ad account first.",
      fix: ["Pick the ad account in Settings → Ad accounts, then re-run these checks."],
    });
  }
  const acct = `act_${acctDigits}`;
  const ar = await probe<{ id?: string; name?: string; account_status?: number; currency?: string; error?: { message?: string; code?: number; error_subcode?: number } }>(
    `${base}/${acct}?fields=id,name,account_status,currency&access_token=${encodeURIComponent(token)}`,
  );
  if (!ar.ok) {
    const entry = metaError(ar.json?.error);
    put(
      ctx,
      check("meta.ad_account", "Ad account reachable and active", "fail", entry ? `${entry.title} (${acct}). ${entry.means}` : `Meta wouldn't return ad account ${acct} for this token (${S(ar.json?.error?.message ?? `HTTP ${ar.status}`)}).`, {
        fix: entry?.fix ?? [
          `Check the ad account ID: it's the number after act_ in Ads Manager's URL (${acct} is what's saved).`,
          "Open business.facebook.com → Business settings → Accounts → Ad accounts, select it, and add the signed-in person with Manage campaigns.",
          "Re-run these checks.",
        ],
        docsUrl: entry?.docsUrl ?? "https://www.facebook.com/business/help/442345745885606",
        evidence: evidenceOf(ar, entry?.id ?? ar.json?.error?.code ?? null),
      }),
    );
  } else {
    const st = ACCOUNT_STATUS[ar.json?.account_status ?? -1];
    put(
      ctx,
      !st
        ? check("meta.ad_account", "Ad account reachable and active", "warn", `Ad account "${ar.json?.name ?? acct}" is readable, but Meta reports an unfamiliar status code (${ar.json?.account_status}). Check it in Ads Manager before relying on a sync.`, {
            fix: ["Open business.facebook.com → Billing for this ad account and clear anything it flags.", "Re-run these checks."],
            evidence: `account_status ${ar.json?.account_status}`,
          })
        : st.ok
          ? check("meta.ad_account", "Ad account reachable and active", "pass", `Ad account "${ar.json?.name ?? acct}" (${acct}) is readable and ${st.label}${ar.json?.currency ? `, billed in ${ar.json.currency}` : ""}.${st.what ? ` ${st.what}` : ""}`, { evidence: `${st.label}` })
          : check("meta.ad_account", "Ad account reachable and active", "fail", `Ad account "${ar.json?.name ?? acct}" is readable but ${st.label}. ${st.what}`, {
              fix: [
                "Open business.facebook.com and switch to this ad account.",
                "Go to Billing and settle anything outstanding, or follow the notice Meta shows at the top.",
                "If the account is closed, pick a different one in Settings → Ad accounts.",
                "Re-run these checks.",
              ],
              docsUrl: "https://www.facebook.com/business/help/1898243702660789",
              evidence: `account_status ${ar.json?.account_status} (${st.label})`,
            }),
    );
  }

  // 9 ── Custom Audience terms of service
  const ca = await probe<{ data?: unknown[]; error?: { message?: string; code?: number; error_subcode?: number } }>(
    `${base}/${acct}/customaudiences?fields=id&limit=1&access_token=${encodeURIComponent(token)}`,
  );
  if (ca.ok) {
    put(ctx, check("meta.custom_audience_tos", "Custom Audience terms accepted", "pass", "The ad account's Custom Audiences answer, so the Custom Audience terms are accepted and this token may write to them.", { evidence: "HTTP 200" }));
  } else {
    const entry = metaError(ca.json?.error);
    const tos = entry && (entry.id === "1870034" || entry.id === "1870090");
    put(
      ctx,
      check(
        "meta.custom_audience_tos",
        "Custom Audience terms accepted",
        entry ? "fail" : "warn",
        tos
          ? `${entry!.title}. ${entry!.means} It's one click, once per ad account.`
          : entry
            ? `${entry.title}. ${entry.means}`
            : `The ad account's Custom Audiences couldn't be listed (${S(ca.json?.error?.message ?? `HTTP ${ca.status}`)}), so whether the terms are accepted is unconfirmed.`,
        {
          fix: tos
            ? [
                "Open business.facebook.com/ads/manage/customaudiences/tos while logged in as an admin of this ad account.",
                `Choose ad account ${acct} in the picker at the top of that page.`,
                "Read the terms and click Accept terms.",
                "If the page says you don't have permission, ask an admin of that ad account to click it.",
                "Re-run these checks.",
              ]
            : (entry?.fix ?? [
                "Open business.facebook.com/ads/manage/customaudiences/tos as an admin of this ad account and accept the terms if they're offered.",
                "Check the token's user has Manage campaigns on the ad account.",
                "Re-run these checks.",
              ]),
          docsUrl: tos ? "https://business.facebook.com/ads/manage/customaudiences/tos" : entry?.docsUrl,
          evidence: evidenceOf(ca, entry?.id ?? ca.json?.error?.error_subcode ?? ca.json?.error?.code ?? null),
        },
      ),
    );
  }

  // 10 ── graph version
  const preferred = (app.graph_version ?? load.manual?.apiVersion ?? "").trim();
  put(
    ctx,
    !preferred
      ? check("meta.graph_version", "Graph API version still answering", "pass", `No version was pinned, and Audience+ found ${rv.version} answering — it keeps itself current.`, { evidence: rv.version })
      : preferred === rv.version
        ? check("meta.graph_version", "Graph API version still answering", "pass", `The saved Graph API version ${rv.version} is still live.`, { evidence: rv.version })
        : check("meta.graph_version", "Graph API version still answering", "warn", `The saved Graph API version ${preferred} no longer answers; ${rv.version} does. Audience+ has switched to it, so nothing is broken — Meta retires versions roughly every two years.`, {
            fix: [`Nothing to do: ${rv.version} is used automatically.`, "If a sync fails with \"unknown path\" later, re-run these checks."],
            docsUrl: "https://developers.facebook.com/docs/graph-api/changelog",
            evidence: `${preferred} → ${rv.version}`,
          }),
  );

  return ordered(META_STEPS, ctx.got, { detail: "Not checked in this run.", fix: ["Press Re-run checks."] });
}
