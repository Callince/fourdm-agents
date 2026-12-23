#!/bin/bash
# Manage Performance Audit Manager as an always-on background service (macOS launchd) at http://localhost:5100.
#
#   ./service.sh install    build if needed, load + start (auto-starts at login)
#   ./service.sh restart    rebuild and reload the latest code (use after editing the app)
#   ./service.sh stop       stop it (stays down until start)
#   ./service.sh start      start it again
#   ./service.sh uninstall  remove it completely (no more auto-start)
#   ./service.sh status     is it running? + health
#   ./service.sh logs       tail the service log
LABEL="com.fourdm.performance-audit-manager"
PLIST="$HOME/Library/LaunchAgents/$LABEL.plist"
UID_NUM="$(id -u)"
PORT="${PORT:-5100}"
DIR="$(cd "$(dirname "$0")" && pwd)"
LOG="$DIR/data/service.log"
mkdir -p "$DIR/data"

build() { (cd "$DIR" && npm run build >/tmp/performance-audit-manager-build.log 2>&1) || { echo "Build failed — see /tmp/performance-audit-manager-build.log"; exit 1; }; }

case "$1" in
  install)
    [ -f "$DIR/.next/BUILD_ID" ] || build
    launchctl bootstrap "gui/$UID_NUM" "$PLIST" 2>/dev/null || launchctl load "$PLIST"
    launchctl enable "gui/$UID_NUM/$LABEL" 2>/dev/null
    echo "Installed. Performance Audit Manager will stay live at http://localhost:$PORT (and auto-start at login)."
    ;;
  uninstall)
    launchctl bootout "gui/$UID_NUM/$LABEL" 2>/dev/null || launchctl unload "$PLIST"
    echo "Uninstalled. Auto-start disabled."
    ;;
  restart)
    build
    launchctl kickstart -k "gui/$UID_NUM/$LABEL" 2>/dev/null || { launchctl unload "$PLIST"; launchctl load "$PLIST"; }
    echo "Rebuilt and restarted."
    ;;
  stop)  launchctl bootout "gui/$UID_NUM/$LABEL" 2>/dev/null; echo "Stopped." ;;
  start) launchctl bootstrap "gui/$UID_NUM" "$PLIST" 2>/dev/null; launchctl kickstart "gui/$UID_NUM/$LABEL" 2>/dev/null; echo "Started." ;;
  status)
    launchctl print "gui/$UID_NUM/$LABEL" 2>/dev/null | grep -E "state|pid" | head -3 || echo "Not loaded."
    curl -s -o /dev/null -w "HTTP %{http_code} in %{time_total}s\n" "http://127.0.0.1:$PORT/api/auth/state" || echo "Not answering."
    ;;
  logs) tail -f "$LOG" ;;
  *) echo "Usage: $0 {install|uninstall|restart|stop|start|status|logs}"; exit 1 ;;
esac
