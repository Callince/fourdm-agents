/**
 * Reads a large JSON answer a piece at a time instead of in one go.
 *
 * A week of Search Console rows arrives as one 200 MB body shaped `{"data":[{…},{…},…]}` (older: a bare
 * `[{…},…]`). Parsing that in one call holds the server's only thread for five or six seconds, and nothing else
 * can be answered meanwhile. This scanner is fed the body as it comes off the network: it cuts out each row object
 * of the data array and parses the rows a few hundred at a time, so the caller can let other requests through
 * between pieces. Everything that is not a row (an error, a code, details) is kept and parsed at the end as the
 * envelope, with the data array left empty.
 *
 * No dependency on the server — the test imports it directly.
 */
export class RowStream {
  readonly rows: Record<string, unknown>[] = [];
  /** A row that could not be parsed: the body was damaged. */
  bad = false;
  private env = "";
  private carry = "";
  private pend: string[] = [];
  private depth = 0;
  private inStr = false;
  private esc = false;
  private inData = false;
  private seen = false;
  private inRow = false;
  private rowDepth = -1;
  private strAt = -1;
  private cand = false;
  private armed = false;

  push(chunk: string) {
    const n = chunk.length;
    let i = 0;
    let bs = -2; // next backslash at or after i; -2 = not looked up yet, -1 = none left
    let envFrom = this.inData ? -1 : 0;
    let rowFrom = this.inRow ? 0 : -1;
    const flush = (to: number) => {
      if (envFrom >= 0) {
        this.env += chunk.slice(envFrom, to);
        envFrom = to;
      }
    };
    while (i < n) {
      if (this.inStr) {
        if (this.esc) {
          this.esc = false;
          i++;
          continue;
        }
        const q = chunk.indexOf('"', i);
        if (bs !== -1 && bs < i) bs = chunk.indexOf("\\", i);
        if (bs !== -1 && (q === -1 || bs < q)) {
          this.esc = true;
          i = bs + 1;
          continue;
        }
        if (q === -1) {
          i = n;
          break;
        }
        this.inStr = false;
        i = q + 1;
        if (!this.inData && this.depth === 1 && this.strAt >= 0) {
          flush(i);
          this.cand = this.env.slice(this.strAt) === '"data"';
          this.strAt = -1;
        }
        continue;
      }
      const c = chunk.charCodeAt(i);
      if (c === 34) {
        if (!this.inData && this.depth === 1) {
          flush(i);
          this.strAt = this.env.length;
          this.armed = false;
        }
        this.inStr = true;
        i++;
        continue;
      }
      if (c === 123 || c === 91) {
        if (!this.inData) {
          if (c === 91 && !this.seen && (this.depth === 0 || (this.depth === 1 && this.armed))) {
            flush(i + 1);
            envFrom = -1;
            this.inData = true;
            this.seen = true;
            this.rowDepth = this.depth + 1;
          }
          this.armed = false;
          this.cand = false;
        } else if (c === 123 && this.depth === this.rowDepth) {
          rowFrom = i;
          this.inRow = true;
        }
        this.depth++;
        i++;
        continue;
      }
      if (c === 125 || c === 93) {
        this.depth--;
        if (this.inData) {
          if (this.inRow && c === 125 && this.depth === this.rowDepth) {
            this.pend.push(this.carry + chunk.slice(rowFrom, i + 1));
            this.carry = "";
            rowFrom = -1;
            this.inRow = false;
          } else if (c === 93 && this.depth === this.rowDepth - 1) {
            this.inData = false;
            envFrom = i;
          }
        }
        i++;
        continue;
      }
      if (!this.inData && this.depth === 1 && c > 32) {
        if (c === 58) this.armed = this.cand;
        else this.armed = false;
        this.cand = false;
      }
      i++;
    }
    if (envFrom >= 0) this.env += chunk.slice(envFrom);
    if (this.inRow) this.carry += chunk.slice(rowFrom < 0 ? 0 : rowFrom);
    if (this.pend.length >= 500) this.drain();
  }

  private drain() {
    if (!this.pend.length) return;
    try {
      const part = JSON.parse(`[${this.pend.join(",")}]`) as Record<string, unknown>[];
      for (let k = 0; k < part.length; k++) this.rows.push(part[k]);
    } catch {
      this.bad = true;
    }
    this.pend = [];
  }

  /** The envelope (the answer without its rows), or null when the body is not complete, valid JSON. */
  end(): unknown {
    this.drain();
    if (this.bad || this.inStr || this.inRow || this.depth !== 0) return null;
    try {
      return JSON.parse(this.env);
    } catch {
      return null;
    }
  }
}
