# Brand Measurement Manager — polish in place: implementation plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Every page shows one number style, one card design, no blank boxes and no ₹0 clutter; clients never see an empty card or a data-changing button; staff see what is missing with the button that fixes it.

**Architecture:** Pure helpers (`num`, `foldZero`, `cardMode`) in `src/lib/utils.ts`, a client flag `useIsClient()` beside `useCanEdit()` in the shell, the shared card (`KpiTile`, `WaitingCard`, `DeltaChip`, `FoldRows`) in `src/components/measure/perf/ui.tsx`; then each page moves onto them; then a full test pass.

**Tech Stack:** Next.js 16 (App Router, Turbopack; read `node_modules/next/dist/docs` before framework code), React, Tailwind, Recharts, tsx script tests.

**Spec:** `docs/superpowers/specs/2026-12-28-bmm-polish-in-place-design.md`

## Global Constraints
- Money in ₹ with L/Cr when short (₹11.9 L, ₹1.25 Cr); counts in K/M (29.8M, 748.1K); never two styles for the same measure on a page; numbers never wrap (`whitespace-nowrap tabular`).
- Floors read "≥ 2.2M", ceilings read "up to 720.7K".
- Client = `auth.user.role === "client_user"`. Clients never see a headline card without a number, a "not fitted"/"run the council" message, or a data-changing button.
- Zero-row fold wording: "Show N with nothing recorded".
- A client page with nothing left: one line "Nothing to show for this period yet" under the page header.
- No new colours, fonts, routes or menu changes; tokens in `src/app/globals.css` stay.
- No figure changes value; no server calculation changes; no new server fields.
- `npx tsc --noEmit -p .`, `npx next build` and the existing `scripts/*.mts` suites stay green. Run from `brand-measurement-manager/`.
- No push or deploy without the user's word in chat.

## Review Focus
1. Negative money (a refund day) formats as "-₹1.50 L", not "₹-1.50 L" — pinned in Task 1's test.
2. A value of exactly 0 is a real figure on a card ("₹0" stays visible to clients); only null/undefined is "missing" — pinned in Task 1's `cardMode` test.
3. A client on a group whose every tile is null sees no empty frame (group hidden) — checked in Task 3's browser step.
4. At 375 px, wide tables scroll inside their card, the page itself never scrolls sideways — checked in Task 8.
5. Dark mode: the dashed waiting card, chips and badges keep AA contrast — checked in Task 8.

---

### Task 1: Number and card rules

**Files:**
- Modify: `brand-measurement-manager/src/lib/utils.ts`
- Modify: `brand-measurement-manager/src/components/measure/perf/ui.tsx` (`show` delegates to `num`)
- Modify: `brand-measurement-manager/src/components/ui/charts.tsx` (`valueFmt`, `Donut`)
- Modify: `brand-measurement-manager/src/components/shell/app-shell.tsx` (`useIsClient`)
- Test: `brand-measurement-manager/scripts/ui-format-test.mts`

**Interfaces:**
- Produces:
  - `type NumUnit = "money" | "int" | "pct" | "score" | "num" | "x"`
  - `num(v: number | null | undefined, unit: NumUnit, o?: { currency?: string; short?: boolean; bound?: "floor" | "ceiling" }): string`
  - `foldZero<T>(rows: T[], measure: (r: T) => number | null | undefined): { shown: T[]; folded: T[] }` (order kept; 0, null and undefined fold)
  - `cardMode(value: number | null | undefined, isClient: boolean): "value" | "hidden" | "waiting"`
  - `useIsClient(): boolean` exported from `app-shell.tsx`

- [ ] **Step 1: Write the failing test** `scripts/ui-format-test.mts` (pure, imports `@/lib/utils`):

