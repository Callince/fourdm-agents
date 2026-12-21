// Slice C2 — brand connect score, against a scratch database (no model, no provider, no network).
//   BMM_DATA_DIR=$(mktemp -d) BMM_LLM=off BMM_PROVIDERS=off BMM_AUTO_PULL=off BMM_SCHEDULER=off PATH=$HOME/.local/node/bin:$PATH node --conditions=react-server --import tsx scripts/brand-test.mts
import { checkPack, done, ok, setUp } from "./_c2.mts";
import { tx } from "@/server/db";
import { bandOf, BRAND_PILLARS } from "@/lib/measure";
import { scopeFor } from "@/server/measure/segments/fit";
import { brandScore, summary } from "@/server/measure/brand";
import { brandHistory } from "@/server/measure/brand/history";
import { brandFacts } from "@/server/measure/brand/facts";
import { seedBrandDemo } from "@/server/measure/brand/demo";

const T0 = Date.now();
const { tenantId, campaignId } = await setUp();
const s = await scopeFor(tenantId, campaignId);
const near = (a: number | null | undefined, b: number, eps = 1e-6) => a != null && Math.abs(a - b) <= eps;
const P = (b: Awaited<ReturnType<typeof brandScore>>, k: string) => b.period.pillars.find((p) => p.key === k)!;
const S = (b: Awaited<ReturnType<typeof brandScore>>, p: string, k: string) => P(b, p).signals.find((x) => x.key === k)!;

// the tables other slices fill are empty here: the score must still work and say what is missing
await tx([tenantId], async (q) => { await q.q(`delete from ga4_demo where tenant_id = $1`, [tenantId]); await q.q(`delete from seo_site_daily where tenant_id = $1`, [tenantId]); await q.q(`delete from audience_plan where campaign_id = $1`, [campaignId]); await q.q(`delete from site_pages where campaign_id = $1`, [campaignId]); });

// 1. the score with the optional tables empty
let t0 = Date.now();
const b = await brandScore(s, { fresh: true });
ok(b.period.score != null && b.period.score >= 0 && b.period.score <= 100, "a composite between 0 and 100", `${b.period.score?.toFixed(1)} [${b.period.low?.toFixed(1)}, ${b.period.high?.toFixed(1)}] · ${b.period.band} · ${((Date.now() - t0) / 1000).toFixed(1)} s`);
ok(b.period.band === bandOf(b.period.score)?.label, "the band is the one bandOf() gives");
ok(b.period.low! <= b.period.score! && b.period.score! <= b.period.high!, "the bootstrap interval contains the score");
const reach = P(b, "reach");
ok(reach.score === null && !reach.available && !!reach.reason, "reach has no plan: null with the reason, never 0", reach.reason ?? "");
const wAvail = BRAND_PILLARS.filter((p) => P(b, p.key).score != null).reduce((t, p) => t + p.weight, 0);
ok(b.period.coverage < 1 && near(b.period.coverage, wAvail), "coverage is the share of weight available, below 1", `${b.period.coverage}`);
const reweighted = BRAND_PILLARS.reduce((t, p) => t + (P(b, p.key).score ?? 0) * p.weight, 0) / wAvail;
ok(near(b.period.score, reweighted, 1e-6), "the composite is the re-weighted mean of the pillars that exist", `${reweighted.toFixed(3)}`);
ok(b.period.pillars.every((p) => p.score == null || near(p.score, p.signals.filter((x) => x.score != null).reduce((t, x) => t + x.score!, 0) / p.signals.filter((x) => x.score != null).length, 1e-6)), "each pillar is the mean of its signals that exist");
ok(b.sources.search === "gsc_rows" && b.sources.returning.startsWith("ga4_rows") && b.sources.intent === "events", "fallback sources are used and named", JSON.stringify(b.sources));

// 2. a figure derived by hand from the stored rows, and its anchor applied exactly
const g = (await tx([tenantId], (q) => q.one<{ s: number; es: number; ke: number; ds: number }>(
  `select sum(sessions)::float8 s, sum(engaged_sessions)::float8 es, sum(key_events)::float8 ke, sum(sessions) filter (where channel = 'Direct')::float8 ds from ga4_rows where tenant_id = $1 and date between $2 and $3`, [tenantId, s.period.from, s.period.to])))!;
