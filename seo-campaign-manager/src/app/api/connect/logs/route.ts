import { tenantRoute, bad, query } from "@/server/http";
import { audit } from "@/server/audit";
import { guard } from "@/server/connect/api";
import { MAX_LOG_BYTES, crawlerSummary, ingestAccessLog, removeCrawlerLog } from "@/server/connect/logs";

export const maxDuration = 300;

/** What has been uploaded so far: crawler hits by crawler, and the files they came from. */
export const GET = tenantRoute(async ({ auth }) => crawlerSummary(auth.tenantId));

/** multipart: file — a server access log (combined format, plain text or .gz). Only crawler requests are kept. */
export const POST = tenantRoute(async ({ auth, req }) => {
  let form: FormData;
  try {
    form = await req.formData();
  } catch {
    throw bad("Upload didn't arrive as a file");
  }
  const file = form.get("file");
  if (!(file instanceof File)) throw bad("Choose a log file to upload");
  if (file.size > MAX_LOG_BYTES) throw bad("That log file is larger than 60 MB", "Upload one day or one week at a time.");
  const summary = await guard(async () => ingestAccessLog(auth.tenantId, file.name, Buffer.from(await file.arrayBuffer())));
  await audit(null, auth, auth.tenantId, "connect.logs.upload", summary.filename, { hits: summary.crawlerHits });
  return { summary, ...(await crawlerSummary(auth.tenantId)) };
}, { min: "analyst" });

export const DELETE = tenantRoute(async ({ auth, req }) => {
  const file = query(req).file;
  if (!file) throw bad("Name the file to remove");
  await removeCrawlerLog(auth.tenantId, file);
  return crawlerSummary(auth.tenantId);
}, { min: "analyst" });
