import { tenantRoute, bad } from "@/server/http";
import { tx } from "@/server/db";
import { ingestLeadFile, saveUpload } from "@/server/leads";

export const runtime = "nodejs";
export const maxDuration = 300;

/** Upload a leads database (.xlsx/.csv/.docx/.pptx/.pdf, multipart field "file") → stored, parsed, profiled. */
export const POST = tenantRoute(async ({ req, auth }) => {
  let form: FormData;
  try {
    form = await req.formData();
  } catch {
    throw bad("Expected a multipart upload with a “file” field");
  }
  const file = form.get("file");
  if (!(file instanceof File)) throw bad("No file was uploaded", "Choose a .xlsx, .csv, .docx, .pptx or .pdf file.");
  const saved = await saveUpload(auth.tenantId, file);
  const c = (form.get("c") as string | null) || req.nextUrl.searchParams.get("c");
  const { campaignId, documentId } = await tx([auth.tenantId], async (q) => {
    const camp = c
      ? await q.one<{ id: string }>(`select id from campaigns where id = $1`, [c])
      : await q.one<{ id: string }>(`select id from campaigns order by created_at desc limit 1`);
    const doc = await q.one<{ id: string }>(
      `insert into documents (tenant_id, campaign_id, kind, filename, mime, size, path, status) values ($1,$2,'leads',$3,$4,$5,$6,'uploaded') returning id`,
      [auth.tenantId, camp?.id ?? null, saved.filename, saved.mime, saved.size, saved.path]);
    return { campaignId: camp?.id ?? null, documentId: doc!.id };
  });
  try {
    const r = await ingestLeadFile(auth.tenantId, { path: saved.path, name: saved.filename, campaignId, documentId });
    await tx([auth.tenantId], (q) => q.q(`update documents set status = 'analysed' where id = $1`, [documentId]));
    return { datasetId: r.datasetId, message: r.message, profile: r.profile };
  } catch (e) {
    await tx([auth.tenantId], (q) => q.q(`update documents set status = 'error', error = $2 where id = $1`, [documentId, (e as Error).message.slice(0, 500)])).catch(() => {});
    throw e;
  }
}, { min: "analyst" });
