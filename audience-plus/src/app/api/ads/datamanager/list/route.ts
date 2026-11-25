import { z } from "zod";
import { tenantRoute, body, bad } from "@/server/http";
import { tx } from "@/server/db";
import { audit } from "@/server/audit";
import { PlatformError } from "@/server/adsync/http";
import { dmStatus, probeDm, saveDmConfig } from "@/server/adsync/google-dm";
import { createCustomerMatchList, listNameFor, planCustomerMatchList, LIFESPAN_MAX_DAYS, LIFESPAN_NO_EXPIRY } from "@/server/connect/google/list";

/**
 * "Create the list for me."
 *
 * Making an empty Customer Match audience in the Google Ads UI, purely so software can fill it,
 * is the most confusing step in this whole setup. When a Windsor.ai key and a Google Ads account
 * are both present we can create it through Windsor's create_customer_match_list — the returned
 * user_list_id is an ordinary Google audience id, so the Data Manager upload uses it too.
 *
 * GET  → the plan: exactly what would be created and where, or the two-click manual fallback.
 * POST → create it, but only with `create: true`, and only after that plan was shown.
 */

const Body = z.object({
  name: z.string().trim().min(2, "Give the list a name you'll recognise in Google Ads").max(255).optional(),
  description: z.string().trim().max(1024).optional(),
  membershipLifeSpanDays: z
    .number()
    .int()
    .refine((n) => n === LIFESPAN_NO_EXPIRY || (n >= 1 && n <= LIFESPAN_MAX_DAYS), `Google allows 1–${LIFESPAN_MAX_DAYS} days, or ${LIFESPAN_NO_EXPIRY} for no expiry`)
    .optional(),
  accountId: z.string().trim().max(20).optional(),
  /** Nothing is ever created without this. */
  create: z.boolean().optional(),
});

/** A default name a human will recognise: the brand, and the segment this brand syncs most. */
async function defaultName(tenantId: string) {
  const r = await tx([tenantId], async (q) => {
    const brand = await q.one<{ name: string }>(`select name from tenants where id = $1`, [tenantId]);
    const seg = await q.one<{ name: string }>(
      `select s.name from segments s left join sync_destinations d on d.segment_id = s.id and d.platform = 'google_ads'
        where s.tenant_id = $1 order by (d.id is not null) desc, s.size desc nulls last limit 1`,
      [tenantId],
    );
    return { brand: brand?.name ?? "This brand", seg: seg?.name ?? "Consented customers" };
  });
  return listNameFor(r.brand, r.seg);
}

export const GET = tenantRoute(async ({ auth }) => {
  const name = await defaultName(auth.tenantId);
  return { plan: await planCustomerMatchList(auth.tenantId, { name }), defaultName: name };
});

export const POST = tenantRoute(
  async ({ req, auth }) => {
    const v = await body(req, Body);
    const name = v.name ?? (await defaultName(auth.tenantId));
    const plan = await planCustomerMatchList(auth.tenantId, {
      name,
      description: v.description,
      membershipLifeSpanDays: v.membershipLifeSpanDays ?? LIFESPAN_MAX_DAYS,
      accountId: v.accountId ?? null,
    });
    if (!v.create) return { plan, created: null, verified: null, status: await dmStatus(auth.tenantId) };

    let created: Awaited<ReturnType<typeof createCustomerMatchList>>;
    try {
      created = await createCustomerMatchList(auth.tenantId, plan);
    } catch (e) {
      if (e instanceof PlatformError) throw bad(e.message, e.hint);
      throw e;
    }
    await saveDmConfig(auth.tenantId, { audienceId: created.userListId, operatingAccountId: created.accountId }, auth.email);
    await tx([auth.tenantId], (q) =>
      audit(q, auth, auth.tenantId, "ads.google_data_manager.list.create", created.userListId, {
        name: created.name,
        accountId: created.accountId,
        membershipLifeSpanDays: plan.membershipLifeSpanDays,
        via: plan.via,
      }),
    );
    // Prove it end to end straight away, so nobody is left wondering whether it worked.
    const status = await dmStatus(auth.tenantId);
    const verified = await probeDm(auth.tenantId, { operatingAccountId: created.accountId, loginAccountId: status.loginAccountId, audienceId: created.userListId }).catch(() => null);
    return { plan, created, verified, status };
  },
  { min: "admin" },
);
