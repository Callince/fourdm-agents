import "server-only";
import { tx, type Q } from "@/server/db";
import { tenantTz } from "@/server/leads/routing";
import { coverageCore } from "./coverage";
import { rematchInbox } from "./match";
import { getOutcomeSettings } from "./settings";

/**
 * Outcome-capture scheduler hooks. The lead wires tick(tenantId, "nightly") once a night; "weekly"
 * may be wired separately, otherwise the nightly run on Monday (brand timezone) does it.
 *
 *  nightly  coverage alerts: tenant coverage < warnBelow (warning) / < criticalBelow (critical), and
 *           per dealer with ≥ dealerOverdueAlert overdue close-outs. Deduped; resolved on recovery.
 *           Pending inbox rows are re-matched (the lead may have arrived after the DMS closed it).
 *  weekly   in-app reminder: which dealers owe close-outs; the Outcomes tab has the WhatsApp texts.
 */

export async function tick(tenantId: string, kind: "minute" | "hourly" | "nightly" | "weekly") {
  if (kind === "nightly") {
    const alerts = await coverageAlerts(tenantId);
    const inbox = await rematchInbox(tenantId);
    const monday = await tx([tenantId], async (q) => {
      const tz = await tenantTz(q, tenantId);
      return (await q.one<{ dow: number }>(`select extract(isodow from now() at time zone $1)::int dow`, [tz]))?.dow === 1;
    });
    const weekly = monday ? await weeklyReminder(tenantId) : null;
    return { alerts, inbox, weekly };
  }
  if (kind === "weekly") return { weekly: await weeklyReminder(tenantId) };
  return null;
}

async function upsertAlert(q: Q, tenantId: string, a: { kind: string; severity: "info" | "warning" | "critical"; title: string; detail: string; link: string; key: string }) {
  await q.q(
    `insert into alerts (tenant_id, kind, severity, title, detail, link, dedupe_key) values ($1,$2,$3,$4,$5,$6,$7)
     on conflict (tenant_id, dedupe_key) where resolved_at is null do update set title = excluded.title, detail = excluded.detail, severity = excluded.severity`,
    [tenantId, a.kind, a.severity, a.title, a.detail, a.link, a.key],
  );
}
const resolve = (q: Q, tenantId: string, keys: string[]) =>
  q.q<{ id: string }>(`update alerts set resolved_at = now() where tenant_id = $1 and resolved_at is null and dedupe_key = any($2::text[]) returning id`, [tenantId, keys]);

export async function coverageAlerts(tenantId: string) {
  return tx([tenantId], async (q) => {
    const s = await getOutcomeSettings(q, tenantId);
    const core = await coverageCore(q, tenantId, s);
    const t = core.totals;
    const out = { coverage: t.coverage, health: t.health, raised: [] as string[], resolved: 0 };
    const link = "/leads?tab=outcomes";
    const pctS = (x: number | null) => (x == null ? "—" : `${Math.round(x * 100)}%`);

    if (t.health === "critical" || t.health === "warning") {
      const key = `outcomes:coverage:${t.health}`;
      out.resolved += (await resolve(q, tenantId, [`outcomes:coverage:${t.health === "critical" ? "warning" : "critical"}`])).length;
      await upsertAlert(q, tenantId, {
        kind: "outcome_coverage", severity: t.health, key, link,
        title: `Outcome coverage ${pctS(t.coverage)} — the scoring model is learning from too few deals`,
        detail: `${t.covered} of ${t.eligible} leads older than ${s.coverageDays} days have a won/lost outcome (target ≥ ${pctS(s.warnBelow)}). ${t.overdue} close-outs are overdue — send dealers their close-out links or connect your DMS.`,
      });
      out.raised.push(key);
    } else if (t.health === "ok") {
      out.resolved += (await resolve(q, tenantId, ["outcomes:coverage:warning", "outcomes:coverage:critical"])).length;
    }

    for (const d of core.dealers) {
      const key = `outcomes:dealer:${d.dealerId}`;
      if (d.active && d.overdue >= s.dealerOverdueAlert) {
        await upsertAlert(q, tenantId, {
          kind: "outcome_overdue", severity: "warning", key, link,
          title: `${d.name} owes ${d.overdue} close-outs`,
          detail: `${d.overdue} leads older than ${s.coverageDays} days have no won/lost from ${d.name} (${d.city}). Coverage ${pctS(d.coverage)}. Share their close-out link on WhatsApp.`,
        });
        out.raised.push(key);
      } else {
        out.resolved += (await resolve(q, tenantId, [key])).length;
      }
    }
    return out;
  });
}

export async function weeklyReminder(tenantId: string) {
  return tx([tenantId], async (q) => {
    const s = await getOutcomeSettings(q, tenantId);
    const core = await coverageCore(q, tenantId, s);
    const owing = core.dealers.filter((d) => d.active && d.overdue > 0);
    const wk = (await q.one<{ w: string }>(`select to_char(now() at time zone $1, 'IYYY-"W"IW') w`, [await tenantTz(q, tenantId)]))!.w;
    await q.q(`update alerts set resolved_at = now() where tenant_id = $1 and kind = 'outcome_reminder' and resolved_at is null and dedupe_key <> $2`, [tenantId, `outcomes:reminder:${wk}`]);
    if (!owing.length) return { week: wk, dealers: 0, overdue: 0 };
    const overdue = owing.reduce((a, d) => a + d.overdue, 0);
    const top = owing.slice(0, 3).map((d) => `${d.name} (${d.overdue})`).join(", ");
    await upsertAlert(q, tenantId, {
      kind: "outcome_reminder", severity: "info", key: `outcomes:reminder:${wk}`, link: "/leads?tab=outcomes",
      title: `Weekly close-out reminders: ${owing.length} dealer${owing.length > 1 ? "s" : ""}, ${overdue} leads`,
      detail: `Send each dealer their close-out link on WhatsApp — the messages are ready in Leads → Outcomes. Most overdue: ${top}.`,
    });
    return { week: wk, dealers: owing.length, overdue };
  });
}
