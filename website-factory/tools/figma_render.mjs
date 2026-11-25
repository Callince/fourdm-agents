// Turns the code Figma's MCP server writes for a frame (React + Tailwind) into one static HTML page with its own CSS.
// Usage: node figma_render.mjs <job.json>   where job.json = {"code": "...", "out": "/abs/folder", "width": 1440}
// Writes <out>/page.html and <out>/page.css, and prints {"ok": true} or {"ok": false, "error": "..."}.
import { readFileSync, writeFileSync, mkdirSync, rmSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { execFileSync } from "node:child_process";
import { transformSync } from "esbuild";

const here = dirname(fileURLToPath(import.meta.url));
const job = JSON.parse(readFileSync(process.argv[2], "utf8"));

function fail(error) {
  process.stdout.write(JSON.stringify({ ok: false, error: String(error).slice(0, 400) }));
  process.exit(0);
}

try {
  mkdirSync(job.out, { recursive: true });
  // Imports of anything but React are dropped: Figma's code is self-contained apart from its pictures.
  const code = job.code.replace(/^\s*import\s[^;]*?from\s+["'](?!react)[^"']+["'];?\s*$/gm, "")
    // Figma names a typeface with its style ("Fraunces:Bold"); the weight is set by its own class, so only the family is kept.
    .replace(/font-\[(['"])([^'":\]]+):[^'"\]]*\1/g, "font-[$1$2$1");
  writeFileSync(join(job.out, "code.tsx"), code);
  const js = transformSync(code, { loader: "tsx", format: "esm", jsx: "automatic", target: "es2022" }).code;
  const scratch = join(here, ".render");
  mkdirSync(scratch, { recursive: true });
  const file = join(scratch, `frame-${process.pid}-${Date.now()}.mjs`);
  writeFileSync(file, js);
  let mod;
  try {
    mod = await import(pathToFileURL(file).href);
  } finally {
    rmSync(file, { force: true });
  }
  const React = await import("react");
  const { renderToStaticMarkup } = await import("react-dom/server");
  const parts = Object.values(mod).filter((v) => typeof v === "function");
  const Frame = mod.default || parts[parts.length - 1];
  if (!Frame) fail("no component in the code");
  const body = renderToStaticMarkup(React.createElement(Frame, {}));
  writeFileSync(join(job.out, "page.html"),
    `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=${job.width || 1440}">` +
    `<link rel="stylesheet" href="page.css"><style>html,body{margin:0;padding:0}</style></head><body>${body}</body></html>`);
  const tw = join(here, "node_modules", "tailwindcss", "index.css");
  writeFileSync(join(job.out, "input.css"), `@import ${JSON.stringify(tw)};\n@source ${JSON.stringify(join(job.out, "page.html"))};\n@source ${JSON.stringify(join(job.out, "code.tsx"))};\n`);
  execFileSync(join(here, "node_modules", ".bin", "tailwindcss"), ["-i", join(job.out, "input.css"), "-o", join(job.out, "page.css")], { stdio: "pipe", cwd: job.out });
  process.stdout.write(JSON.stringify({ ok: true }));
} catch (error) {
  fail(error && error.message ? error.message : error);
}