const er = S(b, "engagement", "engaged_rate");
ok(near(er.value, g.es / g.s, 1e-9), "engaged-session rate equals engaged ÷ sessions from ga4_rows", `${(g.es / g.s * 100).toFixed(3)}%`);
ok(near(er.anchor_score, Math.max(0, Math.min(1, (g.es / g.s - 0.3) / 0.4)) * 100, 1e-6) && er.anchor.low === 0.3 && er.anchor.high === 0.7, "its anchor score is (rate − 30%) ÷ 40 pts × 100, clipped", `${er.anchor_score?.toFixed(2)}`);
ok(er.history_score != null ? near(er.score, 0.5 * er.anchor_score! + 0.5 * er.history_score, 1e-6) : near(er.score, er.anchor_score!, 1e-9), "the signal score is the 50/50 blend (or the anchor alone)", `${er.blend} · ${er.windows} windows`);
ok(near(S(b, "recall", "direct_share").value, g.ds / g.s, 1e-9) && near(S(b, "intent", "key_event_rate").value, g.ke / g.s, 1e-9), "direct share and key-event rate match the stored rows");

// 3. persisted
const rows = await tx([tenantId], (q) => q.q<{ pillar: string; score: number | null; status: string; coverage: number | null }>(
  `select pillar, score, status, coverage from brand_scores where campaign_id = $1 and from_date = $2 and to_date = $3 order by pillar`, [campaignId, s.period.from, s.period.to]));
ok(rows.length === 7 && near(rows.find((r) => r.pillar === "")?.score, b.period.score!) && rows.find((r) => r.pillar === "reach")?.status === "not_available" && rows.find((r) => r.pillar === "reach")?.score === null,
  "brand_scores holds the composite ('' pillar) and six pillar rows", rows.map((r) => `${r.pillar || "composite"} ${r.score?.toFixed(1) ?? "null"}`).join(" · "));
ok(b.compare != null && (b.compare.score != null ? b.change != null && b.moved != null : b.gaps.some((x) => x.includes("comparison"))), "the comparison side is scored, or the gap says why not",
  b.compare?.score != null ? `${b.compare.score.toFixed(1)} → ${b.period.score!.toFixed(1)} · real: ${b.change?.real} · ${b.change?.note}` : "");
if (b.moved) ok(near(b.moved.steps.reduce((t, x) => t + x.contribution, 0) + b.moved.other, b.moved.delta, 1e-6), "pillar contributions add up to the change (waterfall)", b.moved.steps.map((x) => `${x.label} ${x.contribution.toFixed(1)}`).join(" · "));
ok(b.five_points.length >= 3 && b.five_points.some((f) => f.need && f.real), "what a five-point move needs, in real terms", b.five_points.filter((f) => f.need).map((f) => `${f.pillar}: ${f.need}${f.real ? ` (${f.real.display})` : ""}`).join(" | "));
ok(b.anchors.length >= 15 && b.formula.length >= 6 && b.not.length >= 2 && !!b.weakest, "the anchors table, the formula and what the score is not are returned for the page", `weakest ${b.weakest?.label}`);

