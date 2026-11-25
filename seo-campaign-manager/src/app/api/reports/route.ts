import { bad, query, tenantRoute } from "@/server/http";
import { activeCampaign } from "@/server/campaigns";
import { exportReport, isReportKey, REPORTS, reportCatalog } from "@/server/reports";

/**
 * GET /api/reports            → the list of downloads and whether each has anything to show yet
 * GET /api/reports?kind=<key> → the file, generated now from what is stored and streamed (nothing is cached)
 *   kinds: changes.docx | changes.xlsx | strategy.docx | strategy.pdf | presentation.pptx | workplan.xlsx | keywords.xlsx | issues.xlsx | backlinks.xlsx | conversion.xlsx
 */
export const GET = tenantRoute(async ({ auth, req }) => {
  const { c: cid, kind } = query(req);
  const c = await activeCampaign(auth.tenantId, cid);
  if (!kind) return { reports: await reportCatalog(auth.tenantId, c) };
  if (!isReportKey(kind)) throw bad(`Unknown report “${kind}”`, `Use one of: ${Object.keys(REPORTS).join(", ")}.`);
  const { bytes, filename, contentType } = await exportReport(auth.tenantId, c, kind);
  return new Response(new Uint8Array(bytes), {
    headers: { "content-type": contentType, "content-disposition": `attachment; filename="${filename.replace(/"/g, "")}"; filename*=UTF-8''${encodeURIComponent(filename)}`, "content-length": String(bytes.length), "cache-control": "no-store" },
  });
});
