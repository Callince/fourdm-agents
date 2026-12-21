# BMM Client Portal Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Admins create, edit and delete client logins and tick the brands each sees. Clients sign in at `/portal` and see only those brands, read-only.

**Architecture:** A client is a `users` row with role `client_user` plus `user_tenants` rows with role `viewer`. The portal has its own cookie (`bmm_portal`), stored in `sessions` under `sha256('portal|'+token)`. Only `/api/portal/*` accepts that cookie, and the main app's `getAuth` never accepts a client. The dashboard gateway lets the portal paths through for this one app with the sign-in headers blanked.

**Tech Stack:** Next.js route handlers and a client page (same patterns as `src/app/login`), zod, Postgres through `sys`/`tx`, and the dashboard's plain Node `http`.

**Spec:** `docs/superpowers/specs/2026-12-21-bmm-client-portal-design.md`

## Global Constraints
- Client passwords: `z.string().min(10, "Use at least 10 characters").max(200)`. This is the same rule as setup and reset.
- Portal sign-in accepts `client_user` accounts only. It uses the same `loginThrottle`/`loginFailed`/`loginOk` as `api/auth/login`.
- No schema change. No new dependency. Don't modify `../fourdm-core`.
- Only `brand-measurement-manager` gets the gateway pass-through.

## Review Focus
- **A main-app cookie or gateway header for a client email.** The main app must still refuse it (`getAuth` returns null) → test in Task 1.
- **A portal request for a brand that isn't ticked** (brief, tiles or file) → 404. Test in Task 2.
- **Deleting a client or changing their password** ends their open portal sessions → test in Task 1.
- **A gateway path that escapes the portal**, such as `/portal/../api/me` or `/portal/%2e%2e/overview` → refused, never forwarded. Test in Task 3.
- **A forged `x-forwarded-user` on a portal path** → forwarded as empty. Test in Task 3.

---

### Task 1: Client accounts and portal sessions (server)

**Files:**
- Create: `brand-measurement-manager/src/server/portal.ts`
- Modify: `brand-measurement-manager/src/server/auth.ts` (`getAuth`/`gatewayUser` refuse `client_user`)
- Test: `brand-measurement-manager/scripts/portal-test.mts`

**Interfaces (produces):**
- `listClients(agencyId) → {id, name, email, brand_ids: string[]}[]`
- `saveClient(agencyId, {id?, name, email, password?, brandIds}) → {id}`. Creating one requires a password. Editing with a password ends their sessions. The brands are replaced with `brandIds` (each must belong to `agencyId`).
- `deleteClient(agencyId, id) → boolean`
- `portalSignIn(email, password) → token | null` (client_user only); `portalClient(token) → {id, name, email, brands: {id,name}[]} | null`; `portalSignOut(token)`
- `PORTAL_COOKIE = "bmm_portal"`; `portalFromRequest()` reads the cookie via `next/headers`.

- [ ] Write `portal-test.mts` asserting:
  - Creating a client with two brands lists them.
  - Sign-in works with the right password and returns null with a wrong one, or for an agency admin's email.
  - `portalClient` shows only the ticked brands.
  - Unticking a brand removes it.
  - A new password ends the old token.
  - Deleting ends the token.
  - `gatewayAuth({email: client, isAdmin:false})` is null, and so is `gatewayAuth({email: client, isAdmin:true})`.
  - The cookie path (`core.getAuth` needs a request) is covered by the HTTP check in Task 2: a forged `bmm_session` row for a client → `/api/me` 401.
- [ ] Run it and check it fails (module missing).
- [ ] Implement `portal.ts` and the `auth.ts` guard.
- [ ] Run it and check it passes. Also run `scripts/gateway-test.mts` and check it still passes.
- [ ] Commit.

### Task 2: Routes and pages

**Files:**
- Create: `src/app/api/admin/clients/route.ts` (GET/POST/DELETE, `authed`, agency_admin only)
- Create: `src/app/api/portal/{login,logout,me,brand,file}/route.ts`
- Create: `src/app/(app)/clients/page.tsx` (admin table + add/edit dialog with brand ticks + delete)
- Create: `src/app/portal/page.tsx` (sign-in form → brand list → per-brand brief, tiles, report files)
- Modify: `src/components/shell/nav.ts` (a "Clients" entry in Workspace)

**Interfaces (consumes):**
- Everything from Task 1.
- `groups(scope)` from `api/measure/overview/route.ts`, `scopeOf`, `listExports`, `exportFile`.

**Route rules:**
- `brand?id=` → `{brand, brief, period, groups, reports}`. 404 unless `id` is in the client's brands. 200 with `brief: null` when the brand has no brief.
- `file?brand=&id=` → the same check, then the same headers as `api/exports/[id]`.
- Portal routes don't use `getAuth`.

- [ ] Run it with HTTP against a local server (BMM_GATEWAY=1, throwaway data dir) and check:
  - An admin creates, edits and deletes a client.
  - The client signs in at `/api/portal/login`.
  - `me` lists only the ticked brands.
  - `brand` for an unticked id returns 404.
  - `/api/me` with the portal cookie returns 401.
  - A non-admin calling `/api/admin/clients` gets 403.
- [ ] Run `tsc --noEmit` clean and `next build` OK.
- [ ] Check both pages in the browser.
- [ ] Commit.

### Task 3: Gateway pass-through

**Files:**
- Modify: `dashboard/gateway.js` (`gate`: an open path for brand-measurement-manager → `{app, user: null}`; `headersFor` blanks the user headers when there is no user)
- Test: `dashboard/test/gateway.test.js`

**Interfaces:** `createGateway` also returns `openPath(key, url) → boolean`.
- It's true only for `brand-measurement-manager`, and only for `/portal`, `/portal/…`, `/api/portal/…`, `/_next/static/…` and `/favicon.ico`.
- It's false when `new URL(url, 'http://x').pathname` differs from the raw path.

- [ ] Write the test. It must cover:
  - `/portal` and `/api/portal/login` are true.
  - `/overview`, `/api/me`, `/portal/../api/me`, `/portal/%2e%2e/api/me` and `/portalx` are false.
  - Another app's `/portal` is false.
  - An open request reaches a stub upstream with `x-forwarded-user: ''` even when the request sent one.
- [ ] Run it and check it fails; implement; run `node --test test/` and check everything passes.
- [ ] Commit.
