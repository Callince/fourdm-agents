// Minimal .docx generator (WordprocessingML) from the shared block model.
// blocks: [{type:'title'|'h1'|'h2'|'h3'|'h4'|'p'|'li'|'quote'|'table'|'code'|'image',
//           text?, rows?[[..]], buffer?, width?, height?, caption?}]
//
// Images are JPEGs carried in word/media/. A design document whose options are
// only described in words is half a document, so this exporter grew the one
// extra part it needed.
const { zip, escapeXml: esc } = require('./zip');

const HX = h => String(h || '').replace('#','').toUpperCase().padEnd(6,'0').slice(0,6);

// Default palette, overridden by a brand kit when one is selected.
const DEFAULT_THEME = { primary:'#0B2447', secondary:'#123166', accent:'#2563EB',
  textDark:'#1A1A1A', textMuted:'#5B6B85', surfaceAlt:'#F4F6FB',
  headingFont:'Calibri', bodyFont:'Calibri' };

const styles = t => `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="${esc(t.bodyFont)}" w:hAnsi="${esc(t.bodyFont)}"/><w:sz w:val="22"/><w:color w:val="${HX(t.textDark)}"/></w:rPr></w:rPrDefault>
  <w:pPrDefault><w:pPr><w:spacing w:after="160" w:line="276" w:lineRule="auto"/></w:pPr></w:pPrDefault></w:docDefaults>
  ${[
    ['Title', 56, HX(t.primary), 1],
    ['Heading1', 34, HX(t.primary), 1],
    ['Heading2', 27, HX(t.secondary), 1],
    ['Heading3', 24, HX(t.secondary), 1],
    ['Heading4', 22, HX(t.accent), 1]
  ].map(([id, sz, color, bold]) => `
  <w:style w:type="paragraph" w:styleId="${id}"><w:name w:val="${id}"/>
    <w:pPr><w:spacing w:before="240" w:after="120"/></w:pPr>
    <w:rPr>${bold ? '<w:b/>' : ''}<w:rFonts w:ascii="${esc(t.headingFont)}" w:hAnsi="${esc(t.headingFont)}"/><w:sz w:val="${sz}"/><w:color w:val="${color}"/></w:rPr>
  </w:style>`).join('')}
  <w:style w:type="paragraph" w:styleId="Quote"><w:name w:val="Quote"/>
    <w:pPr><w:ind w:left="720"/><w:pBdr><w:left w:val="single" w:sz="18" w:space="12" w:color="${HX(t.accent)}"/></w:pBdr></w:pPr><w:rPr><w:i/><w:color w:val="${HX(t.textMuted)}"/></w:rPr></w:style>
</w:styles>`;

function para(text, style, opts = {}) {
  const pPr = [];
  if (style) pPr.push(`<w:pStyle w:val="${style}"/>`);
  if (opts.bullet) pPr.push('<w:ind w:left="480" w:hanging="240"/>');
  const rPr = opts.bold ? '<w:rPr><w:b/></w:rPr>' : '';
  const content = (opts.bullet ? '• ' : '') + text;
  return `<w:p>${pPr.length ? `<w:pPr>${pPr.join('')}</w:pPr>` : ''}<w:r>${rPr}<w:t xml:space="preserve">${esc(content)}</w:t></w:r></w:p>`;
}

// The theme has to be passed in: it is not in scope here otherwise, and the
// header fill was hardcoded, so a branded document got a stranger's navy.
function table(rows, t) {
  const cells = rows.map((r, ri) => `<w:tr>${r.map(c => `
    <w:tc><w:tcPr><w:tcW w:w="2400" w:type="dxa"/>${ri === 0 ? `<w:shd w:val="clear" w:fill="${HX(t.primary)}"/>` : ''}</w:tcPr>
    <w:p><w:r>${ri === 0 ? '<w:rPr><w:b/><w:color w:val="FFFFFF"/></w:rPr>' : ''}<w:t xml:space="preserve">${esc(String(c))}</w:t></w:r></w:p></w:tc>`).join('')}</w:tr>`).join('');
  return `<w:tbl><w:tblPr><w:tblBorders>${['top','left','bottom','right','insideH','insideV']
    .map(b => `<w:${b} w:val="single" w:sz="4" w:color="${HX(t.secondary)}"/>`).join('')}</w:tblBorders>
    <w:tblW w:w="0" w:type="auto"/></w:tblPr>${cells}</w:tbl>`;
}

