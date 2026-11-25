# WebTester+

Agentic website testing. **http://localhost:4940** (launchd service `com.fourdm.webtester`, on the Apps Dashboard).

Form 1 takes a brand, category, website and up to six competitor URLs, plus the 17 areas to check. The app then:

1. **Maps every page.** A polite HTTP crawler covers robots.txt, sitemaps, depth and the internal link graph. Apify's cloud browser crawl is optional, for sites that render with JavaScript.
2. **Measures in real Chrome with Selenium** (`probe/site_probe.py`), on a smart sample of pages. The sample is the home page, the main navigation, one page per template, then the most-linked pages. It runs:
   - desktop and a throttled phone profile (4x CPU, Slow 4G);
   - Web Vitals observers;
   - true CSS/JS code coverage;
   - every network response;
   - an in-page collector for images, video, buttons, links, forms, fonts, CSS, header, footer, page sections and text;
   - sandboxed form tests (empty, invalid and valid data);
   - video frame capture;
   - one real mobile-menu tap for interaction latency.

   Competitors get a lighter version of the same pass.

   **The site sweep** then checks every other page on the site in Chrome (up to 300 pages, 4 minutes in fast mode): status, time to become usable, pop-ups, freezes, broken images, JavaScript errors, sideways scrolling, headings, meta tags and mixed content. It follows links found on the rendered pages, so it also finds pages the HTTP crawler can't see.
3. **Adds reference checks:**
   - Google PageSpeed Insights / CrUX field data (needs a free key);
   - a broken-link checker (HEAD/GET, redirect chains, bot-wall detection);
   - asset minification checks and the W3C HTML validator;
   - LanguageTool, Webster's 2nd (`/usr/share/dict/web2`), Datamuse and optional Merriam-Webster;
   - an open-weight vision model that reads the text inside banners, images, video frames and YouTube thumbnails.
