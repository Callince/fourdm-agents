# Building a portable executable

Produces one self-contained file. The target machine needs **no Node, no npm,
no install** — the runtime, the app and the frontend are all inside it.

```
node build/build.mjs
```

That's the whole command. It builds for **the platform you run it on**.

| Run it on | You get |
|---|---|
| macOS | `dist/TheBrain` + `dist/The Brain.app` (~121 MB) |
| Windows | `dist\TheBrain.exe` (~120 MB) |
| Linux | `dist/TheBrain` (~120 MB) |

## Cross-compiling is not possible

A `.exe` runs only on Windows; a Mac binary runs only on macOS. The build works
by injecting the app into **this machine's own Node executable**, so it can only
ever produce a binary for the platform doing the building.

To get a Windows `.exe`, run the command above on a Windows machine that has
Node 22.5+ installed. The build takes about two minutes; Node is needed only to
*build*, never to *run*.

## Where your data lives

Deliberately **outside** the binary, so the executable stays disposable —
replace it with a new build and your memory, keys and connectors survive.

| OS | Path |
|---|---|
| macOS | `~/Library/Application Support/TheBrain` |
| Windows | `%APPDATA%\TheBrain` |
| Linux | `~/.local/share/TheBrain` |

To move an installation to another machine, copy `brain.sqlite` from that folder
onto the new one. To start clean, delete the folder.

## What happens on launch

The binary starts the server on port 4790 and opens your default browser at
`http://localhost:4790`. Set `PORT` to use a different port:

```
PORT=8080 ./TheBrain          # macOS / Linux
set PORT=8080 && TheBrain.exe  # Windows
```

Close the terminal window (or quit the app) to stop it.

## Transporting it to another computer

### macOS

`The Brain.app` is a **folder**, not a file — AirDrop and email will mangle it
unless you zip it first. The build already produces the zip:

```
dist/TheBrain-macOS.zip     (38 MB — compresses well from 121 MB)
```

Send that by AirDrop, USB, Google Drive, WeTransfer, anything. On the other Mac:

1. Unzip (double-click).
2. Drag `The Brain.app` into **Applications** — optional but tidy.
3. **Right-click → Open → Open.** A plain double-click will be blocked.
4. It opens your browser at `http://localhost:4790`.

Step 3 matters. macOS tags anything downloaded or AirDropped with a quarantine
flag, and Gatekeeper blocks unsigned apps carrying it. Right-click → Open is the
approved override and is only needed once. If the Mac is locked down enough that
the option is greyed out, clear the flag from Terminal:

```
xattr -dr com.apple.quarantine "/Applications/The Brain.app"
```

**One hard constraint:** this build is **Apple Silicon only** (M1/M2/M3/M4). It
will not run on an Intel Mac — the build thins Node's universal binary to the
architecture of the machine that built it. For an Intel Mac, run
`node build/build.mjs` on an Intel Mac.

### Windows

There is no `.exe` yet, and one cannot be produced from a Mac. On a Windows PC:

1. Install Node 22.5 or newer from nodejs.org.
2. Copy this whole project folder over.
3. Run `node build/build.mjs`.
4. Take `dist\TheBrain.exe` — that single file is what you distribute.

Node is needed only on the machine doing the *building*. The resulting `.exe`
runs on any Windows PC with nothing installed.

## First run on each OS

**macOS** — unsigned by Apple, so Gatekeeper will block the first launch:
right-click → **Open** → **Open**. Trusted from then on.

**Windows** — SmartScreen shows "Windows protected your PC" on first run:
**More info** → **Run anyway**. Also unsigned.

Both warnings are because the binary has no paid code-signing certificate, not
because anything is wrong with it. Signing requires an Apple Developer account
($99/yr) or a Windows code-signing certificate.

## Notes

- `esbuild` and `postject` are fetched by `npx` at build time only. The app
  itself remains zero-dependency — nothing is installed into the project.
- The macOS build thins the universal Node binary to your architecture first;
  `postject` refuses fat binaries because the SEA sentinel appears once per
  slice. An Apple Silicon build will not run on an Intel Mac, and vice versa.
- `dist/` is build output — safe to delete and regenerate at any time.