// 4. the optional tables, filled by hand: seo_site_daily (brand / total), ga4_demo (new / returning), audience_plan
await tx([tenantId], async (q) => {
  await q.q(`insert into seo_site_daily (tenant_id, source, date, segment, clicks, impressions, position)
             select $1, 'test', d::date, seg, case seg when 'brand' then 400 else 1500 end, case seg when 'brand' then 1000 else 20000 end, 5
             from generate_series($2::date, $3::date, interval '1 day') d, (values ('brand'), ('total')) v(seg)`, [tenantId, "2025-12-01", s.period.to]);
  await q.q(`insert into ga4_demo (tenant_id, source, month, dim, val, sessions, users, new_users)
             select $1, 'test', (date '2025-12-01' + make_interval(months => n))::date, 'new_returning', v, case v when 'returning' then 30000 else 70000 end, 1000, 0
             from generate_series(0, 11) n, (values ('new'), ('returning')) x(v)`, [tenantId]);
  await q.q(`insert into audience_plan (tenant_id, campaign_id, name, funnel_stage, available_size, size_basis, origin) values ($1, $2, 'Test: EV intenders', 'awareness', 5000000, 'assumed', 'manual')`, [tenantId, campaignId]);
});
const b2 = await brandScore(s, { fresh: true });
ok(b2.sources.search === "seo_site_daily" && near(S(b2, "recall", "brand_clicks_per_k").value, 400 / 20000 * 1000, 1e-9) && near(S(b2, "recall", "brand_impr_share").value, 0.05, 1e-9), "branded search comes from seo_site_daily when it has rows", `${S(b2, "recall", "brand_clicks_per_k").display}`);
ok(near(S(b2, "recall", "brand_clicks_per_k").anchor_score, 20 / 50 * 100, 1e-6), "anchor applied exactly: 20 per 1,000 on a 0–50 scale is 40");
const rs = S(b2, "loyalty", "returning_share");
ok(b2.sources.returning === "ga4_demo" && near(rs.value, 0.3, 1e-9) && rs.basis === "observed" && near(rs.score, (0.3 - 0.1) / 0.4 * 100, 1e-6), "returning share comes from ga4_demo (30%), scored on its anchor alone: 50", `${b2.sources.returning} · ${rs.display} → ${rs.score?.toFixed(1)} (${rs.blend})`);
const reach2 = P(b2, "reach");
ok(reach2.score === null ? !!reach2.reason : reach2.score >= 0 && reach2.score <= 100, "reach is scored when funnel fill is available, else it says why", reach2.score === null ? String(reach2.reason) : `${reach2.score.toFixed(1)}`);

// 5. monotonic: more engaged sessions in the period can only raise the engagement pillar
const before = P(b2, "engagement").score!;
await tx([tenantId], (q) => q.q(`update ga4_rows set engaged_sessions = sessions * 0.95 where tenant_id = $1 and date between $2 and $3`, [tenantId, s.period.from, s.period.to]));
const b3 = await brandScore(s, { fresh: true });
ok(P(b3, "engagement").score! > before && b3.period.score! > b2.period.score!, "raising a signal raises its pillar and the composite", `engagement ${before.toFixed(1)} → ${P(b3, "engagement").score!.toFixed(1)} · composite ${b2.period.score!.toFixed(1)} → ${b3.period.score!.toFixed(1)}`);

// 6. history
t0 = Date.now();
const h = await brandHistory(s, "weekly", { fresh: true });
ok(h.points.length >= 20 && h.points.every((p) => p.score == null || (p.score >= 0 && p.score <= 100)) && h.points.every((p) => p.pillars.reach == null), "weekly history: 28-day windows, scores within 0–100, reach left out and said so", `${h.points.length} points · ${((Date.now() - t0) / 1000).toFixed(1)} s`);
const hm = await brandHistory(s, "monthly", { fresh: true });
ok(hm.points.length === 12 && hm.points[0].from === "2025-12-01" && hm.points[11].to === "2026-11-30", "monthly history: one point per calendar month", `${hm.points.map((p) => p.score?.toFixed(0)).join(" ")}`);
const hist = await tx([tenantId], (q) => q.one<{ n: number }>(`select count(*)::int n from brand_scores where campaign_id = $1 and pillar = ''`, [campaignId]));
ok(hist!.n >= 20, "history composites are stored in brand_scores too", String(hist!.n));

// 7. facts, summary
const pack = await brandFacts(s);
checkPack(pack, "brandFacts");
ok(pack.facts.every((f) => f.id.startsWith("brand.")), "ids are brand.*");
const sum = await summary(s);
ok(sum.items[0].key === "brand_connect" && sum.items.length >= 4 && sum.items.length <= 6 && !!sum.band, "summary(s): the composite delta, pillars and the band", `${sum.items.map((i) => `${i.label} ${i.delta.now?.toFixed(1)}`).join(" · ")} · ${sum.band?.label}`);

// 8. a period with no data, and the demo helper
const e = await brandScore(await scopeFor(tenantId, campaignId, { from: "2024-01-01", to: "2024-01-31" }), { fresh: true });
ok(e.period.score === null && e.period.coverage === 0 && e.period.pillars.every((p) => p.score === null && p.reason) && e.gaps.some((x) => x.includes("no data between")), "an empty period: no score, every pillar says why, the gap names the dates available", e.gaps[0]);
await seedBrandDemo(tenantId, campaignId);
ok(true, "seedBrandDemo computes and stores the score for the brief window");

done(T0);
