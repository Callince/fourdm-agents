// Competitor reach: model-level competitors, own vs dealer pages, handles, the priced plan, and the audit-period view.
// Pure functions and the Python profile on a temp file — no provider is called.
//   PAM_DATA_DIR=$(mktemp -d) PAM_LLM=off PAM_PROVIDERS=off PAM_AUTO_PULL=off PAM_SCHEDULER=off node --conditions=react-server --import tsx scripts/d-reach-test.mts
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { metaAd, googleAd, modelWords } from "@/server/market/normalise";
import { socialLinks } from "@/server/market/pull";
import { planRun } from "@/server/providers/plan";
import { COST_CAP_USD, DEPTHS, effectiveCap } from "@/lib/audit";
import { runPy } from "@/server/py";
import type { Entity } from "@/server/market/util";
let n = 0;
const ok = (m: string) => { n++; console.log(`  ✓ ${m}`); };
const E = (name: string, domain: string, is_brand = false): Entity => ({ name, key: domain || name.toLowerCase(), domain, url: domain ? `https://${domain}` : "", is_brand });
const ents = [E("Jawa Yezdi", "jawayezdimotorcycles.com", true), E("Royal Enfield", "royalenfield.com"), E("TVS Ronin", "tvsmotor.com"), E("Honda 350", "hondabigwing.in"), E("Harley Davidson", "harley-davidson.com")];
const ad = (id: string, page: string, title: string, link = "", extra: object = {}) => ({ adArchiveId: id, pageName: page, pageUrl: `https://www.facebook.com/${page.replace(/\W+/g, "")}/`, title, bodyText: "", linkUrl: link, isActive: true, startDate: "2026-09-10", displayFormat: "video", platforms: ["facebook", "instagram"], collationCount: 3, ctaType: "SIGN_UP", ctaText: "Sign up", ...extra });

assert.deepEqual(modelWords("TVS Ronin", "TVS Motor Company"), ["ronin"]);
assert.deepEqual(modelWords("Honda 350", "Honda BigWing India"), ["350"]);
assert.deepEqual(modelWords("Royal Enfield", "Royal Enfield"), []);
assert.deepEqual(modelWords("Harley Davidson", "Harley-Davidson India"), []);
assert.deepEqual(modelWords("Harley Davidson", "H-D of Mumbai"), []);
assert.deepEqual(modelWords("TVS Motors", "TVS Motor Company"), []);
ok("a model named as a competitor is told apart from its maker; a brand, or a differently named page, is not");

let r = metaAd(ad("1", "Royal Enfield", "Hunter 350", "https://www.royalenfield.com/in/en/motorcycles/hunter-350/"), ents, "2026-11-28")!;
assert.equal(r.competitor, "Royal Enfield"); assert.equal(r.raw!.page_role, "own"); assert.equal(r.raw!.collation_count, 3); assert.equal(r.raw!.cta_type, "SIGN_UP");
r = metaAd(ad("2", "Royal Enfield Pune - Brahma Motors", "Book a test ride"), ents, "2026-11-28")!;
assert.equal(r.competitor, "Royal Enfield"); assert.equal(r.raw!.page_role, "other");
ok("a brand's own Page and its dealer pages are both kept, and told apart");
assert.equal(metaAd(ad("3", "TVS Motor Company", "TVS Jupiter 125 — more of everything", "https://www.tvsmotor.com/tvs-jupiter"), ents, "2026-11-28"), null);
assert.equal(metaAd(ad("4", "TVS Motor Company", "TVS RONIN. Unscripted.", "https://www.tvsmotor.com/tvs-ronin"), ents, "2026-11-28")!.competitor, "TVS Ronin");
assert.equal(metaAd(ad("5", "TVS Motor Company", "Festive offers", "https://www.tvsmotor.com/tvs-ronin/offers"), ents, "2026-11-28")!.competitor, "TVS Ronin");
assert.equal(metaAd(ad("6", "Honda BigWing India", "H'ness CB350 Legacy Edition", "https://www.hondabigwing.in/cb350"), ents, "2026-11-28")!.competitor, "Honda 350");
assert.equal(metaAd(ad("7", "Honda BigWing India", "Gold Wing Tour", "https://www.hondabigwing.in/goldwing"), ents, "2026-11-28"), null);
ok("for a model-level competitor only the maker's ads that name the model (in copy or landing address) are counted");
r = metaAd(ad("8", "Royal Enfield", "x", "", { adDetails: { advertiser: { instagramUsername: "royalenfield", instagramFollowers: 3200000, pageAlias: "RoyalEnfield" }, targetedGender: "All", targetedAgeMin: 18, targetedAgeMax: 65, targetedLocations: [{ name: "India", type: "countries", excluded: false }] } }), ents, "2026-11-28")!;
assert.equal(r.raw!.instagram, "royalenfield"); assert.equal((r.raw!.targeting as { age_min: number }).age_min, 18);
ok("Meta's ad details are kept: the advertiser's Instagram name, and targeting where Meta publishes it");
const g = googleAd({ creativeId: "CR1", advertiserName: "Honda Motorcycle & Scooter India", domain: "hondabigwing.in", lastShown: "2026-11-20", firstShown: "2026-09-05", variations: [{ headline: "Activa 125", clickUrl: "https://www.honda2wheelersindia.com/activa" }] }, ents, "2026-11-28");
assert.equal(g, null);
ok("the same rule holds for Google creatives");

