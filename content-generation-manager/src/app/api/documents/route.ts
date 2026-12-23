import { bad, query, tenantRoute } from "@/server/http";
import { activeCampaign } from "@/server/campaigns";
import { ingestDocument, listDocuments } from "@/server/documents";

export const maxDuration = 300;

export const GET = tenantRoute(async ({ auth, req }) => {
  const c = await activeCampaign(auth.tenantId, query(req).c);
  return { documents: await listDocuments(auth.tenantId, c.id) };
});

/** multipart: file, kind (brief | brand | keywords), c (campaign id). Reads and analyses the file before answering. */
export const POST = tenantRoute(async ({ auth, req }) => {
  let form: FormData;
  try {
    form = await req.formData();
  } catch {
    throw bad("Upload didn't arrive as a file");
  }
  const file = form.get("file");
  const k = String(form.get("kind") ?? "brief");
  const kind = k === "brand" || k === "keywords" ? k : "brief";
  if (!(file instanceof File)) throw bad("Choose a file to upload");
  const c = await activeCampaign(auth.tenantId, String(form.get("c") ?? ""));
  return { document: await ingestDocument(auth.tenantId, c.id, kind, file, { brand: c.brand, category: c.category, objective: c.objective }) };
}, { min: "analyst" });
