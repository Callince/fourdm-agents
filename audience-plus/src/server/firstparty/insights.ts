import "server-only";
import { spawn } from "node:child_process";
import path from "node:path";
import { tx } from "@/server/db";

/**
 * Bridge to the Python insight engine (engine/insights.py).
 *
 * WHY A SEPARATE PROCESS
 *   PGlite allows exactly one process to hold the database, so Python must never open it. Node reads
 *   the frames, hands them over as JSON on stdin, and reads JSON back on stdout. That also makes a
 *   run reproducible: the same input always produces the same numbers, and the input can be dumped
 *   and replayed when a client disputes a figure.
 *
 * WHAT COMES BACK
 *   One envelope per scenario with a gate verdict. `reportable` is the ONLY status the client-facing
 *   UI may show as a finding; everything else is visible to us with the reason attached.
 */

const PY = process.env.AUDIENCE_PYTHON || "python3";
const ENGINE = path.join(process.cwd(), "engine");
const TIMEOUT_MS = Number(process.env.AUDIENCE_INSIGHTS_TIMEOUT_MS || 180_000);

export type ScenarioResult = {
  key: string;
  title: string;
  needs: string;
  status: "reportable" | "held" | "insufficient" | "error";
  headline: string;
  value: number | null;
  unit: string | null;
  ci_low: number | null;
  ci_high: number | null;
  p_value: number | null;
  n_total: number | null;
  significant: boolean;
  payload: Record<string, unknown>;
};

export type EngineOut = { scenarios: ScenarioResult[]; engine: Record<string, unknown> };

/** Pull everything the engine needs in one transaction, shaped exactly as build_frames() expects. */
async function frames(tenantId: string, days: number) {
  return tx([tenantId], async (q) => {
    const from = new Date(Date.now() - days * 864e5).toISOString();
    const fromDate = from.slice(0, 10);
    const [leads, dealers, ad, site, search] = await Promise.all([
      q.q(
        `select l.id, l.created_at, l.city, l.region, l.product_interest, l.source, l.status,
                l.explicit_score, l.implicit_score, l.combined_score, l.score_band,
                l.dealer_id, l.assigned_at, l.first_contact_at, l.escalation_level,
                o.converted, o.time_to_close_days,
                l.utm->>'utm_source' utm_source, l.utm->>'utm_medium' utm_medium, l.utm->>'utm_campaign' utm_campaign,
                (l.phone is not null and l.phone <> '') has_phone,
                (l.email is not null and l.email <> '') has_email,
                coalesce(length(l.message), 0) message_len
           from leads l left join deal_outcomes o on o.lead_id = l.id
          where l.tenant_id = $1 and l.created_at >= $2`,
        [tenantId, from],
      ),
      q.q(`select id, name, city, region, active, capacity_per_day, sla_minutes from dealers where tenant_id = $1`, [tenantId]),
      q.q(
        `select platform, campaign, date::text, sum(spend)::float spend, sum(impressions)::float impressions,
                sum(clicks)::float clicks, sum(conversions)::float conversions
           from ad_performance where tenant_id = $1 and date >= $2::date group by 1,2,3`,
        [tenantId, fromDate],
      ),
      q.q(
        `select date::text, dim, val, sum(sessions)::float sessions, sum(engaged_sessions)::float engaged_sessions,
                sum(users)::float users, sum(new_users)::float new_users, sum(views)::float views,
                sum(conversions)::float conversions, sum(duration_s)::float duration_s
           from site_daily where tenant_id = $1 and date >= $2::date group by 1,2,3`,
        [tenantId, fromDate],
      ),
      q.q(
        `select date::text, dim, val, sum(clicks)::float clicks, sum(impressions)::float impressions,
                case when sum(impressions) > 0 then sum(position * impressions) / sum(impressions) end position
           from search_daily where tenant_id = $1 and date >= $2::date group by 1,2,3`,
        [tenantId, fromDate],
      ),
    ]);
    const cfg = await q.one<{ currency: string | null; cutover: string | null }>(
      `select settings->>'currency' currency, settings->'insights'->>'cutover' cutover from tenants where id = $1`,
      [tenantId],
    );
    return { leads, dealers, ad, site, search, cfg };
  });
}

