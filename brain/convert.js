// The Brain — deliverable conversion.
//
// Turns the finished work into a real .docx / .pdf / .pptx / .xlsx file.
//
// The division of labour matters and is not cosmetic. A language model cannot
// emit a valid Office file — those are ZIP archives of XML with checksums and
// cross-referenced part relationships, and any attempt to "write a .pptx"
// directly produces a corrupt file. So:
//
//   Claude Opus 4.8   restructures the prose into a document model — deciding
//                     what becomes a slide, a heading, a bullet, a table row.
//                     That is genuine editorial judgement and it is what the
//                     model is actually good at.
//
//   exporters/        deterministically writes that model into the binary
//                     format. No model involvement, so the file is always valid.
const cortex = require('./cortex');
const { exportDocument } = require('./exporters');
const brand = require('./brand');

// The user asked for Opus 4.8 specifically, so this is pinned rather than
// following whatever the prefrontal region happens to be set to.
const CONVERT_MODEL = 'claude-opus-4-8';

const FORMATS = {
  docx: {
    label: 'Word document',
    guidance:
      'Produce a well-structured document. Use `title` once at the top, `h1` for major sections, ' +
      '`h2`/`h3` for subsections, `p` for prose, `li` for bullet points, `quote` for a pulled-out ' +
      'statement, and `table` where the content is genuinely tabular. Keep the full substance of ' +
      'the source — this is a formatting pass, not a summary.'
  },
  pdf: {
    label: 'PDF',
    guidance:
      'Produce a clean printable document. Use `title` once, `h1`/`h2` for sections, `p` for prose ' +
      'and `li` for bullets. Favour shorter paragraphs than you would for screen reading, since ' +
      'this will be printed. Keep the full substance of the source.'
  },
  pptx: {
    label: 'PowerPoint deck',
    guidance:
      'Produce a presentation. Every `h1` starts a new slide and becomes its title, so use `h1` ' +
      'deliberately — one per idea. Under each, use `li` bullets: at most 5 per slide, each a ' +
      'single line, phrased for speaking to rather than reading. Open with a `title` block as the ' +
      'cover slide. Lead each slide with its conclusion, not its build-up. Push detail into fewer ' +
      'words — a deck is not a document, so compress prose into points rather than pasting it.'
  },
  xlsx: {
    label: 'Excel workbook',
    guidance:
      'Produce a spreadsheet. Return `sheets` INSTEAD OF `blocks`: an array of ' +
      '[sheetName, rows] pairs where rows is an array of arrays of cell values. The first row of ' +
      'each sheet must be its header. Extract every number, metric, timeline, budget line, owner ' +
      'and comparison in the source into proper columns. If the source is mostly prose, build the ' +
      'most useful table it supports — e.g. recommendation / rationale / owner / effort / impact — ' +
      'rather than dumping paragraphs into one column.'
  }
};

const SCHEMA =
  'Return STRICT JSON and nothing else — no prose, no markdown fence.\n\n' +
  '{\n' +
  '  "title": "file title, also used for the filename",\n' +
  '  "blocks": [\n' +
  '    {"type":"title|h1|h2|h3|h4|p|li|quote", "text":"..."},\n' +
  '    {"type":"table", "rows":[["header","header"],["cell","cell"]]}\n' +
  '  ],\n' +
  '  "sheets": [["Sheet name", [["header","header"],["cell","cell"]]]]\n' +
  '}\n\n' +
  'Use "blocks" for docx/pdf/pptx. Use "sheets" for xlsx. Do not include both.';

const safeName = s => String(s || 'The Brain output')
  .replace(/[^\w\s.-]/g, '').replace(/\s+/g, '-').replace(/-+/g, '-').slice(0, 70) || 'output';

async function convert({ content, format, brandKitId = null, onProgress = () => {} }) {
  const spec = FORMATS[format];
  if (!spec) throw new Error(`Unsupported format: ${format}`);
  if (!content || !content.trim()) throw new Error('There is no work to convert yet — run Execute first.');

  // A brand kit turns a generic export into a client-branded document: its
  // palette and typography drive the theme, and Opus is told to design for it.
  const kit = brandKitId ? brand.get(brandKitId) : null;
  const brandBrief = kit ? (
    `\n\n=== BRAND DESIGN SYSTEM (${kit.name}) ===\n` +
    `This document is for ${kit.name}. Design it to their identity:\n` +
    `- Primary ${kit.theme.primary}, secondary ${kit.theme.secondary}, accent ${kit.theme.accent}\n` +
    `- Headings in ${kit.theme.headingFont}, body in ${kit.theme.bodyFont}\n` +
    (kit.theme.rationale ? `- Brand read: ${kit.theme.rationale}\n` : '') +
    `Colour and type are applied automatically — your job is the STRUCTURE that suits a ` +
    `corporate deliverable for this brand: a cover, clear section breaks, an executive summary ` +
    `where the content warrants one, and headings written as statements rather than labels.`
  ) : '';

  onProgress(15, `Restructuring for ${spec.label} — Claude Opus 4.8${kit ? ` · ${kit.name} brand` : ''}`);

  const out = await cortex.fire('prefrontal',
    `Convert the work below into a ${spec.label}.\n\n` +
    `=== FORMAT GUIDANCE ===\n${spec.guidance}\n\n` +
    `=== OUTPUT SCHEMA ===\n${SCHEMA}\n\n` +
    brandBrief + `\n\n=== THE WORK ===\n${content}`,
    {
      modelOverride: CONVERT_MODEL,
      maxTokens: 16000,
      systemOverride:
        'You are a document architect. You are given finished written work and a target format, ' +
        'and you restructure it into that format\'s natural shape. You do not rewrite the ' +
        'substance, invent content, or add commentary — you decide what becomes a heading, a ' +
        'slide, a bullet, a table row, and you preserve the author\'s meaning and voice exactly. ' +
        'Output raw JSON only.'
    });

  if (!out.text) throw new Error(out.error || 'The conversion model returned nothing.');

  const doc = cortex.parseJSON(out.text);
  if (!doc) throw new Error('Could not parse the document structure the model returned.');

  const blocks = Array.isArray(doc.blocks) ? doc.blocks : [];
  const sheets = Array.isArray(doc.sheets) ? doc.sheets : null;
  if (!blocks.length && !sheets) throw new Error('The model returned an empty document.');

  onProgress(75, `Writing the ${format} file`);
  const title = doc.title || 'The Brain output';
  const { buffer, mime } = exportDocument(format, { blocks, sheets, title, theme: kit?.theme || null });

  onProgress(100, 'Done');
  return {
    buffer, mime,
    filename: `${safeName(title)}.${format}`,
    bytes: buffer.length,
    model: out.model, brandKit: kit?.name || null,
    structure: sheets
      ? `${sheets.length} sheet${sheets.length === 1 ? '' : 's'}, ${sheets.reduce((n, s) => n + (s[1]?.length || 0), 0)} rows`
      : `${blocks.length} blocks` +
        (format === 'pptx' ? `, ${blocks.filter(b => /^(title|h1)$/.test(b.type)).length} slides` : '')
  };
}

module.exports = { convert, FORMATS };
