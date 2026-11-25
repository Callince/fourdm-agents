import "server-only";
import { check, ordered, type Step } from "./kit";
import { evidenceOf, probe, scrub } from "./probe";
import { googleError, lookup } from "./dictionary";
import type { Check } from "./types";
import type { GoogleLoad } from "./load";

/**
 * Google Ads OAuth checks, in dependency order. Nothing here throws: a check either reports
 * what it found, or reports that it couldn't be run yet and what to do first.
 */

export const GOOGLE_STEPS: Step[] = [
  { id: "google.customer_match_api_eligibility", title: "Is the Google Ads API Customer Match route even open?" },
  { id: "google.app", title: "Agency Google sign-in app saved" },
  { id: "google.client_id", title: "OAuth client ID looks like a Google one" },
  { id: "google.client_secret", title: "OAuth client secret saved" },
  { id: "google.redirect_uri", title: "Redirect URI registered in Google Cloud" },
  { id: "google.login", title: "Someone has signed in with Google" },
  { id: "google.refresh_token", title: "The saved sign-in still works" },
  { id: "google.scope", title: "Google Ads permission granted" },
  { id: "google.developer_token", title: "Developer token (retired by Google · optional)" },
  { id: "google.project_access", title: "Google Cloud project's Google Ads API access level" },
  { id: "google.account", title: "Ad account chosen and reachable" },
  { id: "google.customer_match", title: "Customer Match usable on that account" },
  { id: "google.api_version", title: "Google Ads API version still answering" },
];

/** The id the verdict treats as a hard stop on the legacy Google Ads API Customer Match path. */
export const GOOGLE_CLOSED_ROUTE_ID = "google.customer_match_api_eligibility";

const CLIENT_ID_SHAPE = /^\d{6,}-[a-z0-9]+\.apps\.googleusercontent\.com$/i;
const digits = (s: string | undefined | null) => (s ?? "").replace(/\D/g, "");
const dash = (id: string) => (id.length === 10 ? `${id.slice(0, 3)}-${id.slice(3, 6)}-${id.slice(6)}` : id);

const CREATE_CLIENT_STEPS = [
  "Open console.cloud.google.com and pick (or create) a project for the agency.",
  "Go to APIs & Services → Library, search for \"Google Ads API\" and click Enable.",
  "Go to APIs & Services → OAuth consent screen, choose External, fill in the app name and support email, then click Publish app (Testing mode expires every sign-in after 7 days).",
  "Go to APIs & Services → Credentials → Create credentials → OAuth client ID → Application type: Web application.",
  "Under Authorised redirect URIs paste the Audience+ redirect URI shown below, then click Create.",
  "Copy the Client ID and Client secret into Audience+ → Settings → Ad accounts → Google. There is no developer token to fetch: Google retired them on 9 September 2026 and the project's own access level replaced them.",
];

/** The Google Ads API access level now belongs to the Cloud project, not to a developer token. */
const PROJECT_ACCESS_DOCS = "https://developers.google.com/google-ads/api/docs/access-levels";

type Ctx = {
  got: Map<string, Check>;
  secrets: (string | null | undefined)[];
};

const put = (ctx: Ctx, c: Check) => void ctx.got.set(c.id, c);

/** Try the cached version first, then walk back through live versions. Returns the one that answered. */
async function resolveVersion(preferred: string | undefined, accessToken: string, developerToken: string) {
  const cands = [preferred?.trim().replace(/^(\d)/, "v$1"), ...Array.from({ length: 12 }, (_, i) => `v${28 - i}`)].filter(Boolean) as string[];
  const tried: string[] = [];
  for (const v of [...new Set(cands)]) {
    const r = await probe<{ resourceNames?: string[]; error?: { message?: string; status?: string } }>(`https://googleads.googleapis.com/${v}/customers:listAccessibleCustomers`, {
      headers: { authorization: `Bearer ${accessToken}`, "developer-token": developerToken },
    });
    tried.push(v);
    const versionGone = r.status === 404 || (r.status === 400 && /version/i.test(r.text));
    if (versionGone) continue;
    return { version: v, response: r, tried, transport: r.status === 0 ? r.failure : null };
  }
  return { version: null, response: null, tried, transport: null as string | null };
}

