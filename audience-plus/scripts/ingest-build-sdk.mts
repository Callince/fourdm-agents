// Minify src/sdk/audience-sdk.js → src/sdk/audience-sdk.min.js (ES2019) and check its size + syntax level.
// Run: node --import tsx scripts/ingest-build-sdk.mts
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { transform } from "esbuild";

const dir = path.join(process.cwd(), "src/sdk");
const src = fs.readFileSync(path.join(dir, "audience-sdk.js"), "utf8");

// ES2019 means no optional chaining / nullish coalescing / numeric separators etc.
const bad = [/\?\.[a-zA-Z_$[(]/, /\?\?/, /\b\d+_\d+\b/, /\?\?=|\|\|=|&&=/].filter((re) => re.test(src.replace(/\/\/.*$/gm, "")));
if (bad.length) throw new Error(`SDK uses syntax newer than ES2019: ${bad.join(", ")}`);

// Wrap in a function so top-level vars minify; BOOT stays a free variable (the server's wrapper defines it).
const wrapped = `(function(){\n${src}\n})()`;
const out = await transform(wrapped, { minify: true, target: "es2019", loader: "js", legalComments: "none" });
const m = /^\(function\(\)\{([\s\S]*)\}\)\(\);?$/.exec(out.code.trim());
if (!m) throw new Error("Unexpected minifier output shape");
const code = m[1];
if (!/\bBOOT\b/.test(code)) throw new Error("BOOT reference lost in minification");
fs.writeFileSync(path.join(dir, "audience-sdk.min.js"), code + "\n");
console.log(`audience-sdk.js ${src.length} B → min ${code.length} B (gzip ${zlib.gzipSync(code).length} B)`);
