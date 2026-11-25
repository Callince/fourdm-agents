'use strict';
// Minimal ZIP reader over zlib. XLSX is a ZIP of XML parts, and pulling in a
// dependency for that would be the only dependency in the app.
const zlib = require('node:zlib');

function findEOCD(buf) {
  const max = Math.min(buf.length, 66000);
  for (let i = buf.length - 22; i >= buf.length - max && i >= 0; i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) return i;
  }
  return -1;
}

function entries(buf) {
  const eocd = findEOCD(buf);
  if (eocd < 0) throw new Error('not a zip file (no end-of-central-directory record)');
  const count = buf.readUInt16LE(eocd + 10);
  let off = buf.readUInt32LE(eocd + 16);
  const out = new Map();
  for (let i = 0; i < count; i++) {
    if (buf.readUInt32LE(off) !== 0x02014b50) break;
    const method = buf.readUInt16LE(off + 10);
    const csize = buf.readUInt32LE(off + 20);
    const usize = buf.readUInt32LE(off + 24);
    const nlen = buf.readUInt16LE(off + 28);
    const elen = buf.readUInt16LE(off + 30);
    const clen = buf.readUInt16LE(off + 32);
    const lho = buf.readUInt32LE(off + 42);
    const name = buf.toString('utf8', off + 46, off + 46 + nlen);
    out.set(name, { method, csize, usize, lho });
    off += 46 + nlen + elen + clen;
  }
  return out;
}

function read(buf, name) {
  const map = name instanceof Map ? name : entries(buf);
  const e = map instanceof Map ? map.get(arguments[1]) : map;
  return e;
}

function extract(buf, name, dir) {
  const map = dir || entries(buf);
  const e = map.get(name);
  if (!e) return null;
  // Local header length is variable; read it rather than trusting the central one.
  const nlen = buf.readUInt16LE(e.lho + 26);
  const elen = buf.readUInt16LE(e.lho + 28);
  const start = e.lho + 30 + nlen + elen;
  const raw = buf.subarray(start, start + e.csize);
  if (e.method === 0) return raw;
  if (e.method === 8) return zlib.inflateRawSync(raw);
  throw new Error('unsupported zip compression method ' + e.method);
}

module.exports = { entries, extract };
