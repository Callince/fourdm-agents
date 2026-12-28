# Brand Measurement Manager: a light refresh every five minutes

Approved by the user on 2026-12-28 ("Yes, build it").

## Why
Pages and the client view only move once a day: the daily pull reads up to yesterday, so a running campaign's spend
for today never shows. The user wants running campaigns to show today's numbers as they come in.

## Goals
- Every 5 minutes, for every brand whose measurement brief includes today: read **yesterday and today** (clipped to the
  brief's dates) from the ad accounts (Meta, Google and any other paid connector) and GA4. Seconds, not minutes.
- When the refresh changed any stored row, the page totals are written again (rules only, as after any pull).
- Pages show **"Updated N min ago"**. When the period on screen includes today, a note says today's figures are so far
  and still changing. Budget pacing counts today as a partial day (the part of today that has passed).
- No pile-ups: a refresh is skipped while any pull runs for the brand; a brand whose refresh fails waits longer before
  the next one (5, 10, 20, 40, then 60 min). The short-answer safeguard covers these refreshes too.
- The nightly full pull stays as it is.

## Non-goals
- No reach, search terms, keywords, monthly totals, demographics, organic social, Search Console or competitors in the
  refresh: they stay in the nightly pull.
- No refresh for a brand whose brief has ended or not started (Levista's ended on 24 Dec).

## Approaches considered
1. **A separate light refresh beside the nightly pull (picked).** Reads only the last two days of daily ad rows and GA4;
   stores them with the same writers; leaves the pull history, owed periods and the brief's "read in full" marker alone.
2. Run the existing full pull every 5 minutes: 3–4 minutes of every source each time, back to back all day. Rejected.
3. Hourly instead of every 5 minutes: cheaper, but not what was asked. Windsor refreshes recent days every 15–60 min
   depending on the plan, so many 5-minute refreshes will change nothing; detecting that and skipping the totals
   rebuild keeps the cost low.

## Decisions (builder's calls, stated so they can be checked)
- Dates are UTC days, as everywhere else in the app (`today()` in connect). An Indian account's first 5½ hours of a
  new day arrive when the UTC day turns.
- The refresh does not fetch creative copy, headlines or audience targeting. Rows it writes keep those fields from the
  rows already stored for the same ad (stored value first), so yesterday's rows do not lose them.
- A refresh registers as a running pull (trigger `live`) so a full pull never runs beside it; a pull asked for during a
  refresh starts as soon as the refresh ends. The Connect page keeps showing the last real pull's log.
- "Updated" is the latest successful pull or refresh of the brand's ad and GA4 connections, kept on each connection
  (`live_at`), returned with the Campaigns & spend summary (which clients can already read).
- Change detection: row count and spend, impressions, clicks, conversions of `ad_rows`, and row count and sessions of
  `ga4_rows`, over the refreshed dates, before and after.
- `BMM_LIVE=off` switches the refresh off; it never runs when the scheduler is off (tests, local dev).
- Found while reading: every page's date presets end at yesterday, so today would never show. The **brief** preset
  (the default view) now ends at today while the brief runs; 7/28/90 days and the others keep ending at yesterday, so
  their comparisons stay whole days.
- Found while reading: after every recorded pull (and at the start of S1) rows dated outside the brief are removed,
  with "outside" ending at yesterday, which would delete today's rows. It now ends at the brief's end date or today,
  whichever comes first.
- After review (2026-12-28): GA4 is read at daily grain, one day per request, with a short-answer guard like the ads
  (hourly rows would sum users over hours). Yesterday is read only until the nightly pull has read it, because that
  pull also reads the platforms' own totals that S1's 1% check compares the rows with. The running brief's totals are
  written again at most every 15 minutes (S2 clears and rewrites them), and only for that brief. A brief with no end
  date is not refreshed and its default period still ends yesterday.
- Accepted as is: on the default view a part-day today is compared with whole days before (the period bar says today
  is still changing); on a Meta day request a leads-objective campaign with only custom conversions that day counts
  them as leads until the nightly pull, which reads 14-day chunks.

## Left to the builder
Exact log wording, where the "Updated" line sits on each page.
