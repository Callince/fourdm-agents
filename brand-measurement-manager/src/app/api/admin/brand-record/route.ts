import { z } from "zod";
import { decideBrandPair, listBrandPairs, listBrands, renameBrand, syncToCore } from "@fourdm/core/brand-record";
import { authed, bad, body, forbidden } from "@/server/http";
import { sys } from "@/server/db";

// The one Brand Record (DigitalWorkFactory): this app copies its own agencies, users and brands into the shared
// record. The app reads its own store here, so nothing outside the app opens its data folder. Agency admins only.
const APP = "brand-measurement";

/** This agency's brands in the record, and the pairs that look like the same client and wait for a decision. */
export const GET = authed(async ({ auth }) => {
  if (auth.role !== "agency_admin") throw forbidden("Only an agency admin can see the Brand Record");
  const scope = { app: APP, appAgencyId: auth.agencyId };
  return { app: APP, pairs: await listBrandPairs(scope), brands: await listBrands(scope) };
});

/** Copy this app's agencies, users and brands into the Brand Record. Safe to run again. */
export const POST = authed(async ({ auth }) => {
  if (auth.role !== "agency_admin") throw forbidden("Only an agency admin can copy accounts into the Brand Record");
  return syncToCore({ app: APP, sys, actor: auth.email });
});

/** Decide a pair: merge the second brand into the first, or keep them apart. */
export const PATCH = authed(async ({ auth, req }) => {
  if (auth.role !== "agency_admin") throw forbidden("Only an agency admin can decide a brand pair");
  const d = await body(req, z.object({ a: z.string().uuid(), b: z.string().uuid(), decision: z.enum(["merge", "separate"]) }));
  return decideBrandPair({ ...d, actor: auth.email, app: APP, appAgencyId: auth.agencyId });
});

/** Rename a brand in the record. The apps keep their own names for it. */
export const PUT = authed(async ({ auth, req }) => {
  if (auth.role !== "agency_admin") throw forbidden("Only an agency admin can rename a brand");
  const d = await body(req, z.object({ brandId: z.string().uuid(), name: z.string().trim().min(2).max(120) }));
  try {
    return await renameBrand({ ...d, actor: auth.email, app: APP, appAgencyId: auth.agencyId });
  } catch (e) {
    throw bad((e as Error).message);
  }
});
