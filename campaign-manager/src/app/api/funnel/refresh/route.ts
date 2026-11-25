import { tenantRoute, query, upstream } from "@/server/http";
import { activeCampaign } from "@/server/campaigns";
import { runFunnel } from "@/server/firstparty";
import { PyError } from "@/server/py";

/** Refresh now: pull the last 3 days (real brands) or add the elapsed hours (demo), re-run the analysis, write a report snapshot. */
export const POST = tenantRoute(async ({ auth, req }) => {
  const c = await activeCampaign(auth.tenantId, query(req).c);
  const messages: string[] = [];
  if (c.is_demo) {
    const { topUpDemo } = await import("@/server/firstparty/demo");
    const added = await topUpDemo(auth.tenantId).catch(() => 0);
    if (added) messages.push(`Demo data: ${added} synthetic hourly rows added up to the last full hour.`);
  } else {
    try {
      const { pullFirstParty } = await import("@/server/connect");
      const r = await pullFirstParty(auth.tenantId);
      messages.push(...r.messages.slice(0, 4));
      if (!r.ok) messages.push("The data refresh reported a problem — analysed the rows already stored.");
    } catch (e) {
      messages.push(`Could not refresh GA4 / Search Console (${(e as Error).message.slice(0, 160)}) — analysed the rows already stored.`);
    }
  }
  try {
    const r = await runFunnel(auth.tenantId, c.id, { kind: "report", withNarrative: true });
    return { ok: true, at: r.at, has_data: r.data.has_data, narrative: r.data.narrative?.mode ?? null, messages };
  } catch (e) {
    if (e instanceof PyError) throw upstream("The funnel analysis failed", e.message.slice(0, 300));
    throw e;
  }
}, { min: "analyst" });
