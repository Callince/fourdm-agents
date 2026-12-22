# Clients see the whole app, read-only — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A client signed in at /portal uses Brand Measurement Manager's own pages for their ticked brands, and the server refuses every change they try.

**Architecture:** `getAuth` gains a third identity after staff: a client built from the `bmm_portal` session. One allow-list (`clientMay`) checked in the two route wrappers makes clients read-only. The dashboard gateway passes a `bmm_portal` cookie holder through to the app unnamed.

**Tech Stack:** Next.js (this repo's version; read `node_modules/next/dist/docs/` before page code), TypeScript, Postgres via `sys`/`sysOne`, node:test for the dashboard.

**Spec:** docs/superpowers/specs/2026-12-22-bmm-clients-whole-app-design.md

## Global Constraints
- Refusal copy: 403 `forbidden("Clients can look but not change anything")`.
- Client allow-list exactly: GET `/api/overview`, `/api/me`, `/api/campaigns`, `/api/tenants`, `/api/measure/*`, `/api/exports/<id>`; POST `/api/me/tenant`, `/api/measure/perf/significance`; any `fresh=1` refused.
- Client menu: Overview, Insight council, Campaigns & spend, Funnel fill, Narratives, Explore any way, Website movement, Who the audience is, Segments & nurture, Brand connect, SEO achievements, Reports.
- Badge text: "Client view · read only". Client sign-out lands on /portal.
- Dashboard headers and main-app cookies never sign a client in (keep the existing tests).
- Don't modify `../fourdm-core`.

## Review Focus
1. Admin unticks the brand a client has active → the client's active brand falls back to a ticked one, never the unticked one (test in Task 1).
2. Staff with a dashboard session and a stale `bmm_portal` cookie → stays staff (tests in Tasks 1 and 2).
3. A client deep-links to a hidden page (/connect, /settings) → its data calls get 403, nothing shown.
4. Routes outside the wrappers (`/api/oauth/*/callback`, `/api/build`) → a client changes nothing through them.
5. GET routes under `/api/measure` that compute on a cache miss → no AI run a client can trigger beyond viewing.

---

### Task 1: Client identity and the read-only rule (server)

**Files:**
- Modify: `brand-measurement-manager/src/server/portal.ts`, `src/server/auth.ts`, `src/server/http.ts`, `src/app/api/me/tenant/route.ts`, `src/app/api/exports/[id]/route.ts`, `src/app/api/auth/logout/route.ts`
- Delete: `src/app/api/portal/brand/route.ts`, `src/app/api/portal/file/route.ts`, and `hideErrors`/`briefFor` in portal.ts
- Test: `scripts/portal-test.mts`, `scripts/portal-http-test.mjs`

**Interfaces:**
- Produces: `clientMay(method: string, pathname: string, search: URLSearchParams): boolean` and `clientAuth(token: string): Promise<Auth | null>` and `portalSetBrand(token: string, tenantId: string): Promise<void>` in portal.ts; `getAuth()` returns a client `Auth` (role `client_user`, tenantRole `viewer`) when there is no staff identity and a valid portal session.

- [ ] **Step 1: Unit tests in portal-test.mts** (replace the hideErrors/briefFor check):
  `clientMay` table — true: `GET /api/overview`, `GET /api/measure/perf/lens`, `GET /api/exports/<uuid>`, `POST /api/me/tenant`, `POST /api/measure/perf/significance`; false: `POST /api/brief`, `GET /api/connect`, `GET /api/settings`, `GET /api/exports`, `GET /api/measure/site/interests?fresh=1`, `DELETE /api/measure/seo/keywords`, `GET /api/admin/clients`.
  `clientAuth(t)` → role `client_user`, tenantIds = ticked brands, tenantRole `viewer`; `portalSetBrand(t, aroma)` then untick Aroma → `clientAuth(t).tenantId === voltra`; `portalSetBrand(t, otherAgencyBrand)` leaves it unchanged.
- [ ] **Step 2:** run portal-test — Expected: FAIL (no export `clientMay`).
- [ ] **Step 3: HTTP tests in portal-http-test.mjs** (gateway mode, client cookie only): `GET /api/me` 200 with `user.role === "client_user"` and their 2 brands; `GET /api/overview` not 401/403; `POST /api/brief` 403 with the refusal copy; `GET /api/connect` 403; `POST /api/me/tenant` to a ticked brand 200, to an unticked one 403; admin headers plus a `bmm_portal` cookie → `/api/me` role `agency_admin`; client logout → `{ to: "/portal" }` and `/api/portal/me` 401 after. Drop the brand/file checks; keep the forged-cookie and client-email-header 401s.
- [ ] **Step 4:** run it on a fresh `next dev` in gateway mode — Expected: FAIL at `/api/me` (401).
- [ ] **Step 5: Implement.** `getAuth`: staff identity first (unchanged); if none, `clientAuth(portalToken)`. Wrappers: after auth, `if (auth.role === "client_user" && !clientMay(req.method, req.nextUrl.pathname, req.nextUrl.searchParams)) throw forbidden(...)`. `clientAuth` builds tenants with `core.authorizedTenants(id, agency, "client_user")` and the active brand from the portal session row. me/tenant calls `portalSetBrand` for clients. exports/[id] returns 404 to a client unless `qa.report === true`. logout: for a client, `portalSignOut` + clear cookie, return `{ ok: true, to: "/portal" }`.
- [ ] **Step 6:** run portal-test, gateway-test, portal-http-test, `npx tsc --noEmit -p .` — Expected: all pass, exit 0.
- [ ] **Step 7: Commit** "Brand Measurement Manager: clients signed in at the portal use the main app, read-only".

### Task 2: Gateway passes a client through

**Files:** Modify `dashboard/gateway.js`; Test `dashboard/test/gateway.test.js`

- [ ] **Step 1: Test:** BMM `/overview` with cookie `bmm_portal=t` and no dashboard session → reaches the stub app with `x-forwarded-user` ''; the same with a valid dashboard session → `x-forwarded-user` is the staff email; another app's host with `bmm_portal` → 302; BMM `/overview` with no cookie → 302.
- [ ] **Step 2:** `node --test --test-timeout=8000 test/gateway.test.js` — Expected: FAIL (302 for the cookie holder).
- [ ] **Step 3: Implement** in `gate()`: after the dashboard-session check and before the redirect, pass `{ app, user: null }` when `key === 'brand-measurement-manager'` and the request carries a `bmm_portal` cookie.
- [ ] **Step 4:** dashboard suite `node --test --test-timeout=20000 test/` — Expected: all pass.
- [ ] **Step 5: Commit** "Apps Dashboard gateway: a Brand Measurement Manager client session reaches the app".

### Task 3: The client view (pages)

**Files:** Modify `src/components/shell/nav.ts`, `src/components/shell/app-shell.tsx`, `src/app/(app)/layout.tsx`, `src/app/login/page.tsx`, `src/app/portal/page.tsx`

- [ ] **Step 1:** `forClients: true` on the 12 menu items; the shell shows only those to `client_user`, the badge "Client view · read only", and no "New brand" in the switcher.
- [ ] **Step 2:** layout and /login send a request carrying a `bmm_portal` cookie but no identity to `/portal`.
- [ ] **Step 3:** /portal: signed in → `window.location.replace("/overview")`; after sign-in the same; delete the brand summary view.
- [ ] **Step 4:** `npx tsc --noEmit -p .` and `npx next build` — Expected: exit 0.
- [ ] **Step 5: Browser check** (localhost, gateway mode, client cookie): sign in at /portal → Overview; menu shows the 12 items and the badge; switcher shows only ticked brands; a change button shows the refusal; /connect shows a refusal; Sign out → /portal.
- [ ] **Step 6: Commit** "Brand Measurement Manager: the client view — their menu, a read-only badge, sign-in and sign-out at the portal".
