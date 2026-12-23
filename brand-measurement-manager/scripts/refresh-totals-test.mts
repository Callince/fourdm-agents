// After an account-data pull, the daily totals every page reads (fact_daily, fact_ga4_daily, dim_entity) are written
// again from the fresh rows — by the rules alone, never a paid model call — so the pages move with the data.
//   BMM_PYTHON=<python> BMM_DATA_DIR=$(mktemp -d) BMM_LLM=off BMM_PROVIDERS=off BMM_AUTO_PULL=off BMM_SCHEDULER=off node --conditions=react-server --import tsx scripts/refresh-totals-test.mts
import assert from "node:assert/strict";
import { fixture } from "./_fixture.mts";
import { tx } from "@/server/db";
import { isBuilding, startBuild } from "@/server/agents/pipeline";
import { afterPull } from "@/server/connect/api";
import { dataVersion } from "@/server/measure/cache";

const { tenantId, campaignId } = await fixture();
await (await import("@/server/connect/demo")).seedDemo(tenantId, campaignId);
await startBuild(tenantId, campaignId);
while (isBuilding(campaignId)) await new Promise((r) => setTimeout(r, 500));

const one = async <T,>(sql: string, params: unknown[] = []) => (await tx([tenantId], (q) => q.one<T>(sql, params)))!;
const run = (sql: string, params: unknown[] = []) => tx([tenantId], (q) => q.q(sql, params));
const dayOf = (d: string) => one<{ n: number; spend: number }>(`select count(*)::int n, coalesce(sum(spend),0)::float8 spend from fact_daily where campaign_id = $1 and date = $2::date`, [campaignId, d]);

const { last: day } = await one<{ last: string }>(`select max(date)::text last from fact_daily where campaign_id = $1`, [campaignId]);
const before = await dayOf(day);
assert.ok(before.n > 0, "the build wrote the last day");

// The state a build leaves when it ran before the platforms had finished reporting the last day: the day is missing
// from the totals, and a later pull stores more for it.
await run(`delete from fact_daily where campaign_id = $1 and date = $2::date`, [campaignId, day]);
await run(`update ad_rows set spend = spend + 1 where tenant_id = $1 and date = $2::date`, [tenantId, day]);
// A campaign name the rules cannot place, placed by a model in that earlier build.
const src = await one<{ platform: string }>(`select platform from ad_rows where tenant_id = $1 and date = $2::date limit 1`, [tenantId, day]);
const odd = "Qx 7781";
await run(
  `insert into ad_rows select (jsonb_populate_record(null::ad_rows, to_jsonb(a) || jsonb_build_object('id', nextval(pg_get_serial_sequence('ad_rows','id')),
     'campaign', $3::text, 'adset', '', 'ad', '', 'campaign_objective', '', 'campaign_type', '', 'audience', '', 'narrative', ''))).*
     from ad_rows a where tenant_id = $1 and date = $2::date and platform = $4 limit 1`, [tenantId, day, odd, src.platform]);
const key = `${src.platform}|${odd}`.toLowerCase();
await run(`insert into dim_entity (tenant_id, campaign_id, platform, campaign, level, entity_key, funnel_stage, objective, parse_method, parse_confidence)
           values ($1, $2, $3, $4, 'campaign', $5, 'consideration', 'traffic', 'model', 0.6)`, [tenantId, campaignId, src.platform, odd, key]);
const v0 = await dataVersion(tenantId, campaignId);

await afterPull(tenantId, "builder");
assert.equal((await dayOf(day)).n, 0, "a build's own pull leaves the totals to that build");

await afterPull(tenantId, "daily");
const after = await dayOf(day);
assert.ok(after.n > 0, "after a daily pull the last day is back in the totals");
assert.ok(after.spend > before.spend, `the totals carry what the pull stored (${before.spend} → ${after.spend})`);
const kept = await one<{ funnel_stage: string; parse_method: string }>(`select funnel_stage, parse_method from dim_entity where campaign_id = $1 and entity_key = $2`, [campaignId, key]);
assert.equal(kept?.funnel_stage, "consideration", "a name the model placed earlier keeps its place");
const st = await one<{ status: string; log: { msg: string }[] }>(`select status, log from agent_runs where campaign_id = $1 and agent = 'features'`, [campaignId]);
assert.equal(st.status, "done", "the features stage finished");
assert.ok(st.log.some((l) => /no model is asked/.test(l.msg)) && !st.log.some((l) => /^Model /.test(l.msg)), "no model was called");
assert.notEqual(await dataVersion(tenantId, campaignId), v0, "cached page results are recomputed");
console.log("refresh-totals-test: all passed");
process.exit(0);
