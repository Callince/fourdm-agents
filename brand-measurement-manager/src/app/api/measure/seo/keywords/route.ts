import { z } from "zod";
import { bad, body, tenantRoute } from "@/server/http";
import { activeCampaign } from "@/server/campaigns";
import { addKeywords, listKeywords, removeKeywords } from "@/server/measure/seo/keywords";

const c = (auth: { tenantId: string }, req: { nextUrl: URL }) => activeCampaign(auth.tenantId, req.nextUrl.searchParams.get("c"));

/** The tracked keywords of the brief, each with its latest position reading. */
export const GET = tenantRoute(async ({ auth, req }) => ({ keywords: await listKeywords(auth.tenantId, (await c(auth, req)).id) }));

const Add = z.object({
  text: z.string().max(60_000).optional(),
  cluster: z.string().max(120).optional(),
  keywords: z.array(z.union([z.string().max(200), z.object({ keyword: z.string().max(200), cluster: z.string().max(120).nullish(), kw_type: z.string().max(40).nullish(), target_url: z.string().max(600).nullish(), volume: z.number().nullish(), cpc: z.number().nullish() })])).max(2000).optional(),
});
/** Add keywords: `text` (one per line or comma-separated) or `keywords`. */
export const POST = tenantRoute(async ({ auth, req }) => {
  const b = await body(req, Add);
  const items = [...(b.text ?? "").split(/[\n,;]+/).map((keyword) => ({ keyword, cluster: b.cluster })), ...(b.keywords ?? []).map((k) => (typeof k === "string" ? { keyword: k, cluster: b.cluster } : k))].filter((k) => k.keyword.trim());
  if (!items.length) throw bad("No keyword to add", "Type at least one keyword, one per line.");
  return addKeywords(auth.tenantId, await c(auth, req), items, "manual");
}, { min: "analyst" });

const Remove = z.object({ ids: z.array(z.number().int()).max(5000).optional(), keywords: z.array(z.string()).max(5000).optional(), all: z.boolean().optional() });
/** Remove keywords: ?id=1,2 or ?all=1, or a body with ids / keywords / all. */
export const DELETE = tenantRoute(async ({ auth, req }) => {
  const sp = req.nextUrl.searchParams;
  const b = sp.get("all") === "1" ? { all: true } : sp.get("id") ? { ids: sp.get("id")!.split(",").map(Number).filter((n) => Number.isInteger(n)) } : await body(req, Remove);
  if (!b.all && !b.ids?.length && !b.keywords?.length) throw bad("Say which keywords to remove");
  return removeKeywords(auth.tenantId, (await c(auth, req)).id, b);
}, { min: "analyst" });
