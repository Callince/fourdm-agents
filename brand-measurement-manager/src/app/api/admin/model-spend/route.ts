import { z } from "zod";
import { modelSpend, setModelLimit } from "@fourdm/core/gateway";
import { authed, bad, body, forbidden } from "@/server/http";

// The model gateway (DigitalWorkFactory): this month's model spending across every app, and the one monthly limit.
// Agency admins only.
const APP = "brand-measurement";

/** This month's limit, spend and where it went. */
export const GET = authed(async ({ auth }) => {
  if (auth.role !== "agency_admin") throw forbidden("Only an agency admin can see model spending");
  return { app: APP, ...(await modelSpend({ app: APP, appAgencyId: auth.agencyId })) };
});

/** Set the factory's monthly limit, in rupees. */
export const PUT = authed(async ({ auth, req }) => {
  if (auth.role !== "agency_admin") throw forbidden("Only an agency admin can change the model spending limit");
  const d = await body(req, z.object({ monthlyInr: z.number().min(0).max(10_000_000) }));
  try {
    await setModelLimit({ monthlyInr: d.monthlyInr, actor: auth.email, app: APP });
  } catch (e) {
    throw bad((e as Error).message);
  }
  return { app: APP, ...(await modelSpend({ app: APP, appAgencyId: auth.agencyId })) };
});