4. **Analyses with 17 agents.** Each agent starts the moment its own inputs exist, on an open-weight model picked from the eight OpenRouter ranks best for its job.
   - **Responsive (#17):** every page on 10 devices — Desktop 1920, MacBook, iPad Pro, iPad Air portrait and landscape, Galaxy Tab S9, iPhone 15 Pro, iPhone SE, Pixel 8, Galaxy S24.
   - **Load analytics** (in the Speed agent's section): per page and strategy, Lighthouse scores, FCP/LCP/TBT/CLS/Speed Index/TTI/server time, page weight by type, heaviest requests, main-thread work, third-party cost and the biggest opportunities.
5. **Presents per client**: a client dropdown, then an audit dropdown, then one dropdown per agent. Each agent section has Overview, Findings, Developer actions, Competitors, Diagrams, Screenshots, Measured data and Evidence. Every part exports to .pdf, .xlsx and .docx.
6. **Builder** writes the code for any finding or action in the site's own style. It uses the platform fingerprint plus a style profile measured from the site's (or your uploaded) source. It returns integration, testing and rollback steps, then machine-checks the code: syntax, and that every "find this" anchor exists in the source.

## Testing the site the way a person uses it

`probe/human.py` drives each page through Selenium's real input APIs, not scripts inside the page. Real key and mouse events catch what scripted testing hides: covered buttons, dead calls to action, focus that vanishes, hover-only menus, React fields that ignore scripted values, and forms that never react.

| Journey (home page) | Selenium used | What it reports |
|---|---|---|
| Keyboard | `ActionChains.send_keys(Keys.TAB)`, `switch_to.active_element` | Focus order, elements with invisible focus, focus landing on hidden elements, missing skip link, keyboard traps |
| Calls to action | `ActionChains.scroll_to_element`, the W3C Element Click (`WebElement.click()`), `ElementClickInterceptedException` | For each CTA: navigated, new tab, opened a dialog, jumped to a section, changed content (tab/accordion), or **dead** (nothing happened) or **covered** (the click lands on an overlapping element and nothing happens). A pop-up that gets in the way is closed first, as a person would. Anything that would buy, submit, subscribe or sign in is never clicked. |
| Main menu | `ActionChains.move_to_element` (hover), `WebDriverWait` + `EC.url_changes`, `back()` | Submenus that open only on hover, menu links that fail, and the Back button returning to the page |
| Site search | `send_keys` + `Keys.ENTER` | Whether search works and how it handles results |
| Forms (every form) | Click each field, `send_keys` (real keystrokes), `Select` for dropdowns, Tab between fields, custom checkboxes clicked through their label, mouse on Submit (Enter if the button is covered) | The verdicts below, plus fields a person can't reach, a covered submit button, and time to feedback. Every outbound request stays blocked. |
| Iframes | `EC.frame_to_be_available_and_switch_to_it`, `switch_to.default_content` | Embedded forms (HubSpot, Typeform…), untitled iframes, unlabeled fields inside them |
| Web components | `WebElement.shadow_root` | Links, buttons and fields inside shadow DOM, and unnamed ones |
| Unlabeled fields | Relative locators (`locate_with(...).above(...).near(...)`) | The text a sighted visitor reads beside a field that has no programmatic label |
| Cookies | CDP `Network.getAllCookies` before and after the consent choice | Tracking cookies set before consent, or still present after "Reject" |
| Evidence | `WebElement.screenshot` | A picture of the exact element behind each dead, covered or unlabeled finding |

Waits end the moment their condition holds (`WebDriverWait` with 49 expected conditions, network and DOM quiet detection), instead of fixed sleeps. That makes the form tests about 3× faster and every page faster.

## Any platform, any size

- **Platform detection:** from the home page's HTML and headers. It covers:
  - WordPress / WooCommerce, Shopify, Magento, Wix, Squarespace and Webflow
  - BigCommerce, PrestaShop, OpenCart, Drupal, Joomla, HubSpot CMS, Ghost, Duda, GoDaddy and Framer
  - Next.js, Nuxt, Gatsby, Angular and React apps

  The platform is reported, JavaScript-rendered sites are flagged, and the Builder writes for that platform. A password-protected store stops the audit with a clear message; a coming-soon or maintenance page is flagged.
- **Sitemaps:** it looks where each platform puts them (`sitemap.xml`, Yoast's `sitemap_index.xml`, WordPress's `wp-sitemap.xml`, Magento's `pub/sitemap.xml`), reads `.gz` files and follows index files in parallel. It counts every URL; for a huge index it estimates the total from the files it read.
- **Templates:** URLs are grouped by shape (`/products/{slug}`, `/blog/{yyyy}/{n}/{slug}`, `/{page}.html`). The deep-test sample covers every template, with extra pages from the biggest ones (on a store, product pages are the site).
- **Automatic scale** (the audit form's default; "Use exactly the numbers above" turns it off):

  | Tier | URLs | Pages tested in depth | Site sweep |
  |---|---|---|---|
  | small | under 50 | every page | the whole site |
  | medium | under 500 | 12+ | 300 pages |
  | large | under 10,000 | 20+ | 500 pages |
  | very large | 10,000 or more | 25+ | 800 pages |

  The report states its coverage honestly, for example "20 pages in depth covering 9 of 9 templates; 500 swept — 24% of all URLs".
- **Consent banners:** about 30 consent platforms are recognised, including Shopify's, Magento's, Wix's, Squarespace's and HubSpot's own, plus web-component (shadow DOM) banners such as Usercentrics.
- **Oversized headers:** responses whose headers are larger than Node's 16 KB limit (Webflow and large CDNs send these) are fetched again with a 256 KB allowance.

## A Selenium harness that doesn't hang

Real sites fight test scripts. `probe/robust.py` wraps every Chrome session so that none of these can stop an audit:

| What the site does | What the harness does |
|---|---|
| Cookie / consent banner (OneTrust, Cookiebot, Didomi, CookieYes, Complianz, … or a home-grown one) | Records it (vendor, how much of the screen it covers, whether it offers "reject"), then chooses Reject / Necessary only. It accepts only when no such choice exists. |
| Newsletter, lead or offer pop-up; modal; interstitial | Records it, then closes it with its own ×, Close or No thanks control. If there is none, it presses Escape. If that fails, it hides the layer and releases the scroll lock, and records "no working close control". It never presses Subscribe, Submit, Buy or any link to another page. |
| `alert()` / `confirm()` / `prompt()` | Dismisses it and records the text. An alert after a form's Submit counts as that form's feedback. |
| New windows or tabs | Chrome's own pop-up blocker stays on, as it is for visitors. Any window that opens anyway is closed and recorded. |
| Permission prompts (location, notifications) | Answers "block" instead of waiting forever. |
| Lazy images, infinite feeds, scroll-triggered content | Scrolls the page in steps to the bottom, bounded by a time budget, and catches pop-ups that appear on the way. |
| **JavaScript that saturates the page** (a runaway loop, a tracker stuck in a retry cycle) | Every command is bounded, including Selenium's own HTTP wait (120 s by default; a saturated renderer never lets chromedriver's script timeout fire). The limits are 25 s to load and 10 s per command in fast mode, and a no-op taking over 4 s marks the page unresponsive. The browser is then force-restarted in about 7 s (a graceful quit would wait on the frozen page too) and the page is reloaded **with its own scripts switched off**, so its text, links, images and forms are still measured. The freeze is recorded as a finding. Once two pages of a site have frozen, the rest are not scrolled. The site sweep then reads pages with scripts off and paces itself. |
| Browser crash | Restarts the browser and retries the page once. |
| HTTP 429 / 503 (rate limiting, challenge) | Waits as asked (Retry-After), then retries once. The sweep, crawler and link checker all slow down. Rate-limited links get a slow second pass; any still unanswered are reported as **unverified**, never as broken. A page still blocked is reported as blocked. No attempt is made to get past a challenge or CAPTCHA. |
| robots.txt | Parsed as RFC 9309 (user-agent groups, `*` and `$`, longest match wins). The rules are applied to every link Chrome discovers too, not only to the crawler. |
| An image fails to load in the browser | Requested directly as well. It is reported as broken only if the server really fails to serve it. |

Results are written atomically, and a checkpoint is saved after every page. If the harness process dies, the audit uses every page measured so far, flagged as partial. The 10-device test uses the same session, and records pop-ups per device, because a pop-up that fits a desktop screen can cover an iPhone SE entirely.

All of this shows up in the report. The **Pop-ups & interruptions** table goes to Click Flow, Buttons, Web Vitals, Forms, Header & Footer and Responsive. **Pages that stopped responding** goes to Speed, Web Vitals and Code. The **Site sweep** table goes to Architecture, Broken Links and Code.

**Apify** is the scraper. Its cloud crawl runs in the background with a time cap (3 min fast, 7 min thorough), and keeps whatever it rendered even when stopped at the cap. Only the architecture map and the sweep's page list wait for it.

## Native Chrome, or nothing works (the Rosetta trap)

On an Apple Silicon Mac, an Intel (x86_64) Python — Anaconda's older installer puts one in `~/opt/anaconda3` — runs under Rosetta, and **every Chrome it launches runs translated too**. JavaScript-heavy pages then run 20–100× slower:

| | allbirds.com, time to DOMContentLoaded |
|---|---|
| Chrome under Rosetta | 110 s |
| Native arm64 Chrome | 0.8 s |

Heavy pages also look like they freeze the browser: every komaki.in "stopped responding" result from before this fix was caused by this, not by the site.

WebTester+ now:

- runs its harness from its own native virtualenv (`.venv`, created with `python3 -m venv .venv && .venv/bin/pip install -r requirements.txt`);
- picks a translated Python only if no native one exists;
- warns in Settings, in every audit log and in the harness itself if it is ever running translated.

## Fast and thorough modes

**Fast (default).** Aimed at speed:
- Chrome workers in parallel, sized to the machine's free memory (`lib/capacity.js`).
- Google PageSpeed Insights (with a key) or local Lighthouse as the speed reference. Local Chrome timings are then labelled indicative.
- A work graph (`lib/pipeline.js`): every source is its own worker and every agent starts when its own inputs exist.
- Flash-class models with a tight output contract, plus **hedged requests**: if an agent is still writing after 45s, the task also starts on a model from another lab, the first valid answer wins, and a 4-minute ceiling salvages partial text.
- The device test loads each page once per browser family and resizes the viewport per device.

**Thorough.** One page at a time on an idle machine, throttled phone runs, JS/CSS code coverage and deeper models. Slower, with the most exact local numbers.

### Measured on the build Mac (M2, 8 GB RAM)

Timings before 2026-09-14 were taken with Chrome under Rosetta (see above) and overstate the time. Current full audits (fast mode, 17 areas, competitors included):

| Site | Platform, size | Total | Notes |
|---|---|---|---|
| fourdm.com | Next.js, small | 6m 06s | was 9m 45s; 15 pages in depth, 21 swept, 50 device checks in 36 s |
| komaki.in | WordPress + Next.js, large (1,692 URLs) | 15m 19s | rate-limits hard (HTTP 429); 20 in depth, 100 device checks, 55 swept |
| allbirds.com | Shopify, large (2,140 URLs) | 14m 44s | 20 in depth in 3m 52s, 50 device checks in 66 s, 150 pages swept in 6 min (54 before the settle fix) |

The site sweep has a fixed time cap (5 min for large sites, 6 for very large). Faster pages mean more pages covered in that time, not a shorter sweep. The model agents come after it. What speeds an audit up further:

- **A PageSpeed key.** Google measures in parallel on its own servers, which removes the local Lighthouse lane.
- **More RAM, or a cloud VM.** The capacity check scales the parallel browsers up automatically.
- **Fewer competitors.**

## What keeps it honest

- **Scores are computed in code** (`lib/evidence.js`) from the measurements, and each states its formula. Models explain scores; they do not invent them.
- **Numbered evidence.** Every agent gets numbered facts (E1, E2 …). A finding that cites no real fact is moved to "unverified". A spelling or grammar correction whose quoted text is not on the site is also set aside.
- **Lab vs field.** Field data (CrUX) and lab data are always labelled. Lab LCP and CLS are read at load, before the harness scrolls, which is how Lighthouse measures them.
- **Read-only by design, with a lock.** Crawling is GET-only, with no credentials and no CMS access. Forms are sandboxed:
  - The guard is injected before any page script runs.
  - Every outbound request is blocked at the DevTools layer during the click, and whatever the page tried to send is read from the network log.
  - Multi-step (Next…) forms are walked to the real Submit button.
  - A thank-you message counts only if it came into view after the click.

  LIVE submission is refused unless unlocked in Settings. It also needs a test email and a confirmation tick. Login, registration and payment forms are never given data.

## Models

`lib/catalogue.js` reads OpenRouter's public model list and keeps the open-weight ones (those with Hugging Face weights, ≥128k context, priced). It ranks them per profile on the Artificial Analysis indices, context, output ceiling and price:

| Profile | Agents |
|---|---|
| synthesis | Architecture, Click Flow, Sections |
| code | Code, CSS, Builder |
| structured | Speed, Vitals, Images, Video, Buttons, Links, Fonts, Forms, Header & Footer, Responsive |
| language | Spelling, Grammar |
| vision | OCR |

Each agent's top 8 allows at most two models per lab. The default choice is load-balanced across labs. Change any agent in **Models**. No model id is hardcoded as a choice.

## Keys (Settings)

Precedence: this app's own Settings → `~/.config/fourdm/connectors.json` → environment variables. **Import from sibling apps** copies the OpenRouter/Apify keys your other fourdm apps already hold.

| Key | What it enables |
|---|---|
| OpenRouter | All 17 agents, OCR, Builder. Without it, audits still run in "measured only" mode. |
| Apify | Cloud browser crawl (optional). |
| PageSpeed Insights | Google-side runs of every page plus real-user (CrUX) field data, 8 at once. The keyless quota is exhausted, so this needs a free Google Cloud key. Without one, local Lighthouse is used (the same engine, no field data). |
| Merriam-Webster Collegiate + Thesaurus | Optional. Collegiate is a spelling reference; Thesaurus adds alternatives to weak or wordy words flagged in the grammar check (Datamuse otherwise). They are two different keys. |
| LanguageTool Premium (email + key) | Optional. Lifts the free API's rate limit. |

**Every key is checked when you press Save.** The app refuses a key that is the wrong kind for its box (a Google key in the OpenRouter box names the box it belongs in), the same key in two boxes, and any key its provider rejects. Nothing is saved until all the typed keys pass. Each box shows ✓ verified or ✗ with the reason. The boxes also opt out of browser password autofill, which can otherwise paste one saved key into every box on the page.

Before an audit, a Re-analyse or a Builder run, the OpenRouter key is confirmed with OpenRouter, which takes about a second. A rejected key stops the run at once, rather than after ten minutes of measuring.

If analyses fail anyway (a revoked key, no credit left), the audit keeps its measurements. **Re-analyse failed** on the dashboard re-reads any image text the vision model missed, re-checks spelling and grammar, then re-runs only the failed areas. Nothing is re-crawled.

## Production

**Security and safety**

| | |
|---|---|
| Access control | `WT_TOKEN` sets an access token. API clients send `Authorization: Bearer …`; the UI asks once and sets an HttpOnly cookie. `WT_HOST` sets the listening address (default `127.0.0.1`). **The server refuses to start on a network address without a token.** |
| Private addresses | Audit targets, redirect hops, crawler and link-checker requests, and Chrome itself are refused for loopback, private, link-local, carrier-grade NAT and cloud-metadata addresses. DNS names that resolve to them are caught too. To audit a local dev site, turn on Settings → "Allow private addresses" (or `WT_ALLOW_PRIVATE=1`). |
| Read-only | GET-only crawling; sandboxed forms; LIVE submission locked; buy, submit and sign-in controls are never pressed. |
| Headers | `X-Content-Type-Options`, `X-Frame-Options: DENY`, `Referrer-Policy`, `Permissions-Policy`. |

**Reliability**

| | |
|---|---|
| Graceful shutdown | On SIGTERM, running audits are stopped (their Chrome processes killed with them). The next start marks them interrupted. |
| Crash safety | Uncaught errors are logged with a timestamp and the service keeps running. launchd, or Docker's `restart: unless-stopped`, restarts it if it dies. |
| Orphaned browsers | Automation Chrome processes left behind by a crashed run are cleared at the start of each harness run. |
| Disk | New audits are refused below `WT_MIN_FREE_GB` (default 1) free. Settings → screenshot retention deletes old screenshots, keeping findings and exports. |
| Queue | At most `WT_MAX_QUEUE` (default 20) audits waiting; beyond that the API returns 429. |
| Health | `/api/health` (liveness, always open) and `/api/ready` (database, Selenium and disk; returns 503 when not ready). |
| Data | `WT_DATA_DIR` moves the database, audits and screenshots, for example to a mounted volume. |

**Docker** (`Dockerfile`, `deploy/docker-compose.yml`) — not yet built or tested here, because this Mac has no Docker. It includes Chromium and its matching chromedriver, Python with Selenium, fonts for Latin, Indic, CJK and emoji, a non-root user, tini as PID 1, a healthcheck and a data volume:

```
WT_TOKEN=$(openssl rand -hex 24) docker compose -f deploy/docker-compose.yml up -d
```

Put a TLS-terminating proxy (Caddy, nginx, a cloud load balancer) in front for public access. Size the host for Chrome: 4 vCPU / 8 GB runs 2–3 browsers; 16 vCPU / 32 GB runs 8 or more. The capacity check scales automatically.

**Tests** (`test/`): `npm test` runs the unit tests (robots, templates, platforms, tiers, private addresses, key checks, JSON repair, link verdicts), the server tests (health, headers, validation, the private-address guard, the read-only lock, the access token, refusing to start unprotected, graceful shutdown), and the real Selenium harness against `test/fixture/`. The fixture is a hostile site containing:

- an alert and a consent banner
- a timed newsletter and an unclosable interstitial with a scroll lock
- a tracking cookie before consent
- a hover-only menu, invisible focus and focusable hidden links
- dead, covered, dialog, anchor and "buy" calls to action
- a custom checkbox and a thank-you-but-nothing-sent form
- DOM-clobbering form fields
- an unlabeled field, an iframe form and a web component
- a broken image, a rendered-only link and robots rules

`npm run test:slow` adds page-freeze recovery. Current result: 17 of 17 pass (including a regression test that analytics beacons, tracking pixels and CSP reports are never counted as a form's submission).

## Service (this Mac)

```
./service.sh status | restart | logs | stop | start
```

Logs are in `data/service.log`. Each audit keeps `data/audits/<id>/`, which holds:

- `site.json` (all measurements; used by Re-analyse and the Builder);
- the probe JSON;
- screenshots;
- `run.log`.

## Files

| Path | Contents |
|---|---|
| `server.js` | HTTP API and static UI |
| `db.js` | SQLite: clients, audits, results, builds |
| `lib/pipeline.js` | Audit orchestration; phases gated on the ticked boxes |
| `lib/agents.js` | The 17 roles, objectives and workflows |
| `lib/evidence.js` | Per-agent facts, tables and scores |
| `lib/runner.js` | Prompts, model call, verification |
| `lib/builder.js`, `lib/validate.js`, `lib/platform.js` | The Builder |
| `lib/inventory.js`, `linkcheck.js`, `psi.js`, `lighthouse.js`, `perf.js`, `language.js`, `ocr.js`, `assets.js`, `apify.js` | Evidence sources |
| `lib/capacity.js` | Memory-aware browser count |
| `probe/robust.py`, `probe/popups.js`, `probe/sweep.js` | The hardened session (freeze recovery, alerts, windows, pop-ups, smart waits, wheel scrolling, blocking), the pop-up handler, the sweep collector |
| `probe/human.py` | Human-like testing: keyboard, CTAs, menus, search, forms, iframes, shadow DOM, relative locators, cookies, element screenshots |
| `lib/guard.js`, `lib/ops.js` | Private-address guard; access token, readiness, disk, retention, shutdown helpers |
| `test/`, `Dockerfile`, `deploy/` | Test suite and hostile fixture site; production image and compose file |
| `lib/keys.js` | Key format checks, live provider checks, OpenRouter pre-flight |
| `probe/responsive.py` | The 10-device matrix |
| `lib/report.js`, `exporters/` | PDF (headless-Chrome print), DOCX, XLSX |
| `probe/site_probe.py`, `collect.js`, `observer.js`, `forms.js`, `render_pdf.py` | The Selenium harness |
