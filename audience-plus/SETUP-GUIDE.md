# Audience+ — configuration guide for fourdm.com

Written 2026-09-20 against the credentials you said you have. Follow it top to bottom; each step
says what it unlocks, so you can stop wherever the value runs out for you.

Everything is done in **Connections** (left nav) unless a step says otherwise.

---

## 0. The one rule

**Audience+ never asks for a login.** No Google password, no Meta password, no 2FA code — there is
no field for them and you should never type one into this app (or send one to anyone who asks).

Your logins are used **only inside Google's and Meta's own consoles**, to mint a key or token. What
you paste into Audience+ is always a key, token, or account ID. If you ever need to hand a step to
someone else, use **Connections → Ask someone else for this**: it writes the request for you and
tells them explicitly not to send passwords.

---

## 1. Reality check: what needs a public URL

Audience+ is running on `http://localhost:4960`. That is fine for most of the product, but four
things need a public HTTPS address before they can work with real fourdm.com traffic:

| Needs a public URL | Why |
|---|---|
| Website tracking (the SDK on fourdm.com) | visitors' browsers must reach the collector; a first-party CNAME must point at a real host |
| Dealer close-out links (`/d/<token>`) | dealers open them on their phones |
| WhatsApp webhook | Meta must POST to you |
| Meta OAuth redirect | Meta rejects non-HTTPS redirects (Google allows `http://localhost`) |

Everything else works from localhost today: AI narration, Windsor ad spend, DataForSEO/Ahrefs
market data, Apify mentions, festival timing, benchmarks, the audience **file export**, and the
Google **Data Manager** upload.

When you deploy, set these environment variables:

```bash
AUDIENCE_PUBLIC_URL=https://audience.fourdm.com     # OAuth redirects + dealer links
AUDIENCE_CNAME_TARGET=collect.fourdm.com            # what brands CNAME to (currently a placeholder)
AUDIENCE_KMS_KEY=<base64 32 bytes>                  # wraps the credential vault; use a cloud KMS in production
```

Until then: run the **file export** route for audiences, and use the demo brand or manual/CSV
imports to exercise leads and outcomes.

---

## 2. Twenty minutes: the keys you already have

Create your agency account at http://localhost:4960, add a brand for **fourdm.com**, then open
**Connections**. Paste each value into **Smart paste** — it identifies what you gave it and tells
you where it belongs — or open the card and use the form. Every key is tested the moment you save.

| What you have | Card | Exact fields | Unlocks |
|---|---|---|---|
| OpenRouter key | AI models | `api_key` (`sk-or-v1-…`) | segment naming, stat narration |
| Anthropic key | AI models | `api_key` (`sk-ant-…`) | lead-score rationale, Brand Uplift, Deep Research |
| Windsor.ai key | Windsor.ai | `api_key` | ad spend → cost per real lead and per sale |
| DataForSEO | Market data | `login` (email) + the **API key** from their API access page (their page calls it "API password"), never your account password | search volume, SERP positions, Search-to-Sale visibility, sentiment |
| Ahrefs | Market data | `api_key` | ranking positions, competitor visibility |
| Apify | Apify | `api_token` (`apify_api_…`) | Google News / dealer-review mentions for Sentiment → Demand |

Notes that save time:

- **DataForSEO**: a base64 `login:password` blob pasted into the password box is also accepted.
- **Ahrefs**: the API is a paid add-on — if the key 403s, that's the subscription, not the setup.
- **Without the AI keys** every narrative still appears, computed in code, labelled "rule-based".
- **Calendarific** you don't have. It's optional: a reference calendar of Indian festivals and
  wedding seasons ships with the app. **Review those dates** — they're marked unverified because
  lunar dates shift, and Settings → Data inputs lets you edit them or upload your own.

Then press **Re-test everything** at the top. Anything red tells you what to fix.

---

## 3. Windsor.ai: ad performance for both platforms (10 minutes)

This is the cheapest way to get Google and Meta *spend* data — no ad-platform setup at all.

1. In **Windsor.ai**, connect the **Google Ads** and **Meta Ads** accounts for fourdm.com.
2. In Audience+ → **Connections → Windsor.ai**, save the API key, then tick this brand's accounts
   under each connector. Only ticked accounts are ever pulled.
3. Press **Pull now**. Spend, clicks and conversions land in `ad_performance` and appear on
   **Campaigns** as cost per *real* lead and per *sale*, and in the Channel Quality report.
4. It refreshes nightly from then on.