function runPython(payload: unknown): Promise<EngineOut> {
  return new Promise((resolve, reject) => {
    const p = spawn(PY, ["insights.py"], { cwd: ENGINE, stdio: ["pipe", "pipe", "pipe"] });
    let out = "", err = "";
    const timer = setTimeout(() => {
      p.kill("SIGKILL");
      reject(new Error(`The insight engine timed out after ${Math.round(TIMEOUT_MS / 1000)}s.`));
    }, TIMEOUT_MS);
    p.stdout.on("data", (d) => (out += d));
    p.stderr.on("data", (d) => (err += d));
    p.on("error", (e) => {
      clearTimeout(timer);
      reject(new Error(`Could not start Python (${PY}): ${e.message}. Set AUDIENCE_PYTHON to an interpreter with pandas, numpy, scipy, scikit-learn and statsmodels.`));
    });
    p.on("close", () => {
      clearTimeout(timer);
      try {
        resolve(JSON.parse(out) as EngineOut);
      } catch {
        // stderr carries the real cause (a missing module, usually) — surface it rather than "bad JSON".
        reject(new Error(`The insight engine returned no usable result. ${err.trim().slice(-500) || out.trim().slice(-300)}`));
      }
    });
    p.stdin.end(JSON.stringify(payload));
  });
}

/** Compute every scenario and store the results. Returns what was written. */
export async function computeInsights(tenantId: string, days = 180) {
  const runId = (await tx([tenantId], (q) =>
    q.one<{ id: string }>(`insert into insight_runs (tenant_id) values ($1) returning id`, [tenantId]),
  ))!.id;
  try {
    const f = await frames(tenantId, days);
    const result = await runPython({
      as_of: new Date().toISOString().slice(0, 10),
      config: { currency: f.cfg?.currency ?? "INR", cutover: f.cfg?.cutover ?? null },
      frames: { leads: f.leads, dealers: f.dealers, ad: f.ad, site: f.site, search: f.search },
    });
    const rows = result.scenarios ?? [];
    await tx([tenantId], async (q) => {
      for (const s of rows)
        await q.q(
          `insert into insights (tenant_id, scenario, run_id, computed_at, status, headline, value, unit, ci_low, ci_high, p_value, n_total, payload)
           values ($1, $2, $3, now(), $4, $5, $6, $7, $8, $9, $10, $11, $12::jsonb)
           on conflict (tenant_id, scenario) do update set run_id = excluded.run_id, computed_at = now(),
             status = excluded.status, headline = excluded.headline, value = excluded.value, unit = excluded.unit,
             ci_low = excluded.ci_low, ci_high = excluded.ci_high, p_value = excluded.p_value,
             n_total = excluded.n_total, payload = excluded.payload`,
          [tenantId, s.key, runId, s.status, s.headline, s.value, s.unit, s.ci_low, s.ci_high, s.p_value, s.n_total,
           JSON.stringify({ ...s.payload, title: s.title, needs: s.needs, significant: s.significant })],
        );
      const reportable = rows.filter((r) => r.status === "reportable").length;
      await q.q(
        `update insight_runs set finished_at = now(), status = $2, scenarios = $3, reportable = $4, notes = $5::jsonb where id = $1`,
        [runId, rows.some((r) => r.status === "error") ? "partial" : "ok", rows.length, reportable, JSON.stringify(result.engine ?? {})],
      );
    });
    return { ok: true, runId, scenarios: rows.length, reportable: rows.filter((r) => r.status === "reportable").length, engine: result.engine };
  } catch (e) {
    const message = (e as Error).message;
    await tx([tenantId], (q) =>
      q.q(`update insight_runs set finished_at = now(), status = 'failed', notes = $2::jsonb where id = $1`, [runId, JSON.stringify({ error: message })]),
    ).catch(() => {});
    return { ok: false, runId, scenarios: 0, reportable: 0, error: message };
  }
}

export async function getInsights(tenantId: string) {
  return tx([tenantId], async (q) => {
    const rows = await q.q<{
      scenario: string; status: string; headline: string; value: number | null; unit: string | null;
      ci_low: number | null; ci_high: number | null; p_value: number | null; n_total: number | null;
      computed_at: string; payload: Record<string, unknown>;
    }>(
      `select scenario, status, headline, value, unit, ci_low, ci_high, p_value, n_total, computed_at::text, payload
         from insights where tenant_id = $1`,
      [tenantId],
    );
    const run = await q.one<{ id: string; started_at: string; finished_at: string | null; status: string; scenarios: number; reportable: number; notes: Record<string, unknown> }>(
      `select id, started_at::text, finished_at::text, status, scenarios, reportable, notes
         from insight_runs where tenant_id = $1 order by started_at desc limit 1`,
      [tenantId],
    );
    const order = ["reportable", "held", "insufficient", "error"];
    return {
      lastRun: run ?? null,
      scenarios: rows.sort((a, b) => order.indexOf(a.status) - order.indexOf(b.status) || a.scenario.localeCompare(b.scenario)),
      reportable: rows.filter((r) => r.status === "reportable").length,
    };
  });
}