// Code blocks keep their line breaks and indentation — a developer copies these
// straight into an editor, so the whitespace is part of the content.
function code(text) {
  const runs = String(text).split('\n').map((line, i) =>
    `${i ? '<w:br/>' : ''}<w:t xml:space="preserve">${esc(line)}</w:t>`).join('');
  return `<w:p><w:pPr><w:shd w:val="clear" w:fill="F4F6FB"/><w:spacing w:after="120"/></w:pPr>` +
    `<w:r><w:rPr><w:rFonts w:ascii="Courier New" w:hAnsi="Courier New"/><w:sz w:val="17"/></w:rPr>${runs}</w:r></w:p>`;
}

/* One image, as a floating-free inline drawing. EMU: 914400 per inch, and the
   page's text column here is 11906-2400 twips = 6.63in, so anything wider is
   scaled down to fit rather than cropped by Word. */
const EMU_PER_PX = 9525;
const MAX_W_EMU = Math.round(6.6 * 914400);
function drawing(b, id) {
  const wpx = Number(b.width) || 1200, hpx = Number(b.height) || 900;
  let w = wpx * EMU_PER_PX, h = hpx * EMU_PER_PX;
  if (w > MAX_W_EMU) { h = Math.round(h * (MAX_W_EMU / w)); w = MAX_W_EMU; }
  const name = `Preview ${id}`;
  return `<w:p><w:pPr><w:spacing w:after="80"/></w:pPr><w:r><w:drawing>
<wp:inline distT="0" distB="0" distL="0" distR="0" xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing">
<wp:extent cx="${w}" cy="${h}"/><wp:docPr id="${id}" name="${esc(name)}" descr="${esc(b.caption || name)}"/>
<a:graphic xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">
<a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture">
<pic:pic xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture">
<pic:nvPicPr><pic:cNvPr id="${id}" name="${esc(name)}"/><pic:cNvPicPr/></pic:nvPicPr>
<pic:blipFill><a:blip xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" r:embed="rIdImg${id}"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill>
<pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="${w}" cy="${h}"/></a:xfrm>
<a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr>
</pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r></w:p>` +
    (b.caption ? para(b.caption, null, { italic: true }) : '');
}

function render(blocks, t, images) {
  return blocks.map(b => {
    switch (b.type) {
      case 'title': return para(b.text, 'Title');
      case 'h1': return para(b.text, 'Heading1');
      case 'h2': return para(b.text, 'Heading2');
      case 'h3': return para(b.text, 'Heading3');
      case 'h4': return para(b.text, 'Heading4');
      case 'li': return para(b.text, null, { bullet: true });
      case 'quote': return para(b.text, 'Quote');
      case 'table': return table(b.rows || [], t);
      case 'code': return code(b.text || '');
      case 'image': {
        if (!b.buffer || !b.buffer.length) return b.caption ? para(b.caption, null, { italic: true }) : '';
        const id = images.length + 1;
        images.push(b.buffer);
        return drawing(b, id);
      }
      default: return para(b.text || '', null, { bold: b.bold });
    }
  }).join('\n');
}

function docx(blocks, theme) {
  const t = { ...DEFAULT_THEME, ...(theme || {}) };
  const images = [];
  const bodyXml = render(blocks, t, images);
  const document = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
<w:body>${bodyXml}
<w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1200" w:right="1200" w:bottom="1200" w:left="1200"/></w:sectPr>
</w:body></w:document>`;

  return zip([
    { name: '[Content_Types].xml', data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
<Default Extension="xml" ContentType="application/xml"/>
<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
<Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/>
${images.length ? '<Default Extension="jpg" ContentType="image/jpeg"/>' : ''}
</Types>` },
    { name: '_rels/.rels', data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>
</Relationships>` },
    { name: 'word/_rels/document.xml.rels', data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>
${images.map((_, i) => `<Relationship Id="rIdImg${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/image${i + 1}.jpg"/>`).join('')}
</Relationships>` },
    { name: 'word/styles.xml', data: styles(t) },
    { name: 'word/document.xml', data: document },
    ...images.map((buf, i) => ({ name: `word/media/image${i + 1}.jpg`, data: buf }))
  ]);
}

module.exports = { docx };
