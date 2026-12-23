import { notFound, tenantRoute } from "@/server/http";
import { deleteDocument, reanalyseDocument } from "@/server/documents";

export const maxDuration = 300;

/** Read the stored file again with the model. */
export const POST = tenantRoute<{ id: string }>(async ({ auth, params }) => {
  const document = await reanalyseDocument(auth.tenantId, params.id);
  if (!document) throw notFound("Document");
  return { document };
}, { min: "analyst" });

export const DELETE = tenantRoute<{ id: string }>(async ({ auth, params }) => {
  if (!(await deleteDocument(auth.tenantId, params.id))) throw notFound("Document");
  return { ok: true };
}, { min: "analyst" });