const s = socialLinks(`<a href="https://www.instagram.com/tvsmotorcompany/">ig</a><a href="https://instagram.com/p/abc123">post</a><a href="https://www.instagram.com/tvsmotorcompany">x</a><a href="https://www.youtube.com/@tvsmotorcompany">yt</a><a href="https://www.youtube.com/watch?v=1">v</a>`);
assert.deepEqual(s, { instagram: "tvsmotorcompany", youtube: "@tvsmotorcompany" });
ok("Instagram and YouTube handles are read from the brand's own site, not guessed");

assert.equal(effectiveCap(2.5), COST_CAP_USD); assert.equal(effectiveCap(1.2), 1.2); assert.equal(effectiveCap(null), COST_CAP_USD);
for (const d of ["lite", "standard", "deep"] as const) { const p = planRun({ depth: d, competitors: 5 }); assert.ok(p.fits && !p.dropped.length, `${d} ${p.total_usd}`); assert.ok(Math.abs(p.total_usd - DEPTHS[d].est_usd) < 0.02, `${d}: priced ${p.total_usd}, card says ${DEPTHS[d].est_usd}`); }
ok(`the fuller read is priced and fits the ceiling at every depth (cards: $${DEPTHS.lite.est_usd} / $${DEPTHS.standard.est_usd} / $${DEPTHS.deep.est_usd}; ceiling $${COST_CAP_USD}); an audit saved at the old maximum runs at the new one`);

