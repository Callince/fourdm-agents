// Reads a Figma design file saved from Figma ("Save local copy", .fig) without any Figma API.
// Usage: node figfile.mjs <canvas.fig> <out.json>
// canvas.fig = "fig-kiwi" prelude, uint32 version, then [uint32 length, bytes] chunks: the schema, then the message.
// Each chunk is zlib, raw deflate or zstd compressed. The schema is Figma's own, carried inside the file, so nothing
// about the layout of the data is guessed: it is decoded exactly as Figma wrote it. Vector paths are turned into SVG
// path text; byte fields become hex (picture hashes) or are dropped.
import { readFileSync, writeFileSync } from "node:fs";
import zlib from "node:zlib";

function inflate(bytes) {
  const b = Buffer.from(bytes);
  if (b[0] === 0x28 && b[1] === 0xb5 && b[2] === 0x2f && b[3] === 0xfd) return zlib.zstdDecompressSync(b);
  if (b[0] === 0x78) return zlib.inflateSync(b);
  try { return zlib.inflateRawSync(b); } catch { return b; }
}

class Reader {
  constructor(bytes) { this.b = bytes; this.i = 0; this.view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength); }
  byte() { if (this.i >= this.b.length) throw new Error("read past the end"); return this.b[this.i++]; }
  bool() { return this.byte() !== 0; }
  uint() { let v = 0, s = 0, c; do { c = this.byte(); v |= (c & 127) << s; s += 7; } while (c & 128 && s < 35); return v >>> 0; }
  int() { const v = this.uint(); return v & 1 ? ~(v >>> 1) : v >>> 1; }
  float() {
    const first = this.byte();
    if (first === 0) return 0;
    if (this.i + 3 > this.b.length) throw new Error("read past the end");
    let bits = first | (this.b[this.i] << 8) | (this.b[this.i + 1] << 16) | (this.b[this.i + 2] << 24);
    this.i += 3;
    bits = (bits << 23) | (bits >>> 9);
    const v = new DataView(new ArrayBuffer(4)); v.setInt32(0, bits); return v.getFloat32(0);
  }
  string() { const start = this.i; while (this.byte() !== 0); return Buffer.from(this.b.subarray(start, this.i - 1)).toString("utf8"); }
  bytes() { const n = this.uint(); const out = this.b.subarray(this.i, this.i + n); this.i += n; return out; }
  uint64() { let v = 0n, s = 0n, c; do { c = this.byte(); v |= BigInt(c & 127) << s; s += 7n; } while (c & 128 && s < 70n); return v; }
  int64() { const v = this.uint64(); return Number(v & 1n ? ~(v >> 1n) : v >> 1n); }
}

const BUILTIN = ["bool", "byte", "int", "uint", "float", "string", "int64", "uint64"];
const KINDS = ["ENUM", "STRUCT", "MESSAGE"];

function readSchema(bytes) {
  const r = new Reader(bytes);
  const defs = [];
  const count = r.uint();
  for (let d = 0; d < count; d++) {
    const name = r.string(), kind = KINDS[r.byte()], n = r.uint(), fields = [];
    for (let f = 0; f < n; f++) {
      const fname = r.string(), type = r.int(), isArray = r.byte() !== 0, value = r.uint();
      fields.push({ name: fname, type, isArray, value });
    }
    defs.push({ name, kind, fields });
  }
  for (const d of defs) for (const f of d.fields) f.typeName = f.type < 0 ? BUILTIN[~f.type] : defs[f.type].name;
  return Object.fromEntries(defs.map((d) => [d.name, { ...d, byValue: Object.fromEntries(d.fields.map((f) => [f.value, f])) }]));
}

function decode(schema, typeName, r) {
  const one = (f) => {
    switch (f.typeName) {
      case "bool": return r.bool();
      case "byte": return r.byte();
      case "int": return r.int();
      case "uint": return r.uint();
      case "float": return r.float();
      case "string": return r.string();
      case "int64": return r.int64();
      case "uint64": return Number(r.uint64());
      default: {
        const d = schema[f.typeName];
        if (d.kind === "ENUM") { const v = r.uint(); return d.byValue[v]?.name ?? v; }
        return decode(schema, f.typeName, r);
      }
    }
  };
  const field = (f) => {
    if (!f.isArray) return one(f);
    if (f.typeName === "byte") return r.bytes();
    const n = r.uint(), out = new Array(n);
    for (let k = 0; k < n; k++) out[k] = one(f);
    return out;
  };
  const d = schema[typeName];
  const out = {};
  if (d.kind === "STRUCT") { for (const f of d.fields) out[f.name] = field(f); return out; }
  for (;;) {
    const id = r.uint();
    if (id === 0) return out;
    const f = d.byValue[id];
    if (!f) throw new Error(`unknown field ${id} in ${typeName}`);
    out[f.name] = field(f);
  }
}

// Figma's path command blobs: a command byte, then float32 (little-endian) coordinates.
function path(bytes) {
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let i = 0, out = [];
  const f = () => { const x = v.getFloat32(i, true); i += 4; return Math.round(x * 1000) / 1000; };
  const take = { 1: ["M", 2], 2: ["L", 2], 3: ["Q", 4], 4: ["C", 6] };
  while (i < bytes.length) {
    const c = bytes[i++];
    if (c === 0) { out.push("Z"); continue; }
    const t = take[c];
    if (!t || i + t[1] * 4 > bytes.length) return null;
    const nums = [];
    for (let k = 0; k < t[1]; k++) nums.push(f());
    out.push(t[0] + nums.join(" "));
  }
  while (out[0] === "Z") out.shift();  // blobs open with a close step; a path must start with a move, or browsers drop it
  return out.join(" ");
}

const hex = (u) => Buffer.from(u).toString("hex");

function plain(value, key) {
  if (value instanceof Uint8Array) return key === "hash" || key === "thumbnailHash" ? hex(value) : undefined;
  if (Array.isArray(value)) return value.map((v) => plain(v, key));
  if (value && typeof value === "object") {
    const o = {};
    for (const [k, v] of Object.entries(value)) { const p = plain(v, k); if (p !== undefined) o[k] = p; }
    return o;
  }
  return value;
}

try {
  const raw = readFileSync(process.argv[2]);
  const prelude = raw.subarray(0, 8).toString("latin1");
  if (prelude !== "fig-kiwi") throw new Error(prelude.startsWith("fig-") ? "That is a FigJam board or a slide deck, not a website design." : "That is not a Figma design file (.fig).");
  const version = raw.readUInt32LE(8);
  const chunks = [];
  for (let at = 12; at + 4 <= raw.length;) { const n = raw.readUInt32LE(at); chunks.push(raw.subarray(at + 4, at + 4 + n)); at += 4 + n; }
  if (chunks.length < 2) throw new Error("The file holds no design data.");
  const schema = readSchema(new Uint8Array(inflate(chunks[0])));
  const message = decode(schema, "Message", new Reader(new Uint8Array(inflate(chunks[1]))));
  const blobs = (message.blobs || []).map((b) => { try { return path(b.bytes); } catch { return null; } });
  const nodes = (message.nodeChanges || []).map((n) => plain(n));
  writeFileSync(process.argv[3], JSON.stringify({ ok: true, version, nodes, paths: blobs }));
  process.stdout.write(JSON.stringify({ ok: true, version, nodes: nodes.length }));
} catch (error) {
  process.stdout.write(JSON.stringify({ ok: false, error: String(error && error.message || error).slice(0, 300) }));
}
