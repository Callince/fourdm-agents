# Brand Measurement Manager — polish in place

Date: 2026-12-28. Status: written for approval.

## Intent
Clients now see the whole app (read-only). The user wants it to look like a top-tier dashboard, every card to
show its number, and every front-end problem found and fixed, so what a client opens feels finished and
trustworthy. The team keeps working in the same pages.

## What a walk through the live app found (Levista, 30 Nov–27 Dec 2026, staff sign-in)
- Cards showing "—" because the input does not exist yet: Funnel fill "Audience available", "Fill",
  "Share of the available" (no plan segment has an audience size); Segments & nurture (not fitted for the
  period); Insight council (never run). Meta shows ₹0 everywhere because Windsor holds no Levista Meta data after
  27 Nov (a reconnection only the Windsor login's owner can do).
- Number formats mixed on one page: spend ₹11.9 L on the cards, 1.2M in the spend donut's centre (charts.tsx
  `Donut` uses `compact`), impressions 29.8M. Number helpers are copied in several files (`money` in
  src/lib/utils.ts and src/components/agents/parts.tsx; `compact`/`fmt` use in charts.tsx; `int` in seo/ui.tsx;
  `numText` in site/ui.tsx; perf/ui.tsx's own switch).
- Seven ₹0 rows in "Spend by medium" and an empty Meta column in "Funnel-stage split by platform".
- Amounts wrapping in table cells ("₹11.9" / "L").
- Tile grids with blank boxes (Overview Narratives: 4 tiles in a 3-column grid) and an Overview whose right
  column is half empty (Part 1 has three groups in a two-column grid).
- Labels cut off ("People reached, top…", "Share of the available…").
- Segments says "Segments have not been fitted for this period yet" three times (empty state, its body, and
  "What could not be measured").
- Website movement shows Users 720.7K beside Sessions 748.1K. Not a counting error: users are GA4 daily users
  added up (python/bmm/sitemove `users_note`, shown only in a hover note), so the figure is a ceiling shown as if
  exact.
- Not a finding: pages that looked blank in the test browser fetched their data only when a screenshot forced a
  repaint; real browsers do not do this.

## Goals
1. One number style across every page: money in ₹ with L/Cr when short (₹11.9 L, ₹1.25 Cr), counts in K/M
   (29.8M, 748.1K), percentages and multipliers as today. Never two styles for the same measure on a page.
   Numbers never wrap and line up (tabular figures).
2. One card design for every headline figure: a one-line label (full label on hover and to screen readers),
   a large value, the change chip, and the basis badge where it exists. Bounds read as words or signs that match:
   floors "≥ 2.2M", ceilings "up to 720.7K".
3. Empty cards: when a card's value is missing, a client (`client_user`) does not see the card at all. Staff see
   a dashed card that says what is missing, with the button that fixes it:
   - audience sizes missing → "Add audience sizes" (opens the plan editor on Funnel fill)
   - segments not fitted → "Fit segments" (Segments & nurture)
   - council not run → "Run the council" (Insight council)
   - any other missing value → the card's own reason in one line, no button.
   A whole group/section left with no cards for a client is not shown to that client.
4. Zero rows fold away: in ranked lists and tables, rows whose ranking measure is 0 are collapsed under
   "Show N with nothing recorded"; chart categories or series that are all zero are left out. The wording says
   "nothing recorded", not "no spend", because a source whose feed stopped (Meta after 27 Nov) also reads 0 and
   may well have spent. Staff still see a stopped feed where they do today: the short-answer safeguard fails that
   source's pull on Connect accounts and Refresh data.
5. No blank boxes: tile grids size to the number of tiles shown; on the Overview, a part with an odd number of
   groups lets its last group span the full width.
6. Overview headline strip: four figures above the parts — Spend, People reached, Sessions, Brand connect score
   — using the same card, taken from tiles the Overview payload already carries (no new server field). People
   reached is Funnel fill's tile with its own label and its floor sign. A figure gets a change chip only when it is
   observed: an estimated reach shows none, as Campaigns & spend already does (performance/page.tsx).
7. Copy said once: an empty state's reason appears once per page.
8. A full test pass of every page (the 19 in src/components/shell/nav.ts) as staff and as a client, at 375, 768
   and 1440 px wide, in light and dark: no horizontal scroll, no cut-off text that hides meaning, visible keyboard
   focus, text contrast at least WCAG AA, every icon-only button named. Front-end faults found are fixed in this
   project; data faults are listed for the user.

## Non-goals
- New colours, fonts, page structure or menu (approach B, not chosen).
- Changing any figure's calculation, the data pulls, or the agents. The users ceiling is fixed by how it is shown.
- Getting Meta data back: that needs the Windsor login's owner to reconnect Facebook.
- Sparklines in the headline strip: the Overview API has no daily series, and people reached and the brand connect
  score have no honest daily figure (unique reach cannot be added up by day). The change chip carries the trend.

## Anti-goals (failure even if it works)
- A client sees a headline card with no number, a "not fitted" / "run the council" message, or any button that
  changes data.
- A figure changes value because of the redesign (only its format may change).
- Staff lose a way to see what is missing.
- A page that worked before breaks on phone width.

## Constraints
- Next.js in this repo has breaking changes: read node_modules/next/dist/docs before writing framework code
  (brand-measurement-manager/AGENTS.md).
- Keep the design tokens in src/app/globals.css (palette `--c1…`, radii, `glow-card`), the fonts (Bricolage
  Grotesque display, Mona Sans body, Geist Mono) and every route.
- Who is a client comes from the shell's session (`auth.user.role === "client_user"`, app-shell.tsx); client reads
  stay limited by the server as today.
- The existing script tests (scripts/*.mts) and `npx tsc --noEmit`, `npx next build` stay green.
- Ship only when the user says so in chat; production is shared with other sessions' deploys.

## Approaches
- **A. Polish in place — chosen by the user.** Same pages, menu, colours and fonts; rebuild the shared pieces
  (number helpers, card, empty card, zero-row fold, grids) once, then bring each page onto them, then the full test
  pass. Sharper look, nothing moves for the team, risk limited to presentation.
- B. New visual identity (palette, type, card style, layout): about twice the work and re-testing across 19 pages,
  and the team relearns the app. Not chosen.
- C. Fix the listed problems only, no visual lift: smallest, but not the "best dashboard" asked for. Not chosen.

## Decided with the user
- Approach A.
- Empty cards are hidden from clients; staff see what is missing with its fix.

## My calls (correct any)
- One number module (src/lib/utils.ts, next to `money`) that every page and chart imports; the local copies go.
- The ceiling on users reads "up to 720.7K" with the existing hover note kept.
- The headline strip has no sparklines (see Non-goals).
- The Overview's demo-brand banner ("The demo brand, Voltra Motors, is loaded") is shown only on the demo brand
  or when the agency has no real brand; it is noise on a real brand's overview.

## Settled after the builder check (my calls)
- A client page left with nothing to show (Segments not fitted, Insight council not run, an empty period) shows
  one neutral line, "Nothing to show for this period yet", under the page header. Menu items stay; hiding them
  would need a new per-brand "has content" source.
- The client rule covers headline cards and whole sections. Inside tables, a column with no value in any row is
  hidden for clients; a single missing cell keeps the usual "—" (rows are never dropped, so no real figure is lost).
  The change chip with no comparison is left out rather than showing "—".
- The one number style covers what the front end formats. The facts list on Insight council is formatted on screen
  from each fact's value and unit; sentences the server or the models wrote are shown as written (agents are a
  non-goal).
- Data-changing buttons are hidden from anyone who cannot edit (viewers and clients), using the shell's existing
  "may edit" rule. Several missing cards that share one reason become one dashed card for staff, so a reason shows
  once per page.

## Left to the builder
Exact spacing, icon choices, the wording of each "missing" line within the rules above, the order pages are
brought over, and how each page's empty-value cases are detected from the data it already receives.

## How it is checked
- Pure helpers (number formats, the visible-card rule for client vs staff, the zero-row fold) get script tests in
  scripts/ like the existing ones.
- Every page is looked at in the in-app browser against a local run with the demo brand, signed in as staff and
  as a client (local test credentials stay in the scratchpad seed, never in chat), at the three widths, light and
  dark.
- After deploy (on the user's word), the same pages on the live site as staff.
