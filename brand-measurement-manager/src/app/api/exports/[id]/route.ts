import fs from "node:fs";
import { notFound, tenantRoute } from "@/server/http";
import { tx } from "@/server/db";
import { exportFile } from "@/server/exports";

export const MIME: Record<string, string> = {
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
};

/** Download one export. Only a file of the signed-in brand, and only from that brand's export folder; a client only a finished report. */
export const GET = tenantRoute<{ id: string }>(async ({ auth, params }) => {
  const f = await exportFile(auth.tenantId, params.id);
  const report = async () => (await tx([auth.tenantId], (q) => q.one<{ r: boolean }>(`select coalesce((qa->>'report')::boolean, false) r from exports where id = $1`, [params.id])))?.r;
  if (!f || (auth.role === "client_user" && !(await report()))) throw notFound("Export");
  const buf = fs.readFileSync(f.path);
  return new Response(new Uint8Array(buf), { headers: { "content-type": MIME[f.kind] ?? "application/octet-stream", "content-length": String(buf.length), "content-disposition": `attachment; filename="${f.filename.replace(/[^\w.\-]+/g, "_")}"`, "cache-control": "no-store" } });
});
