#!/bin/bash
# Website Factory at http://localhost:5090
#   ./service.sh setup      create the environment and install browsers and audit tools
#   ./service.sh run        run in this terminal
#   ./service.sh install    run always, start at login (macOS launchd)
#   ./service.sh restart | stop | start | status | logs | uninstall | test
LABEL="com.fourdm.website-factory"
PLIST="$HOME/Library/LaunchAgents/$LABEL.plist"
DIR="$(cd "$(dirname "$0")" && pwd)"
LOG="$DIR/data/service.log"
UID_NUM="$(id -u)"
PY="$DIR/.venv/bin/python"
case "$1" in
  setup)
    /Library/Frameworks/Python.framework/Versions/3.10/bin/python3.10 -m venv "$DIR/.venv" && "$PY" -m pip install -q -r "$DIR/requirements.txt" && "$PY" -m playwright install chromium webkit firefox && (cd "$DIR/tools" && npm install --silent) ;;
  run) cd "$DIR" && exec "$PY" -m uvicorn app.main:app --host 127.0.0.1 --port 5090 --timeout-graceful-shutdown 3 ;;
  install)
    cp "$DIR/launchd/$LABEL.plist" "$PLIST" && launchctl bootstrap "gui/$UID_NUM" "$PLIST" && echo "Live at http://localhost:5090" ;;
  restart) launchctl kickstart -k "gui/$UID_NUM/$LABEL" ;;
  stop) launchctl bootout "gui/$UID_NUM/$LABEL" ;;
  start) launchctl bootstrap "gui/$UID_NUM" "$PLIST" ;;
  uninstall) launchctl bootout "gui/$UID_NUM/$LABEL" 2>/dev/null; rm -f "$PLIST" ;;
  status) curl -s -m 5 http://127.0.0.1:5090/api/health || echo "not answering" ;;
  logs) tail -f "$LOG" ;;
  test) cd "$DIR" && exec "$PY" -m pytest -q tests ;;
  *) grep '^#  ' "$0" ;;
esac