/**
 * The April 2026 closure, decided from our own history: Google refuses Customer Match ingest
 * and remove calls from any Cloud project that hadn't already been sending them, so a successful
 * past upload from this install is the only evidence that the project is inside the old set.
 */
function customerMatchRouteCheck(load: GoogleLoad): Check {
  const entry = lookup("CUSTOMER_MATCH_PROJECT_NOT_ELIGIBLE")!;
  if (load.priorCustomerMatch.runs > 0) {
    return check(GOOGLE_CLOSED_ROUTE_ID, "Is the Google Ads API Customer Match route even open?", "pass", `Yes, for this project: Audience+ has already completed ${load.priorCustomerMatch.runs} Customer Match upload${load.priorCustomerMatch.runs > 1 ? "s" : ""} through the Google Ads API from here${load.priorCustomerMatch.lastAt ? ` (most recently ${load.priorCustomerMatch.lastAt.slice(0, 10)})` : ""}, so Google's 1 April 2026 cut-off for new integrations doesn't apply to it.`, {
      evidence: `${load.priorCustomerMatch.runs} prior upload(s)`,
      canRetry: false,
    });
  }
  return check(GOOGLE_CLOSED_ROUTE_ID, "Is the Google Ads API Customer Match route even open?", "fail", "No — and this is not a fault in your setup. Google closed Customer Match on the Google Ads API to new integrations on 1 April 2026: uploads are refused unless that Google Cloud project had already been sending Customer Match requests before then, and no upload has ever succeeded from this install. Finishing the OAuth steps below still gets you a verified, working Google sign-in, but the audience upload itself has to go a different way.", {
    fix: entry.fix,
    docsUrl: entry.docsUrl,
    canRetry: false,
    evidence: "no prior Customer Match upload from this install",
  });
}

