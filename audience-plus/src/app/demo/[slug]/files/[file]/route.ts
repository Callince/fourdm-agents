import type { NextRequest } from "next/server";
import { DOWNLOADS, MODELS, inr } from "../../_lib/data";

/**
 * Demo documents, generated on the fly as small valid PDFs (no stored assets, nothing fetched).
 * GET /demo/[slug]/files/<name>.pdf → application/pdf, served as an attachment.
 */

function pdf(title: string, lines: string[]): Buffer {
  const esc = (s: string) => s.replace(/[^\x20-\x7e]/g, "").replace(/([\\()])/g, "\\$1");
  const content = [
    "BT /F2 22 Tf 56 770 Td", `(${esc(title)}) Tj`, "ET",
    "BT /F1 11 Tf 56 736 Td 16 TL",
    ...lines.map((l) => `(${esc(l)}) '`),
    "ET",
    "BT /F1 8 Tf 56 40 Td (Voltra Motors is a fictional brand used to demonstrate Audience+. Figures are illustrative.) Tj ET",
  ].join("\n");
  const objs = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 4 0 R /F2 5 0 R >> >> /Contents 6 0 R >>",
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold >>",
    `<< /Length ${Buffer.byteLength(content, "latin1")} >>\nstream\n${content}\nendstream`,
  ];
  let out = "%PDF-1.4\n";
  const offsets: number[] = [];
  objs.forEach((o, i) => {
    offsets.push(Buffer.byteLength(out, "latin1"));
    out += `${i + 1} 0 obj\n${o}\nendobj\n`;
  });
  const xref = Buffer.byteLength(out, "latin1");
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${offsets.map((n) => `${String(n).padStart(10, "0")} 00000 n \n`).join("")}`;
  out += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(out, "latin1");
}

const rupees = (n: number) => inr(n).replace("₹", "Rs. ");

function documentFor(file: string): { title: string; lines: string[] } | null {
  const spec = /^voltra-(.+)-spec-sheet\.pdf$/.exec(file);
  if (spec) {
    const m = MODELS.find((x) => x.slug === spec[1]);
    if (!m) return null;
    return {
      title: `${m.name} - Specification sheet`,
      lines: [m.tagline, "", `Certified range (IDC): ${m.range} km`, `Top speed: ${m.topSpeed} km/h`, `Battery: ${m.battery.toFixed(1)} kWh lithium-ion`,
        `Acceleration: ${m.accel.replace("–", "-")}`, `Charging: ${m.charge.replace("–", "-")}`, `Kerb weight: ${m.weight} kg`, `Storage: ${m.boot} L`,
        `Ex-showroom price: ${rupees(m.price)}`, "", "Highlights:", ...m.highlights.map((h) => `  - ${h}`), "", `Colours: ${m.colours.join(", ")}`],
    };
  }
  if (!DOWNLOADS.some((d) => d.file === file)) return null;
  if (file === "voltra-price-list.pdf")
    return { title: "Voltra price list", lines: ["Ex-showroom prices incl. GST", "", ...MODELS.map((m) => `${m.name}: ${rupees(m.price)}`), "", "EV subsidy is applied at the dealership where eligible."] };
  if (file === "voltra-warranty.pdf")
    return { title: "Warranty", lines: ["Battery: 8 years or 80,000 km, 70% capacity guaranteed.", "Vehicle: 3 years or 40,000 km.", "Charger: 2 years.", "", "Doorstep service in 40 cities."] };
  if (file === "voltra-fleet-catalog.pdf")
    return { title: "Voltra Cargo C - Fleet catalog", lines: ["150 kg payload, 60 L storage", "Battery swap in 2 minutes at Volt Swap stations", "Fleet telematics dashboard", "Volume pricing from 10 units"] };
  return { title: "The Voltra range", lines: MODELS.flatMap((m) => [`${m.name} - ${m.tagline}`, `  ${m.range} km range, ${m.topSpeed} km/h, from ${rupees(m.price)}`, ""]) };
}

export async function GET(_req: NextRequest, { params }: { params: Promise<{ slug: string; file: string }> }) {
  const { file } = await params;
  const doc = /^[a-z0-9-]+\.pdf$/.test(file) ? documentFor(file) : null;
  if (!doc) return new Response("Not found", { status: 404, headers: { "content-type": "text/plain; charset=utf-8" } });
  const body = pdf(doc.title, doc.lines);
  return new Response(new Uint8Array(body), {
    status: 200,
    headers: {
      "content-type": "application/pdf",
      "content-disposition": `attachment; filename="${file}"`,
      "content-length": String(body.length),
      "cache-control": "public, max-age=3600",
      "x-content-type-options": "nosniff",
    },
  });
}