// ── the audit period, through the Python profile ──
const cols = ["competitor_key", "platform", "ad_id", "first_seen", "last_seen", "active", "format", "placements", "headline", "body", "theme", "offer", "hook", "tone", "tag_method", "tag_confidence", "designed_theme", "cta", "landing_url", "page_name", "page_url", "page_role", "versions", "cta_type"];
const rows: Record<string, string | number | boolean>[] = [];
const add = (key: string, i: number, o: Partial<Record<string, string | number | boolean>>) => rows.push({ competitor_key: key, platform: "meta", ad_id: `${key}-${i}`, first_seen: "2026-09-15", last_seen: "", active: true, format: "video", placements: '["facebook","instagram"]', headline: "Ride on", body: "", theme: "", offer: "", hook: "", tone: "", tag_method: "", tag_confidence: "", designed_theme: "", cta: "Sign up", landing_url: "https://www.royalenfield.com/in/en/motorcycles/hunter-350/", page_name: "Royal Enfield", page_url: "https://www.facebook.com/RoyalEnfield", page_role: "own", versions: 1, cta_type: "SIGN_UP", ...o });
for (let i = 0; i < 180; i++) add("re", i, { versions: i < 40 ? 4 : 1, first_seen: i < 90 ? "2026-09-07" : "2026-10-12" });                          // own page, in the period
for (let i = 180; i < 215; i++) add("re", i, { page_name: "Royal Enfield Pune", page_role: "other", page_url: "https://www.facebook.com/REPune", headline: "अब पुणे में टेस्ट राइड", landing_url: "", cta: "Send message", cta_type: "MESSAGE_PAGE" });
for (let i = 215; i < 230; i++) add("re", i, { first_seen: "2026-06-01", last_seen: "2026-07-15", active: false });                                     // ended before the period
for (let i = 230; i < 240; i++) add("re", i, { first_seen: "2026-11-20" });                                                                           // started after it
for (let i = 0; i < 30; i++) add("hd", i, { page_name: "Harley-Davidson India", page_url: "https://www.facebook.com/hdindia", landing_url: "https://www.harley-davidson.com/in/en/x440", cta: "Learn more", cta_type: "LEARN_MORE", first_seen: "2026-08-01", last_seen: "2026-09-20", active: false });
const esc = (v: unknown) => { const t = String(v ?? ""); return /[",\n]/.test(t) ? `"${t.replace(/"/g, '""')}"` : t; };
const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "pam-reach-")), "ads.csv");
fs.writeFileSync(file, [cols.join(","), ...rows.map((x) => cols.map((c) => esc(x[c])).join(","))].join("\n"));
type P = { profiles: Record<string, { meta: { active_ads: number }; period: { ads: number; meta_ads: number; versions: number; new_ads: number; new_per_week: number; pages: { page: string; ads: number; own: boolean }[]; pages_total: number; weekly: { week: string; new_ads: number }[]; campaigns: { landing: string; objective: string; ads: number }[]; signals: { objectives: { name: string; share: number }[]; languages: { name: string }[]; places: { name: string }[] }; outcomes: { long_running: number; scaled: number; median_run_days: number } } }>; sov: { period: { key: string; share: number; share_versions: number }[] } };
const out = await runPy<P>("market_profile", { ads_path: file, posts_path: "", entities: [{ name: "Royal Enfield", key: "re" }, { name: "Harley Davidson", key: "hd" }], end: "2026-11-28", window: { start: "2026-09-01", end: "2026-11-11" }, caps: { meta: 500, google: 200 } }, { timeoutMs: 120_000 });
const re = out.profiles.re.period, hd = out.profiles.hd.period;
assert.equal(re.ads, 215, `ads live in the period: ${re.ads}`);
assert.equal(re.versions, 215 + 40 * 3);
assert.equal(re.new_ads, 215);
assert.equal(re.pages_total, 2); assert.deepEqual(re.pages.map((p) => [p.page, p.ads, p.own]), [["Royal Enfield", 180, true], ["Royal Enfield Pune", 35, false]]);
ok(`Royal Enfield: ${re.ads} ads live in 1 Sep – 11 Nov from ${re.pages_total} advertiser pages (${re.versions} creative versions); ads that ended before or started after the period are not counted`);
assert.deepEqual(re.weekly.map((w) => w.new_ads).sort((a, b) => b - a), [90, 90, 35]);
assert.ok(Math.abs(re.new_per_week - 215 / (72 / 7)) < 0.1);
ok(`new ads per week come from start dates inside the period (${re.new_per_week} a week over ${re.weekly.length} launch weeks)`);
assert.equal(re.campaigns[0].landing, "royalenfield.com/in/en"); assert.equal(re.campaigns[0].objective, "Leads / enquiries"); assert.equal(re.campaigns[0].ads, 180);
assert.ok(re.signals.languages.some((l) => l.name === "Hindi / Marathi")); assert.ok(re.signals.places.some((p) => p.name === "Pune"));
assert.equal(re.outcomes.scaled, 40); assert.ok(re.outcomes.long_running >= 180);
ok("ads group into inferred campaigns (destination + button); language, places and scaled / long-running ads are read off the ads");
assert.equal(hd.ads, 30);
const sov = Object.fromEntries(out.sov.period.map((x) => [x.key, x]));
assert.ok(Math.abs(sov.re.share - 215 / 245) < 1e-3 && Math.abs(sov.hd.share - 30 / 245) < 1e-3);
ok(`share of voice for the period uses ads live in it: Royal Enfield ${(sov.re.share * 100).toFixed(0)}%, Harley-Davidson ${(sov.hd.share * 100).toFixed(0)}% — an ad that ended inside the period still counts`);
console.log(`\nREACH OK — ${n} checks`);
process.exit(0);
