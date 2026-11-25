#!/usr/bin/env bash
# The Brain — scraper companion service: setup / start / stop / status.
# Runs on port 4791 in its own venv, independent of the Node app.
set -e
cd "$(dirname "$0")"
PORT="${SCRAPER_PORT:-4791}"
VENV=".venv"
PY="$VENV/bin/python"

setup() {
  echo "▸ Creating venv and installing deps (Scrapy, Playwright, trafilatura, FastAPI)…"
  python3 -m venv "$VENV"
  "$VENV/bin/pip" install --quiet --upgrade pip
  "$VENV/bin/pip" install --quiet -r requirements.txt
  echo "▸ Installing Chromium for Playwright…"
  "$VENV/bin/playwright" install chromium
  echo "✓ Setup complete."
}

start() {
  [ -x "$PY" ] || { echo "Not set up yet — run: ./service.sh setup"; exit 1; }
  lsof -ti :"$PORT" | xargs -r kill -9 2>/dev/null || true
  sleep 1
  echo "▸ Starting scraper on :$PORT…"
  SCRAPER_PORT="$PORT" nohup "$PY" service.py > /tmp/brain-scraper.log 2>&1 &
  sleep 2
  if lsof -i :"$PORT" | grep -q LISTEN; then
    echo "✓ Scraper running — http://localhost:$PORT  (logs: /tmp/brain-scraper.log)"
  else
    echo "✗ Failed to start. Last log lines:"; tail -n 20 /tmp/brain-scraper.log; exit 1
  fi
}

stop() { lsof -ti :"$PORT" | xargs -r kill -9 2>/dev/null && echo "✓ Stopped" || echo "not running"; }
status() { curl -s "http://localhost:$PORT/health" || echo "not responding on :$PORT"; echo; }

case "${1:-start}" in
  setup) setup ;;
  start) start ;;
  stop) stop ;;
  restart) stop; start ;;
  status) status ;;
  *) echo "usage: ./service.sh [setup|start|stop|restart|status]" ;;
esac
