'use strict';
// Entity resolution across sources.
//
// The same channel appears as "Zee TV " in TRAI, "ZEE TV" in Broadcast Seva and
// "Zee TV HD" as a separate feed. Names differ across every source, so all of
// them are kept and resolved to one canonical id rather than one being picked as
// truth. Stage 1 resolves channels and broadcasters; the harder show-to-digital
// graph is Stage 3 and is a curated asset, not a derived one.

// Corporate-form noise that carries no identity.
// normName has already turned "M/s" into "m s", so the pattern must match the
// normalised form. Missing it leaves the register's "M/s AETN 18..." unable to
// match TRAI's "AETN 18...", which shows up downstream as an unverified channel.
const CORP_NOISE = /\b(m\s+s|m\/s|pvt|private|ltd|limited|llp|inc|corp|corporation|company|co|networks?|media|broadcast(ing)?|entertainment|india|indian|group|holdings?|enterprises?|ventures?|productions?)\b/g;

function normName(s) {
  return String(s || '')
    .toLowerCase()
    .replace(/\[dot\]/g, '.')          // the register writes "Pvt[dot] Ltd"
    .replace(/&/g, ' and ')
    .replace(/[^a-z0-9]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function normCompany(s) {
  const base = normName(s).replace(CORP_NOISE, ' ').replace(/\s+/g, ' ').trim();
  return base || normName(s);
}

// SD/HD and feed variants are DIFFERENT channels for permission purposes but the
// same brand for planning, so the variant is separated out rather than discarded.
// Only resolution markers are feed variants. "Plus" is part of the brand in
// Star Plus, Sony Sab Plus and dozens of others, and treating it as a variant
// collapses distinct channels onto one base name.
const VARIANTS = [
  [/\bhd\b/, 'HD'], [/\bsd\b/, 'SD'], [/\b4k\b/, '4K'],
];

function splitVariant(name) {
  const n = normName(name);
  for (const [re, label] of VARIANTS) {
    if (re.test(n)) return { base: n.replace(re, ' ').replace(/\s+/g, ' ').trim(), variant: label };
  }
  return { base: n, variant: null };
}

// A CIN is the strongest join key available: it is populated on all 918 register
// rows and ties a channel to the corporate register.
function validCin(cin) {
  return /^[UL]\d{5}[A-Z]{2}\d{4}[A-Z]{3}\d{6}$/i.test(String(cin || '').trim());
}

// Register dates are dd/mm/yyyy; TRAI's XLSX sometimes carries Excel serials.
function parseDate(v) {
  const s = String(v || '').trim();
  if (!s) return null;
  let m = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(s);
  if (m) return `${m[3]}-${pad(m[2])}-${pad(m[1])}`;
  m = /^(\d{4})-(\d{2})-(\d{2})/.exec(s);
  if (m) return `${m[1]}-${m[2]}-${m[3]}`;
  if (/^\d{5}$/.test(s)) {           // Excel serial, 1900 date system
    const d = new Date(Date.UTC(1899, 11, 30) + Number(s) * 86400000);
    return d.toISOString().slice(0, 10);
  }
  const d = new Date(s);
  return Number.isNaN(d.getTime()) ? null : d.toISOString().slice(0, 10);
}

function pad(n) { return String(n).padStart(2, '0'); }

// Programme and channel titles for schedule matching: strip episode numbers,
// season markers and the leading article so "Anupamaa Ep 1420" folds onto
// "anupamaa". Titles are bare facts; descriptors are not, and are never taken
// from the same source.
function normTitle(s) {
  return String(s || '')
    .toLowerCase()
    .replace(/\b(ep|epi|episode|s|season)\.?\s*\d+\b/g, ' ')
    .replace(/\(\s*\d{4}\s*\)/g, ' ')
    .replace(/\b(new|repeat|premiere|encore|live)\b/g, ' ')
    .replace(/[^a-z0-9]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

module.exports = { normName, normCompany, normTitle, splitVariant, validCin, parseDate };