```ts
assert.equal(num(1187000, "money", { short: true }), "₹11.9 L");
assert.equal(num(12500000, "money", { short: true }), "₹1.25 Cr");
assert.equal(num(49700, "money", { short: true }), "₹49.7K");
assert.equal(num(-150000, "money", { short: true }), "-₹1.50 L");
assert.equal(num(29800000, "int", { short: true }), "29.8M");
assert.equal(num(748100, "int", { short: true }), "748.1K");
assert.equal(num(1804, "int", { short: true }), "1,804");
assert.equal(num(0.0499, "pct"), "4.99%");
assert.equal(num(0.739, "pct"), "73.9%");
assert.equal(num(0.0607, "x"), "0.06x");
assert.equal(num(35.94, "score"), "35.9");
assert.equal(num(4.567, "num"), "4.57");
assert.equal(num(720700, "int", { short: true, bound: "ceiling" }), "up to 720.7K");
assert.equal(num(2200000, "int", { short: true, bound: "floor" }), "≥ 2.2M");
assert.equal(num(null, "money"), "—");
assert.equal(num(0, "money", { short: true }), "₹0");
const f = foldZero([{ v: 5 }, { v: 0 }, { v: 3 }, { v: null }], (r) => r.v);
assert.deepEqual(f.shown.map((r) => r.v), [5, 3]); assert.equal(f.folded.length, 2);
assert.equal(cardMode(0, true), "value");
assert.equal(cardMode(null, true), "hidden");
assert.equal(cardMode(undefined, false), "waiting");
assert.equal(cardMode(12, false), "value");
console.log("NUMBERS AND CARD RULES HOLD");
```

- [ ] **Step 2: Run it and see it fail**
Run: `node --conditions=react-server --import tsx scripts/ui-format-test.mts`
Expected: FAIL — `num` is not exported.

- [ ] **Step 3: Implement `num`, `foldZero`, `cardMode` in `src/lib/utils.ts`**
`num` takes over `show`'s rules (perf/ui.tsx) plus `score` → 1 decimal and `num` → 2 decimals; money short uses `money(…, short)`, with the minus sign placed before the currency symbol; counts short use `compact` from 100,000 up, `fmtInt` below; `bound` prefixes "≥ " or "up to ".
Then: `show(v, unit, currency, short)` in perf/ui.tsx returns `num(v, unit, { currency, short })`; charts.tsx `valueFmt("₹")` returns `num(n, "money", { short: true })`; `Donut` centre uses `valueFmt(unit)` and skips slices whose value is 0; `useIsClient()` reads `useShell().user.role === "client_user"`.

- [ ] **Step 4: Run the test and the type check**
Run: `node --conditions=react-server --import tsx scripts/ui-format-test.mts && npx tsc --noEmit -p .`
Expected: "NUMBERS AND CARD RULES HOLD", no type errors.

- [ ] **Step 5: Commit**
`git add -- <the five files> && git commit -m "Brand Measurement Manager: one number style and the card rules" -- <the five files>`

### Task 2: The shared card, waiting card, change chip and fold

**Files:**
- Modify: `brand-measurement-manager/src/components/measure/perf/ui.tsx`

**Interfaces:**
- Consumes: `num`, `cardMode`, `useIsClient` (Task 1); `useCanEdit` (app-shell).
- Produces:
  - `type Missing = { reason: string; action?: { label: string; href?: string; onClick?: () => void } }`
  - `KpiTile` props change: `value: string | null` (null = missing), new `missing?: Missing`. Client + null → renders nothing; staff + null → `WaitingCard`.
  - `WaitingCard({ label, missing, dense }: { label: string; missing: Missing; dense?: boolean })` — dashed border, muted label, the reason in one line, the action as a small button only when `useCanEdit()`.
  - `DeltaChip` renders nothing when there is no change (no "—", no "no comparison").
  - `FoldRows<T>({ rows, measure, render, noun }: { rows: T[]; measure: (r: T) => number | null | undefined; render: (r: T) => React.ReactNode; noun?: string })` — shows `foldZero(...).shown`, then a text button "Show N with nothing recorded" / "Hide" toggling the folded rows.

- [ ] **Step 1: Implement the four parts** in perf/ui.tsx with the props above. KpiTile label: one line, `title` and `aria-label` carry the full label; value line `whitespace-nowrap`.
- [ ] **Step 2: Type check** — Run: `npx tsc --noEmit -p .` — Expected: errors only where pages pass `value` that may now be typed `string | null` (none expected; existing callers pass strings).
- [ ] **Step 3: Commit** — `git commit -m "Brand Measurement Manager: one card, a waiting card for staff, no dash chips, folded zero rows" -- src/components/measure/perf/ui.tsx`

### Task 3: Overview

**Files:**
- Modify: `brand-measurement-manager/src/components/measure/scorecard.tsx`
- Modify: `brand-measurement-manager/src/app/(app)/overview/page.tsx` (demo banner)