**If you also want Windsor to upload audiences to Google** (an alternative to step 4 below):
Windsor's Customer Match upload now goes through Google's Data Manager API, so a Google account
connected to Windsor a while ago must be **disconnected and reconnected inside Windsor** to pick up
the Data Manager permission. Symptom if you skip it: spend reporting works, audience upload fails
with a scope error. Note also that on this route Windsor does the hashing, so normalised email and
phone leave Audience+ — you must tick the disclosure to enable it.

---

## 4. Google audiences — the Data Manager route (30–40 minutes)

**Read this first.** Google closed Customer Match uploads through the Google Ads API to new
integrations on **1 April 2026**, and retired developer tokens on **9 September 2026**. So:

- There is **no developer token to apply for**. Ignore any guide that tells you to get one.
- "Sign in with Google" can read your account structure but **will not sync audiences**.
- The route that works is Google's **Data Manager API**: one service-account key, no app review, no
  allowlisting, no OAuth redirect.

### 4a. Google Cloud (using your console login)

1. Pick or create a project.
2. **APIs & Services → Enable APIs** → enable **Data Manager API**.
3. **IAM & Admin → Service accounts → Create service account**. No roles needed on the project.
4. Open it → **Keys → Add key → Create new key → JSON**. The file downloads once — keep it safe.
5. Copy the service-account email, `something@your-project.iam.gserviceaccount.com`.

### 4b. Google Ads (needs **admin** on the customer ID)

6. **Admin → Access and security → Users → +**, paste the service-account email, give it
   **Standard** access, **Add account**.
7. **Tools → Audience manager → Segments → + → Customer list**. Create it **empty** (choose upload
   later), name it to match your Audience+ segment, save, and copy its **audience ID** (the number).
8. Accept the **Customer Match terms** if Google prompts you.

### 4c. Audience+

9. **Connections → Google audiences → Automatic sync (Data Manager)**.
10. Paste the whole JSON key file, the **audience ID**, the **customer ID** (`123-456-7890`), and the
    **manager (MCC) ID** only if you reach the account through a manager.
11. Tick the Customer Match terms acknowledgement.
12. Press **Test**. This runs a `validateOnly` upload — a real request to Google that changes
    nothing — and reports exactly what Google said. If it passes, the chain works end to end.

### The eligibility catch — read before you plan campaigns

Customer Match availability depends on your account's policy and payment history:

- Every policy-compliant advertiser can use uploaded lists for **Observation** and **Exclusions**.
- **Targeting** (and similar-audience expansion) additionally needs **90 days of Google Ads history
  and more than USD $50,000 lifetime spend** on that account.
- A list stays eligible only with **≥100 members** added or updated in the last 540 days, and
  matching works best above ~1,000 *active* (recently signed-in) users.

If fourdm.com's own ads account is below the spend bar, the upload still succeeds and is still
useful — suppress existing customers, or observe how they behave — but don't promise targeting.
That is Google's rule, not a limitation of this app.

---

## 5. Meta audiences — system-user token (20 minutes)

Good news: a new Meta app gets **Standard Access** to Ads Management by default, which is enough to
manage Custom Audiences on ad accounts your own business owns. **No App Review.** (App Review only
raises rate limits, from roughly 5,000 to 190,000 calls an hour — you will never approach either.)

You need **admin on the Business Manager** that owns the fourdm.com ad account.

1. developers.facebook.com → **My Apps → Create App** → type **Business**.
2. **Business settings → Accounts → Apps → Add** — add that app to the business.
3. **Business settings → Users → System users → Add**, name it e.g. `audience-plus`, role
   **Employee** (Admin also fine).
4. **Add assets → Ad accounts** → pick the fourdm.com ad account → enable **Manage campaigns**.
5. **Generate new token** → select your app → tick **ads_management** → generate → copy it. Copy it
   now; Meta shows it once. A system-user token does **not** expire.
6. **Ads Manager → Audiences**: accept the **Custom Audience terms** once for this ad account. Skip
   this and every audience call fails — it's the single most common Meta blocker.
7. Audience+ → **Connections → Meta audiences → Paste one token**: paste the token, pick the ad
   account from the list we read back, save. We tell you which kind of token you pasted and when (or
   whether) it expires.

---

## 6. GA4 and Search Console (optional, 15 minutes)

Used only to cross-reference your own analytics. Audience+ expects an **OAuth client + refresh
token**, not a service account, so:

