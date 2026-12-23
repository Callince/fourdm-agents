import { bad, query, tenantRoute } from "@/server/http";
import { activeCampaign } from "@/server/campaigns";
import { buildDownload, FORMATS, type Format } from "@/server/downloads";

/** GET /api/downloads?c=<campaign>&format=docx|md|html|txt|xlsx|zip|report[&idx=n] → the file. */
export const GET = tenantRoute(async ({ auth, req }) => {
  const qs = query(req);
  const format = qs.format as Format;
  if (!FORMATS.includes(format)) throw bad("Unknown format", `Use one of: ${FORMATS.join(", ")}.`);
  const idx = qs.idx ? Number(qs.idx) : undefined;
  if (idx != null && (!Number.isInteger(idx) || idx < 1)) throw bad("idx must be a whole number from 1");
  const c = await activeCampaign(auth.tenantId, qs.c);
  const f = await buildDownload(auth.tenantId, c, format, idx);
  return new Response(new Uint8Array(f.bytes), { headers: { "content-type": f.mime, "content-disposition": `attachment; filename="${f.filename}"`, "content-length": String(f.bytes.length), "cache-control": "no-store" } });
});
