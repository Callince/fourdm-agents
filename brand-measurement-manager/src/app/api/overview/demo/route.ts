import { authed, conflict, forbidden } from "@/server/http";
import { audit } from "@/server/audit";
import { demoSeedStatus, startDemoSeed } from "@/server/demo";

/**
 * Load the demo brand ("Voltra Motors"): synthetic data that flows through the real pipeline. Starts in the background
 * and returns at once — GET /api/overview reports the progress under `demo`. No paid service is called for the demo brand.
 */
export const POST = authed(async ({ auth }) => {
  if (auth.role !== "agency_admin") throw forbidden("Only an agency admin can load the demo brand");
  if (demoSeedStatus(auth.agencyId)?.state === "running") throw conflict("The demo brand is already being loaded", "Wait for it to finish.");
  startDemoSeed(auth.agencyId);
  await audit(null, auth, auth.tenantId, "demo.load", undefined, {}).catch(() => {});
  return { started: true, demo: demoSeedStatus(auth.agencyId) };
});
