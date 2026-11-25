#!/usr/bin/env node
/**
 * Mint a Google refresh token for Audience+ (GA4 + Search Console, optionally Google Ads).
 *
 * The /connections google_oauth credential wants client_id + client_secret + refresh_token,
 * and nothing in the app can produce the third one: the in-app "Sign in with Google" flow
 * requests only the adwords scope (see src/server/oauth.ts). This script fills that gap.
 *
 * It runs the OAuth loopback flow locally. Use a Cloud OAuth client of type "Desktop app" —
 * that type permits a 127.0.0.1 redirect on any port, so nothing needs pre-registering.
 *
 *   GOOGLE_CLIENT_SECRET=... node scripts/google-token.mjs --client-id=<id> [--ads]
 *
 * Prints the refresh token to this terminal only. Paste it into /connections yourself; it is
 * never written to disk here.
 */
import http from "node:http";
import crypto from "node:crypto";

const arg = (n) => process.argv.find((a) => a.startsWith(`--${n}=`))?.split("=").slice(1).join("=");
const clientId = arg("client-id") ?? process.env.GOOGLE_CLIENT_ID;
const clientSecret = process.env.GOOGLE_CLIENT_SECRET;
const port = Number(arg("port") ?? 4961);

if (!clientId || !clientSecret) {
  console.error("Need --client-id=<id> (or GOOGLE_CLIENT_ID) and GOOGLE_CLIENT_SECRET in the environment.");
  console.error("Passing the secret as an argument would leave it in your shell history, so it is env-only.");
  process.exit(1);
}

const SCOPES = [
  "https://www.googleapis.com/auth/analytics.readonly",
  "https://www.googleapis.com/auth/webmasters.readonly",
  ...(process.argv.includes("--ads") ? ["https://www.googleapis.com/auth/adwords"] : []),
];

const redirectUri = `http://127.0.0.1:${port}`;
const state = crypto.randomBytes(16).toString("hex");
const url =
  "https://accounts.google.com/o/oauth2/v2/auth?" +
  new URLSearchParams({
    client_id: clientId,
    redirect_uri: redirectUri,
    response_type: "code",
    scope: SCOPES.join(" "),
    // Both are required: without offline there is no refresh token at all, and without an
    // explicit consent prompt Google silently omits it on every grant after the first.
    access_type: "offline",
    prompt: "consent",
    include_granted_scopes: "true",
    state,
  });

console.log("\nOpen this in a browser (sign in as the account that can see the GA4 property and the Search Console site):\n");
console.log(url + "\n");

const code = await new Promise((resolve, reject) => {
  const server = http.createServer((req, res) => {
    const q = new URL(req.url, redirectUri).searchParams;
    const done = (msg) => { res.writeHead(200, { "content-type": "text/plain" }); res.end(msg); server.close(); };
    if (q.get("error")) { done(`Google returned: ${q.get("error")}`); return reject(new Error(q.get("error"))); }
    if (!q.get("code")) { res.writeHead(404); res.end(); return; }
    if (q.get("state") !== state) { done("State mismatch — discarded."); return reject(new Error("state mismatch")); }
    done("Done. Return to your terminal.");
    resolve(q.get("code"));
  });
  server.listen(port, "127.0.0.1");
  setTimeout(() => { server.close(); reject(new Error("timed out after 5 minutes")); }, 300_000);
});

const r = await fetch("https://oauth2.googleapis.com/token", {
  method: "POST",
  headers: { "content-type": "application/x-www-form-urlencoded" },
  body: new URLSearchParams({ code, client_id: clientId, client_secret: clientSecret, redirect_uri: redirectUri, grant_type: "authorization_code" }),
});
const body = await r.json();
if (!r.ok || !body.refresh_token) {
  console.error(`\nToken exchange failed (${r.status}): ${body.error_description ?? body.error ?? "no refresh_token returned"}`);
  if (r.ok && !body.refresh_token) console.error("Google withholds the refresh token when the grant already exists. Remove this app at myaccount.google.com/permissions and run again.");
  process.exit(1);
}

console.log("\nGranted scopes:", body.scope);
console.log("\nrefresh_token:\n" + body.refresh_token);
console.log("\nPaste client_id, client_secret and this refresh_token into /connections → Google (GA4 + Search Console).\n");