export async function googleChecks(load: GoogleLoad): Promise<Check[]> {
  const ctx: Ctx = { got: new Map(), secrets: [load.app?.client_secret, load.app?.developer_token, load.connection?.token] };
  const S = (s: string) => scrub(s, ctx.secrets);
  const app = load.app;

  // 0 ── the one thing worth knowing before any console work
  put(ctx, customerMatchRouteCheck(load));

  // 1 ── the agency's OAuth client
  if (!app) {
    put(
      ctx,
      check("google.app", "Agency Google sign-in app saved", "fail", load.agencyReadError ?? "Audience+ has no Google OAuth client for this agency yet, so the \"Sign in with Google\" button has nothing to open. This is step one and it's done once for the whole agency.", {
        fix: CREATE_CLIENT_STEPS,
        docsUrl: "https://developers.google.com/google-ads/api/docs/oauth/cloud-project",
        copy: { label: "Redirect URI to register", value: load.redirect },
      }),
    );
    return ordered(GOOGLE_STEPS, ctx.got, {
      detail: "Not set up yet — this can only be checked once the agency's Google OAuth client is saved.",
      fix: ["Save the agency's Google OAuth client (see the first item above), then re-run these checks."],
    });
  }
  put(ctx, check("google.app", "Agency Google sign-in app saved", "pass", "The agency's Google OAuth client is saved and encrypted. Every brand signs in through this one client."));

  // 2 ── client id shape
  const idOk = CLIENT_ID_SHAPE.test((app.client_id ?? "").trim());
  put(
    ctx,
    idOk
      ? check("google.client_id", "OAuth client ID looks like a Google one", "pass", "The saved client ID has the shape Google issues (it ends in .apps.googleusercontent.com).")
      : check("google.client_id", "OAuth client ID looks like a Google one", "fail", "The saved client ID isn't the shape Google issues. A real one looks like 123456789012-abc123def456.apps.googleusercontent.com — it's easy to paste the Cloud project number or another saved value here by mistake.", {
          fix: [
            "Open console.cloud.google.com → APIs & Services → Credentials.",
            "Under OAuth 2.0 Client IDs, click your Web application client.",
            "Use the copy icon next to Client ID (don't retype it) — it must end in .apps.googleusercontent.com.",
            "Paste it into Audience+ → Settings → Ad accounts → Google and save.",
          ],
          docsUrl: "https://console.cloud.google.com/apis/credentials",
        }),
  );

  // 3 ── client secret present
  const secretOk = !!app.client_secret?.trim();
  put(
    ctx,
    secretOk
      ? check("google.client_secret", "OAuth client secret saved", "pass", "A client secret is saved. Audience+ never shows it again — if you think it's wrong, paste a fresh one.")
      : check("google.client_secret", "OAuth client secret saved", "fail", "No client secret is saved, so Google will refuse to turn a sign-in into a usable token.", {
          fix: [
            "Open console.cloud.google.com → APIs & Services → Credentials → your Web application client.",
            "Under Client secrets, copy the existing secret, or click Add secret if none is shown.",
            "Paste it into Audience+ → Settings → Ad accounts → Google and save.",
          ],
          docsUrl: "https://console.cloud.google.com/apis/credentials",
        }),
  );

  // 4 ── redirect URI
  const signedInBefore = load.connectionCount > 0;
  put(
    ctx,
    signedInBefore
      ? check("google.redirect_uri", "Redirect URI registered in Google Cloud", "pass", "A sign-in has completed on this install, which only happens when the redirect URI matches — so this is registered correctly. If the app's address changes, register the new one.", {
          copy: { label: "Redirect URI", value: load.redirect },
        })
      : check("google.redirect_uri", "Redirect URI registered in Google Cloud", "warn", "This can't be confirmed from here until one sign-in succeeds, and a mismatch is the single most common reason a sign-in fails. Google compares the value character for character — a trailing slash or http instead of https is enough to break it.", {
          fix: [
            "Copy the redirect URI below with the copy button (don't retype it).",
            "Open console.cloud.google.com → APIs & Services → Credentials → your Web application client.",
            "Under Authorised redirect URIs click Add URI, paste it, and delete any near-miss entry that differs only by a slash or http/https.",
            "Click Save, wait a minute, then use the comparison tool below to check the two strings character by character.",
          ],
          docsUrl: "https://developers.google.com/identity/protocols/oauth2/web-server#uri-validation",
          copy: { label: "Redirect URI", value: load.redirect },
        }),
  );

  // 5 ── a login exists
  const conn = load.connection;
  const devTokenPresent = !!app.developer_token?.trim();
  const devTokenCheck = devTokenPresent
    ? check("google.developer_token", "Developer token (retired by Google · optional)", "pass", "A developer token from before Google retired them on 9 September 2026 is saved, and Audience+ still sends it on this older Google Ads API route. It no longer decides what you can call: that access level belongs to the Google Cloud project now, which is the next check.")
    : check("google.developer_token", "Developer token (retired by Google · optional)", "skip", "None saved, and none is needed. Google retired developer tokens on 9 September 2026 — there is nothing left to apply for, and Google Ads API access level now belongs to the Google Cloud project instead. The read-only account checks below use the old header, so they can't run without one, but audience sync never does.", {
        fix: [
          "Nothing to do here. For audience sync use Connections → the Data Manager route, the file export, or Windsor.ai — none of them uses a developer token.",
          "If you happen to hold a token issued before 9 September 2026, paste it in Settings → Ad accounts → Google and re-run these checks to read account names too.",
        ],
        docsUrl: PROJECT_ACCESS_DOCS,
      });
  put(ctx, devTokenCheck);

  if (!conn) {
    put(
      ctx,
      check("google.login", "Someone has signed in with Google", "fail", "No Google account has signed in for this brand yet. The client signs in on Google's own page — Audience+ never sees their password.", {
        fix: [
          "Open Audience+ → Settings → Ad accounts.",
          "Click Sign in with Google (open the link in a private window if you want the client to sign in on their own machine).",
          "Choose the Google account that can see the client's Google Ads account.",
          "Leave every permission ticked, including access to Google Ads, and press Continue.",
          "Come back here and press Re-run checks.",
        ],
      }),
    );
    return ordered(GOOGLE_STEPS, ctx.got, {
      detail: "Not checked yet — this one needs a completed Google sign-in first. Nothing is wrong; the setup just hasn't got this far.",
      fix: ["Complete Sign in with Google in Settings → Ad accounts, then re-run these checks."],
    });
  }
  put(
    ctx,
    check("google.login", "Someone has signed in with Google", "pass", `Signed in as ${conn.label}${load.connectionCount > 1 ? ` (${load.connectionCount} Google logins saved for this brand)` : ""}.${load.selectedMissing ? " Note: the login this brand was pointed at no longer exists, so the newest one was checked instead." : ""}`),
  );

  // 6 ── refresh token health
  if (!conn.token) {
    put(
      ctx,
      check("google.refresh_token", "The saved sign-in still works", "fail", conn.tokenError ?? "The stored sign-in is unreadable.", {
        fix: ["Open Settings → Ad accounts and remove this Google login.", "Click Sign in with Google and sign in again.", "Re-run these checks."],
      }),
    );
    return ordered(GOOGLE_STEPS, ctx.got, {
      detail: "Not checked — the saved sign-in couldn't be read, so nothing could be called at Google.",
      fix: ["Sign in with Google again in Settings → Ad accounts, then re-run these checks."],
    });
  }

  const tok = await probe<{ access_token?: string; error?: string; error_description?: string; scope?: string }>("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ client_id: app.client_id, client_secret: app.client_secret, refresh_token: conn.token, grant_type: "refresh_token" }),
  });
  const accessToken = tok.json?.access_token ?? null;
  if (!accessToken) {
    const raw = `${tok.json?.error ?? ""} ${tok.json?.error_description ?? ""} ${tok.text}`;
    const entry = googleError(raw);
    const code = tok.json?.error ?? null;
    put(
      ctx,
      check(
        "google.refresh_token",
        "The saved sign-in still works",
        "fail",
        entry
          ? `${entry.title}. ${entry.means}`
          : tok.status === 0
            ? "Google's token service couldn't be reached from this server, so the sign-in couldn't be verified."
            : `Google refused to refresh the saved sign-in (${S(String(code ?? `HTTP ${tok.status}`))}).`,
        {
          fix:
            entry?.fix ??
            (tok.status === 0
              ? ["Check this server can reach oauth2.googleapis.com (proxy, firewall or DNS).", "Re-run these checks."]
              : ["Open Settings → Ad accounts and remove this Google login.", "Click Sign in with Google and sign in again.", "Re-run these checks."]),
          docsUrl: entry?.docsUrl,
          evidence: evidenceOf(tok, code),
        },
      ),
    );
    return ordered(GOOGLE_STEPS, ctx.got, {
      detail: "Not checked — Google wouldn't issue a working token from the saved sign-in, so nothing further could be tested.",
      fix: ["Fix the sign-in above (usually: sign in with Google again), then re-run these checks."],
    });
  }
  put(ctx, check("google.refresh_token", "The saved sign-in still works", "pass", "Google exchanged the saved sign-in for a fresh access token, so the login, client ID and client secret all line up.", { evidence: "HTTP 200" }));

  // 7 ── scope
  const grantedScopes = `${conn.scopes} ${tok.json?.scope ?? ""}`;
  const hasAdwords = /adwords/i.test(grantedScopes);
  put(
    ctx,
    hasAdwords
      ? check("google.scope", "Google Ads permission granted", "pass", "The sign-in includes the Google Ads permission (the adwords scope), which is what Customer Match uploads need.")
      : check("google.scope", "Google Ads permission granted", "fail", "The sign-in works, but the Google Ads permission wasn't granted — usually because a permission was unticked on Google's consent screen.", {
          fix: [
            "Open myaccount.google.com/permissions as the signed-in person and remove Audience+ (this forces a fresh consent screen).",
            "In Audience+, Settings → Ad accounts → remove the Google login.",
            "Click Sign in with Google and sign in again.",
            "Leave every box ticked, including \"See, edit, create and delete your Google Ads accounts and data\".",
            "Re-run these checks.",
          ],
          docsUrl: "https://developers.google.com/google-ads/api/docs/oauth/overview",
        }),
  );

  if (!devTokenPresent) {
    return ordered(GOOGLE_STEPS, ctx.got, {
      detail: "Not checked, and not a fault in your setup: these read-only Google Ads API calls still send the retired developer-token header, and no token is saved. The sign-in above is verified and audience sync doesn't use this route at all.",
      fix: [
        "Set up audience sync in Connections: the Data Manager route, the file export or Windsor.ai — none of them needs a developer token.",
        "If you already hold a token issued before 9 September 2026, paste it in Settings → Ad accounts → Google and re-run these checks to read the account details too.",
      ],
    });
  }

  // 8 ── the Cloud project's API access level (developer tokens were retired on 9 Sep 2026) + which API version answers
  const rv = await resolveVersion(app.api_version, accessToken, app.developer_token);
  if (!rv.version || !rv.response) {
    put(
      ctx,
      check("google.project_access", "Google Cloud project's Google Ads API access level", "warn", rv.transport ? "The Google Ads API couldn't be reached from this server, so the project's access level is unknown." : "No Google Ads API version answered these credentials, which usually means the Cloud project is still at Test access.", {
        fix: rv.transport
          ? ["Check this server can reach googleads.googleapis.com (proxy, firewall or DNS).", "Re-run these checks."]
          : [
              "Open console.cloud.google.com and select the project behind the Audience+ OAuth client.",
              "Confirm APIs & Services → Library → Google Ads API is Enabled for it.",
              "Complete brand verification on the OAuth consent screen, then apply for Basic access for the project — since 9 September 2026 the access level is a property of the Cloud project, and a new project starts at Test access.",
              "Re-run these checks. For audience sync itself, don't wait on this: Connections → Data Manager, the file export or Windsor.ai all work today.",
            ],
        docsUrl: PROJECT_ACCESS_DOCS,
        evidence: `tried ${rv.tried.slice(0, 3).join(", ")}`,
      }),
    );
    put(
      ctx,
      check("google.api_version", "Google Ads API version still answering", "warn", "No Google Ads API version could be confirmed, so the version saved on the agency app couldn't be verified.", {
        fix: ["Fix the project access level / connectivity above.", "Re-run these checks — Audience+ finds the newest working version by itself."],
        evidence: `tried ${rv.tried.slice(0, 3).join(", ")}`,
      }),
    );
    return ordered(GOOGLE_STEPS, ctx.got, {
      detail: "Not checked — the Google Ads API didn't answer, so the account itself couldn't be inspected.",
      fix: ["Fix the Cloud project's API access (or this server's network access to googleads.googleapis.com), then re-run these checks."],
    });
  }
  const list = rv.response as { ok: boolean; status: number; json: { resourceNames?: string[]; error?: { message?: string; status?: string } } | null; text: string; failure: string | null };
  const accessible = (list.json?.resourceNames ?? []).map((r) => r.split("/").pop() ?? "").filter(Boolean);

  if (!list.ok) {
    const entry = googleError(list.text);
    put(
      ctx,
      check(
        "google.project_access",
        "Google Cloud project's Google Ads API access level",
        "fail",
        entry
          ? `${entry.title}. ${entry.means}`
          : `Google Ads refused the call with these credentials (${S(list.json?.error?.status ?? `HTTP ${list.status}`)}).`,
        {
          fix:
            entry?.fix ?? [
              "Open console.cloud.google.com → the project behind the Audience+ OAuth client.",
              "Check APIs & Services → Library → Google Ads API is enabled, and that the project's access level is Basic or Standard (Test access never reaches a real account).",
              "Complete brand verification, then apply for Basic access for the project. Since 9 September 2026 this level belongs to the project — there is no developer token to apply for any more.",
              "Re-run these checks. Audience sync doesn't have to wait on Google: use Connections → Data Manager, the file export or Windsor.ai.",
            ],
          docsUrl: entry?.docsUrl ?? PROJECT_ACCESS_DOCS,
          evidence: evidenceOf(list, entry?.id ?? list.json?.error?.status ?? null),
        },
      ),
    );
    put(ctx, check("google.api_version", "Google Ads API version still answering", "pass", `Google Ads answered on ${rv.version}, so the API version isn't the problem.`, { evidence: rv.version }));
    return ordered(GOOGLE_STEPS, ctx.got, {
      detail: "Not checked — Google Ads refused these credentials, so the account couldn't be inspected.",
      fix: ["Get the Cloud project to Basic access (or fix the credentials) as described above, then re-run these checks."],
    });
  }

  put(
    ctx,
    accessible.length
      ? check("google.project_access", "Google Cloud project's Google Ads API access level", "pass", `The Cloud project has live API access: Google listed ${accessible.length} Google Ads account${accessible.length > 1 ? "s" : ""} this login can reach, which Test access never does.`, { evidence: `HTTP 200 · ${rv.version}` })
      : check("google.project_access", "Google Cloud project's Google Ads API access level", "warn", "The Google Ads API accepted the call, but this Google login can't see any Google Ads account, so there's nothing to sync to yet.", {
          fix: [
            "In Google Ads, open Admin → Access and security for the client's account.",
            "Click + and invite the signed-in email with Standard or Admin access.",
            "Accept the invitation from that inbox.",
            "Re-run these checks.",
          ],
          docsUrl: "https://support.google.com/google-ads/answer/6372672",
          evidence: `HTTP 200 · 0 accounts`,
        }),
  );

  // 9 ── account selection + reachability
  const chosen = digits(load.settings.google?.customerId);
  const loginCid = digits(load.settings.google?.loginCustomerId);
  const h: Record<string, string> = { authorization: `Bearer ${accessToken}`, "developer-token": app.developer_token, "content-type": "application/json" };
  const base = `https://googleads.googleapis.com/${rv.version}`;

  if (!chosen) {
    put(
      ctx,
      check("google.account", "Ad account chosen and reachable", "fail", accessible.length ? `No Google Ads account is chosen for this brand yet. The sign-in can reach ${accessible.length} account${accessible.length > 1 ? "s" : ""} — pick the right one.` : "No Google Ads account is chosen for this brand yet.", {
        fix: [
          "Open Audience+ → Settings → Ad accounts.",
          "Under Google, click the account picker next to the signed-in login.",
          "Choose the client's Google Ads account (not the manager/MCC account — manager accounts can't hold Customer Match lists).",
          "Save, then re-run these checks.",
        ],
      }),
    );
    return ordered(GOOGLE_STEPS, ctx.got, {
      detail: "Not checked — pick the brand's Google Ads account first.",
      fix: ["Choose the Google Ads account in Settings → Ad accounts, then re-run these checks."],
    });
  }

  const search = async (cid: string, query: string) =>
    probe<{ results?: { customer?: { id?: string; descriptiveName?: string; manager?: boolean; status?: string } }[]; error?: { status?: string; message?: string } }>(`${base}/customers/${cid}/googleAds:search`, {
      method: "POST",
      headers: { ...h, ...(loginCid ? { "login-customer-id": loginCid } : {}) },
      body: JSON.stringify({ query }),
    });

  const cust = await search(chosen, "SELECT customer.id, customer.descriptive_name, customer.manager, customer.status FROM customer LIMIT 1");
  const c0 = cust.json?.results?.[0]?.customer;
  if (!cust.ok) {
    const entry = googleError(cust.text);
    const needsManager = !loginCid && !accessible.includes(chosen) && accessible.length > 0;
    put(
      ctx,
      check(
        "google.account",
        "Ad account chosen and reachable",
        "fail",
        entry
          ? `${entry.title} (account ${dash(chosen)}). ${entry.means}`
          : `Google Ads wouldn't return account ${dash(chosen)} for this login.${needsManager ? " The accounts it can see are different ones, which usually means access is through a manager account." : ""}`,
        {
          fix: needsManager
            ? [
                "In Google Ads, find the manager (MCC) account that contains this client account and copy its 10-digit ID from the top right.",
                "In Audience+, Settings → Ad accounts → Google → set that as the Manager (MCC) ID.",
                "Save and re-run these checks.",
                `If there is no manager account, invite the signed-in email directly on account ${dash(chosen)} under Admin → Access and security.`,
              ]
            : (entry?.fix ?? [
                `Check the customer ID: it should be the 10 digits shown at the top right in Google Ads (${dash(chosen)} is what's saved).`,
                "In Google Ads, open Admin → Access and security and confirm the signed-in email is listed.",
                "If access is via a manager account, set the Manager (MCC) ID in Settings → Ad accounts.",
                "Re-run these checks.",
              ]),
          docsUrl: entry?.docsUrl ?? "https://support.google.com/google-ads/answer/6372672",
          evidence: evidenceOf(cust, entry?.id ?? cust.json?.error?.status ?? null),
        },
      ),
    );
    put(ctx, check("google.api_version", "Google Ads API version still answering", "pass", `Google Ads answered on ${rv.version}.`, { evidence: rv.version }));
    return ordered(GOOGLE_STEPS, ctx.got, {
      detail: "Not checked — the chosen Google Ads account couldn't be read, so its Customer Match eligibility is unknown.",
      fix: ["Fix the account access above, then re-run these checks."],
    });
  }

  if (c0?.manager) {
    put(
      ctx,
      check("google.account", "Ad account chosen and reachable", "fail", `Account ${dash(chosen)} ("${c0.descriptiveName ?? "unnamed"}") is a manager (MCC) account. Manager accounts can't hold Customer Match lists — a client account under it has to be chosen.`, {
        fix: [
          "Open Audience+ → Settings → Ad accounts → Google and open the account picker.",
          `Pick a client account listed under manager ${dash(chosen)} (the picker shows them indented).`,
          `Set ${dash(chosen)} as the Manager (MCC) ID at the same time, so Google knows the access path.`,
          "Save and re-run these checks.",
        ],
        evidence: "manager account",
      }),
    );
  } else {
    const status = (c0?.status ?? "").toUpperCase();
    const bad = status && status !== "ENABLED";
    put(
      ctx,
      bad
        ? check("google.account", "Ad account chosen and reachable", "fail", `Account ${dash(chosen)} ("${c0?.descriptiveName ?? "unnamed"}") is reachable but its status is ${status.toLowerCase()}, so Google won't accept audience uploads for it.`, {
            fix: (lookup("CUSTOMER_NOT_ENABLED")?.fix ?? []).slice(),
            docsUrl: lookup("CUSTOMER_NOT_ENABLED")?.docsUrl,
            evidence: `customer.status ${status}`,
          })
        : check("google.account", "Ad account chosen and reachable", "pass", `Reading account ${dash(chosen)} ("${c0?.descriptiveName ?? "unnamed"}") works${loginCid ? ` through manager ${dash(loginCid)}` : ""}.`, { evidence: `HTTP 200` }),
    );
  }

  // 10 ── Customer Match eligibility (policy / terms), read-only probe
  const ul = await search(chosen, "SELECT user_list.id, user_list.name FROM user_list LIMIT 1");
  if (ul.ok) {
    put(
      ctx,
      check("google.customer_match", "Customer Match usable on that account", "pass", `The account answers audience queries, so its own policy and terms aren't blocking Customer Match.${load.priorCustomerMatch.runs > 0 ? " Google confirms final eligibility on each upload and reports the match rate 6–48 hours later." : " The account is fine — what's closed is the Google Ads API upload route itself (see the first item)."}`, { evidence: "HTTP 200" }),
    );
  } else {
    const entry = googleError(ul.text);
    put(
      ctx,
      check(
        "google.customer_match",
        "Customer Match usable on that account",
        entry ? "fail" : "warn",
        entry
          ? `${entry.title}. ${entry.means}`
          : `The account's audience lists couldn't be read, so Customer Match eligibility is unconfirmed (${S(ul.json?.error?.status ?? `HTTP ${ul.status}`)}). The first sync will report the real answer.`,
        {
          fix:
            entry?.fix ?? [
              "Open ads.google.com → Tools → Shared library → Audience manager → Your data segments.",
              "Click + → Customer list and read the notice at the top: it says whether this account may use Customer Match.",
              "Accept the Customer Match terms if they're offered.",
              "Re-run these checks.",
            ],
          docsUrl: entry?.docsUrl ?? "https://support.google.com/google-ads/answer/6379332",
          evidence: evidenceOf(ul, entry?.id ?? ul.json?.error?.status ?? null),
        },
      ),
    );
  }

  // 11 ── API version
  const preferred = app.api_version?.trim();
  put(
    ctx,
    !preferred
      ? check("google.api_version", "Google Ads API version still answering", "pass", `No version was pinned, and Audience+ found ${rv.version} answering — it will keep itself current.`, { evidence: rv.version })
      : preferred === rv.version
        ? check("google.api_version", "Google Ads API version still answering", "pass", `The saved API version ${rv.version} is still live.`, { evidence: rv.version })
        : check("google.api_version", "Google Ads API version still answering", "warn", `The saved API version ${preferred} no longer answers; ${rv.version} does. Audience+ has switched to it, so nothing is broken — Google retires versions about once a year.`, {
            fix: [`Nothing to do: ${rv.version} is now used automatically.`, "If a sync fails with a 404 later, re-run these checks to pick up the next version."],
            docsUrl: "https://developers.google.com/google-ads/api/docs/sunset-dates",
            evidence: `${preferred} → ${rv.version}`,
          }),
  );

  return ordered(GOOGLE_STEPS, ctx.got, {
    detail: "Not checked in this run.",
    fix: ["Press Re-run checks."],
  });
}
