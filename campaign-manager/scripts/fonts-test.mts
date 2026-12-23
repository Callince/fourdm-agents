// The app's fonts are bundled, so a build never depends on reaching Google Fonts. No network, no database.
//   bash scripts/fixer-test.sh scripts/fonts-test.mts
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { transform } from "lightningcss";

let n = 0;
const ok = (m: string) => { n++; console.log("  ✓", m); };

const layout = fs.readFileSync("src/app/layout.tsx", "utf8");
assert.ok(!/next\/font\/google/.test(layout), "the layout must not fetch Google fonts at build time");
assert.ok(layout.includes(`import "./fonts.css"`));
ok("the root layout loads the bundled font stylesheet, not next/font/google");

// Parsed by the same CSS engine the build uses; every referenced file must exist next to the stylesheet.
const out = transform({ filename: "fonts.css", code: fs.readFileSync("src/app/fonts.css"), analyzeDependencies: true, errorRecovery: false });
const urls = (out.dependencies ?? []).filter((d) => d.type === "url").map((d) => (d as { url: string }).url);
const css = out.code.toString();
assert.equal(out.warnings.length, 0, JSON.stringify(out.warnings));
assert.equal(urls.length, 12);
for (const u of urls) assert.ok(fs.existsSync(path.join("src/app", u)) && fs.statSync(path.join("src/app", u)).size > 1000, `missing font file ${u}`);
ok(`the stylesheet parses cleanly and all ${urls.length} font files it names are present`);

for (const fam of ["Bricolage Grotesque", "Mona Sans", "Geist Mono"]) assert.ok(new RegExp(`font-family:\\s*"?${fam}"?\\s*;`).test(css), fam);
for (const v of ["--font-display-face", "--font-body", "--font-mono-face"]) assert.ok(css.includes(v), v);
assert.ok(/U\+20AD-20C4/i.test(css), "the rupee sign (U+20B9) is covered by the latin-ext files");
const globals = fs.readFileSync("src/app/globals.css", "utf8");
for (const v of ["var(--font-display-face)", "var(--font-body)", "var(--font-mono-face)"]) assert.ok(globals.includes(v), `globals.css still builds its stacks from ${v}`);
ok("display, body and mono faces and the variables globals.css uses are all defined; ₹ is covered");

console.log(`\nFONTS OK — ${n} checks`);
