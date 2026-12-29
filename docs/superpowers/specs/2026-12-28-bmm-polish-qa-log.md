# Brand Measurement Manager polish: front-end QA log

28 Dec 2026, branch `claude/busy-haibt-d68582`, local app only (fresh data folder, demo brand Voltra Motors, a second brand with no brief, one client user on Voltra). Production was not touched.

## What was checked

A script loaded every page in same-origin frames at the test widths and checked each one:

- **Sideways scroll:** the page's scroll width against its visible width, plus any element running past the right edge outside a scrolling frame.
- **Unnamed controls:** buttons, links and tabs with no text, label or title.
- **Contrast:** every visible text element against its real background, using WCAG AA (4.5:1, or 3:1 for large text). Colours the browser reports as `oklab()` were converted properly.
- **Missing figures:** headline figures showing a bare "—".
- **Client controls:** for the client only, any button or link that would change data or open a staff page.

| Who | Pages | Widths | Themes |
|---|---|---|---|
| Staff (owner) | all 19 nav pages | 375, 768, 1440 | light (all widths), dark (375, 1440) |
| Client | the 12 client pages | 375, 768, 1440 | light and dark, all widths |

Keyboard: tabbed through the desktop sidebar and the Overview page. Focus moves in order and each control shows a 2–3 px outline.

## What was found and fixed

| Fault | Where | Fix |
|---|---|---|
| Website movement and Who the audience is scrolled sideways at 375 px | grid cells sized to their widest table | one base rule, `.grid > * { min-width: 0 }`, so wide tables scroll in their own frame |
| A "—" ROAS card, and other Campaigns & spend cards passing "—" instead of nothing | Campaigns & spend headline | missing figures pass null: hidden for clients, a waiting card with its reason for staff |
| Accent text below AA in light mode (orange 2.8:1, teal and pink 3.5–4.1:1) | stage chips, platform chips, narrative chips, big scores, SEO value, brief and builder labels | an `ink` class darkens the accent for text in light mode and keeps it in dark mode |
| White text on accent chips below AA in dark mode | brief letters, builder stage codes, the selected Insight council tab | an `ink-bg` class darkens the chip behind the white text |
| Primary buttons 4.2:1 and primary links 4.49:1 in dark mode | Fit segments, Get a key, and the like | dark `--primary` lightened a little for text; primary buttons darken it for their fill |
| Clients saw set-up steps (Measurement brief, Connect accounts, Refresh data) that open staff pages | Overview | shown to staff only |
| Clients were told to "Convene the council first" | Reports | shown to staff only |
| "Open Refresh data" in an empty state could reach clients | Campaigns & spend | shown to staff only |
| A floor sign could wrap away from its number ("≥" then the number on the next line) | Website movement bars, Funnel fill to-date line | non-breaking space after the sign |
| Long search queries were cut off with no way to read them | SEO achievements, search value list | full text on hover, amount kept to its width |

Steps 1–7 of the plan fixed the number style, the card rule, the folded zero rows and the client views page by page. Their own commits and ledger record those.

## Fixed after the final review

A fresh reviewer read the whole branch. Its two Important findings and two Minor ones that this branch itself introduced were fixed, each with a check that failed first (`scripts/review-fixes-check.mts`):

- **Clients on a data-poor brand saw set-up copy and links into staff pages** ("Start with a measurement brief", "Connect accounts", "Open the brief", "Connect Search Console…"). Every empty state now shows a client only "Nothing to show for this period yet.", except the two the client causes with a filter. Budget pacing with no budget is hidden from clients, and so is the no-plan spend sentence on Funnel fill.
- **Overview group notes told clients the reason behind a figure the card rule had just hidden.** Clients now read only the group's band; staff never read a reason that a waiting cell already says.
- **The donut's centre total dropped refunds**, so it could differ from the Spend card. It now counts every row and draws only positive slices.
- **White text on primary fills fell below AA in dark mode** outside buttons (the 404 link, Code Fixer chat bubbles). One dark-mode rule now darkens every primary fill.

The remaining Minor findings are listed as deferred in the branch's final report.

## Checked and left alone

- **SEO query lines** are still cut off with an ellipsis at 375 px. That is by design: the line truncates, and the full text is now on hover.
- **Website movement bar labels** use `mix-blend-difference` against the bar, so a contrast measurement doesn't apply to them.
- **Chart legends and SVG marks** were left out of the text contrast check.
- **Client buttons that change nothing:** "Add filter" on Explore any way, and tabs named "Brand connect" or "New vs returning".

## Not seen in the browser

- **Segments & nurture for an unfitted brand, as staff:** no local brand has a brief without a fit. The change (the reason shown once) was checked by reading the code.
- **A viewer role:** none is seeded. Staff actions follow the server's `can_edit` / `can_run` flags.

## Data faults for the user (not front-end)

- **Levista's Meta data stops on 27 Nov 2026.** The shared Windsor login returns no Meta rows after that date for ad accounts 1083014034736342 "Levista" and 2267725367461058 "Levista Coffee New Ad Account". Facebook needs reconnecting in Windsor for those accounts. Until then, Meta spend, reach and clicks stop at 27 Nov. Periods after that read ₹0 / 0, which is a real value and shows to clients; only a figure that is missing altogether is hidden from clients or shown to staff as a waiting card.
- **Levista's brief ended on 24 Dec 2026.** The five-minute refresh only runs for brands inside their brief window, so it does nothing for Levista until the end date moves.
- **Spend facts in the Insight council** still read in the server's long form (₹59,71,220) where cards read ₹59.7 L. Council facts carry no currency code, so the page cannot format them safely. The fix belongs on the server (send the currency with the facts).
