import "server-only";
import type { Q } from "@/server/db";
import { coverageCore } from "./coverage";
import { listPortalTokens, shareText, waUrl } from "./portal";
import { getOutcomeSettings } from "./settings";

/**
 * The weekly dealer reminder list: every dealer with overdue close-outs, their close-out link and a
 * ready-to-send WhatsApp message. The admin sends it (wa.me opens WhatsApp with the text filled in);
 * the app never messages a dealer on its own.
 */
export async function dealerReminders(q: Q, tenantId: string, origin: string) {
  const s = await getOutcomeSettings(q, tenantId);
  const brand = (await q.one<{ name: string }>(`select name from tenants where id = $1`, [tenantId]))?.name ?? "Brand";
  const core = await coverageCore(q, tenantId, s);
  const links = new Map((await listPortalTokens(q, tenantId, origin)).map((d) => [d.dealerId, d.token]));
  return core.dealers
    .filter((d) => d.active && (d.overdue > 0 || d.openTotal > 0))
    .map((d) => {
      const tok = links.get(d.dealerId) ?? null;
      const text = tok?.link ? shareText(brand, d.name, tok.link, d.overdue) : null;
      return {
        dealerId: d.dealerId, name: d.name, city: d.city, phone: d.phone, overdue: d.overdue, open: d.openTotal, coverage: d.coverage,
        link: tok?.link ?? null, linkExpiresAt: tok?.expiresAt ?? null, lastUsedAt: tok?.lastUsedAt ?? null,
        waText: text, waUrl: text ? waUrl(text, d.phone) : null,
      };
    })
    .sort((a, b) => b.overdue - a.overdue || b.open - a.open);
}
