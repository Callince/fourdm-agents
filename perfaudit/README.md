# Performance Audit+

An eleven-agent network that audits a brand's performance marketing against the
strategy that was sold to the client — from the brand's own ad accounts, GA4 and
Search Console, the competitors' public ad libraries, and the brand's lead file.

Runs at **http://localhost:4950**. Zero external dependencies; Node 22.5+.
Installed as launchd `com.fourdm.perfaudit`, on the Apps Dashboard (4700),
health-checked by the fleet watchdog.

---

## What makes it an audit, not an opinion

**Every number is computed in code, once, and quoted — never recomputed — by the
agents.** `agents/metrics.js` builds a *measured snapshot* per brief: KPIs by
platform, campaign, ad set and ad; the funnel; entry vs exit; pacing;
actual-vs-target; lead quality; competitor ad activity. The dashboard, all eleven
agents and every export read the same snapshot, so they cannot disagree. Models
are fluent and bad at arithmetic across thousands of rows; this is why.

The code also raises findings on its own, before any agent runs. On a real
account during the build it caught:

- **Leads-objective campaigns reporting zero leads** — because they optimise for a
  *custom pixel conversion* (1,921 of them), not Meta's standard Lead event. The
  engine resolves each campaign's outcome from every conversion action type and
  says which one it used. Reading `actions_lead` alone would have told the client
  ₹3.87 lakh bought nothing.
- **GA4 reporting 0 key events** while `form_submit` fired 475,303 times and five
  thank-you-page events fired — reported as a *tracking finding*, with a labelled
  conversion proxy, never as zero demand.
- **GA4 paid-social sessions 10.6× the Meta link clicks** — the GA4 selection
  spanned 12 properties. Two sources describing different populations cannot be
  compared, so the click-to-session "match" is withheld and flagged.
- **100% of spend on CRM / customer-list audiences**, zero prospecting.

## The chain

| # | Agent | Answers |
|---|---|---|
| 1 | Category, Product & Campaign Analyzer | The category, product and 3-month campaign landscape; sourced benchmarks |
| 2 | Strategy & Campaign-Plan Decoder | What the strategy document commits to; how execution should have been planned; **the KPI targets table** |
| 3 | Performance Marketing Auditor | Strategy vs execution, commitment by commitment; every campaign; targeting; CTR; narratives |
| 4 | Competition Auditor | Each competitor's last 60–90 days of ads: objectives, narratives, funnel, projected outcomes |
| 5 | Audience Deep-Insight Strategist | First-party audience buckets; actual TOFL→MOFL→BOFL; building audience for quick conversion |
| 6 | Gap Analyzer | Every execution gap, priced; what the team is lacking or getting wrong |
| 7 | Efficiency Builder | New targeting and retargeting campaigns with timeframes and projected outcomes |
| 8 | Actual vs Budgeted — KPI, Cost & Outcome | Actual vs KPI and budget; Entry → Target → Exit CPC/CPM/CPL; daily KPI set |
| 9 | Influencer Outcome Analyst *(optional)* | Which influencers and platforms worked; what is attributable |
| 10 | Lead Quality & Quantity Estimator | Lead quality and segmentation; how to build more and better leads |
| 11 | Fact Checker *(optional)* | Every figure checked against the measured facts; edit ledger applied to the export |

Agents run strictly top to bottom; each refuses to start until everything above it
has output. Agent 2's KPI-targets table has fixed columns because the code parses
it and computes actual-vs-target itself.

## Where the data comes from

| Source | Path | Notes |
|---|---|---|
| **GA4 + Search Console** | **Direct first**: *Sign in with Google*, one login per client (or a service-account key). **Windsor.ai only as fallback** | See "Signing in" below |
| **Meta Ads** | **Direct first**: *Continue with Facebook*, one login per client (or a System User token), Marketing API insights. **Windsor.ai only as fallback** | Same precedence as GA4 |
| **Other ad platforms** (Google Ads, LinkedIn, TikTok, Microsoft) | Windsor.ai, per-connector endpoint, accounts scoped server-side | Unconnected platforms are reported with their connect link — never as zero spend |
| **Competitor ads** | Apify: `apify/facebook-ads-scraper`, `scrapesage/google-ads-transparency-scraper` | Ad libraries do not disclose spend; nothing pretends otherwise |
| **Search footprint** | DataForSEO + Ahrefs | Paid-search figures are modelled estimates and labelled so |
| **Lead quality** | Your lead export (CSV / XLSX) | **Aggregates only** — no row ever reaches a model |
| **Strategy** | Your strategy document (.pptx .pdf .xlsx .docx) | Read by Agent 2 |

### Signing in (Google and Meta) — one login per client

