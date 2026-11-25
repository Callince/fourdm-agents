#!/usr/bin/env node
/* ============================================================================
   The Brain — portable build
   ----------------------------------------------------------------------------
   Produces one self-contained executable for the platform it is run on:

     macOS    dist/TheBrain          (+ dist/The Brain.app wrapper)
     Windows  dist\TheBrain.exe
     Linux    dist/TheBrain

   The result needs no Node, no npm install and no runtime dependencies — the
   Node runtime, the app, and every static file are inside the one file.

   Run it on the platform you want to target:  node build/build.mjs
   (Cross-compiling is not supported — the binary is built by injecting into
   this machine's own Node executable.)
   ========================================================================= */
import { execFileSync, execSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DIST = path.join(ROOT, 'dist');
const WORK = path.join(ROOT, 'build', '.work');
const IS_WIN = process.platform === 'win32';
const IS_MAC = process.platform === 'darwin';
const EXE = IS_WIN ? 'TheBrain.exe' : 'TheBrain';

const say = m => console.log(`  ${m}`);
const step = m => console.log(`\n▸ ${m}`);

fs.rmSync(WORK, { recursive: true, force: true });
fs.mkdirSync(WORK, { recursive: true });
fs.mkdirSync(DIST, { recursive: true });

/* -- 1. bundle every module into one file -------------------------------- */
// SEA takes a single entry script, so the nine CommonJS modules are bundled
// first. Node built-ins stay external — they resolve from inside the runtime.
step('Bundling application');
const bundle = path.join(WORK, 'bundle.cjs');
execSync(
  `npx --yes esbuild "${path.join(ROOT, 'server.js')}" ` +
  `--bundle --platform=node --format=cjs --target=node22 ` +
  `--external:node:* --outfile="${bundle}" --log-level=warning`,
  { stdio: 'inherit', cwd: ROOT }
);
say(`bundle: ${(fs.statSync(bundle).size / 1024).toFixed(0)} KB`);

/* -- 2. embed the static frontend ---------------------------------------- */
step('Embedding static assets');
const assets = {};
for (const f of fs.readdirSync(path.join(ROOT, 'public'))) {
  assets[f] = path.join(ROOT, 'public', f);
  say(`+ ${f}`);
}

const seaConfig = path.join(WORK, 'sea-config.json');
fs.writeFileSync(seaConfig, JSON.stringify({
  main: bundle,
  output: path.join(WORK, 'sea-prep.blob'),
  disableExperimentalSEAWarning: true,
  useSnapshot: false,
  useCodeCache: false,          // code cache is arch-specific; off for portability
  assets
}, null, 2));

/* -- 3. generate the SEA blob -------------------------------------------- */
step('Generating executable blob');
execFileSync(process.execPath, ['--experimental-sea-config', seaConfig], { stdio: 'inherit' });

/* -- 4. copy the Node runtime -------------------------------------------- */
// macOS ships a universal (fat) binary; postject refuses it because the SEA
// sentinel appears once per architecture slice. Thin it to this machine's arch.
step('Preparing runtime');
const out = path.join(DIST, EXE);
fs.rmSync(out, { force: true });

if (IS_MAC) {
  const arch = os.arch() === 'arm64' ? 'arm64' : 'x86_64';
  try {
    execSync(`lipo -thin ${arch} "${process.execPath}" -output "${out}"`, { stdio: 'pipe' });
    say(`thinned universal runtime to ${arch}`);
  } catch {
    fs.copyFileSync(process.execPath, out);   // already single-arch
    say(`runtime is already single-arch (${arch})`);
  }
  try { execSync(`codesign --remove-signature "${out}"`, { stdio: 'pipe' }); } catch {}
} else {
  fs.copyFileSync(process.execPath, out);
}
fs.chmodSync(out, 0o755);

/* -- 5. inject ------------------------------------------------------------ */
step('Injecting application into runtime');
const inject = [
  'postject', `"${out}"`, 'NODE_SEA_BLOB', `"${path.join(WORK, 'sea-prep.blob')}"`,
  '--sentinel-fuse', 'NODE_SEA_FUSE_fce680ab2cc467b6e072b8b5df1996b2'
];
if (IS_MAC) inject.push('--macho-segment-name', 'NODE_SEA');
execSync(`npx --yes ${inject.join(' ')}`, { stdio: 'inherit' });

// An ad-hoc signature is required on Apple Silicon or the OS kills the process.
if (IS_MAC) {
  try { execSync(`codesign --sign - "${out}"`, { stdio: 'pipe' }); say('ad-hoc signed'); }
  catch { say('WARNING: could not sign — macOS may refuse to run it'); }
}

/* -- 6. macOS .app wrapper ------------------------------------------------ */
// A bare binary opens a Terminal window when double-clicked. A minimal .app
// bundle makes it behave like an application instead.
if (IS_MAC) {
  step('Building .app wrapper');
  const app = path.join(DIST, 'The Brain.app');
  fs.rmSync(app, { recursive: true, force: true });
  const macos = path.join(app, 'Contents', 'MacOS');
  fs.mkdirSync(macos, { recursive: true });
  fs.copyFileSync(out, path.join(macos, 'TheBrain'));
  fs.chmodSync(path.join(macos, 'TheBrain'), 0o755);
  // Deliberately NOT LSUIElement: the app must appear in the Dock so there is an
  // obvious way to quit a running server without opening Activity Monitor.
  fs.writeFileSync(path.join(app, 'Contents', 'Info.plist'),
`<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>CFBundleName</key><string>The Brain</string>
  <key>CFBundleDisplayName</key><string>The Brain</string>
  <key>CFBundleIdentifier</key><string>com.fourdm.thebrain</string>
  <key>CFBundleExecutable</key><string>TheBrain</string>
  <key>CFBundlePackageType</key><string>APPL</string>
  <key>CFBundleShortVersionString</key><string>1.0.0</string>
  <key>LSMinimumSystemVersion</key><string>11.0</string>
</dict></plist>`);
  try { execSync(`codesign --force --deep --sign - "${app}"`, { stdio: 'pipe' }); } catch {}
  say('dist/The Brain.app');
}

/* -- done ----------------------------------------------------------------- */
fs.rmSync(WORK, { recursive: true, force: true });
const mb = (fs.statSync(out).size / 1048576).toFixed(0);
console.log(`\n✓ Built dist/${EXE}  (${mb} MB)\n`);
console.log(`  Runs with no Node installed. Copy it anywhere.`);
console.log(`  Data is stored per-user, outside the binary:`);
console.log(`    macOS    ~/Library/Application Support/TheBrain`);
console.log(`    Windows  %APPDATA%\\TheBrain`);
console.log(`    Linux    ~/.local/share/TheBrain\n`);
