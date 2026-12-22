# Brand Measurement Manager: clients see the whole app, read-only

Approved in conversation on 2026-12-22 ("yes go ahead with that plan"). Builds on the client portal
(2026-12-21-bmm-client-portal-design.md).

## Intent
Clients of the agency explore their own results the way the agency team does: the same pages, for the
brands an admin ticked for them on the Clients page, and nothing they can break or change.

## Approaches
- **Whole app, read-only, client sign-in (picked).** Clients keep the email and password set on the
  Clients page, sign in at /portal, and use the main app. One server-side rule makes them read-only.
- Keep growing the separate portal page by page: duplicates every page; rejected.
- Make clients dashboard users: clients have no fourdm Google account; rejected.

## Decisions
- **Sign-in:** /portal stays the client sign-in (same `bmm_portal` session). Signed in, it sends them to
  /overview. The old read-only summary (and /api/portal/brand, /api/portal/file) goes; the app replaces it.
- **Who they are in the app:** `getAuth` returns, after any staff identity, a client identity from a valid
  portal session: role `client_user`, brands = their ticked brands (tenant role `viewer`), active brand kept
  on their portal session row. Dashboard headers and main-app cookies still never sign a client in.
- **Read-only, enforced on the server, deny by default.** In the two route wrappers (`authed`,
  `tenantRoute`), a client may only:
  GET `/api/overview`, `/api/me`, `/api/campaigns`, `/api/tenants`, `/api/measure/*`, `/api/exports/<id>`
  (finished reports only), and POST `/api/me/tenant` (switch to a ticked brand) and
  `/api/measure/perf/significance` (a sum, stores nothing). `fresh=1` (recompute) is refused. Anything else:
  403 "Clients can look but not change anything".
- **Menu:** clients see Overview, Insight council, Campaigns & spend, Funnel fill, Narratives, Explore any
  way, Website movement, Who the audience is, Segments & nurture, Brand connect, SEO achievements, Reports.
  Hidden: Measurement brief, Connect accounts, Refresh data, Ask the data, Code Fixer, Settings, Clients.
  No "New brand" in their switcher.
- **Design of the client view:** a "Client view · read only" badge in the sidebar; Sign out ends the portal
  session and returns to /portal (never the dashboard's sign-in).
- **Gateway:** for brand-measurement-manager only, a request with no dashboard session that carries a
  `bmm_portal` cookie is passed through with no person named; the app decides. Staff with a dashboard
  session are unchanged. A page load whose client session has ended goes to /portal.

## Non-goals
- A visual redesign of the whole app ("update the design" was not specified beyond the client view).
- Hiding every action button inside pages for clients: the server refuses them and says why.

## Left to the builder
Exact badge styling; error copy beyond the 403 message above.
