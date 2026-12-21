# Brand Measurement Manager: client portal (short design)

## Intent
Agency admins create client logins (add, edit, delete) and tick which brands each client may see. A client signs in
to a read-only portal and sees only those brands. Clients see their results without getting the agency tool.

## Goals / non-goals / anti-goals
- Goals: admin CRUD for clients with an email and a password the admin sets; per-client brand ticks; a portal with
  each ticked brand's headline figures and finished reports to download.
- Non-goals: choosing sections per brand (the user picked "brands only"); clients changing their own password;
  password reset emails for clients.
- Anti-goals: a client reaching any main-app page or API; a forged header or a copied cookie turning a client (or
  nobody) into an agency person.

## Constraints found
- In production every request to BMM passes the Apps Dashboard gateway, which only admits fourdm Google accounts.
  Clients are external, so the gateway must let the portal's own paths through unsigned, with the sign-in headers
  blanked.
- The "viewer" brand role is not enforced on most write routes, so clients cannot use the main app as viewers.
- Schema already has users.role 'client_user' and user_tenants.role 'viewer': no schema change.

## Approaches
1. **Separate read-only portal + own client sign-in (picked).** `/portal` page and `/api/portal/*` routes, a
   `bmm_portal` cookie, sessions stored under sha256('portal|'+token). Safe by construction: the portal routes are
   the only things a client session opens.
2. Clients as "viewer" in the main app. Least code, but unsafe until every write route checks the role.
3. Private share links per brand, no password. Simplest, but anyone holding the link sees the brand, and the user
   asked for client logins.

## Design
- Admin: `Clients` page in the app (agency admins only; API refuses others). Table of clients; add (name, email,
  password ≥ 10 chars), edit (name, email, optional new password, brand ticks), delete. A new password or delete
  ends that client's portal sessions.
- Portal: `/portal` signs in with email + password (client_user accounts only, same throttle as the app's sign-in).
  Shows the client's ticked brands; per brand: latest brief name and dates, the overview headline tiles for the
  brief's period, and the report files (docx/pptx/xlsx) to download. Sign out.
- Guards: main-app `getAuth` returns null for client_user (both cookie and gateway paths). Portal routes check the
  brand is ticked for that client on every call.
- Gateway: for brand-measurement-manager only, `/portal`, `/portal/*`, `/api/portal/*`, `/_next/static/*` and
  `/favicon.ico` pass without a dashboard session, with x-forwarded-user blanked and x-forwarded-admin '0'. A path
  that changes under URL normalisation (`..`, encoded dots) is refused.

## Left to the builder
Page styling (reuse the app's components), exact tile layout, file names.
