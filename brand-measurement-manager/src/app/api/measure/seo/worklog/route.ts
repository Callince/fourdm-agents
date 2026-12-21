import { z } from "zod";
import { bad, body, tenantRoute } from "@/server/http";
import { activeCampaign } from "@/server/campaigns";
import { addWork, listWork, removeWork, updateWork } from "@/server/measure/seo/worklog";

const cid = async (auth: { tenantId: string }, req: { nextUrl: URL }) => (await activeCampaign(auth.tenantId, req.nextUrl.searchParams.get("c"))).id;
const Item = z.object({
  done_on: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullish(), workstream: z.string().max(80).nullish(), title: z.string().min(1).max(300), detail: z.string().max(2000).nullish(),
  page: z.string().max(600).nullish(), keywords: z.array(z.string().max(200)).max(30).nullish(),
});
const itemId = (req: { nextUrl: URL }) => {
  const id = Number(req.nextUrl.searchParams.get("id"));
  if (!Number.isInteger(id) || id <= 0) throw bad("Say which item with ?id=");
  return id;
};

/** SEO work that shipped, newest first. */
export const GET = tenantRoute(async ({ auth, req }) => ({ items: await listWork(auth.tenantId, await cid(auth, req)) }));
/** Log one item, or several as `items`. */
export const POST = tenantRoute(async ({ auth, req }) => {
  const b = await body(req, z.union([Item, z.object({ items: z.array(Item).min(1).max(500) })]));
  return addWork(auth.tenantId, await cid(auth, req), "items" in b ? b.items : [b], "manual");
}, { min: "analyst" });
export const PATCH = tenantRoute(async ({ auth, req }) => ({ item: await updateWork(auth.tenantId, await cid(auth, req), itemId(req), await body(req, Item.partial())) }), { min: "analyst" });
export const DELETE = tenantRoute(async ({ auth, req }) => removeWork(auth.tenantId, await cid(auth, req), itemId(req)), { min: "analyst" });
