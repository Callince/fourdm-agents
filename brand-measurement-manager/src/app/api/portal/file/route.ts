import fs from "node:fs";
import { notFound, publicRoute } from "@/server/http";
import { tx } from "@/server/db";
import { brandOf, requireClient } from "@/server/portal";
import { exportFile } from "@/server/exports";
import { MIME } from "@/app/api/exports/[id]/route";

/** Download one finished report of a ticked brand. Other exports of the brand (not reports) are not served here. */
export const GET = publicRoute(async ({ req }) => {
  const sp = req.nextUrl.searchParams;
  const brand = brandOf(await requireClient(), sp.get("brand"));
  const id = sp.get("id") ?? "";
  const f = await exportFile(brand.id, id);
  const report = f && (await tx([brand.id], (q) => q.one<{ r: boolean }>(`select coalesce((qa->>'report')::boolean, false) r from exports where id = $1`, [id])))?.r;
  if (!f || !report) throw notFound("Report");
  const buf = fs.readFileSync(f.path);
  return new Response(new Uint8Array(buf), { headers: { "content-type": MIME[f.kind] ?? "application/octet-stream", "content-length": String(buf.length), "content-disposition": `attachment; filename="${f.filename.replace(/[^\w.\-]+/g, "_")}"`, "cache-control": "no-store" } });
});
