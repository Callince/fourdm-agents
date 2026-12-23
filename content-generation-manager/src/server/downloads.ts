import "server-only";
import fs from "node:fs";
import path from "node:path";
import { DATA_DIR, tx } from "./db";
import type { Campaign } from "./campaigns";
import { runPy } from "./py";
import { bad, notFound } from "./http";
import { kindOf } from "@/lib/content";
import { AGENT_META, AGENT_ORDER, type AgentKey } from "./agents/types";
import { listOutputs, textOf, type OutputRow } from "./agents/outputs";

export const FORMATS = ["docx", "md", "html", "txt", "xlsx", "zip", "report"] as const;
export type Format = (typeof FORMATS)[number];
const MIME: Record<Format, string> = {
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document", report: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", zip: "application/zip", md: "text/markdown; charset=utf-8", html: "text/html; charset=utf-8", txt: "text/plain; charset=utf-8",
};
const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 60) || "content";
const plain = (md: string) => md.replace(/^#{1,6}\s+/gm, "").replace(/\*\*(.+?)\*\*/g, "$1").replace(/(?<![*\w])\*(?!\s)(.+?)\*(?!\w)/g, "$1").replace(/\[([^\]]+)\]\(([^)]+)\)/g, "$1 ($2)").replace(/^\s*[-*]\s+/gm, "• ").replace(/`/g, "");

function exportShape(o: OutputRow) {
  const s = (o.scores ?? {}) as { overall?: number; parts?: Record<string, number | null> };
  const text = textOf(o);
  // FAQs already sit in the body of long-form pieces; the metadata table must not print them a second time.
  const meta = { ...o.meta };
  if (Array.isArray(meta.faqs) && /^#{2,3}\s/m.test(text)) delete meta.faqs;
  delete meta.product;
  return { idx: o.idx, label: o.label, title: o.title, text_md: text, meta, scores: s.overall != null ? { overall: s.overall, parts: s.parts ?? {} } : undefined, words: o.words };
}

function metaBlock(o: OutputRow): string {
  const m = o.meta, rows: string[] = [];
  const add = (k: string, v: unknown) => { if (typeof v === "string" && v.trim()) rows.push(`- **${k}:** ${v.trim()}`); };
  add("Platform", m.platform); add("Format", m.format); add("Goes out on", m.scheduled_date); add("Hook", m.hook); add("Meta title", m.meta_title); add("Meta description", m.meta_description);
  add("URL slug", m.slug); add("H1", m.h1); add("Call to action", m.cta); add("Visual", m.visual_direction);
  if (Array.isArray(m.hashtags) && m.hashtags.length) rows.push(`- **Hashtags:** ${m.hashtags.map((h) => `#${String(h).replace(/^#/, "")}`).join(" ")}`);
  if (Array.isArray(m.alt_texts) && m.alt_texts.length) rows.push(`- **Image alt text:**\n${m.alt_texts.map((a) => `  - ${a.image}: ${a.alt}`).join("\n")}`);
  return rows.join("\n");
}
export const outputMarkdown = (o: OutputRow) => {
  const text = textOf(o), mb = metaBlock(o);
  return `${/^#\s/m.test(text.trimStart().slice(0, 4)) ? "" : `# ${o.title}\n\n`}${text.trim()}\n${mb ? `\n---\n\n${mb}\n` : ""}`;
};

export async function reportSections(tenantId: string, c: Campaign): Promise<{ heading: string; markdown: string }[]> {
  const runs = await tx([tenantId], (q) => q.q<{ agent: AgentKey; status: string; markdown: string | null; model: string | null; mode: string | null; cost_usd: number | null; tokens_in: number; tokens_out: number; ms: number | null }>(
    `select agent, status, markdown, model, mode, cost_usd::float8 cost_usd, tokens_in, tokens_out, ms from agent_runs where campaign_id = $1`, [c.id]));
  const by = new Map(runs.map((r) => [r.agent, r]));
  const k = kindOf(c.content_kind);
  const s = c.content_spec ?? {};
  const brief = [
    `- **Brand:** ${c.brand}`, `- **Category:** ${c.category}`, c.brand_url ? `- **Website:** ${c.brand_url}` : "", `- **Kind of content:** ${k.label}`, `- **Outputs:** ${c.outputs_count} × ${k.unit}`,
    s.word_count ? `- **Words per output:** ${s.word_count}` : "", s.topic ? `- **Topic:** ${s.topic}` : "", `- **Geography:** ${c.geography}`, s.english ? `- **English:** ${s.english}` : "",
    c.competitors.length ? `- **Competitors:** ${c.competitors.map((x) => x.name).join(", ")}` : "", `\n${c.objective}`,
  ].filter(Boolean).join("\n");
  const sections = [{ heading: "The brief", markdown: brief }];
  for (const a of AGENT_ORDER) {
    const r = by.get(a);
    if (!r || r.status !== "done" || !r.markdown) continue;
    sections.push({ heading: AGENT_META[a].label, markdown: r.markdown.replace(/^##\s+.*\n+/, "") });
  }
  const done = runs.filter((r) => r.status === "done");
  const cost = done.some((r) => r.cost_usd != null) ? done.reduce((x, r) => x + (r.cost_usd ?? 0), 0) : null;
  sections.push({ heading: "How this was produced", markdown: [
    `| Agent | Mode | Model | Tokens in → out | Time |`, `| --- | --- | --- | --- | --- |`,
    ...AGENT_ORDER.filter((a) => by.get(a)?.status === "done").map((a) => { const r = by.get(a)!; return `| ${AGENT_META[a].label} | ${r.mode === "llm" ? "model + code" : "code only"} | ${r.model ?? "—"} | ${r.tokens_in.toLocaleString()} → ${r.tokens_out.toLocaleString()} | ${r.ms != null ? `${(r.ms / 1000).toFixed(0)}s` : "—"} |`; }),
    "", cost != null ? `Model cost of this run: $${cost.toFixed(2)}.` : "Model cost was not reported by the provider.",
    "", "Every score in this report is computed in code from the text. The human score is this app's own measure of machine-writing patterns; it is not a promise about any third-party AI detector.",
  ].join("\n") });
  return sections;
}

/** Build one download. Files are written under data/exports and returned as bytes. */
export async function buildDownload(tenantId: string, c: Campaign, format: Format, idx?: number): Promise<{ bytes: Buffer; filename: string; mime: string }> {
  const all = (await listOutputs(tenantId, c.id)).filter((o) => textOf(o).trim());
  if (format !== "report" && !all.length) throw notFound("Written content");
  const outs = idx != null ? all.filter((o) => o.idx === idx) : all;
  if (format !== "report" && !outs.length) throw notFound("That output");
  const dir = path.join(DATA_DIR, "exports", c.id);
  fs.mkdirSync(dir, { recursive: true });
  const base = `${slug(c.brand)}-${slug(kindOf(c.content_kind).label)}${idx != null ? `-${String(idx).padStart(2, "0")}` : ""}`;
  const k = kindOf(c.content_kind);
  const title = `${c.brand}: ${k.label}`;
  const file = (ext: string) => path.join(dir, `${base}-${Date.now()}.${ext}`);
  const read = (p: string) => { const b = fs.readFileSync(p); fs.rmSync(p, { force: true }); return b; };

  if (format === "md") return { bytes: Buffer.from(outs.map(outputMarkdown).join("\n\n\n"), "utf8"), filename: `${base}.md`, mime: MIME.md };
  if (format === "txt") return { bytes: Buffer.from(outs.map((o) => `${o.title}\n\n${plain(textOf(o)).trim()}${metaBlock(o) ? `\n\n${plain(metaBlock(o))}` : ""}`).join("\n\n\n────────────\n\n"), "utf8"), filename: `${base}.txt`, mime: MIME.txt };
  if (format === "html") {
    if (outs.length === 1) {
      const r = await runPy<{ html: string }>("export_html", { text_md: outputMarkdown(outs[0]), title: outs[0].title });
      return { bytes: Buffer.from(r.html, "utf8"), filename: `${base}.html`, mime: MIME.html };
    }
    const files = await Promise.all(outs.map(async (o) => ({ name: `${String(o.idx).padStart(2, "0")}-${slug(o.title || o.label)}.html`, text: (await runPy<{ html: string }>("export_html", { text_md: outputMarkdown(o), title: o.title })).html })));
    const p = file("zip");
    await runPy("export_zip", { path: p, files });
    return { bytes: read(p), filename: `${base}-html.zip`, mime: MIME.zip };
  }
  if (format === "docx") {
    const p = file("docx");
    await runPy("export_docx", { path: p, title, brand: c.brand, subtitle: `${outs.length} ${k.unit}${outs.length === 1 ? "" : "s"} · ${new Date().toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric" })}`, outputs: outs.map(exportShape), include_meta: true, include_scores: false });
    return { bytes: read(p), filename: `${base}.docx`, mime: MIME.docx };
  }
  if (format === "xlsx") {
    const p = file("xlsx");
    await runPy("export_xlsx", { path: p, kind: k.key, brand: c.brand, outputs: outs.map((o) => ({ ...exportShape(o), meta: o.meta })) });
    return { bytes: read(p), filename: `${base}.xlsx`, mime: MIME.xlsx };
  }
  if (format === "report") {
    const sections = await reportSections(tenantId, c);
    if (sections.length < 2) throw bad("There is nothing to report yet", "Run the content builder first.");
    const p = file("docx");
    await runPy("export_md_docx", { path: p, title: `${c.brand}: content report`, brand: c.brand, sections });
    return { bytes: read(p), filename: `${slug(c.brand)}-content-report.docx`, mime: MIME.report };
  }
  // zip: everything a team needs in one file
  const docx = file("docx"), xlsx = file("xlsx"), zip = file("zip");
  await runPy("export_docx", { path: docx, title, brand: c.brand, outputs: all.map(exportShape), include_meta: true, include_scores: false });
  await runPy("export_xlsx", { path: xlsx, kind: k.key, brand: c.brand, outputs: all.map((o) => ({ ...exportShape(o), meta: o.meta })) });
  const sections = await reportSections(tenantId, c);
  const files: { name: string; text?: string; path?: string }[] = [
    { name: `${base}.docx`, path: docx }, { name: `${base}.xlsx`, path: xlsx },
    { name: "report.md", text: sections.map((s) => `## ${s.heading}\n\n${s.markdown}`).join("\n\n") },
    ...all.map((o) => ({ name: `markdown/${String(o.idx).padStart(2, "0")}-${slug(o.title || o.label)}.md`, text: outputMarkdown(o) })),
    ...all.map((o) => ({ name: `text/${String(o.idx).padStart(2, "0")}-${slug(o.title || o.label)}.txt`, text: `${o.title}\n\n${plain(textOf(o)).trim()}` })),
  ];
  await runPy("export_zip", { path: zip, files });
  fs.rmSync(docx, { force: true }); fs.rmSync(xlsx, { force: true });
  return { bytes: read(zip), filename: `${base}-all.zip`, mime: MIME.zip };
}
