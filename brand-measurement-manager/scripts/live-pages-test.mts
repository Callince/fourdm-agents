// Today on the pages (the five-minute refresh): the brief's default period runs to today, pacing counts the part of
// today that has passed, and the period bar says how fresh the data is. Pure functions — no database.
//   node --conditions=react-server --import tsx scripts/live-pages-test.mts
import assert from "node:assert/strict";
import { expectedShare, presetPeriod, updatedLabel } from "@/lib/measure";

const at = new Date(2026, 11, 28, 12, 0, 0); // 28 Dec, noon local time (presetPeriod works in the viewer's days)
assert.deepEqual(presetPeriod("brief", { start_date: "2026-12-01", end_date: "2026-12-31" }, at), { from: "2026-12-01", to: "2026-12-28" }, "a running brief's window runs to today");
assert.deepEqual(presetPeriod("brief", { start_date: "2026-12-01", end_date: "2026-12-20" }, at), { from: "2026-12-01", to: "2026-12-20" }, "an ended brief's window ends on its end date");
assert.deepEqual(presetPeriod("brief", { start_date: "2026-12-28", end_date: "2026-12-31" }, at), { from: "2026-12-28", to: "2026-12-28" }, "a brief that starts today is today");
assert.deepEqual(presetPeriod("brief", { start_date: "2026-12-01", end_date: null }, at), { from: "2026-12-01", to: "2026-12-27" }, "a brief with no end date is not refreshed, so it still ends yesterday");
assert.deepEqual(presetPeriod("28d", { start_date: "2026-12-01", end_date: "2026-12-31" }, at), { from: "2026-11-30", to: "2026-12-27" }, "the last 28 days still end yesterday (whole days to compare)");

const dec = { from: "2026-12-01", to: "2026-12-31" };
const noon = new Date("2026-12-28T12:00:00Z");
assert.equal(expectedShare(dec, noon, true), 27.5 / 31, "with today's spend in, half of today counts");
assert.equal(expectedShare(dec, noon, false), 27 / 31, "without it, the days up to yesterday");
assert.equal(expectedShare(dec, new Date("2026-11-20T10:00:00Z"), true), 0, "before the window nothing is expected");
assert.equal(expectedShare(dec, new Date("2027-01-03T10:00:00Z"), true), 1, "after it, everything");
assert.equal(expectedShare({ from: "2026-12-28", to: "2026-12-31" }, new Date("2026-12-28T06:00:00Z"), true), 0.25 / 4, "on the first day, the part of it that has passed");

const now = Date.parse("2026-12-28T12:00:00Z");
assert.equal(updatedLabel("2026-12-28T11:59:40Z", now), "Updated just now");
assert.equal(updatedLabel("2026-12-28T11:57:00Z", now), "Updated 3 min ago");
assert.equal(updatedLabel("2026-12-28T09:00:00Z", now), "Updated 3 h ago");
assert.equal(updatedLabel("2026-12-25T09:00:00Z", now), "Updated on 25 Dec");

console.log("TODAY SHOWS ON THE PAGES, MARKED AS STILL CHANGING");
