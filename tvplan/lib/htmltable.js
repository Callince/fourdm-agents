'use strict';
// Streaming HTML table extractor.
//
// The Broadcast Seva register is one 312 MB HTML document whose middle ~310 MB
// is a base64 asset blob, and whose live rows sit in the first ~800 KB and the
// last ~800 KB. A DOM parser dies on it and a naive buffer costs 312 MB of RSS,
// so this walks the byte stream and only ever holds the table it is inside.
//
// Two register-specific quirks are handled here rather than downstream:
//   - stale example rows are HTML-commented out inside <tbody>, so comments are
//     stripped before rows are read;
//   - text is UTF-8 that has been decoded as cp1252 and re-encoded, so an en
//     dash arrives as three mangled characters. repairMojibake undoes that when
//     it round-trips cleanly and leaves the string alone when it does not.

function repairMojibake(s) {
  // A C1 control character (U+0080-U+009F) never appears legitimately in this
  // text, so its presence is the tell that UTF-8 bytes were decoded as Latin-1.
  if (!/[\u0080-\u009f]/.test(s)) return s;
  try {
    const fixed = Buffer.from(s, 'latin1').toString('utf8');
    return /\ufffd/.test(fixed) ? s : fixed;
  } catch { return s; }
}

function cellText(html) {
  return repairMojibake(
    html.replace(/<br\s*\/?>/gi, ' ')
      .replace(/<[^>]+>/g, '')
      .replace(/&nbsp;/gi, ' ')
      .replace(/&amp;/gi, '&').replace(/&lt;/gi, '<').replace(/&gt;/gi, '>')
      .replace(/&quot;/gi, '"').replace(/&#39;|&apos;/gi, "'")
      .replace(/&#(\d+);/g, (_, d) => String.fromCharCode(+d))
      .replace(/\s+/g, ' ')
  ).trim();
}

function rowsFrom(tableHtml) {
  const noComments = tableHtml.replace(/<!--[\s\S]*?-->/g, '');
  const out = [];
  for (const m of noComments.matchAll(/<tr[^>]*>([\s\S]*?)<\/tr>/gi)) {
    const cells = [];
    for (const c of m[1].matchAll(/<t[dh][^>]*>([\s\S]*?)<\/t[dh]>/gi)) cells.push(cellText(c[1]));
    if (cells.length) out.push(cells);
  }
  return out;
}

// Feed chunks in; get rows out for each table whose id is wanted.
class TableSink {
  constructor(wantedIds) {
    this.wanted = new Set(wantedIds);
    this.tail = '';
    this.inTable = null;   // { id, buf } — buf === null means "skip this table"
    this.results = new Map();
    this.chars = 0;
  }

  write(chunkStr) {
    this.chars += chunkStr.length;
    let buf = this.tail + chunkStr;
    const KEEP = 16;   // longest tag we must not split: "</table>" plus slack
    for (;;) {
      if (!this.inTable) {
        const m = /<table[^>]*\sid\s*=\s*"([^"]+)"[^>]*>/i.exec(buf);
        if (!m) break;
        const id = m[1];
        buf = buf.slice(m.index + m[0].length);
        this.inTable = { id, buf: (this.wanted.has(id) && !this.results.has(id)) ? '' : null, skipped: '' };
        continue;
      }
      // Search the ACCUMULATED text, not just this chunk. "</table>" arriving as
      // "</tabl" + "e>" is invisible to a per-chunk search, and the table then
      // swallows the rest of the document.
      const acc = (this.inTable.buf !== null ? this.inTable.buf : this.inTable.skipped) + buf;
      const end = acc.search(/<\/table>/i);
      if (end < 0) {
        if (this.inTable.buf !== null) this.inTable.buf = acc;
        // A skipped table keeps only a short overlap, so its bytes are discarded.
        else this.inTable.skipped = acc.slice(-KEEP);
        buf = '';
        break;
      }
      if (this.inTable.buf !== null) this.results.set(this.inTable.id, rowsFrom(acc.slice(0, end)));
      buf = acc.slice(end + 8);
      this.inTable = null;
    }
    this.tail = this.inTable ? '' : (buf.length > KEEP ? buf.slice(-KEEP) : buf);
  }

  done() { return this.wanted.size > 0 && [...this.wanted].every((id) => this.results.has(id)); }
}

module.exports = { TableSink, rowsFrom, cellText, repairMojibake };
