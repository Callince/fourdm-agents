import { bad, tenantRoute } from "@/server/http";
import { importPlan } from "@/server/measure/funnel/plan";

export const maxDuration = 120;

/** multipart: file (.xlsx / .csv media plan). Returns the segments read from it; save them with POST /api/measure/funnel/plan. */
export const POST = tenantRoute(async ({ req }) => {
  let form: FormData;
  try { form = await req.formData(); } catch { throw bad("Upload didn't arrive as a file"); }
  const file = form.get("file");
  if (!(file instanceof File)) throw bad("Choose a media plan to upload");
  return importPlan(file);
}, { min: "analyst" });
