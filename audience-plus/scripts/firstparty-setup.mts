// Select the brand's own GA4 + Search Console properties in Windsor, pull, and report.
// PGlite allows ONE process, so stop the service first: ./service.sh stop
//   AUDIENCE_DATA_DIR=./data AUDIENCE_SCHEDULER=off node --conditions=react-server --import tsx scripts/firstparty-setup.mts <tenant-slug-or-name-fragment> [--pull]
import { sys } from "../src/server/db";
import { windsorAccounts } from "../src/server/windsor";
import { patchAds } from "../src/server/ads";
import { pullFirstParty } from "../src/server/firstparty/pull";
import { firstPartyStatus } from "../src/server/firstparty/queries";

const frag = (process.argv[2] ?? "").toLowerCase();
const doPull = process.argv.includes("--pull");
if (!frag) { console.error("usage: firstparty-setup.mts <tenant fragment> [--pull]"); process.exit(1); }

const tenants = await sys<{ id: string; name: string; slug: string }>(`select id, name, slug from tenants order by name`);
const t = tenants.find((x) => x.slug.toLowerCase().includes(frag) || x.name.toLowerCase().includes(frag));
if (!t) { console.error(`No brand matches "${frag}". Have: ${tenants.map((x) => x.slug).join(", ")}`); process.exit(1); }
console.log(`\nBrand: ${t.name} (${t.slug})`);

const acc = await windsorAccounts(t.id);
if (!acc.configured) { console.error("No Windsor API key for this brand."); process.exit(1); }

for (const c of ["googleanalytics4", "searchconsole"] as const) {
  const a = acc[c];
  console.log(`\n${c}: ${a.connected ? `${a.accounts.length} account(s)` : `NOT CONNECTED — ${a.error ?? ""}`}`);
  for (const x of a.accounts) console.log(`   ${x.id.padEnd(34)} ${x.size90d.toFixed(0).padStart(9)} ${x.sizeUnit}  ${x.name}`);
}

// Match this brand's own properties by name/URL. Anything ambiguous is left out deliberately:
// pulling another client's property into this brand would be a data-isolation failure.
const needle = frag;
const ga4 = (acc.googleanalytics4.accounts ?? []).filter((a) => a.name.toLowerCase().includes(needle)).map((a) => a.id);
const gsc = (acc.searchconsole.accounts ?? []).filter((a) => a.id.toLowerCase().includes(needle) || a.name.toLowerCase().includes(needle)).map((a) => a.id);
console.log(`\nMatched for "${needle}":  GA4 ${ga4.length}   Search Console ${gsc.length}`);
if (gsc.length) console.log(`   GSC: ${gsc.join(", ")}`);

if (!ga4.length && !gsc.length) { console.log("\nNothing matched — not changing the selection."); process.exit(0); }
await patchAds(t.id, { windsor: { googleanalytics4: ga4, searchconsole: gsc } });
console.log("Selection saved.");

if (doPull) {
  console.log("\nPulling (90 days, several Windsor calls — this takes a minute)…");
  const r = await pullFirstParty(t.id);
  console.log(`ok=${r.ok}  rows=${r.rows}`);
  for (const m of r.messages) console.log(`   ${m}`);
  const st = await firstPartyStatus(t.id);
  console.log(`\ncounts: ${JSON.stringify(st.counts)}`);
  console.log(`verdict: ${st.verdict}`);
}
process.exit(0);
