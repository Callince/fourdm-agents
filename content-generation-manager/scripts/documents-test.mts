// Uploads on the brief page: a real Excel (.xlsx), Word (.docx) and PDF file go into each upload area — the keyword
// file, brand documents and brief documents — and each must be stored and its text read.
// Run: bash scripts/fixer-test.sh scripts/documents-test.mts
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { DATA_DIR, sys, sysOne } from "../src/server/db";
import { createTenant } from "../src/server/tenants";
import { deleteDocument, ingestDocument, listDocuments } from "../src/server/documents";
import { runPy } from "../src/server/py";

assert.ok(process.env.CGM_DATA_DIR && path.resolve(DATA_DIR) !== path.resolve("data"), "Run this through scripts/fixer-test.sh — never against the live data folder");

const KEYWORDS = ["electric scooter price", "best electric scooter for city"];
let failed = 0;
async function check(name: string, fn: () => Promise<void>) {
  try {
    await fn();
    console.log(`ok   ${name}`);
  } catch (e) {
    failed++;
    console.log(`FAIL ${name}\n     ${(e as Error).message}`);
  }
}

/** A one-page PDF with selectable text, built by hand (no library needed). */
function pdf(lines: string[]): Buffer {
  const stream = `BT /F1 14 Tf 72 740 Td 20 TL ${lines.map((l) => `(${l}) Tj T*`).join(" ")} ET`;
  const objs = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>",
    `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`,
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
  ];
  let out = "%PDF-1.4\n";
  const offsets: number[] = [];
  objs.forEach((o, i) => {
    offsets.push(out.length);
    out += `${i + 1} 0 obj\n${o}\nendobj\n`;
  });
  const xref = out.length;
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${offsets.map((o) => `${String(o).padStart(10, "0")} 00000 n \n`).join("")}`;
  out += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(out, "latin1");
}

// ── Sample files, written in the scratch folder ──
const dir = path.join(DATA_DIR, "samples");
fs.mkdirSync(dir, { recursive: true });
const xlsx = path.join(dir, "keywords.xlsx"), docx = path.join(dir, "keywords.docx"), pdfPath = path.join(dir, "keywords.pdf");
await runPy("export_xlsx", { path: xlsx, outputs: [{ idx: 1, label: "Keywords", title: KEYWORDS[0], text_md: KEYWORDS[1] }] });
await runPy("export_md_docx", { path: docx, title: "Keyword plan", sections: [{ heading: "Keywords", markdown: KEYWORDS.map((k) => `- ${k}`).join("\n") }] });
fs.writeFileSync(pdfPath, pdf(["Keyword plan", ...KEYWORDS]));
const FILES = [
  { name: "Keyword list.xlsx", p: xlsx, type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" },
  { name: "Keyword plan.docx", p: docx, type: "application/vnd.openxmlformats-officedocument.wordprocessingml.document" },
  { name: "Keyword list.pdf", p: pdfPath, type: "application/pdf" },
];
const asFile = (f: (typeof FILES)[number]) => new File([fs.readFileSync(f.p)], f.name, { type: f.type });

// ── A brand and a campaign in the scratch database ──
const agency = (await sysOne<{ id: string }>(`insert into agencies (name) values ('Test agency') returning id`))!;
const tenant = await createTenant(agency.id, { name: "Test scooters" });
const campaign = (await sysOne<{ id: string }>(`insert into campaigns (tenant_id, name, brand, category, objective) values ($1, 'Test', 'Test scooters', 'Electric scooters', 'Sell more') returning id`, [tenant.id]))!;
const ctx = { brand: "Test scooters", category: "Electric scooters", objective: "Sell more" };

await check("the database accepts every kind of upload the brief page sends (brief, sales, brand, keywords)", async () => {
  const row = await sysOne<{ def: string }>(`select pg_get_constraintdef(oid) def from pg_constraint where conname = 'documents_kind_check'`);
  for (const k of ["brief", "sales", "brand", "keywords"]) assert.match(row?.def ?? "", new RegExp(`'${k}'`), `"${k}" is not allowed: ${row?.def}`);
});

await check("the upload boxes let the file picker choose .xlsx, .docx and .pdf", async () => {
  const src = fs.readFileSync("src/components/overview/controls.tsx", "utf8");
  const accept = src.match(/UPLOAD_ACCEPT = "([^"]+)"/)?.[1] ?? "";
  for (const ext of [".xlsx", ".docx", ".pdf"]) assert.ok(accept.split(",").includes(ext), `${ext} missing from ${accept}`);
});

for (const kind of ["keywords", "brand", "brief"] as const) {
  for (const f of FILES) {
    await check(`${kind} area: ${f.name} is stored and read`, async () => {
      const d = await ingestDocument(tenant.id, campaign.id, kind, asFile(f), ctx);
      assert.equal(d.status, "analysed", `status ${d.status}: ${d.error}`);
      assert.equal(d.kind, kind);
      const row = await sysOne<{ text_excerpt: string; path: string }>(`select text_excerpt, path from documents where id = $1`, [d.id]);
      for (const k of KEYWORDS) assert.ok(row?.text_excerpt.includes(k), `"${k}" not in the extracted text`);
      assert.ok(row && fs.existsSync(row.path) && row.path.startsWith(path.join(DATA_DIR, "uploads")), "the file was not stored in the uploads folder");
      if (kind !== "keywords") assert.equal(d.analysis?.mode, "extracted", "with models off, the text should be read by rule");
    });
  }
}

await check("all nine uploads are listed on the brief page, and each can be removed", async () => {
  const docs = await listDocuments(tenant.id, campaign.id);
  assert.equal(docs.length, 9);
  for (const d of docs) assert.ok(await deleteDocument(tenant.id, d.id));
  assert.equal((await listDocuments(tenant.id, campaign.id)).length, 0);
  assert.equal(fs.readdirSync(path.join(DATA_DIR, "uploads", tenant.id)).length, 0, "removed files were left on disk");
});

await check("an older Excel file (.xls) is refused with a plain hint", async () => {
  await assert.rejects(ingestDocument(tenant.id, campaign.id, "keywords", new File(["x"], "old.xls"), ctx), /\.xls isn't supported/);
});

await sys(`delete from tenants where id = $1`, [tenant.id]);
console.log(failed ? `\n${failed} check(s) failed` : "\nAll checks passed");
process.exit(failed ? 1 : 0);
