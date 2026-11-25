# Aesthetic+ — setting it up from this folder

Requirements: macOS on Apple Silicon (or Linux), **Node 22.5+**, **Python 3.10+ (native arm64 on a Mac —
python.org's universal2 build, not an Intel/Rosetta one)** and **Google Chrome**.
There are no npm packages: the server uses only Node's standard library.

```bash
cd aesthetic
python3 -m venv .venv
.venv/bin/pip install -r requirements.txt
node --max-http-header-size=262144 server.js      # http://localhost:4970
```

Then open **Settings** in the app and add an **OpenRouter** key (all open-weight agents) and, for the
Visual Director, Build Engineer and any agent you switch to Claude, an **Anthropic** key.
Keys are stored in `data/aesthetic.sqlite`, which this package deliberately does not include.

Run it as an always-on background service (macOS launchd, port 4970):

```bash
./service.sh install     # writes ~/Library/LaunchAgents/com.fourdm.aesthetic.plist from launchd/ and starts it
./service.sh restart     # after changing the code — check nothing is running first (Visualiser / /api/health "running")
./service.sh status
./service.sh logs
```

Tests: `npm test` (unit, server and the Chrome harness; no model calls are made).

Not in this package: `data/` (studies, measurements, API keys), `.venv/` (rebuild it as above) and
`websites_devp/` (websites the app generated for clients). See README.md for how the app works.
