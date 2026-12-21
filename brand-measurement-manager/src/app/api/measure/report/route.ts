import { z } from "zod";
import { body, tenantRoute } from "@/server/http";
import { scopeOf } from "@/server/measure/period";
import { listExports } from "@/server/exports";
import { FORMAT_LABEL, REPORT_FORMATS, latestReportJob, reportReads, startReportJob } from "@/server/measure/report";

/** What the report page needs: the formats, which read the report would carry, the job in flight and the files already built for this brief. */
export const GET = tenantRoute(async ({ auth, req }) => {
  const s = await scopeOf(auth.tenantId, req);
  const [job, files, reads] = await Promise.all([latestReportJob(s), listExports(auth.tenantId, s.campaignId), reportReads(s)]);
  return {
    campaign: { id: s.campaign.id, name: s.campaign.name, brand: s.campaign.brand, is_demo: s.campaign.is_demo },
    period: s.period, compare: s.compare,
    formats: REPORT_FORMATS.map((key) => ({ key, label: FORMAT_LABEL[key] })),
    reads, can_build: auth.tenantRole !== "viewer", job,
    files: files.filter((f) => (f.qa as { report?: boolean } | null)?.report === true).map((f) => ({ id: f.id, kind: f.kind, filename: f.filename, size: Number(f.size), created_at: f.created_at, qa: f.qa })),
  };
});

const Start = z.object({ formats: z.array(z.enum(REPORT_FORMATS)).min(1, "Choose at least one format").default([...REPORT_FORMATS]) });

/** Build the report for this brief and period in the background; poll GET for the work log and the files. */
export const POST = tenantRoute(async ({ auth, req }) => {
  const input = await body(req, Start);
  const s = await scopeOf(auth.tenantId, req);
  return { job: await startReportJob(s, { formats: [...new Set(input.formats)], userId: auth.userId }) };
}, { min: "analyst" });