**Interfaces:**
- Consumes: `num`, `cardMode`, `useIsClient`, `WaitingCard`, `DeltaChip` (Tasks 1–2).

- [ ] **Step 1: Tiles** — `val()` uses `num(t.delta.now, t.unit, { currency, short: true })`. Each tile goes through `cardMode`: hidden tiles are dropped; waiting tiles render `WaitingCard dense` with reason/action: funnel `available` and `fill` → reason "No audience sizes in the plan yet", action "Add audience sizes" → `/funnel?plan=edit`; any other → reason "Not measured for this period". Several waiting tiles in one group with the same reason render as one waiting cell.
- [ ] **Step 2: Grid without blank boxes** — remove the padding cells; tiles sit in a `flex flex-wrap` grid where each cell has `min-w-[9.5rem] flex-1 basis-1/3` so the last row stretches; dividers by cell borders. In each part, when the visible group count is odd, the last group spans both columns (`xl:col-span-2`).
- [ ] **Step 3: Client rules** — a group with no visible tiles is hidden for clients (staff keep the group's note); the Insight council card is hidden for clients when there is no council read; a part with no visible groups is hidden; if nothing at all is visible, show "Nothing to show for this period yet".
- [ ] **Step 4: Headline strip** — above Part 1, four `KpiTile`s taken from the payload: `perf/spend`, `funnel/reach`, `site/sessions`, `brand/brand_connect`, in that order, each with `BasisBadge`; a tile with `basis` other than observed passes no `delta`; a reach floor shows with `bound: "floor"`; missing tiles follow the card rule. 2×2 below `md`, 4 across from `lg`.
- [ ] **Step 5: Demo banner** on overview/page.tsx shows only when the open brand is the demo or the agency has no real brand.
- [ ] **Step 6: Funnel deep link** — `/funnel?plan=edit` opens the plan editor for editors (read `useSearchParams` in funnel/page.tsx, call the existing `open("list")` once when `canEdit`).
- [ ] **Step 7: Look at it** — local run (Task 8's setup), demo brand, staff and client, 1440 and 375 px: no blank boxes, no "—" tile for the client, the strip shows four figures. Then clear the audience sizes in the demo brand's plan (Edit plan) and look again: the client's Funnel fill group shows its remaining tiles and no waiting cell; staff see one waiting cell with "Add audience sizes".
- [ ] **Step 8: Commit** — `git commit -m "Brand Measurement Manager: Overview headline strip, no blank boxes, empty cards hidden for clients" -- <files>`

### Task 4: Campaigns & spend and Explore any way

**Files:**
- Modify: `brand-measurement-manager/src/app/(app)/performance/page.tsx`
- Modify: `brand-measurement-manager/src/app/(app)/explorer/page.tsx`
- Modify: `brand-measurement-manager/src/components/measure/perf/campaign-drawer.tsx` (its local `money` symbol use → `num`)

- [ ] **Step 1:** "Spend by medium" list uses `FoldRows` (measure = spend). The platform table and campaign table cells use `whitespace-nowrap`; amounts via `show`/`num`. The funnel-stage split leaves out platforms whose stage values are all 0. The spend donut passes `unit="₹"`.
- [ ] **Step 2:** Explorer's rows: a row whose metric is 0 folds under `FoldRows`; numbers via `num`.
- [ ] **Step 3:** Look at both pages locally (staff, client; 1440, 768, 375).
- [ ] **Step 4: Commit** — `git commit -m "Brand Measurement Manager: Campaigns & spend and Explore fold zero rows and keep amounts on one line" -- <files>`

### Task 5: Funnel fill

**Files:**
- Modify: `brand-measurement-manager/src/app/(app)/funnel/page.tsx`

- [ ] **Step 1:** The "Available audience" and "Fill" KpiTiles pass `value: null` when the figure is missing, with `missing = { reason: "No audience sizes in the plan yet", action: { label: "Add audience sizes", onClick: () => open("list") } }` (one waiting card if both are missing).
- [ ] **Step 2:** "Get exact reach for these dates" (it starts a pull) shows only when `canEdit`. In the stage table and the segment table, for clients, the Available, Fill and Pace columns are hidden when no row has an available size; staff keep them with the existing "No size" badges.
- [ ] **Step 3:** Look at it locally (staff, client; 1440, 375).
- [ ] **Step 4: Commit** — `git commit -m "Brand Measurement Manager: Funnel fill asks staff for audience sizes and hides the empty columns from clients" -- src/app/(app)/funnel/page.tsx`

### Task 6: Website movement, Who the audience is, Brand connect, SEO achievements, Narratives

**Files:**
- Modify: `brand-measurement-manager/src/app/(app)/journeys/page.tsx`, `audience/page.tsx`, `brand/page.tsx`, `seo/page.tsx`, `narratives/page.tsx`
- Modify: `brand-measurement-manager/src/components/measure/site/ui.tsx` (`numText` → `num`), `seo/ui.tsx` (`int` → `num`), `brand/ui.tsx`, `seo/brand-impact.tsx`, `seo/depth.tsx` (hand-built figures → `num`)

- [ ] **Step 1:** Users tile: `num(users, "int", { short: true, bound: "ceiling" })` → "up to 720.7K", hover note kept.
- [ ] **Step 2:** Local number helpers delegate to `num`; every figure in a table cell or stat line is `whitespace-nowrap tabular`; labels that truncated get the full text in `title`.
- [ ] **Step 3:** Any KpiTile or stat whose figure is null follows the card rule (client hidden, staff waiting with the page's own reason).
- [ ] **Step 4:** Look at the five pages locally (staff, client; 1440, 375; dark once).
- [ ] **Step 5: Commit** — `git commit -m "Brand Measurement Manager: audience, brand, SEO and narrative pages on the shared number style; users shown as a ceiling" -- <files>`

### Task 7: Segments & nurture and Insight council

**Files:**
- Modify: `brand-measurement-manager/src/app/(app)/segments/page.tsx`, `insights/page.tsx`

- [ ] **Step 1:** Segments not fitted: staff see the reason once (the empty state with "Fit segments" when `useCanEdit()`), and "What could not be measured" leaves out that same sentence; clients see only "Nothing to show for this period yet".
- [ ] **Step 2:** Insight council with no read: staff see the existing empty state and "Convene the council" only when `useCanEdit()`; clients see only "Nothing to show for this period yet". The facts list formats each fact from its value and unit with `num` (fall back to `display` when a fact has no numeric value); the council's own sentences stay as written.
- [ ] **Step 3:** Look at both locally (staff, viewer, client).
- [ ] **Step 4: Commit** — `git commit -m "Brand Measurement Manager: Segments and Insight council say a missing reason once, and show clients a calm line" -- <files>`

### Task 8: Full test pass and fixes

**Files:**
- Create: `docs/superpowers/specs/2026-12-28-bmm-polish-qa-log.md` (what was checked, what was fixed, data faults for the user)
- Modify: whatever page the pass finds broken

- [ ] **Step 1: Local run** — `BMM_DATA_DIR=<scratch dir> BMM_LLM=off BMM_PROVIDERS=off BMM_AUTO_PULL=off BMM_SCHEDULER=off npx next dev -p 5199` in the background; seed staff, the demo brand and a client with `portal-ui-seed.mjs` from the session scratchpad (credentials stay there).
- [ ] **Step 2: Walk** all 19 pages in `src/components/shell/nav.ts` as staff and the 12 `forClients` pages as the client, at 375, 768 and 1440 px, light and dark: no sideways page scroll, nothing cut off that hides meaning, visible keyboard focus (Tab through the sidebar and one page), AA contrast on chips/badges/waiting cards, icon-only buttons named, no "—" headline card for the client, no data-changing button for the client.
- [ ] **Step 3: Fix** each front-end fault found (one commit per page touched); log data faults (e.g. Meta feed stopped 27 Nov) in the QA log.
- [ ] **Step 4: Whole check**
Run: `npx tsc --noEmit -p . && npx next build` and the suites `ui-format-test`, `live-pages-test`, `a-test`, `a2-test`, `perf-test`, `refresh-totals-test` with the usual env (`BMM_PYTHON=… BMM_DATA_DIR=$(mktemp -d) BMM_LLM=off BMM_PROVIDERS=off BMM_AUTO_PULL=off BMM_SCHEDULER=off node --conditions=react-server --import tsx scripts/<x>.mts`)
Expected: build EXIT 0; every suite EXIT 0.
- [ ] **Step 5: Commit** the QA log and fixes; stop the dev server started in Step 1.
