// One number style and the card rules every page uses (pure, no database).
//   node --conditions=react-server --import tsx scripts/ui-format-test.mts
import assert from "node:assert/strict";
import { cardMode, foldZero, num } from "@/lib/utils";

assert.equal(num(1187000, "money", { short: true }), "₹11.9 L");
assert.equal(num(12500000, "money", { short: true }), "₹1.25 Cr");
assert.equal(num(49700, "money", { short: true }), "₹49.7K");
assert.equal(num(-150000, "money", { short: true }), "-₹1.50 L", "a refund day keeps the sign before the rupee");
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
assert.deepEqual(f.shown.map((r) => r.v), [5, 3]);
assert.equal(f.folded.length, 2);

assert.equal(cardMode(0, true), "value", "zero is a real figure a client sees");
assert.equal(cardMode(null, true), "hidden");
assert.equal(cardMode(undefined, false), "waiting");
assert.equal(cardMode(12, false), "value");
console.log("NUMBERS AND CARD RULES HOLD");
