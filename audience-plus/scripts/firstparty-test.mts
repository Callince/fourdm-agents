// First-party layer (GA4 + Search Console through Windsor) and the Python insight engine.
// Pure functions and the engine's gates — no database, so this runs anywhere:
//   node --conditions=react-server --import tsx scripts/firstparty-test.mts
// Exit code 1 on any failure.
import { spawnSync } from "node:child_process";
import path from "node:path";
import { brandTerms, isBranded } from "../src/server/firstparty/brand";
import { overlapPairs } from "../src/server/firstparty/queries";

let pass = 0;
const fails: string[] = [];
function ok(name: string, cond: boolean, detail?: string) {
  if (cond) pass++;
  else fails.push(`${name}${detail ? ` — ${detail}` : ""}`);
}
const eq = (name: string, a: unknown, b: unknown) => ok(name, JSON.stringify(a) === JSON.stringify(b), `got ${JSON.stringify(a)}, want ${JSON.stringify(b)}`);

// ───────── brand classification ─────────
// The whole reason this exists: Windsor's branded flag tests for the DOMAIN in the query, so it
// called 1,827 of Komaki's 1.38m branded impressions branded. These are the real queries.
{
  const t = brandTerms({ name: "Komaki Electric", domain: "komaki.in" });
  eq("brandTerms drops generic words", t, ["komaki"]);
  ok("brand query is branded", isBranded("komaki electric scooter", t));
  ok("bare brand is branded", isBranded("komaki", t));
  ok("concatenated brand is branded", isBranded("komakiscooter", t));
  ok("misspelt-case brand is branded", isBranded("KOMAKI X One", t));
  ok("category term is NOT branded", !isBranded("electric scooter", t));
  ok("category+geo is NOT branded", !isBranded("best electric scooter india", t));
  ok("competitor is NOT branded", !isBranded("ola s1 pro", t));

  // Domain shapes: subdomains and ccTLDs must still yield the registrable label.
  eq("sc-domain subdomain", brandTerms({ domain: "sc-domain:shop.komaki.in" }), ["komaki"]);
  eq("https + www", brandTerms({ domain: "https://www.komaki.in/" }), ["komaki"]);
  eq("co.uk style", brandTerms({ domain: "brandname.co.uk" }), ["brandname"]);
  ok("no terms means nothing is branded", !isBranded("anything", brandTerms({})));
  eq("extra terms are honoured", brandTerms({ domain: "komaki.in", extra: ["kmk"] }), ["komaki", "kmk"]);
}

// ───────── duplicate-property detection ─────────
// Komaki has twelve GA4 properties measuring one site. Summing them overstates traffic twelvefold.
{
  const days = Array.from({ length: 60 }, (_, i) => `2026-09-${String((i % 30) + 1).padStart(2, "0")}-${Math.floor(i / 30)}`);
  const mk = (f: (i: number) => number) => new Map(days.map((d, i) => [d, f(i)]));
  const names = new Map([["a", "A"], ["b", "B"], ["c", "C"]]);

  // Same site seen twice: a fixed ratio plus a little noise, which is what Komaki's two look like.
  const base = (i: number) => 20000 + 6000 * Math.sin(i / 3) + ((i * 7919) % 1000);
  const dup = new Map([["a", mk(base)], ["b", mk((i) => base(i) * 0.82 + ((i * 104729) % 300))]]);
  const found = overlapPairs(dup, names);
  ok("duplicate properties are detected", found.length === 1, `found ${found.length}`);
  ok("duplicate ratio is reported near 1.22", found.length === 1 && Math.abs(found[0].ratio - 1.22) < 0.15, JSON.stringify(found[0]?.ratio));
  ok("duplicate ratio variation is low", found.length === 1 && found[0].ratioCv < 0.25);

  // Genuinely different sites that merely share a weekly cycle must NOT be flagged. This is the case
  // raw level-correlation gets wrong, which is why the test is on day-over-day change plus ratio drift.
  const weekly = (i: number) => 1 + 0.35 * Math.sin((i % 7) / 7 * 2 * Math.PI);
  const diff = new Map([
    ["a", mk((i) => 20000 * weekly(i) + ((i * 7919) % 4000))],
    ["b", mk((i) => 3000 * weekly(i) * (1 + i / 40) + ((i * 65537) % 2500))],
  ]);
  ok("different sites sharing a weekly cycle are NOT flagged", overlapPairs(diff, names).length === 0,
     JSON.stringify(overlapPairs(diff, names).map((p) => ({ d: p.diffCorrelation, cv: p.ratioCv }))));

  // A property with no traffic cannot be compared to anything.
  ok("empty property is skipped", overlapPairs(new Map([["a", mk(base)], ["c", mk(() => 0)]]), names).length === 0);
  ok("a single property yields no pairs", overlapPairs(new Map([["a", mk(base)]]), names).length === 0);
}

// ───────── the Python engine's gates ─────────
// These gates are the product promise: a number is only shown to a client if it earned it.
function engine(frames: Record<string, unknown[]>, config: Record<string, unknown> = {}) {
  const r = spawnSync(process.env.AUDIENCE_PYTHON || "python3", ["insights.py"], {
    cwd: path.join(process.cwd(), "engine"),
    input: JSON.stringify({ as_of: "2026-11-22", config: { currency: "INR", ...config }, frames }),
    encoding: "utf8", maxBuffer: 64 * 1024 * 1024,
  });
  if (r.status !== 0 && !r.stdout) throw new Error(`engine failed: ${r.stderr?.slice(-400)}`);
  return JSON.parse(r.stdout) as { scenarios: { key: string; status: string; headline: string; value: number | null; payload: Record<string, unknown> }[] };
}
const pick = (out: ReturnType<typeof engine>, key: string) => out.scenarios.find((s) => s.key === key)!;

