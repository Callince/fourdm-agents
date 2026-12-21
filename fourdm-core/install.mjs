// Installs @fourdm/core into the calling app (npm runs this from the app's folder: postinstall, predev, prebuild).
// The package ships as TypeScript source; the app's next.config.ts transpiles it (transpilePackages).
// ponytail: stand-in for the Mac's own fourdm-core/install.mjs, which was not in the download. This src/ is the
// v0.10.0 copy found in brand-measurement-manager's node_modules (Mac zip, 2026-12-17). Replace the folder with the
// Mac's real fourdm-core when it arrives.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const dest = path.join(process.cwd(), "node_modules", "@fourdm", "core");
fs.rmSync(dest, { recursive: true, force: true });
fs.mkdirSync(dest, { recursive: true });
fs.copyFileSync(path.join(here, "package.json"), path.join(dest, "package.json"));
fs.cpSync(path.join(here, "src"), path.join(dest, "src"), { recursive: true });
console.log(`@fourdm/core installed into ${path.relative(process.cwd(), dest)}`);
