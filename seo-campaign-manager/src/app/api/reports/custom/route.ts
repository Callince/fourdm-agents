import { z } from "zod";
import { bad, body, notFound, query, tenantRoute } from "@/server/http";
import { activeCampaign } from "@/server/campaigns";
import { ANTHROPIC_MODELS, llmStatus, resolveRoute } from "@/server/llm";
import {
  agentsDone, AUDIENCES, deleteCustomReport, exportCustomReport, FOCUS, FOCUS_KEYS, FORMATS, getCustomReport, LENGTHS, listCustomReports, startCustomReport,
  type AudienceKey, type FocusKey, type FormatKey, type LengthKey,
} from "@/server/reports/custom";

export const maxDuration = 300;

/**
 * Custom reports — written to the user's own request.
 * GET                         → the stored reports (newest first), the options for the form and the model that writes them
 * GET ?id=<id>                → one report with its full text
 * GET ?id=<id>&format=<fmt>   → the file (docx | pdf | pptx | xlsx), laid out now from the stored text (no model call)
 * POST {prompt, focus[], audience, length} → { id } — written in the background; poll GET until it is done
 * DELETE ?id=<id>             → remove a finished report
 */
export const GET = tenantRoute(async ({ auth, req }) => {
  const { c: cid, id, format } = query(req);
  const c = await activeCampaign(auth.tenantId, cid);
  if (id) {
    if (!z.string().uuid().safeParse(id).success) throw bad("Unknown report");
    if (format) {
      if (!(format in FORMATS)) throw bad(`Unknown format “${format}”`, `Use one of: ${Object.keys(FORMATS).join(", ")}.`);
      const f = await exportCustomReport(auth.tenantId, c, id, format as FormatKey);
      if (!f) throw notFound("Report");
      return new Response(new Uint8Array(f.bytes), {
        headers: { "content-type": f.contentType, "content-disposition": `attachment; filename="${f.filename.replace(/"/g, "")}"; filename*=UTF-8''${encodeURIComponent(f.filename)}`, "content-length": String(f.bytes.length), "cache-control": "no-store" },
      });
    }
    const r = await getCustomReport(auth.tenantId, c.id, id);
    if (!r) throw notFound("Report");
    return { report: r };
  }
  const [reports, route, llm, done] = await Promise.all([listCustomReports(auth.tenantId, c.id), resolveRoute(auth.tenantId, "custom_report"), llmStatus(auth.tenantId), agentsDone(auth.tenantId, c.id)]);
  return {
    reports,
    ready: done > 0, agents_done: done,
    model: { provider: route.provider, model: route.model, label: ANTHROPIC_MODELS.find((m) => m.id === route.model)?.label ?? route.model, available: !llm.off && (llm.anthropic || llm.openrouter) },
    options: {
      focus: FOCUS_KEYS.map((k) => ({ key: k, label: FOCUS[k].label, hint: FOCUS[k].hint })),
      audiences: (Object.keys(AUDIENCES) as AudienceKey[]).map((k) => ({ key: k, label: AUDIENCES[k].label })),
      lengths: (Object.keys(LENGTHS) as LengthKey[]).map((k) => ({ key: k, label: LENGTHS[k].label })),
      formats: (Object.keys(FORMATS) as FormatKey[]).map((k) => ({ key: k, label: FORMATS[k].label })),
    },
  };
});

const Schema = z.object({
  prompt: z.string().trim().max(4000).default(""),
  focus: z.array(z.enum(FOCUS_KEYS as [FocusKey, ...FocusKey[]])).max(FOCUS_KEYS.length).default([]),
  audience: z.enum(Object.keys(AUDIENCES) as [AudienceKey, ...AudienceKey[]]).default("marketing"),
  length: z.enum(Object.keys(LENGTHS) as [LengthKey, ...LengthKey[]]).default("standard"),
});

export const POST = tenantRoute(async ({ auth, req }) => {
  const c = await activeCampaign(auth.tenantId, query(req).c);
  const input = await body(req, Schema);
  if (!input.prompt && !input.focus.length) throw bad("Say what the report should cover", "Describe it in your own words, tick one or more topics, or both.", { prompt: "Describe the report or tick a topic" });
  return startCustomReport(auth.tenantId, c, { prompt: input.prompt, focus: [...new Set(input.focus)], audience: input.audience, length: input.length });
}, { min: "analyst" });

export const DELETE = tenantRoute(async ({ auth, req }) => {
  const { c: cid, id } = query(req);
  const c = await activeCampaign(auth.tenantId, cid);
  if (!id || !z.string().uuid().safeParse(id).success) throw bad("Unknown report");
  if (!(await deleteCustomReport(auth.tenantId, c.id, id))) throw notFound("Finished report");
  return { ok: true };
}, { min: "analyst" });
