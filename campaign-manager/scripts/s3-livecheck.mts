// S3 live access check — runs the REAL verify path (runCheck) against Windsor for one account per connector,
// against a scratch database, storing nothing (runCheck never writes). Prints outcome and counts only.
//   PCM_DATA_DIR=$(mktemp -d) node --conditions=react-server --import tsx scripts/s3-livecheck.mts
import { fixture } from "./_fixture.mts";
import { createTenant } from "@/server/tenants";
import { serviceKey } from "@/server/llm";
import { catalogItem } from "@/server/connect/catalog";
import { windsorAccounts } from "@/server/connect/windsor";
import { runCheck } from "@/server/connect/verify";

const f = await fixture();
const t = await createTenant(f.agencyId, { name: "S3 live check" });
const key = await serviceKey(t.id, "windsor");
if (!key) {
  console.log("No Windsor key configured — nothing to do.");
  process.exit(0);
}
const idx = Number(process.env.S3_LIVE_INDEX ?? 0);
for (const k of (process.env.S3_LIVE_KEYS ?? "meta_ads,ga4,gsc,meta_pages,google_ads,youtube,bing").split(",")) {
  const item = catalogItem(k)!;
  const accounts = [];
  for (const c of item.windsor) {
    const l = await windsorAccounts(key, c);
    if (l.connected && l.accounts[idx]) accounts.push({ ...l.accounts[idx], connector: c });
  }
  if (!accounts.length) accounts.push({ id: "none-selected", name: "none" });
  const t0 = Date.now();
  const r = await runCheck(t.id, { key: k, route: "windsor", accounts });
  const s = (r.sample ?? {}) as { events?: unknown[]; campaigns?: unknown[]; daily?: unknown[] };
  console.log(`${k.padEnd(11)} ok=${r.ok} access=${r.access} rows=${r.rows} window=${r.from}→${r.to} ${((Date.now() - t0) / 1000).toFixed(1)}s` +
    ` sample[campaigns=${s.campaigns?.length ?? "-"} daily=${s.daily?.length ?? "-"} events=${s.events?.length ?? "-"}]` + (r.ok ? "" : ` msg="${r.message.replace(/\d{5,}/g, "#")}" connectUrl=${r.connectUrl ?? "-"}`));
}
process.exit(0);
