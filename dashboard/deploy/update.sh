#!/usr/bin/env bash
# Deploy the latest code from GitHub. Run as root on the server:
#   /home/fourdm/AIAgents/dashboard/deploy/update.sh
# Pulls main, then touches ONLY what changed: reinstalls packages if package/requirements files changed,
# rebuilds changed Next.js apps, restarts changed apps. Untouched apps keep running throughout.
# Data, .env files and installed packages are not in git, so a pull never changes them.
set -euo pipefail
R=/home/fourdm/AIAgents; cd "$R"
as() { sudo -u fourdm -H "$@"; }

old=$(as git rev-parse HEAD)
as git pull --ff-only --quiet
new=$(as git rev-parse HEAD)
if [ "$old" = "$new" ]; then echo "Already up to date ($(as git log --oneline -1))."; exit 0; fi
echo "Updating ${old:0:7} -> ${new:0:7}:"; as git log --oneline "$old..$new" | sed 's/^/  /'
changed=$(as git diff --name-only "$old" "$new")

# app folder -> port, from the dashboard's own list (so a new app needs no edit here)
port() { as /usr/local/bin/node -e 'const p=require("path");const a=require(p.resolve("dashboard/server.js")).APPS.find(x=>p.basename(x.dir)===process.argv[1]);process.stdout.write(a?String(a.port):"")' "$1" 2>/dev/null || true; }

restarted=() dash=0
for a in $(echo "$changed" | cut -d/ -f1 | sort -u); do
  [ -d "$a" ] || continue
  if [ "$a" = dashboard ]; then dash=1; continue; fi
  p=$(port "$a"); if [ -z "$p" ]; then echo "- $a: changed, but it isn't one of the dashboard's apps — nothing to restart"; continue; fi
  echo "- $a (port $p)"
  if echo "$changed" | grep -qE "^$a/package(-lock)?\.json$"; then echo "    npm install"; (cd "$a" && as npm install --no-audit --no-fund --loglevel=error); fi
  if echo "$changed" | grep -qE "^$a/requirements\.txt$"; then
    [ -x "$a/.venv/bin/pip" ] || { echo "    python3 -m venv .venv"; as python3 -m venv "$a/.venv"; }
    echo "    pip install"; as "$a/.venv/bin/pip" install -q --disable-pip-version-check -r "$a/requirements.txt"
  fi
  fuser -k -n tcp "$p" >/dev/null 2>&1 || true          # stop it (no stop marker, so the dashboard starts it again)
  # Next.js apps need a rebuild only when something other than their Python side / docs / tests changed
  if ls "$a"/next.config.* >/dev/null 2>&1 && echo "$changed" | grep "^$a/" | grep -qvE "^$a/(requirements\.txt|python/|tests?/|.*\.md$)"; then
    echo "    next build"; (cd "$a" && as env NODE_ENV=production node node_modules/next/dist/bin/next build > data/build-linux.log 2>&1) \
      || { echo "    BUILD FAILED — see $R/$a/data/build-linux.log (app stays down until fixed)"; exit 1; }
  fi
  restarted+=("$p")
done

# Restarting the dashboard starts any stopped app; KillMode=process leaves the running apps alone.
if [ "$dash" = 1 ] || [ ${#restarted[@]} -gt 0 ]; then
  systemctl restart fourdm-dashboard
  [ "$dash" = 1 ] && echo "- dashboard restarted (apps kept running)"
  for p in "${restarted[@]}"; do for i in $(seq 1 60); do curl -s -o /dev/null "http://127.0.0.1:$p/" && break; sleep 1; done
    curl -s -o /dev/null "http://127.0.0.1:$p/" && echo "    port $p back up" || echo "    port $p NOT answering — check its log"; done
fi
if echo "$changed" | grep -q '^dashboard/deploy/fourdm-dashboard.service$'; then echo "NOTE: the systemd unit changed — install it: cp dashboard/deploy/fourdm-dashboard.service /etc/systemd/system/ && systemctl daemon-reload"; fi
if echo "$changed" | grep -q '^dashboard/deploy/Caddyfile$'; then echo "NOTE: the Caddyfile changed — install it: cp dashboard/deploy/Caddyfile /etc/caddy/Caddyfile && systemctl reload caddy"; fi
echo "Done: now at $(as git log --oneline -1)."