1. Google Cloud → **APIs & Services** → enable **Google Analytics Data API** and **Search Console API**.
2. **Credentials → Create OAuth client → Web application**; add the redirect URI shown on the card.
3. Add yourself as a **test user** on the consent screen, or publish the app.
4. Grant the Google account you'll consent with **Viewer** on the GA4 property, and user access on the
   Search Console property for `sc-domain:fourdm.com`.
5. Paste `client_id`, `client_secret`, `refresh_token`, plus `ga4_property_id`
   (`properties/123456789`) and `gsc_site` (`sc-domain:fourdm.com`).

**Warning:** while the consent screen is in **Testing**, Google expires refresh tokens after
**7 days** — you'd be re-consenting weekly. Either publish the app (it's your own data, so
verification is light) or treat this as optional. The Search-to-Sale report does not need GA4: it
runs on DataForSEO/Ahrefs plus your own first-party data.

---

## 7. WhatsApp (needs the public URL from step 1)

Fields: `access_token`, `phone_number_id`, and optionally `verify_token` and `app_secret` (used to
verify Meta's signatures — set it).

1. Use the same Meta business. Add **WhatsApp** to your app, note the **phone number ID**.
2. Mint a **permanent** token from a system user with `whatsapp_business_messaging` (a temporary
   token from the app dashboard expires in 24 hours).
3. Point the WhatsApp webhook at `https://<your public host>/api/ingest/whatsapp` using the same
   `verify_token`.
4. Enquiries then arrive as events and flow into lead scoring and routing.

---

## 8. Website tracking (needs hosting)

1. Deploy Audience+ and set `AUDIENCE_CNAME_TARGET` to your collector hostname.
2. Settings → Install: copy the snippet, add it to fourdm.com.
3. Create the CNAME the Install tab shows (e.g. `collect.fourdm.com` → your collector) so cookies are
   first-party.
4. Settings → Consent & events: choose event categories; the DPDP notice is generated from exactly
   what you enable. **Have someone read the notice before it goes live** — it's a legal document.

---

## 9. Is what you have enough?

**Enough today, with no further access:** AI narration, Windsor ad spend and cost-per-sale,
DataForSEO + Ahrefs market visibility, Apify mentions, Search-to-Sale, festival timing, sentiment,
benchmarks, segmentation, lead scoring/routing, and **audience activation by file export** (download
a hashed CSV, upload it in Google Ads or Ads Manager — zero credentials).

**Needs an access point you didn't mention:**

| Gap | What's needed | Blocks |
|---|---|---|
| **Admin on the Google Ads customer ID** | to add the service-account user and accept ToS | automatic Google audience sync |
| **Business Manager admin on Meta** | to create a system user and assign the ad account | automatic Meta audience sync |
| **Meta app** (not just a Meta login) | free to create, no review | the Meta token route |
| **Customer Match eligibility** | 90 days history + >$50k lifetime spend for *targeting* | targeting only — observation/exclusion work regardless |
| **A hosted HTTPS deployment + DNS on fourdm.com** | any host; plus the three env vars in step 1 | website tracking, dealer links, WhatsApp webhook |
| **Meta lead-ads ingestion** (if you want it) | page subscription + `leads_retrieval`, which *does* need Advanced Access | auto-import of Meta lead-form submissions |
| **Calendarific key** (optional) | free tier is fine | auto-import of state holidays; the built-in calendar covers it otherwise |
| **Google Cloud billing** | Data Manager API has no per-call cost, but a project with billing disabled can refuse API enablement | the Data Manager route |

**Explicitly NOT needed** (ignore anyone who asks for them): a Google Ads developer token (retired
9 Sep 2026), Google Ads API Basic/Standard access (not used by Data Manager), Meta App Review for
custom audiences, and any password for any platform.

---

## 10. Confirming it works

| Check | Where | What you should see |
|---|---|---|
| Keys valid | Connections → **Re-test everything** | every card green with a tested-at time |
| Google chain | Google audiences → **Test** | validate-only upload accepted by Google |
| Meta chain | Meta audiences → paste token | your ad account listed, token type and expiry named |
| Ad spend | Campaigns | cost per real lead / per sale populated |
| Market data | Search-to-Sale | visibility source no longer "first-party only" |
| AI live | Deep Research | narratives stop saying "rule-based" |
| Honest failure | OAuth doctor (Google card) | still reports the 1 Apr 2026 closure — that's correct, not a bug |

If a step fails, the message tells you what to do next. If it doesn't, that's a bug worth reporting.
