/**
 * S2 static preview: bundles the three agent views with the app's real stylesheet into ONE html file, so they can be
 * looked at without starting the app (no server, no database).
 *   node --import tsx scripts/s2-preview.mts <dir with *.out.json from s2-dump.mts>   → <dir>/s2-preview.html  (?dark for dark mode)
 */
import fs from "node:fs";
import path from "node:path";
import { build } from "esbuild";
import postcss from "postcss";
import tailwind from "@tailwindcss/postcss";

const dir = process.argv[2];
if (!dir) throw new Error("usage: s2-preview.mts <dir>");
const root = process.cwd();
const data = Object.fromEntries(["past", "budget", "benchmarks"].map((k) => [k, JSON.parse(fs.readFileSync(path.join(dir, `${k}.out.json`), "utf8"))]));
const entry = `
import * as React from "react";
import { createRoot } from "react-dom/client";
import Past from "@/components/agents/past";
import Budget from "@/components/agents/budget";
import Benchmarks from "@/components/agents/benchmarks";
const D = window.__S2__;
const which = new URLSearchParams(location.search).get("v");
const all = [["Past campaigns", Past, D.past], ["Budget", Budget, D.budget], ["Cost benchmarks", Benchmarks, D.benchmarks]];
function App() {
  return <div className="mx-auto max-w-6xl space-y-10 p-4 sm:p-8">{all.filter((_, i) => !which || String(i) === which).map(([t, V, o]) => (
    <section key={t}><h1 className="mb-4 font-display text-2xl font-bold">{t}</h1><V output={o} campaignId="00000000-0000-0000-0000-000000000000" /></section>))}</div>;
}
if (location.search.includes("dark")) document.documentElement.classList.add("dark");
createRoot(document.getElementById("root")).render(<App />);
`;
const js = await build({
  stdin: { contents: entry, resolveDir: root, loader: "tsx", sourcefile: "s2-preview-entry.tsx" },
  bundle: true, write: false, format: "iife", platform: "browser", minify: true, jsx: "automatic", tsconfig: path.join(root, "tsconfig.json"),
  define: { "process.env.NODE_ENV": '"production"' }, logLevel: "error",
});
const cssFile = path.join(root, "src/app/globals.css");
const css = await postcss([tailwind()]).process(fs.readFileSync(cssFile, "utf8"), { from: cssFile });
const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>S2 agent views — preview</title><style>${css.css}</style></head>
<body class="bg-background text-foreground"><div id="root"></div><script>window.__S2__=${JSON.stringify(data).replace(/</g, "\\u003c")}</script><script>${js.outputFiles[0].text.replace(/<\/script/g, "<\\/script")}</script></body></html>`;
fs.writeFileSync(path.join(dir, "s2-preview.html"), html);
console.log(`wrote ${path.join(dir, "s2-preview.html")} (${Math.round(html.length / 1024)} KB)`);
