import { bad, tenantRoute } from "@/server/http";
import { activeCampaign } from "@/server/campaigns";
import { importUpload } from "@/server/measure/seo/keywords";

/**
 * Import an .xlsx / .csv (multipart, field `file`): a plain keyword list, the SEO Campaign Manager's keyword board or
 * portfolio export, or its work plan. Keywords, dated position readings and shipped work are stored as found.
 */
export const POST = tenantRoute(async ({ auth, req }) => {
  let form: FormData;
  try {
    form = await req.formData();
  } catch {
    throw bad("Upload didn't arrive as a file");
  }
  const file = form.get("file");
  if (!(file instanceof File)) throw bad("Choose a file to upload");
  const c = await activeCampaign(auth.tenantId, String(form.get("c") ?? req.nextUrl.searchParams.get("c") ?? ""));
  return importUpload(auth.tenantId, c, file);
}, { min: "analyst" });