{
  const out = engine({});
  ok("engine runs on empty input", out.scenarios.length === 11, `${out.scenarios.length} scenarios`);
  ok("every scenario is insufficient, none error", out.scenarios.every((s) => s.status === "insufficient"),
     JSON.stringify(out.scenarios.filter((s) => s.status !== "insufficient").map((s) => [s.key, s.status])));
  ok("each insufficiency says what is needed", out.scenarios.every((s) => typeof s.payload.needs === "string" && (s.payload.needs as string).length > 5));
}

{
  // 40 leads is under the 60-lead floor for a brand-level rate: must not be reportable.
  const leads = Array.from({ length: 40 }, (_, i) => ({
    id: `l${i}`, created_at: `2026-10-${String((i % 28) + 1).padStart(2, "0")}T10:00:00Z`,
    status: i % 3 === 0 ? "won" : "contacted", source: "web_form", converted: i % 6 === 0,
  }));
  ok("a 40-lead brand rate is withheld", pick(engine({ leads }), "qualified_lead_rate").status === "insufficient");
}

{
  // 400 leads, a real before/after lift: this one SHOULD report.
  const leads = Array.from({ length: 400 }, (_, i) => {
    const late = i >= 200;
    const qualified = Math.random() < (late ? 0.5 : 0.2);
    return {
      id: `l${i}`, created_at: `2026-${late ? "10" : "08"}-${String((i % 28) + 1).padStart(2, "0")}T10:00:00Z`,
      status: qualified ? "visit_scheduled" : "contacted", source: "web_form", converted: false,
    };
  });
  const s = pick(engine({ leads }, { cutover: "2026-09-15" }), "qualified_lead_rate");
  ok("a real before/after lift is reportable", s.status === "reportable", `${s.status}: ${s.headline}`);
  ok("the comparison carries both arms", !!(s.payload.comparison as { before?: unknown })?.before);
}

{
  // GA4 with zero key events must be an insufficiency about configuration, never "0% conversion".
  const site = Array.from({ length: 30 }, (_, i) => ["/a", "/b"].map((v) => ({
    date: `2026-10-${String(i + 1).padStart(2, "0")}`, dim: "landing_page", val: v,
    sessions: 500, engaged_sessions: 250, users: 400, new_users: 300, views: 1000, conversions: 0, duration_s: 40000,
  }))).flat();
  const s = pick(engine({ site }), "landing_page_quality");
  ok("zero GA4 key events is a configuration insufficiency", s.status === "insufficient", `${s.status}: ${s.headline}`);
  ok("it names key events as the fix", /key event/i.test(String(s.payload.needs ?? "")));
  ok("it still reports that engagement works", s.payload.engagementAvailable === true);
}

{
  // Demand in regions with no dealer is only an opportunity if there ARE dealers to compare against.
  const site = Array.from({ length: 30 }, (_, i) => ({
    date: `2026-10-${String(i + 1).padStart(2, "0")}`, dim: "region", val: "Kerala",
    sessions: 400, engaged_sessions: 200, users: 350, new_users: 250, views: 800, conversions: 4, duration_s: 30000,
  }));
  ok("no dealer list means no coverage claim", pick(engine({ site }), "geo_opportunity").status === "insufficient");
  const dealers = [{ id: "d1", name: "D1", city: "Pune", region: "Maharashtra", active: true }];
  const s = pick(engine({ site, dealers }), "geo_opportunity");
  ok("with dealers, uncovered demand is found", s.status === "reportable", `${s.status}: ${s.headline}`);
  ok("the uncovered region is named", JSON.stringify(s.payload.gaps ?? []).includes("Kerala"));

  // A single stray session in a region Audience+ does not sell in must never be an "opportunity".
  const noise = [{ date: "2026-10-01", dim: "region", val: "Armavir Province", sessions: 1, engaged_sessions: 0, users: 1, new_users: 1, views: 1, conversions: 0, duration_s: 10 }];
  ok("one-session worldwide noise is not an opportunity",
     !JSON.stringify(pick(engine({ site: noise, dealers }), "geo_opportunity").payload.gaps ?? []).includes("Armavir"));
}

{
  // The model must refuse to ship below its AUC floor, and must say so.
  const leads = Array.from({ length: 1200 }, (_, i) => ({
    id: `l${i}`, created_at: `2026-${String(6 + (i % 5)).padStart(2, "0")}-${String((i % 28) + 1).padStart(2, "0")}T10:00:00Z`,
    status: Math.random() < 0.4 ? "won" : "contacted", source: "web_form", converted: false,
    explicit_score: Math.random() * 100, region: ["A", "B"][i % 2], utm_campaign: ["x", "y"][i % 2],
    has_phone: true, has_email: i % 2 === 0, message_len: Math.floor(Math.random() * 200),
  }));
  const s = pick(engine({ leads }), "lead_quality_model");
  ok("a model fit on noise is not reportable", s.status !== "reportable", `${s.status}: ${s.headline}`);
  if (s.status === "held") ok("the held model explains why", /AUC|base rate|correction/i.test(String(s.payload.reason ?? "")));
}

console.log(`\n${pass} passed, ${fails.length} failed`);
for (const f of fails) console.log(`  FAIL  ${f}`);
process.exit(fails.length ? 1 : 0);