The app never asks for or stores a Google or Facebook password. Settings has a
**Sign in with Google** and a **Continue with Facebook** button. Each opens the
provider's own login page; you enter the **client's** email and password there
(the client's 2-step code goes to the client's phone) and approve read-only access.
The app keeps only the token the provider hands back, as one row in the
`connections` table. Add as many logins as you have clients. Each shows what it
can see, with **Test** and **Remove** buttons.

**Copy sign-in link** puts `http://localhost:4950/oauth/<google|meta>/start` on the
clipboard. Open it in a **private / incognito window** so the client's account never
stays signed in to your browser. This is required for Facebook, which always uses
whoever is already logged in to the browser. The Settings list notices the new
login by itself (it polls `/api/oauth/status` for 15 minutes after either button).

A brief never names a login. At audit time `google.discoverAll()` / `meta.discoverAll()`
list what every login can see (cached five minutes), and each GA4 property, Search
Console site and ad account is read with whichever login has access to it. The
brief's pickers show everything across all logins, with the login in brackets.

| | Google | Meta |
|---|---|---|
| Access requested | `analytics.readonly`, `webmasters.readonly`, email | `ads_read`, `business_management` |
| What is stored | Refresh token per login (renewed automatically; a password change revokes it) | Long-lived token per login, ~60 days; days left shown |
| Redirect URI | `http://localhost:4950/oauth/google/callback` | `http://localhost:4950/oauth/meta/callback` |
| Alternative | Service-account JSON key | System User token (never expires) |

**One-time setup** (the steps are also in Settings):

- **Google.** Create one OAuth client for the agency:
  - In Google Cloud, enable the Google Analytics Data, Analytics Admin and Search
    Console APIs.
  - Set the consent screen to **External** (client accounts are outside
    fourdm.com, so "Internal" would refuse them) and **publish** it to "In
    production". While it's in "Testing", every sign-in expires after 7 days.
  - Until Google verifies the app, each sign-in shows "Google hasn't verified this
    app" → Advanced → Go to …. The limit is 100 accounts.
  - Create a **Web application** OAuth client with the redirect URI above, and paste
    its Client ID and secret in Settings.
- **Meta.** Create one **Business** app with **Marketing API** and **Facebook Login for
  Business**, add the redirect URI above, and paste the App ID and secret. Until
  the app has **Advanced Access** to `ads_read` (App Review + business
  verification), Meta only accepts logins from people with a **role on the app**.
  Either add each client's Facebook account as a Tester and accept the invite
  while logged in as them, or apply for Advanced Access once.

Implementation: `agents/oauth.js` (flows, CSRF state held in-process so a copied
link works in any window, per-login refresh), `agents/google.js` and
`agents/meta.js` (per-login reads, `discoverAll`, Graph API v26.0 async insights
normalised to the Windsor field names).

### The lead file

Holds names, phones and emails, so it is stored on this machine only and reduced
to aggregates in `agents/leadfile.js`: duplicates, valid contacts, status buckets
(qualified / converted / junk / unworked — the mapping is shown, unmapped statuses
are listed, never guessed), and quality by source, campaign and city.

## Dashboards and exports

The **Dashboard** tab shows the snapshot: KPI tiles, findings, provenance, both
funnels, daily trend, stage and audience mixes, campaigns, entry→exit, actual vs
target, budget pacing, GA4, Search Console, competitors, lead quality and
influencers. Every export — `.docx`, `.pptx`, `.xlsx`, `.pdf` — carries the whole
dashboard as tables ahead of the agents' audit (the spreadsheet as ~14 sheets).

## Running it

```bash
cd ~/AIAgents/perfaudit
./service.sh status
./service.sh restart     # after editing code
./service.sh logs
```

## Layout

```
server.js            REST API, jobs + step log, chain gate, cache, snapshot, leads, export
db.js                projects, runs, snapshots, outputs, context files, settings
agents/
  creds.js           credential resolver: Settings → ~/.config/fourdm/connectors.json → env
  windsor.js         Windsor.ai — per-connector, server-side account scoping, field self-correction
  google.js          GA4 Data API + Search Console API via service account (RS256 JWT, no deps)
  apify.js adlib.js  competitor ad libraries; every competitor figure computed in code
  dfs.js ahrefs.js   search-side footprints
  leadfile.js        lead export → aggregates
  metrics.js         THE ENGINE: every KPI, funnel, comparison and consistency check
  snapshot.js        builds, stores and shares the measured snapshot; GA4/GSC precedence
  facts.js           snapshot → the per-agent MEASURED FACTS prompt block
  dashboard.js       snapshot → export tables (docs + sheets)
  pipeline.js        the eleven agents, their workflows, effort and output ceilings
  framework.js       shared runner: persona, audit standard, facts, chain rule, budget fitting
  category.js … verify.js   the eleven agents
exporters/           docx · pptx · xlsx · pdf
public/              index.html · app.js · styles.css
```
