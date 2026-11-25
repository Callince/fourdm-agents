import fs from "node:fs";
import path from "node:path";
import { z } from "zod";
import { tenantRoute, bad } from "@/server/http";
import { DATA_DIR } from "@/server/db";
import { saveUpload, scoreLeads } from "@/server/leads";

export const runtime = "nodejs";
export const maxDuration = 600;

const Paste = z.object({ text: z.string().min(1).max(5_000_000), name: z.string().max(160).optional(), modelId: z.string().uuid().optional() });

/**
 * Qualify new leads with the active model (or ?modelId / modelId).
 *  - multipart: field "file" (.xlsx/.csv/.docx/.pptx/.pdf)
 *  - JSON: { text } — rows pasted from a spreadsheet (first line = column names; tab, comma or semicolon separated)
 */
export const POST = tenantRoute(async ({ req, auth }) => {
  const type = req.headers.get("content-type") || "";
  if (type.includes("multipart/form-data")) {
    const form = await req.formData();
    const file = form.get("file");
    if (!(file instanceof File)) throw bad("No file was uploaded");
    const saved = await saveUpload(auth.tenantId, file);
    const modelId = (form.get("modelId") as string | null) || null;
    const name = ((form.get("name") as string | null) || "").trim() || saved.filename;
    return scoreLeads(auth.tenantId, { modelId, path: saved.path, name, source: "upload" });
  }
  let raw: unknown;
  try {
    raw = await req.json();
  } catch {
    throw bad("Request body is not valid JSON");
  }
  const input = Paste.parse(raw);
  if (input.text.trim().split(/\r?\n/).length < 2) throw bad("Paste at least two lines", "The first line must be the column names, then one line per lead.");
  const dir = path.join(DATA_DIR, "uploads", auth.tenantId);
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `${Date.now().toString(36)}-pasted.csv`);
  await fs.promises.writeFile(file, input.text.replace(/\r\n?/g, "\n"), "utf8");
  const name = input.name?.trim() || `Pasted leads · ${new Date().toLocaleString("en-IN", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })}`;
  return scoreLeads(auth.tenantId, { modelId: input.modelId ?? null, path: file, name, source: "paste" });
}, { min: "analyst" });
